import app from './app.js';
import { pool } from './config/db.js';
import { stopHitAccumulatorFlushSchedule } from './cache/cacheIndex.js';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { kmcProjects } from './services/kmcProjects.js';
// import chainageRoutes from "./routes/chainage.js";//chainage

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({
  path: path.resolve(__dirname, '../.env'),
});

const PORT = Number(process.env.PORT) || 8060;
const HOST = process.env.HOST || '0.0.0.0';

const server = app.listen(PORT, HOST, () => {
  console.log(`✅ Server running on ${HOST}:${PORT}`);
  // KMC's project list takes about 30 s to download: load it now and keep it fresh in the
  // background so an officer opening Project Info never waits for it.
  kmcProjects.warm();
  setInterval(() => kmcProjects.warm(), 5 * 60 * 1000).unref();
});

// Graceful shutdown (PM2 sends SIGINT on restart/reload): stop taking connections, let running requests
// finish, flush the cache-hit counters, close the database pool. A forced exit follows after 8 s;
// PM2's kill_timeout (deploy/ecosystem.config.js) must stay above that.
let shuttingDown = false;
const shutdown = (signal) => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[shutdown] ${signal}: closing the server`);
  const force = setTimeout(() => {
    console.error('[shutdown] forced exit after 8 s');
    process.exit(1);
  }, 8000);
  force.unref();
  server.close(async () => {
    try { stopHitAccumulatorFlushSchedule(); } catch (err) { console.error('[shutdown] hit flush failed:', err.message); }
    try { await pool.end(); } catch (err) { console.error('[shutdown] pool.end failed:', err.message); }
    process.exit(0);
  });
  server.closeIdleConnections?.();
};
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
