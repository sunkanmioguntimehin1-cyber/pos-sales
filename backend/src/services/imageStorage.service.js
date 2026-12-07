/**
 * Product image storage: validation + the storage-mode seam.
 *
 * Today (`IMAGE_STORAGE=inline`, the default) a product image is stored on
 * the product document itself as a base64 data URL (`Product.image`), plus
 * a small `Product.imageThumb` data URL that list/POS payloads ship instead
 * of the full image. The browser resizes/compresses before upload
 * (frontend/src/lib/utils/productImage.ts), and this module is the server
 * gate that keeps that promise honest for any API caller.
 *
 * `cloudinary` / `s3` are recognised config values so the deployment can be
 * prepared (see backend/.env.example and "Product images" in
 * backend/README.md), but no provider upload is wired yet: that needs the
 * shop owner's own account/credentials. Until then, a data-URL upload with
 * a non-inline mode fails loudly (501) instead of silently storing inline
 * while the operator believes images live in object storage. An https://
 * image URL always passes through untouched in every mode — that is how
 * already-hosted images (and, later, migrated ones) keep displaying.
 *
 * When a provider is wired, only `resolveStoredProductImage` changes: it
 * uploads the data URL and returns the hosted https URL to store in the
 * same `image` / `imageThumb` string fields. Existing inline base64 values
 * keep displaying alongside hosted URLs, so migration can be gradual.
 */

/** Decoded-size caps. The browser targets well under these (≈400 KB / 40 KB). */
export const PRODUCT_IMAGE_MAX_BYTES = 500 * 1024;
export const PRODUCT_IMAGE_THUMB_MAX_BYTES = 64 * 1024;

/** Longest accepted https image URL (signed CDN URLs can be long). */
const MAX_IMAGE_URL_LENGTH = 2048;

const DATA_URL_RE = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/;

/** Magic-byte signatures, so a renamed non-image cannot pose as one. */
const SIGNATURES = {
  jpeg: (buf) => buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff,
  png: (buf) =>
    buf.length >= 8 &&
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
    buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a,
  webp: (buf) =>
    buf.length >= 12 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP',
};

const PROVIDER_ENV = {
  cloudinary: ['CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET'],
  s3: ['S3_BUCKET', 'S3_REGION', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'],
};

/** Current storage mode + which provider variables are still missing. */
export function imageStorageConfig(env = process.env) {
  const mode = String(env.IMAGE_STORAGE || 'inline').trim().toLowerCase();
  const required = PROVIDER_ENV[mode] || [];
  return {
    mode,
    missing: required.filter((name) => !String(env[name] || '').trim()),
  };
}

function formatKb(bytes) {
  return `${Math.round(bytes / 1024)} KB`;
}

/**
 * Validates one image value (`image` or `imageThumb`).
 * Returns `{ value }` where value is the string to store, or `undefined`
 * for null/'' (meaning "no image" / "clear it"), or `{ error }` with a
 * caller-facing message. Accepted: a JPEG/PNG/WebP base64 data URL whose
 * decoded size is within `maxBytes` and whose bytes match its declared
 * type, or an https:// URL.
 */
export function validateProductImage(value, { field = 'image', maxBytes = PRODUCT_IMAGE_MAX_BYTES } = {}) {
  if (value === undefined || value === null || value === '') {
    return { value: undefined };
  }
  if (typeof value !== 'string') {
    return { error: `Product ${field} must be an image data URL or an https:// URL` };
  }
  const trimmed = value.trim();

  if (/^https:\/\//i.test(trimmed)) {
    if (trimmed.length > MAX_IMAGE_URL_LENGTH) {
      return { error: `Product ${field} URL is too long (max ${MAX_IMAGE_URL_LENGTH} characters)` };
    }
    let url;
    try {
      url = new URL(trimmed);
    } catch {
      return { error: `Product ${field} URL is not a valid https:// URL` };
    }
    if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) {
      return { error: `Product ${field} must be a plain https:// URL (no embedded credentials)` };
    }
    return { value: trimmed };
  }

  const match = DATA_URL_RE.exec(trimmed);
  if (!match) {
    return {
      error:
        `Product ${field} must be a JPEG, PNG or WebP image (base64 data URL) ` +
        'or an https:// URL — other types (GIF, SVG, HEIC, http:// links) are not accepted. ' +
        'Upload through the product form, which converts and compresses automatically.',
    };
  }
  const [, type, base64] = match;
  if (base64.length % 4 !== 0) {
    return { error: `Product ${field} is not valid base64 image data` };
  }
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  const decodedBytes = (base64.length / 4) * 3 - padding;
  if (decodedBytes > maxBytes) {
    return {
      error:
        `Product ${field} is too large (${formatKb(decodedBytes)}; max ${formatKb(maxBytes)}). ` +
        'Upload through the product form — it resizes photos to at most 1200px before saving.',
    };
  }
  // Decode only the head for the signature check; never materialise a
  // second full copy of a (capped) image just to validate it.
  const head = Buffer.from(base64.slice(0, 64), 'base64');
  if (!SIGNATURES[type](head)) {
    return { error: `Product ${field} data does not match its declared ${type} type` };
  }
  return { value: trimmed };
}

/**
 * Validates an image value and resolves what to store for it under the
 * configured storage mode. Inline stores the data URL as-is; https URLs
 * pass through in every mode; a data URL under a non-inline mode is a 501
 * until that provider is wired with the owner's account (see file header).
 * Returns `{ value }` (possibly undefined = clear) or `{ error, status }`.
 */
export async function resolveStoredProductImage(value, options = {}) {
  const validated = validateProductImage(value, options);
  if (validated.error) return { error: validated.error, status: 400 };
  if (validated.value === undefined || /^https:\/\//i.test(validated.value)) {
    return validated;
  }
  const { mode, missing } = imageStorageConfig();
  if (mode === 'inline') return validated;
  if (!PROVIDER_ENV[mode]) {
    return {
      error: `IMAGE_STORAGE="${mode}" is not recognised — use inline, cloudinary or s3`,
      status: 501,
    };
  }
  return {
    error:
      `IMAGE_STORAGE=${mode} is configured but ${mode} uploads are not wired yet` +
      (missing.length > 0 ? ` (still missing: ${missing.join(', ')})` : '') +
      '. Keep IMAGE_STORAGE=inline until the storage account is set up — ' +
      'see "Product images" in backend/README.md.',
    status: 501,
  };
}
