import { writeSync } from 'fs';
import bcrypt from 'bcryptjs';
import { Staff } from './models/staff.model.js';
import { Store } from './models/store.model.js';

/**
 * Development-only bootstrap defaults. The password is in the public source
 * code, so it must never seed a real deployment: in production
 * (NODE_ENV=production) seedAdmin refuses to create the admin — and the
 * server refuses to boot — unless ADMIN_PASSWORD is set to a real password.
 * Outside production the default still seeds (throwaway `dev:memory` needs
 * no setup) but with a loud warning.
 */
const DEFAULT_ADMIN = {
  email: 'admin@example.com',
  password: 'password',
  name: 'Admin',
};
// The placeholder shipped in .env.example: copying that file into a real
// deployment must not count as configuring a password. It is a public
// placeholder, not a credential, so naming it here is safe.
const EXAMPLE_ADMIN_PASSWORD = 'change-this-before-first-run';
const MIN_PRODUCTION_ADMIN_PASSWORD_LENGTH = 8;
const PLACEHOLDER_PATTERN = /^(replace|change|your|insert|enter)[-_ ]|placeholder/i;

/**
 * Creates the bootstrap admin from ADMIN_EMAIL / ADMIN_PASSWORD / ADMIN_NAME.
 *
 * Keyed on the email, not on `role: 'admin'`, so changing ADMIN_EMAIL in .env
 * actually takes effect. An existing account is left completely untouched: the
 * password is only ever set at creation, so restarting the server never reverts
 * a password that was changed later through the app. For the same reason,
 * editing ADMIN_PASSWORD after the first run is a no-op — reset the account
 * through the staff endpoints instead.
 *
 * The production ADMIN_PASSWORD check therefore only runs when seeding is
 * actually needed (no account with ADMIN_EMAIL yet, i.e. a fresh database):
 * an established deployment can restart without ADMIN_PASSWORD in its
 * environment and boots normally. Messages name the variable and the problem
 * category only — never the configured value.
 */
export async function seedAdmin() {
  const email = (process.env.ADMIN_EMAIL || DEFAULT_ADMIN.email).toLowerCase();
  const isProduction = process.env.NODE_ENV === 'production';

  let existingAdmin;
  try {
    existingAdmin = await Staff.findOne({ email });
  } catch (error) {
    console.error('Seed error:', error);
    return;
  }

  if (existingAdmin) {
    console.log(`Admin "${email}" already exists, skipping seed`);
    return;
  }

  // Seeding is needed: decide whether the configured password may be used.
  const configuredPassword = process.env.ADMIN_PASSWORD || '';
  const problems = [];
  if (!configuredPassword.trim()) {
    problems.push('ADMIN_PASSWORD is not set');
  } else if (configuredPassword === DEFAULT_ADMIN.password) {
    problems.push('ADMIN_PASSWORD is still the built-in development default');
  } else if (
    configuredPassword === EXAMPLE_ADMIN_PASSWORD ||
    PLACEHOLDER_PATTERN.test(configuredPassword)
  ) {
    problems.push('ADMIN_PASSWORD is still the placeholder from .env.example');
  } else if (configuredPassword.length < MIN_PRODUCTION_ADMIN_PASSWORD_LENGTH) {
    problems.push(
      `ADMIN_PASSWORD is shorter than ${MIN_PRODUCTION_ADMIN_PASSWORD_LENGTH} characters`
    );
  }

  if (problems.length > 0) {
    if (isProduction) {
      // Synchronous write: process.exit can truncate buffered pipe output,
      // and this message is the whole point of failing fast.
      writeSync(
        2,
        `❌ ${problems.join('; ')} — refusing to seed the admin account in production.\n` +
          '   Set ADMIN_PASSWORD (and ADMIN_EMAIL) in the server environment to a strong ' +
          'password, then restart. No admin account was created.\n'
      );
      process.exit(1);
    }
    console.warn(
      `⚠️  ${problems.join('; ')} — seeding anyway, for local development only. ` +
        'Set ADMIN_PASSWORD in .env before exposing this; production ' +
        '(NODE_ENV=production) refuses to boot like this.'
    );
  }

  const adminPassword = configuredPassword.trim()
    ? configuredPassword
    : DEFAULT_ADMIN.password;
  const adminName = process.env.ADMIN_NAME || DEFAULT_ADMIN.name;

  try {
    await Staff.create({
      email,
      name: adminName,
      passwordHash: await bcrypt.hash(adminPassword, 10),
      role: 'admin',
      status: 'active',
    });

    console.log(`Seeded admin user: ${email}`);
  } catch (error) {
    console.error('Seed error:', error);
  }
}

/**
 * Creates the Store document on a fresh database, with the schema
 * defaults only (tax 8.25%, "selling prices include tax" on). Without
 * it, the first sale on a fresh database reads no Store at all and
 * records ₦0 tax — `createOrder` treats a missing document as
 * "prices exclude tax" and the POS tax toggle defaults off. Idempotent:
 * an existing Store is never touched, so saved settings (including a
 * deliberate "prices exclude tax") are never overwritten. The Settings
 * screen's create-on-read is the backstop for databases that predate
 * this seed; boot seeding means the first sale is already correct.
 */
export async function seedStore() {
  try {
    const existing = await Store.countDocuments();
    if (existing > 0) return;
    await Store.create({});
    console.log('Seeded store with default settings (tax 8.25%, selling prices include tax)');
  } catch (error) {
    console.error('Seed error:', error);
  }
}
