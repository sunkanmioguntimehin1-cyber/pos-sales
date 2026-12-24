import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import { connectDB, disconnectDB } from './config/db.js';
import authRoutes from './routes/auth.routes.js';
import { seedAdmin, seedStore } from './seed.js';
import { ensureRoles } from './services/role.service.js';
import { ensureHeadOffice, backfillHeadOfficeStock, backfillStaffBranch, backfillBranchTargets } from './services/stock.service.js';
import { backfillTransferLogs } from './services/stockLog.service.js';
import storeRoutes from './routes/store.routes.js';
import staffRoutes from './routes/staff.routes.js';
import rolesRoutes from './routes/roles.routes.js';
import productsRoutes from './routes/products.routes.js';
import ordersRoutes from './routes/orders.routes.js';
import branchesRoutes from './routes/branches.routes.js';
import customersRoutes from './routes/customers.routes.js';
import transfersRoutes from './routes/transfers.routes.js';
import supportRoutes from './routes/support.routes.js';
import attendanceRoutes from './routes/attendance.routes.js';
import activityRoutes from './routes/activity.routes.js';
import leaveRoutes from './routes/leave.routes.js';
import notificationsRoutes from './routes/notifications.routes.js';
import accountingRoutes from './routes/accounting.routes.js';
import discountRequestsRoutes from './routes/discountRequests.routes.js';
import requestsRoutes from './routes/requests.routes.js';
import { runSalesDigest } from './services/salesDigest.service.js';

dotenv.config();

const app = express();
const PORT = process.env.PORT || 5000;

// FRONTEND_URL is a comma-separated list of allowed origins. The cors package
// accepts an array and reflects whichever entry matches the request's Origin
// header, which is what lets credentials: true stay safe (never '*').
const allowedOrigins = (process.env.FRONTEND_URL || 'http://localhost:3000')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

app.use(cors({
  origin: allowedOrigins,
  credentials: true,
}));
// Product images are uploaded inline as base64 data URLs, so the default 100kb
// limit rejects them. Keep headroom above the 5MB the UI advertises.
app.use(express.json({ limit: '6mb' }));
app.use(express.urlencoded({ extended: true, limit: '6mb' }));

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

app.use('/api/auth', authRoutes);
app.use('/api/store', storeRoutes);
app.use('/api/staff', staffRoutes);
app.use('/api/roles', rolesRoutes);
app.use('/api/products', productsRoutes);
app.use('/api/orders', ordersRoutes);
app.use('/api/branches', branchesRoutes);
app.use('/api/customers', customersRoutes);
app.use('/api/transfers', transfersRoutes);
app.use('/api/support', supportRoutes);
app.use('/api/attendance', attendanceRoutes);
app.use('/api/activity', activityRoutes);
app.use('/api/leave', leaveRoutes);
app.use('/api/notifications', notificationsRoutes);
app.use('/api/accounting', accountingRoutes);
app.use('/api/discount-requests', discountRequestsRoutes);
app.use('/api/requests', requestsRoutes);

app.use((_req, res) => {
  res.status(404).json({ error: 'Route not found' });
});

app.use((err, _req, res, _next) => {
  if (err?.type === 'entity.too.large') {
    res.status(413).json({ error: 'Payload too large' });
    return;
  }

  if (err?.name === 'ValidationError') {
    res.status(400).json({ error: err.message });
    return;
  }

  if (err?.name === 'CastError') {
    res.status(400).json({ error: `Invalid ${err.path}: ${err.value}` });
    return;
  }

  console.error('Error:', err);
  res.status(500).json({
    error: 'Internal server error',
    message: process.env.NODE_ENV === 'development' ? err.message : undefined,
  });
});

async function startServer() {
  await connectDB();

  // Roles must exist before the seed admin (which names one) and before any
  // login or staff read (which attaches role details). Idempotent: seeding an
  // existing install leaves the admin's customisations alone.
  const rolesSeeded = await ensureRoles();
  if (rolesSeeded > 0) {
    console.log(`Seeded ${rolesSeeded} role(s)`);
  }

  await seedAdmin();

  // Fresh database: create the Store with its schema defaults (tax
  // 8.25%, prices include tax) so the first sale is taxed correctly and
  // Settings shows the seeded values instead of empty fields. Existing
  // stores are untouched — see seedStore.
  await seedStore();

  // Before serving any request: the head office is the location new stock is
  // booked into, so nothing that writes a product can run without it. The
  // backfill is idempotent and only seeds rows that are genuinely missing.
  const headOffice = await ensureHeadOffice();
  const seeded = await backfillHeadOfficeStock();
  console.log(`Head office: ${headOffice.name} (${headOffice._id})`);
  if (seeded > 0) {
    console.log(`Seeded head office stock for ${seeded} product(s)`);
  }

  // Staff predating branch assignment have no location, and the POS only lists
  // staff who work at the selected location — so they must be filed at the
  // head office or they would never appear on any till.
  const staffFiled = await backfillStaffBranch();
  if (staffFiled > 0) {
    console.log(`Assigned ${staffFiled} staff member(s) to the head office`);
  }

  // Give every location stock row a minimum target if it has none. The product
  // threshold is the default, so a branch is treated as "restock at 10" until
  // someone sets a target for that specific shelf.
  const targetsSet = await backfillBranchTargets();
  if (targetsSet > 0) {
    console.log(`Set default stock targets for ${targetsSet} location row(s)`);
  }

  // Replay transfers recorded before the Movement Log existed so that history
  // is complete from day one of the feature. Idempotent: transfers already
  // logged are skipped, so this is a no-op on every later boot.
  const movementsBackfilled = await backfillTransferLogs();
  if (movementsBackfilled > 0) {
    console.log(`Backfilled ${movementsBackfilled} transfer movement(s) into the log`);
  }

  const server = app.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });

  // Hourly sales digest (see salesDigest.service.js): every 5 minutes,
  // send the summary for any Lagos clock hour that has finished since
  // the last run. The digest is idempotent — a sent branch-hour is
  // never sent twice — so overlapping runs and restarts are safe.
  // This assumes exactly one backend instance (see the deployment
  // notes); with two instances the unique index still prevents a
  // double-send, but both would try. The timer is unref'd so it never
  // holds the process open on shutdown.
  const digestTimer = setInterval(() => {
    runSalesDigest().catch((error) =>
      console.error('Sales digest scheduler failed:', error.message)
    );
  }, 5 * 60 * 1000);
  digestTimer.unref();
  // One run shortly after boot, so a pilot hour does not wait 5 minutes
  // for its first summary.
  setTimeout(() => {
    runSalesDigest().catch((error) =>
      console.error('Sales digest scheduler failed:', error.message)
    );
  }, 60 * 1000).unref();

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`❌ Port ${PORT} is already in use.`);
      console.error(`   Something else is listening there — check with: lsof -nP -iTCP:${PORT} -sTCP:LISTEN`);
      if (PORT === 5000) {
        console.error(`   On macOS, port 5000 is usually AirPlay Receiver (System Settings > General > AirDrop & Handoff).`);
      }
      console.error(`   Set a different PORT in backend/.env (and match NEXT_PUBLIC_API_URL in frontend/.env.local).`);
    } else {
      console.error('❌ Server error:', err.message);
    }
    process.exit(1);
  });
}

startServer();

async function shutdown(signal) {
  console.log(`\n${signal} received — shutting down`);
  await disconnectDB();
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

export default app;
