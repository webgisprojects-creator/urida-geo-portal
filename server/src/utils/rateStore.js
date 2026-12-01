// Attempt counts live in the database, not in process memory: the app runs as
// several processes, and a limit counted in each would be that many times higher.
import { pool } from '../config/db.js';

let tableReady = null;

const createTable = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.rate_limits (
      key text PRIMARY KEY,
      hits int NOT NULL,
      resets_at timestamptz NOT NULL
    )
  `);
  // Only the application needs this table.
  await pool.query('REVOKE ALL ON public.rate_limits FROM PUBLIC');
};

const ensureTable = () => {
  if (!tableReady) {
    tableReady = createTable()
      // Two processes starting together can both try to create it.
      .catch(createTable)
      .catch((err) => {
        tableReady = null;
        throw err;
      });
  }
  return tableReady;
};

// A store for express-rate-limit.
export class DatabaseRateStore {
  localKeys = false;

  constructor(prefix) {
    this.prefix = `${prefix}:`;
  }

  init({ windowMs }) {
    this.windowMs = windowMs;
  }

  async increment(key) {
    await ensureTable();
    await pool.query('DELETE FROM public.rate_limits WHERE resets_at < now()');
    const { rows } = await pool.query(
      `INSERT INTO public.rate_limits AS r (key, hits, resets_at)
       VALUES ($1, 1, now() + $2 * interval '1 millisecond')
       ON CONFLICT (key) DO UPDATE SET
         hits = CASE WHEN r.resets_at <= now() THEN 1 ELSE r.hits + 1 END,
         resets_at = CASE WHEN r.resets_at <= now() THEN excluded.resets_at ELSE r.resets_at END
       RETURNING hits, resets_at`,
      [this.prefix + key, this.windowMs]
    );
    return { totalHits: rows[0].hits, resetTime: rows[0].resets_at };
  }

  async decrement(key) {
    await ensureTable();
    await pool.query('UPDATE public.rate_limits SET hits = greatest(hits - 1, 0) WHERE key = $1', [this.prefix + key]);
  }

  async resetKey(key) {
    await ensureTable();
    await pool.query('DELETE FROM public.rate_limits WHERE key = $1', [this.prefix + key]);
  }
}
