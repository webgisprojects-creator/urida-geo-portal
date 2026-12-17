/* How long a sign-in lasts.
   A session lives as long as its user is active. Only inactivity ends it (the
   idle timeout). While in use, its token is replaced every ROTATE_AFTER_MS, so
   a copied token stops working soon.

   SESSION_MAX_LIFETIME_MS can add a firm limit counted from sign-in. It is off
   (0) unless set. */
import dotenv from 'dotenv';
dotenv.config();

const number = (value, fallback) => {
  const parsed = Number(value ?? fallback);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
};

export const IDLE_MS = number(process.env.SESSION_IDLE_TIMEOUT_MS, 15 * 60 * 1000);
// The shared field-task sign-in is used on phones in the field: it is made once per
// phone and kept. Its token is never replaced (a reply lost on a poor network would
// otherwise end the sign-in), so the token itself lasts for the whole period.
export const FIELD_TASK_IDLE_MS = number(process.env.FIELD_TASK_SESSION_IDLE_TIMEOUT_MS, 14 * 24 * 60 * 60 * 1000);
export const FIELD_TASK_TTL_MS = number(process.env.FIELD_TASK_SESSION_MAX_LIFETIME_MS, 30 * 24 * 60 * 60 * 1000);
export const ROTATE_AFTER_MS = number(process.env.SESSION_ROTATE_AFTER_MS, 15 * 60 * 1000);
export const MAX_LIFETIME_MS = number(process.env.SESSION_MAX_LIFETIME_MS, 0);
// A replaced token still works this long: for requests already on their way,
// and for a browser whose reply with the new token was lost on a poor network.
export const ROTATION_OVERLAP_MS = 10 * 60 * 1000;
// Long enough that an active user's token is always replaced before it expires.
export const TOKEN_TTL_MS = ROTATE_AFTER_MS + Math.max(IDLE_MS, 30 * 60 * 1000) + 5 * 60 * 1000;

export const isPastMaxLifetime = (issuedAt, now = Date.now(), max = MAX_LIFETIME_MS) =>
  max > 0 && now - new Date(issuedAt).getTime() > max;

// Lifetime of a token created now for a session that began at issuedAt.
export const tokenLifetimeMs = (issuedAt, now = Date.now(), max = MAX_LIFETIME_MS, ttl = TOKEN_TTL_MS) => {
  if (!max) return ttl;
  const remaining = new Date(issuedAt).getTime() + max - now;
  return Math.max(1000, Math.min(ttl, remaining));
};
