/**
 * Product photo optimisation, done in the browser before upload.
 *
 * A phone photo is typically 2–8 MB at 3000–4000px. Stored raw as a base64
 * data URL on the product (the current inline storage), every product-list
 * and POS payload pays for those megabytes again. So the form runs every
 * picked photo through here first:
 *
 *  - main image: longest side ≤ 1200px, WebP (JPEG fallback) quality ≈0.8,
 *    stepped down until it is ≈400 KB or less;
 *  - thumbnail: longest side ≤ 320px, ≈40 KB or less — this is what list
 *    and POS-grid payloads ship (`Product.imageThumb`).
 *
 * Re-encoding through a canvas also strips EXIF/metadata (including GPS).
 * The server enforces the same idea for any caller: JPEG/PNG/WebP data URL
 * ≤500 KB decoded (thumbnail ≤64 KB), or an https URL — see
 * backend/src/services/imageStorage.service.js. Keep the caps in sync.
 */

export const PRODUCT_IMAGE_MAX_ORIGINAL_BYTES = 15 * 1024 * 1024;
export const PRODUCT_IMAGE_MAX_DIMENSION = 1200;
export const PRODUCT_IMAGE_THUMB_MAX_DIMENSION = 320;
/** Browser targets; the server caps (500 KB / 64 KB) sit above these. */
export const PRODUCT_IMAGE_TARGET_BYTES = 400 * 1024;
export const PRODUCT_IMAGE_THUMB_TARGET_BYTES = 40 * 1024;
export const PRODUCT_IMAGE_SERVER_MAX_BYTES = 500 * 1024;

/** What the file picker accepts. GIF converts to a still; SVG/HEIC do not. */
export const PRODUCT_IMAGE_ACCEPT = 'image/jpeg,image/png,image/webp,image/gif';
const ACCEPTED_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
/** Decompression-bomb guard: refuse absurd pixel counts before canvas work. */
const MAX_PIXELS = 50_000_000;

export interface ProcessedProductImage {
  /** Optimised main image data URL (≤1200px) — stored as Product.image. */
  dataUrl: string;
  /** Optimised thumbnail data URL (≤320px) — stored as Product.imageThumb. */
  thumbDataUrl: string;
  width: number;
  height: number;
  /** Decoded byte size of the main image / thumbnail. */
  bytes: number;
  thumbBytes: number;
  originalBytes: number;
  /** 'webp' where the browser encodes it, otherwise 'jpeg'. */
  format: 'webp' | 'jpeg';
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Decoded byte size of a base64 data URL, or null for https/other values. */
export function dataUrlBytes(value: string | null | undefined): number | null {
  if (!value) return null;
  const match = /^data:[^;,]+;base64,([A-Za-z0-9+/]+={0,2})$/.exec(value.trim());
  if (!match) return null;
  const base64 = match[1];
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return Math.floor((base64.length / 4) * 3) - padding;
}

/** Image for list/grid/cart rows: thumbnail first, full image as fallback. */
export function productThumbSrc(product: {
  image?: string;
  imageThumb?: string;
}): string | undefined {
  return product.imageThumb || product.image || undefined;
}

/** Image for detail views: full image first, thumbnail as fallback. */
export function productFullSrc(product: {
  image?: string;
  imageThumb?: string;
}): string | undefined {
  return product.image || product.imageThumb || undefined;
}

type DecodedImage = {
  source: CanvasImageSource;
  width: number;
  height: number;
  close: () => void;
};

async function decodeImage(file: File): Promise<DecodedImage> {
  // createImageBitmap with EXIF orientation honoured, where available.
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        close: () => bitmap.close(),
      };
    } catch {
      // Fall through to the <img> decoder (also the path for odd files
      // createImageBitmap rejects but the browser can still display).
    }
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('decode failed'));
      img.src = objectUrl;
    });
    return {
      source: img,
      width: img.naturalWidth,
      height: img.naturalHeight,
      close: () => URL.revokeObjectURL(objectUrl),
    };
  } catch {
    URL.revokeObjectURL(objectUrl);
    throw new Error(
      'That image could not be read. Please use a JPG, PNG or WebP photo ' +
        '(HEIC photos from iPhone need converting to JPG first).',
    );
  }
}

