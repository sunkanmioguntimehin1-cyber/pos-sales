# POS Backend

Express + Mongoose REST API for the point-of-sale app: **one shop, multiple
branches** (a head office plus branch locations, each with its own stock).
There is no multi-tenancy — one deployment and one database serve one
business, and staff roles/permissions control access inside it.

> This document describes the routes that **actually exist** in
> `src/routes/`. See [Not implemented](#not-implemented) for what does not.

## Requirements

- Node.js 18+ (developed on 22.x)
- A MongoDB Atlas connection string. For local development only, an
  explicitly requested throwaway in-memory MongoDB is available via
  `USE_MEMORY_DB=true` (see [Database](#database)). Without a configured
  database the server refuses to start.

## Setup

```bash
cd backend
npm install
cp .env.example .env
```

### Environment variables

| Variable          | Default             | Notes                                                                    |
| ----------------- | ------------------- | ------------------------------------------------------------------------ |
| `PORT`            | `5000`              | Local dev uses `5001` because macOS AirPlay Receiver holds `5000`.        |
| `MONGODB_URI`     | _empty_             | Atlas connection string. **Required** unless `USE_MEMORY_DB=true`; if set but unreachable, the server refuses to start. |
| `USE_MEMORY_DB`   | `false`             | Set `true` to explicitly use the throwaway in-memory database (local dev only). |
| `FRONTEND_URL`    | _empty_             | Comma-separated CORS origins; the **first** is also the origin password-reset links point at. |
| `JWT_SECRET`      | _empty_            | **Required in production** (`NODE_ENV=production` refuses to boot without a secret of at least 32 characters; the built-in dev secret and the `.env.example` placeholder are rejected). Outside production a missing/weak secret boots with a loud warning using a development-only fallback. Generate: `openssl rand -hex 32`. |
| `ADMIN_EMAIL`     | `admin@example.com` | Email of the seeded admin. The seed is keyed on this, not on role.       |
| `ADMIN_PASSWORD`  | `password` (dev only) | Password of the seeded admin, applied only at creation. **Required in production when seeding a fresh database** — boot refuses if it is missing, the built-in default, the `.env.example` placeholder, or under 8 characters. An existing admin account is untouched, so restarts do not need it. |
| `ADMIN_NAME`      | `Admin`             | Display name for the seeded admin.                                        |
| `NODE_ENV`        | `dev`              | Set `production` on a real deployment: enables the `JWT_SECRET` / `ADMIN_PASSWORD` boot checks above, disables dev-only email logging, and requires real email config. |
| `RESEND_API_KEY`  | _empty_             | Resend API key for password-reset + receipt email. Empty = email off (honest errors, no fake sends). |
| `MAIL_FROM`       | `RetailCore POS <onboarding@resend.dev>` | Sender. See [Email](#email-resend) — the default sender only reaches your own Resend account email. |
| `IMAGE_STORAGE`   | `inline`            | `inline` stores resized photos on the product in MongoDB (works today, no account). `cloudinary`/`s3` are recognised but **not wired yet** — see [Product images](#product-images). |

## Running

```bash
npm run dev          # nodemon, against MONGODB_URI
npm run dev:memory   # USE_MEMORY_DB=true: throwaway in-memory MongoDB
npm start            # production
```

Or use the repo-root helper, which starts it in the background, waits for
`/api/health`, and writes a log + pidfile:

```bash
./scripts/dev-backend.sh          # start
./scripts/dev-backend-stop.sh     # stop
```

Logs go to `/tmp/pos-backend.log`, pid to `/tmp/pos-backend.pid`.

On start the server seeds an admin account from `ADMIN_EMAIL`, `ADMIN_PASSWORD`
and `ADMIN_NAME` in `.env` (see the table above). **Set a real password before
the first run** — otherwise the weak built-in default is created permanently in
your database.

The seed is keyed on the **email**, not on `role: 'admin'`, and it only ever
*creates*:

- Change `ADMIN_EMAIL` and restart → a new admin is created for that address.
- Change `ADMIN_PASSWORD` and restart → **nothing happens.** The password is
  only ever set at creation, so restarting can never revert a password you
  changed through the Staff screen. Reset the account via `PUT /api/staff/:id`
  instead.

So `.env` is authoritative for a *fresh* database only. Once the account
exists, treat it as a normal staff record managed through `/api/staff`.

To re-run the seed from scratch, delete the staff record directly in the
database first. The API deliberately will not do it for you: you cannot
delete your own account, and the last active user holding `roles:manage`
cannot be deleted, deactivated or demoted through the API at all.

## Database

This project uses **MongoDB Atlas**. Set `MONGODB_URI` in `.env` and it is used.

`src/config/db.js` picks the database in this order:

1. `USE_MEMORY_DB=true` → start an ephemeral `mongodb-memory-server`, ignoring
   `MONGODB_URI`. This is the *only* way to get the in-memory database.
2. `MONGODB_URI` empty → **refuse to start** (exit 1 with an explanation).
   A deployment that lost its `.env` must fail loudly, not boot onto a
   throwaway database and lose a day of sales on restart.
3. Otherwise → connect to `MONGODB_URI`. **If that fails the process exits with a
   non-zero status** and prints the driver error. It never falls back to the
   in-memory server, so you can't accidentally write to a throwaway database
   while believing you're on Atlas.

Common connection failures: the cluster is paused or not yet provisioned, your
IP is missing from the Atlas **Network Access** allowlist, or the password in
the URI is wrong.

The in-memory database is **wiped on every restart**, which includes product,
category, staff, customer, order and branch data. It exists for local
development only — use `npm run dev:memory` and expect to lose your data.

## Email (Resend)

Password-reset email and manual customer receipt email go through
[Resend](https://resend.com); the free tier is enough for one shop.
Configuration is environment-only (`RESEND_API_KEY`, `MAIL_FROM` — see
`.env.example`); no key ever lives in code.

Free-tier reality:

- With the default sender `onboarding@resend.dev`, Resend only delivers to
  **your own Resend account email address**. That is enough to test
  forgot-password for yourself, but not to email staff or customers.
- To email anyone, verify a domain in Resend (Domains → Add domain, add
  the DNS records it shows), then set `MAIL_FROM` to an address on that
  domain, e.g. `MAIL_FROM=My Shop <receipts@mydomain.com>`.
- Free-tier daily/monthly volume limits apply. Receipt email is therefore
  **manual-send only** (button on the receipt / order), never automatic on
  every sale.

Behaviour when email is not configured (`RESEND_API_KEY` empty):

- Production: forgot-password and receipt email return a clear 503 saying
  email is not set up. Nothing pretends to have sent.
- Local development: forgot-password logs the reset link to the server
  console so the flow can be tested end to end. Reset links are **never**
  logged in production.

Forgot/reset-password is enumeration-safe (same response whether or not
the email has an account), rate-limited (forgot: 5/15 min per IP+email and
20/15 min per IP; reset/verify: 10/15 min per IP), tokens are SHA-256
hashed at rest, expire in 1 hour, and are claimed atomically so a link
works exactly once even under concurrent submits.

## Product images

How a product photo is stored today, and the path to object storage when
the catalogue outgrows it. One photo per product (`image` + `imageThumb`);
a multi-photo gallery is deliberately deferred until object storage —
inline, every extra photo multiplies database size and list payloads.

**Upload (browser does the heavy lifting).** Picking/dropping a photo in
the Add/Edit Product form runs it through
`frontend/src/lib/utils/productImage.ts` before anything is sent:

- Accepts JPG/PNG/WebP (GIF converts to a still) up to **15 MB** original;
  non-images, SVG/HEIC and oversized files are rejected in the form with a
  plain-language reason, keeping any previous photo.
- Re-encodes via canvas (which also strips EXIF/GPS metadata) to a main
  image of at most **1200px** on the longest side, WebP quality ≈0.8
  (JPEG fallback), stepped down until ≈**400 KB** or less — plus a
  **320px thumbnail** (≈40 KB or less) for list/POS payloads.
- The form shows the result ("3.2 MB → 184 KB, plus an 18 KB thumbnail").

**Server gate** (`src/services/imageStorage.service.js`, applied on create
and update): `image`/`imageThumb` must be a JPEG/PNG/WebP base64 data URL
within **500 KB / 64 KB decoded** (bytes checked against the declared
type), or an `https://` URL. Anything else is a 400 naming the problem.
`image: null` on update removes photo + thumbnail; a new image without a
new thumbnail clears the stale thumbnail. An image sent back **unchanged**
is never re-validated, so legacy products holding a multi-megabyte
pre-compression photo stay editable — replacing the photo shrinks them.

**Where images are returned.** Detail/create/update carry `image` +
`imageThumb`. The list excludes both by default; with `?withImage=1`
(POS grid, Products list) it ships **`imageThumb` only**, keeping the full
`image` solely as fallback for legacy products that have no thumbnail yet.
That matters at POS scale: the till loads up to 1,000 products at once.
Measured on a generated 4000×3000 photo-like JPEG (1.58 MB; real phone
photos are often 2–8 MB, so this is conservative): base64 payload per
photo drops from ≈2.1 MB (original) to ≈174 KB (1200px main, JPEG q80;
≈127 KB as WebP) + ≈10 KB thumbnail. A 1,000-product POS payload goes
from ≈2,052 MB of images to ≈10 MB of thumbnails; a 25-row Products page
from ≈51 MB to ≈0.25 MB. Stored size is ≈184 KB per product in MongoDB
(≈180 MB per 1,000 photographed products) instead of ≈2 MB each.

**Storage modes.** `IMAGE_STORAGE=inline` (default) is the above: no
account, works today, fine for hundreds of products. `cloudinary` and
`s3` are recognised config values with placeholder variables in
`.env.example`, but **no provider upload is wired yet** — setting one
makes data-URL uploads fail with a clear 501 rather than silently storing
inline. An `https://` image URL always passes through and displays, in
every mode.

**Recommended next step when needed: Cloudflare R2** (S3-compatible) over
Cloudinary for this shop: R2's free tier includes 10 GB storage and —
decisively for a till re-loading thumbnails all day — **no egress fees**,
so image traffic never turns into a bandwidth bill; it needs a Cloudflare
account with a payment method on file to enable R2, a bucket, an API
token, and ideally a custom domain for public URLs. **Cloudinary's** free
tier is the easier start (no card, built-in resizing/CDN, upload presets)
but meters bandwidth/transformations in monthly "credits", which a busy
POS catalogue can exhaust. Either way the owner must create the account
and provide the credentials for `.env` (never in code/chat); wiring is
then a change inside `resolveStoredProductImage` only — upload the data
URL, store the returned https URL in the same `image`/`imageThumb`
fields. Existing inline base64 photos keep displaying alongside hosted
URLs, so migration can be gradual (new uploads hosted first; a backfill
script can move old ones later). Revisit when the catalogue approaches
~1,000 photographed products, MongoDB storage/backup size hurts, or a
multi-photo gallery is wanted.

## Backups

There is no backup code in this repo; backups are an operations task against
the real (Atlas) database. The in-memory dev database cannot be backed up —
it is gone when the process exits.

Recommended approach, in order of preference:

1. **Atlas automated backups.** If your cluster tier supports them, enable
   Cloud Backups in the Atlas console (cluster → Backup) and set a retention
   policy that covers at least a few weeks. Check the Backup tab for your
   tier — free/shared tiers may not include automated backups, in which case
   use option 2.
2. **Scheduled `mongodump`.** From a machine with the MongoDB Database Tools
   installed and network access to the cluster, dump on a schedule (daily is
   a sane floor for a shop) and keep the archives somewhere other than the
   machine that produced them:

   ```bash
   # Example: daily dump at 02:15, one archive per day, kept 30 days.
   # MONGODB_URI comes from the environment / a secrets store — do not
   # hard-code credentials into the crontab.
   15 2 * * *  mongodump --uri "$MONGODB_URI" --gzip \
                 --archive="/backups/pos-$(date +\%F).archive.gz" \
               && find /backups -name 'pos-*.archive.gz' -mtime +30 -delete
   ```

   Encrypt archives at rest and copy them offsite (object storage, another
   machine); a backup on the same disk as the thing it protects is not a
   backup.

**Restore** with `mongorestore` against the target cluster, e.g.:

```bash
mongorestore --uri "$MONGODB_URI" --gzip --archive=/backups/pos-2026-12-04.archive.gz
```

Add `--drop` only when you deliberately want each collection replaced by the
archive's copy — it deletes the current data first. Restore into a scratch
database/cluster first whenever you can, verify the data looks right
(products, orders, staff, stock), and only then point the app at it. Test a
restore before you need one; an untested backup is a hope, not a backup.

## API conventions

- Every JSON resource response is wrapped: `{ products: [...] }`, `{ order: {...} }`.
- Serialised documents expose both `id` (virtual) and `_id`, and omit `__v`.
  See `src/models/plugins/applyIdVirtual.js`.
- Populated references arrive **in place of** the id field, e.g. an order's
  `staffId` is `{ _id, id, name }` when populated. Frontend code should read
  `order.staffId.name`, not `order.staff`.
- Error responses use `{ error: "..." }`. `src/utils/respondWithError.js` maps
  Mongoose `ValidationError`/`CastError` to 400, duplicate keys to 409, and
  oversized bodies to 413.
- Request bodies are limited to 6 MB.
- Only `/api/health` and the auth login/forgot/reset endpoints are public. Everything else needs
  a bearer token, and most routes additionally require a named permission
  from the caller's role (permissions ride in the JWT; see
  `src/constants/permissions.js` for the catalogue).
- List endpoints for products, customers, staff and orders accept
  `?page=&limit=` (page ≥ 1, limit 1–1000, defaults page 1 / limit 100;
  invalid values are a 400) and answer with the usual array key plus
  `pagination: { page, limit, total, pages }`.
- Quantities everywhere (order lines, transfer lines, stock adjustments)
  must be whole units; fractional, negative or zero-where-inappropriate
  quantities are a 400. Numeric strings are coerced.
- Every stock write writes a movement-log entry (`GET /api/products/movements`)
  or does not happen.

## Endpoints

### Health

| Method | Path            | Description |
| ------ | --------------- | ----------- |
| GET    | `/api/health`   | `{ status, timestamp }` |

### Auth — `/api/auth`

| Method | Path  | Auth | Description |
| ------ | ----- | ---- | ----------- |
| POST   | `/login` | public | `{ email, password }` → `{ token, user: { id, email, name, role } }` |
| POST   | `/forgot-password` | public, rate-limited | `{ email }` → always the same generic message (enumeration-safe). Emails a 1-hour single-use reset link via Resend. |
| GET    | `/reset-password/verify?token=` | public, rate-limited | `{ valid }` for the reset page. |
| POST   | `/reset-password` | public, rate-limited | `{ token, password }` (min 6 chars). Token claimed atomically — exactly one concurrent reset can succeed. |
| GET    | `/me`    | bearer | Same `{ id, email, name, role }` shape as login |

### Store — `/api/store` (bearer)

| Method | Path | Description |
| ------ | ---- | ----------- |
| GET    | `/`   | Single store document, auto-created if missing. Any signed-in user. |
| PUT    | `/`   | `settings:manage` only — including POS terminal changes, which live in `settings.paymentMethods.pos.terminals`. Updates `name`, `description`, `logo`, and `settings` (`primaryColor`, `accentColor`, `theme`, `tax`, `discount`, `paymentMethods`). Fields are merged individually. |

### Staff — `/api/staff`

| Method | Path              | Description |
| ------ | ----------------- | ----------- |
| GET    | `/`               | `staff:view` **or** `pos`. Filters: `role`, `status`, `search`, `branchId`, `page`, `limit`. Callers holding only `pos` (the POS attribution picker; cashiers have no `staff:view`) get name/role/`hasPin` with email/phone stripped. |
| POST   | `/`               | `staff:manage`. `name`, `role` required; `email`, `phone`, `password`, `pin`, `status`, `branchId` optional. Password/PIN are bcrypt-hashed. The assigned role's permissions must be a subset of the caller's (role ceiling). |
| POST   | `/verify-pin`     | `pos`. `{ staffId, pin }` → `{ success, staff }` |
| PUT    | `/me/pin`, `/me/password` | Self-service credential changes for any signed-in user. |
| GET    | `/:staffId`       | `staff:view`. Single staff member (password/PIN hashes stripped). |
| PUT    | `/:staffId`       | `staff:manage`. Partial update; send `password`/`pin` to change credentials. Cannot edit a user whose role outranks yours, assign a role above your own permissions, deactivate yourself, or deactivate/demote the last active `roles:manage` holder. |
| DELETE | `/:staffId`       | `staff:manage`. Same ceiling/self/last-admin guards as update. |

### Products & categories — `/api/products`

| Method | Path                     | Description |
| ------ | ------------------------ | ----------- |
| GET    | `/categories`            | `products:view`. Parent-then-children order; each carries `parentId`, `requiresSize`, `sizeProfile`. |
| POST   | `/categories`            | `products:manage`. `name` required; optional `parentId` (top-level category only — two levels max), `requiresSize`, `sizeProfile` (`none` \| `ring` \| `custom`). |
| PUT    | `/categories/:categoryId`| `products:manage`. Allowlisted fields (`name`, `description`, `color`, `parentId`, `requiresSize`, `sizeProfile`), validated. Changing the effective size requirement while products use the category is a 409. |
| DELETE | `/categories/:categoryId`| `products:manage`. 409 while it has subcategories or products. |
| GET    | `/`                      | `products:view`. Filters: `category` (**an id**; a parent includes its subcategories' products), `search`, `isActive`, `branchId` (re-scopes `stock`/`sizeStocks` to that location, `totalStock` stays company-wide), `page`, `limit`. `?withImage=1` ships `imageThumb` only (full `image` kept solely as the legacy no-thumbnail fallback; detail keeps both — see [Product images](#product-images)); `costPrice`/`overheadCost`/`operatingCost` only with `products:cost`. |
| POST   | `/`                      | `products:manage`. `name`, `price` required; opening `stock` is booked into the head office and logged. In a size category, `sizeStocks` (opening HQ quantity per size) is required instead. Setting cost fields needs `products:cost`. |
| GET    | `/export/inventory`      | `stock:manage`. XLSX export for `?branchId=` (or `all`): Product Name \| Product Code \| Size \| Qty, one row per product+size per store. |
| GET    | `/movements`             | `stock:view`. The movement log: every recorded stock change (incl. `size`), newest first; optional `size` filter. |
| GET    | `/:productId`            | `products:view`. Single product incl. `image` + `imageThumb`, `categoryId` populated; optional `branchId` re-scopes stock like the list; cost fields only with `products:cost`. |
| PUT    | `/:productId`            | `products:manage`. Partial update (allowlisted, validated). A `stock` value sets the head-office quantity (unsized) and is movement-logged; for sized products `sizeStocks` sets head-office target quantities per size. |
| DELETE | `/:productId`            | `products:manage`. Hard delete; remaining units are movement-logged per location+size first. |
| GET    | `/:productId/stock`      | `stock:view`. Per-location, per-size stock breakdown. |
| POST   | `/:productId/stock`      | `stock:manage`. `{ adjustment, type: 'set' \| 'adjust', branchId?, size?, reason?, note? }` — `set` treats `adjustment` as the absolute new count, `adjust` adds it (negative to remove). `size` is required (and must be a known size) for sized products, rejected for unsized. Integer quantities only; a named branch must exist. |
| PUT    | `/:productId/stock/:branchId` | `stock:manage`. Set that location's (and size row's, via `size`) minimum/target level. |

`/categories`, `/export/inventory` and `/movements` are registered before
`/:productId` so they are not shadowed by the dynamic route.

**Size-aware stock.** A category with `requiresSize` (inherited by its
subcategories unless they declare their own) makes its products sized:
stock lives in per-branch, per-size rows (`Stock.size`, `''` = unsized),
which are the source of truth — `Product.stock` and the company-wide
`Product.sizeStocks` cache are reconciled from the rows on every write.
`sizeProfile: 'ring'` requires `sex` (`female` sizes 5–10, `male` 7–15,
integers); `'custom'` takes free-form size labels with `sex: ''`.
Order/transfer items and stock adjustments carry `size`; movement-log
entries record it. Conversions are guarded: unsized→sized only when all
units sit unsized at head office and the size split sums to them,
sized→unsized (or removing a size) only at zero sized stock. On boot,
legacy sized products holding an unsized HQ row are migrated to per-size
rows when the quantities match exactly, and logged loudly (untouched)
when they do not.

### Orders — `/api/orders`

| Method | Path                | Description |
| ------ | ------------------- | ----------- |
| GET    | `/`                 | `orders:view`. Filters: `status`, `branchId`, `customerId`, `startDate`, `endDate` (ISO dates), `page`, `limit`. |
| POST   | `/`                 | `pos`. See below. |
| GET    | `/:orderId`         | `orders:view`. Single order with `customerId`, `staffId`, `branchId` populated. |
| POST   | `/:orderId/email-receipt` | `pos`, rate-limited. `{ email? }` — emails the saved receipt via Resend (customer email on file if omitted). Failure never affects the sale. |
| PUT    | `/:orderId/status`  | `orders:manage`. `{ status }` — see the status machine below. |

`POST /api/orders` (Pass A — server-priced):

- The till sends **intent only**: `items[]` of `{ productId, quantity }`
  (positive integer), `payments[]`, `applyDiscount`, `taxEnabled`,
  `idempotencyKey`, plus optional `staffId` (PIN attribution), `customerId`,
  `branchId`, `notes`. Client-sent prices/totals are ignored.
- Every money figure is recomputed server-side in kobo from real product
  prices and store Settings (tax rate / included-in-price, discount rate).
  Unknown or inactive products are rejected. The response order carries the
  server lines/totals/payments, and the receipt shows those.
- Tax (Settings → Tax Settings: rate + "Selling prices include tax",
  `settings.tax.includedInPrice`; new stores default to included, existing
  stores keep their stored value):
  - **Included in price** — the customer pays the selling price; tax is
    never added on top and cannot be waived at the till (`taxEnabled` is
    ignored, POS toggle disabled). The tax portion inside the taxable
    lines, `taxable × rate/(100+rate)` in kobo, is extracted and recorded
    on the order with `taxRate`/`taxIncluded` snapshotted, so receipts show
    the ex-tax subtotal and "Tax (rate% included)" amount and reprints stay
    truthful after Settings change. E.g. ₦107.50 at 7.5% included records
    ₦7.50 tax, ₦100.00 ex-tax, ₦107.50 total.
  - **Not included** — the POS tax toggle starts off, so the default sale
    records/shows ₦0 tax. `taxEnabled: true` adds tax on top of the taxable
    lines at the store rate.
  - The store discount is a percentage of the tax-inclusive gross and does
    not change the recorded tax amount (included: `(subtotal − tax) + tax
    − discount = total`; excluded: `subtotal + tax − discount = total`).
- `payments[]` lines are `{ method: cash|transfer|pos, amount, bankId?,
  terminalId?, reference? }`, validated against the server total: amounts
  > 0, transfer/POS must name a currently-enabled configured bank/terminal
  (names snapshotted from Settings), duplicate lines are summed against
  the shrinking remaining balance, transfer/POS never overpay, only a
  final cash line may overpay (excess recorded as `changeDue`), and the
  lines must cover the total exactly apart from cash change. The stored
  `paymentMethod` label is generated server-side from these lines. Orders
  placed before Pass A have no `payments[]` and keep their old label.
- `applyDiscount: true`, or `taxEnabled: true` when selling prices exclude
  tax and tax would actually be added (deviating from the shop's no-tax
  default), requires the signed-in user to hold `pos:discount` — otherwise
  403 and nothing is written, judged against the server tax amount. PIN
  attribution does not confer this. In included-in-price mode there is no
  tax deviation to gate.
- `idempotencyKey` (one UUID per checkout attempt): a retry with the same
  key + same payload returns the original order (200,
  `idempotentReplay: true`) without moving stock or customer totals again;
  the same key with a different payload is a 409. Unique sparse index,
  same pattern as transfers.
- `staffId` falls back to the authenticated user's id when omitted.
  `customerId`/`branchId` are optional; stock is drawn from `branchId`
  (default head office), subject to the `pos:any-branch` location lock.
- `status` is not accepted on create; it defaults to `completed`.
- Per-location stock is validated **before** anything is written.
  Decrements are conditional atomic updates (no oversell); any failure
  after the first decrement compensates by crediting stock back and
  reversing the customer credit at the server total. (No MongoDB
  transaction: the standalone in-memory dev database has no replica set.)
- On success the customer's `totalSpent` (server total), `visitCount` and
  `lastVisit` are updated, and the sale is written to the movement log. If
  that log write fails after a verified retry, the sale stands and the 201
  response carries a `warnings` array.
- Order numbers are `ORD-YYYYMMDD-XXXXXX`; a duplicate key collision
  retries with a fresh number.

Order status machine (`PUT /:orderId/status`):

- Allowed: `pending → completed`, `pending → cancelled`,
  `completed → refunded`, `completed → cancelled`. `cancelled`/`refunded`
  are terminal, and re-applying the current status is a 409 — a double
  refund/cancel is rejected, never double-restocked. The transition is
  claimed with a conditional atomic update, so of two concurrent calls only
  one wins and restocks.
- Stock is deducted and the customer credited at creation, so `pending`
  already holds the goods off the shelf: cancelling restocks and reverses
  the customer totals, and `pending → refunded` is rejected in favour of
  cancelling. Refund/cancel restock the location each line was drawn from
  and log the return; if any line cannot be restored, the response is a 500
  naming the failed lines for manual reconciliation.

### Branches — `/api/branches`

| Method | Path          | Description |
| ------ | ------------- | ----------- |
| GET    | `/`           | `branches:view`. Head office first; never empty. |
| POST   | `/`           | `branches:manage`. `name` required; `address`, `phone`, `manager`, `status` (`active`/`inactive`) optional. Always creates an ordinary branch. |
| GET    | `/:branchId`  | `branches:view`. |
| PUT    | `/:branchId`  | `branches:manage`. Partial update (allowlisted, validated). A branch's `type` cannot change, and the head office cannot be deactivated. |
| DELETE | `/:branchId`  | `branches:manage`. Refused for the head office, and while the branch still holds stock rows or assigned staff. |

Exactly one branch is the head office (`type: 'head_office'`, provisioned on
boot); new stock is booked into it and moves to branches via transfers.

### Customers — `/api/customers`

| Method | Path            | Description |
| ------ | --------------- | ----------- |
| GET    | `/`             | `customers:view`. Filters: `tier` (`bronze`/`silver`/`gold`/`platinum`), `search`, `page`, `limit`. |
| POST   | `/`             | `customers:manage`. `name` and `email` required. `tier` is server-assigned (`bronze`) — it cannot be set on create. |
| GET    | `/:customerId`  | `customers:view`. |
| PUT    | `/:customerId`  | `customers:manage`. Partial update, allowlisted and validated: `tier`, `totalSpent`, `visitCount` and `lastVisit` are earned through orders and cannot be set here. |
| DELETE | `/:customerId`  | `customers:manage`. |

### Transfers — `/api/transfers`

| Method | Path | Description |
| ------ | ---- | ----------- |
| GET    | `/`  | `stock:view`. Filters: `branchId`, `startDate`, `endDate`, `limit`. |
| POST   | `/`  | `stock:transfer`. `{ fromBranchId, toBranchId, items[] }` with positive-integer quantities (numeric strings coerced before duplicate lines are summed). Moves immediately, all-or-nothing with compensating reversal on failure, and writes both movement-log rows. |
| GET    | `/:transferId` | `stock:view`. |

### Roles — `/api/roles`

| Method | Path | Description |
| ------ | ---- | ----------- |
| GET    | `/`, `/:roleId` | `staff:view`. Role list/detail with member counts. |
| POST   | `/`  | `roles:manage`. The new role's permissions must be a subset of the caller's. |
| PUT    | `/:roleId` | `roles:manage`. System roles' identity/permissions/location binding are locked. Granting permissions above your own, or stripping `roles:manage` from the last holders, is refused. |
| DELETE | `/:roleId` | `roles:manage`. System roles and roles still assigned to staff cannot be deleted. |

Seeded roles: Super Admin and System Admin (system roles, every permission),
Admin (everything except `roles:manage`), Mid Admin, Manager (including
`pos:discount`), and Cashier (`pos` without `pos:discount` or `staff:view`).
On boot, an editable default role still holding its exact old default
permission set is brought up to the current defaults; a customised role is
left alone.

## Not implemented

Do not expect these to work; they have no route, controller or model behind
them, or are deliberately out of scope for a single shop:

- Multi-tenancy / SaaS billing (one shop, multiple branches, per deployment)
- Object-storage image backend (Cloudinary/R2 upload not wired — needs the
  owner's storage account; images are resized in the browser and stored
  inline meanwhile, thumbnails in list payloads. See
  [Product images](#product-images))
- Multi-photo product gallery (deferred until object storage; one photo
  per product today)
- Server-side sales reports (the Reports screen is computed client-side from
  the orders list — page through it with `?page=&limit=`)
- Offline mode
