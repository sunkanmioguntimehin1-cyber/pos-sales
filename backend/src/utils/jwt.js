import jwt from 'jsonwebtoken';
import dotenv from 'dotenv';

dotenv.config();

/**
 * Token signing secret, resolved once at startup.
 *
 * Production (NODE_ENV=production) fails fast — this module throws during
 * import, so the server never starts listening — when JWT_SECRET is missing,
 * shorter than 32 characters, the placeholder from .env.example, or the
 * built-in development secret below. That built-in value is in the public
 * source code, so a production deployment that booted with it would accept
 * tokens forged by anyone who has read the repo.
 *
 * Outside production (local dev, `npm run dev:memory`) a missing/weak secret
 * still boots, with a loud warning, so throwaway development needs no setup.
 * The warning is the point: the fallback is explicit and development-only,
 * never silent, and never reachable in production.
 *
 * Error/warning messages name the variable and the problem category only —
 * never the configured value.
 */
const DEV_ONLY_JWT_SECRET = 'dev-secret-key';
// The placeholder shipped in .env.example: copying that file into a real
// deployment must not count as configuring a secret. It is a public
// placeholder, not a credential, so naming it here is safe.
const EXAMPLE_JWT_SECRET = 'replace-with-a-long-random-secret';
const MIN_PRODUCTION_SECRET_LENGTH = 32;
const PLACEHOLDER_PATTERN = /^(replace|change|your|insert|enter)[-_ ]|placeholder/i;

function resolveJwtSecret() {
  const configured = (process.env.JWT_SECRET || '').trim();
  const isProduction = process.env.NODE_ENV === 'production';

  if (!configured) {
    if (isProduction) {
      throw new Error(
        'JWT_SECRET is not set — refusing to start in production. ' +
          'Set JWT_SECRET in the server environment to a long random value ' +
          `(at least ${MIN_PRODUCTION_SECRET_LENGTH} characters, e.g. the output of: openssl rand -hex 32).`
      );
    }
    console.warn(
      '⚠️  JWT_SECRET is not set — using the built-in DEVELOPMENT-ONLY secret. ' +
        'Anyone who has read the source code can forge tokens signed with it. ' +
        'Set JWT_SECRET before deploying; production (NODE_ENV=production) refuses to boot without it.'
    );
    return DEV_ONLY_JWT_SECRET;
  }

  const problems = [];
  if (configured === DEV_ONLY_JWT_SECRET) {
    problems.push('it is the built-in development-only secret from the public source code');
  } else if (configured === EXAMPLE_JWT_SECRET || PLACEHOLDER_PATTERN.test(configured)) {
    problems.push('it is still the placeholder from .env.example');
  }
  if (configured.length < MIN_PRODUCTION_SECRET_LENGTH) {
    problems.push(`it is shorter than ${MIN_PRODUCTION_SECRET_LENGTH} characters`);
  }
  if (new Set(configured).size < 8) {
    problems.push('it has too little character variety to be a random secret');
  }

  if (problems.length > 0) {
    if (isProduction) {
      throw new Error(
        `JWT_SECRET is set but not usable in production: ${problems.join('; ')}. ` +
          'Set JWT_SECRET in the server environment to a long random value ' +
          `(at least ${MIN_PRODUCTION_SECRET_LENGTH} characters, e.g. the output of: openssl rand -hex 32).`
      );
    }
    console.warn(
      `⚠️  JWT_SECRET is weak: ${problems.join('; ')}. ` +
        'Acceptable only for local development — production (NODE_ENV=production) refuses to boot with it.'
    );
  }

  return configured;
}

const JWT_SECRET = resolveJwtSecret();

export function generateToken(payload) {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: '7d' });
}

export function verifyToken(token) {
  try {
    return jwt.verify(token, JWT_SECRET);
  } catch {
    return null;
  }
}

export function decodeToken(token) {
  try {
    return jwt.decode(token);
  } catch {
    return null;
  }
}