function encodeAt(
  decoded: DecodedImage,
  maxDimension: number,
  quality: number,
): { dataUrl: string; width: number; height: number; format: 'webp' | 'jpeg' } {
  const scale = Math.min(1, maxDimension / Math.max(decoded.width, decoded.height));
  const width = Math.max(1, Math.round(decoded.width * scale));
  const height = Math.max(1, Math.round(decoded.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Image optimisation is not available in this browser.');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(decoded.source, 0, 0, width, height);

  // WebP keeps transparency and is smaller; browsers without a WebP encoder
  // silently hand back a PNG data URL, which is our cue to use JPEG
  // (flattened onto white so transparent product shots stay clean).
  const webp = canvas.toDataURL('image/webp', quality);
  if (webp.startsWith('data:image/webp')) {
    return { dataUrl: webp, width, height, format: 'webp' };
  }
  ctx.globalCompositeOperation = 'destination-over';
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  return { dataUrl: canvas.toDataURL('image/jpeg', quality), width, height, format: 'jpeg' };
}

/**
 * Encodes at descending quality, then descending size, until the result is
 * within `targetBytes`. Returns the smallest attempt if none fits — the
 * caller decides whether that is still acceptable (server cap).
 */
interface EncodedAttempt {
  dataUrl: string;
  width: number;
  height: number;
  format: 'webp' | 'jpeg';
  bytes: number;
}

function encodeWithinTarget(
  decoded: DecodedImage,
  maxDimension: number,
  targetBytes: number,
  startQuality: number,
): EncodedAttempt {
  let smallest: EncodedAttempt | null = null;
  for (const dimensionScale of [1, 0.85, 0.7, 0.55]) {
    for (const quality of [startQuality, 0.72, 0.64, 0.56]) {
      if (quality > startQuality) continue;
      const encoded = encodeAt(decoded, Math.round(maxDimension * dimensionScale), quality);
      const bytes = dataUrlBytes(encoded.dataUrl) ?? Number.POSITIVE_INFINITY;
      const attempt = { ...encoded, bytes };
      if (!smallest || bytes < smallest.bytes) smallest = attempt;
      if (bytes <= targetBytes) return attempt;
    }
  }
  // The loops always run at least once, so smallest is set.
  return smallest as NonNullable<typeof smallest>;
}

/**
 * Validates and optimises a picked product photo. Throws an Error with a
 * shop-floor-readable message for non-images, oversized originals and
 * undecodable files — the form shows it verbatim and keeps any previous
 * image in place.
 */
export async function processProductImage(file: File): Promise<ProcessedProductImage> {
  if (!ACCEPTED_TYPES.has(file.type)) {
    throw new Error(
      file.type.startsWith('image/')
        ? `“${file.name}” is a ${file.type.replace('image/', '').toUpperCase()} image, which is not supported. Please use a JPG, PNG or WebP photo.`
        : `“${file.name}” is not an image. Please choose a JPG, PNG or WebP photo.`,
    );
  }
  if (file.size > PRODUCT_IMAGE_MAX_ORIGINAL_BYTES) {
    throw new Error(
      `That photo is ${formatBytes(file.size)} — please choose one under ` +
        `${formatBytes(PRODUCT_IMAGE_MAX_ORIGINAL_BYTES)}. It will be resized automatically, ` +
        'so a normal phone photo is fine.',
    );
  }
  if (file.size === 0) {
    throw new Error('That file is empty. Please choose another photo.');
  }

  const decoded = await decodeImage(file);
  try {
    if (decoded.width < 1 || decoded.height < 1 || decoded.width * decoded.height > MAX_PIXELS) {
      throw new Error('That image is too large to process. Please use a smaller photo.');
    }
    const main = encodeWithinTarget(
      decoded,
      PRODUCT_IMAGE_MAX_DIMENSION,
      PRODUCT_IMAGE_TARGET_BYTES,
      0.8,
    );
    if (main.bytes > PRODUCT_IMAGE_SERVER_MAX_BYTES) {
      throw new Error(
        'That photo is too detailed to shrink enough for storage. ' +
          'Please crop it closer to the product and try again.',
      );
    }
    const thumb = encodeWithinTarget(
      decoded,
      PRODUCT_IMAGE_THUMB_MAX_DIMENSION,
      PRODUCT_IMAGE_THUMB_TARGET_BYTES,
      0.75,
    );
    return {
      dataUrl: main.dataUrl,
      thumbDataUrl: thumb.dataUrl,
      width: main.width,
      height: main.height,
      bytes: main.bytes,
      thumbBytes: thumb.bytes,
      originalBytes: file.size,
      format: main.format,
    };
  } finally {
    decoded.close();
  }
}
