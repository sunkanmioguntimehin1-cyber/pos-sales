# POS Sales

A point-of-sale application for **one shop with multiple branches** — a head
office plus branch locations, each holding its own stock. It is not a
multi-tenant SaaS: one deployment serves one business, with staff roles and
permissions controlling who can do what inside it.

Highlights:

- POS terminal with cash / transfer / POS-terminal / split payments, staff
  PIN attribution, tax (8.25% fallback rate) and a store-wide discount.
  Applying a discount or waiving tax requires the manager-level
  `pos:discount` permission, enforced by the backend.
- Per-branch stock with transfers between locations and a movement log that
  records every stock change (sales, receives, adjustments, transfers,
  refunds/cancellations restocking the shelf they came from).
- Products, categories, customers, branches, staff and editable roles with
  a permission catalogue. Nobody can assign a role more powerful than their
  own, and the last user who can manage roles cannot be removed.
- Currency is ₦.

## Structure

```
├── frontend/           # Next.js frontend (React)
│   └── src/
│       ├── app/        # Pages
│       ├── components/ # React components
│       ├── lib/api/    # API client
│       └── store/      # Zustand stores
│
└── backend/            # Express.js backend (API)
    └── src/
        ├── models/     # MongoDB schemas
        ├── routes/     # API endpoints
        ├── controllers/ # Business logic
        ├── services/   # Stock, movement log, roles
        └── middleware/ # Auth & permission checks
```

## Quick Start

### 1. Set up MongoDB Atlas

1. Create account at [cloud.mongodb.com](https://cloud.mongodb.com)
2. Create a cluster (free tier available)
3. Get connection string

### 2. Configure Backend

```bash
cd backend
cp .env.example .env
```

Set at least these in `.env`:

| Variable         | Purpose                                                        |
| ---------------- | -------------------------------------------------------------- |
| `MONGODB_URI`    | Your Atlas connection string.                                    |
| `ADMIN_EMAIL`    | Login for the admin account seeded on first start.              |
| `ADMIN_PASSWORD` | Password for that account — set a real one, not the default.    |
| `JWT_SECRET`     | Token signing key. `openssl rand -hex 32`                        |

The backend **will not start** without a database: if `MONGODB_URI` is
missing (and `USE_MEMORY_DB` is not `true`), or Atlas is unreachable, it
exits with an error instead of falling back to a throwaway database. The
ephemeral in-memory database is available only when explicitly requested
with `USE_MEMORY_DB=true` (`npm run dev:memory`) for local development, and
its data is wiped when the process exits.

### 3. Start Backend

```bash
cd backend
npm install
npm run dev          # against MONGODB_URI
# or: npm run dev:memory   # throwaway in-memory database, local dev only
```

You should see `✅ Connected to MongoDB` in the logs.

### 4. Start Frontend

```bash
cd frontend
npm install
npm run dev
```

## Frontend

- **Port**: `http://localhost:3000`
- **Stack**: Next.js 16, React 19, Zustand, Tailwind

## Backend

- **Port**: `http://localhost:5001` (`5000` is held by macOS AirPlay Receiver)
- **Stack**: Express.js (ESM), MongoDB/Mongoose, JWT

## API Docs

See `backend/README.md` for full API documentation, including the backup
approach.

## Tech Stack

| Layer | Technology |
|-------|------------|
| Frontend | Next.js, React, Zustand |
| Backend | Express.js (JavaScript, ESM) |
| Database | MongoDB Atlas (explicit opt-in in-memory DB for local dev only) |
| Auth | JWT with per-role permissions |
