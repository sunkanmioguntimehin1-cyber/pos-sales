import mongoose, { Schema } from 'mongoose';
import { applyIdVirtual } from './plugins/applyIdVirtual.js';

/**
 * A bank account the shop accepts transfers into. Configured by the shop in
 * Settings → Payment Methods — there are no default banks. `id` is a
 * client-generated stable identifier used to reference the account on sales.
 */
const transferBankSchema = new Schema(
  {
    id: { type: String, required: true, trim: true, maxlength: 100 },
    bankName: { type: String, required: true, trim: true, maxlength: 80 },
    accountName: { type: String, trim: true, default: '', maxlength: 120 },
    accountNumber: { type: String, trim: true, default: '', maxlength: 40 },
    enabled: { type: Boolean, default: true },
  },
  { _id: false }
);

/**
 * A POS machine the shop accepts card payments on. Configured by the shop in
 * Settings → Payment Methods — there are no default terminals.
 *
 * `type` is the legacy pre-configurable shape ('gtb' | 'firstbank' | 'other').
 * It is kept, optional and without a default, only so existing documents can
 * still be read and migrated to `provider` on read; new writes never set it.
 */
const posTerminalSchema = new Schema(
  {
    id: { type: String, required: true, trim: true, maxlength: 100 },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    provider: { type: String, trim: true, default: '', maxlength: 80 },
    terminalId: { type: String, trim: true, default: '', maxlength: 64 },
    enabled: { type: Boolean, default: true },
    type: { type: String, enum: ['gtb', 'firstbank', 'other'] },
  },
  { _id: false }
);

const storeSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, default: 'My Store' },
    description: { type: String, trim: true, default: '' },
    logo: { type: String, trim: true },
    settings: {
      primaryColor: { type: String, default: '#3B82F6' },
      accentColor: { type: String, default: '#6366F1' },
      theme: { type: String, enum: ['dark', 'light', 'gold'], default: 'dark' },
      tax: {
        rate: { type: Number, default: 8.25, min: 0, max: 100 },
        number: { type: String, trim: true, default: '' },
        /**
         * "Selling prices include tax" (Settings → Tax Settings). Default
         * true for NEW stores only: most shops price tax-inclusively, so the
         * customer pays the selling price and the tax portion inside it is
         * extracted for the receipt/order, never added on top. Existing
         * stores keep whatever value is stored on their document — this
         * default never rewrites them; an admin flips it in Settings.
         */
        includedInPrice: { type: Boolean, default: true },
        /**
         * "Show tax on the receipt and checkout" (Settings → Tax
         * Settings). Display-only: when false, the tax line is hidden
         * from the POS checkout totals and from every customer-facing
         * receipt (printed, on-screen, emailed). Tax is still worked
         * out and recorded on every order, and still appears in
         * Accounting and tax reports. Default true, so existing stores
         * keep showing tax — this default never rewrites them; an admin
         * flips it in Settings. Older documents without the field are
         * read as true everywhere (`?? true`), never as hidden.
         */
        showOnReceiptAndCheckout: { type: Boolean, default: true },
      },
      /**
       * Security settings (Settings → Security, admin only).
       *
       * `managersMayResetPasscodes`: when ON, a manager may reset the POS
       * passcode of staff in their OWN branch only (never admins, never
       * cross-branch — enforced in staff.controller.js). Default OFF, so
       * today's behaviour (admin-only, `staff:manage`) stands unless an
       * admin deliberately switches it on. The Manager role's permissions
       * are unchanged either way.
       */
      security: {
        managersMayResetPasscodes: { type: Boolean, default: false },
      },
      /**
       * The store-wide discount the till may apply to a sale. Set by the admin
       * in Settings → Discount; the cashier can only switch it on or off at
       * checkout, never change the rate. `rate` is a percentage of the
       * tax-inclusive total.
       */
      discount: {
        rate: { type: Number, default: 0, min: 0, max: 100 },
      },
      /**
       * Payment methods available at the till. The shop adds its own banks
       * and POS terminals; a fresh store starts with none configured.
       *
       * `transfer.gtb` / `transfer.firstbank` (and the matching `pos.*`
       * flags) are the legacy hardcoded-bank shape. They are kept optional
       * with NO default purely so existing documents can be read and
       * migrated on read (see store.controller.js); saving the new shape
       * clears them so deleted banks never resurrect.
       */
      paymentMethods: {
        cash: { type: Boolean, default: true },
        transfer: {
          enabled: { type: Boolean, default: true },
          banks: { type: [transferBankSchema], default: () => [] },
          gtb: { type: Boolean },
          firstbank: { type: Boolean },
        },
        pos: {
          enabled: { type: Boolean, default: true },
          terminals: { type: [posTerminalSchema], default: () => [] },
          gtb: { type: Boolean },
          firstbank: { type: Boolean },
        },
      },
    },
  },
  { timestamps: true }
);

applyIdVirtual(storeSchema);

export const Store = mongoose.model('Store', storeSchema);
