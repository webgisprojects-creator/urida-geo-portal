import jwt from 'jsonwebtoken';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { pool } from '../config/db.js';
import { blacklistToken, storeActiveToken, clearActiveTokensForUser, getSessionIssuedAt, openSession, endSession, rotateSession, ensureActiveTokensTable, parseCookies, getClientIp } from '../middleware/authMiddleware.js';
import { saveCaptcha, takeCaptcha, readCaptchaAnswer } from '../utils/captchaStore.js';
import { renderCaptchaPng, CAPTCHA_CHARS } from '../utils/captchaImage.js';
import { buildCaptchaWav } from '../utils/captchaAudio.js';
import { tokenLifetimeMs, FIELD_TASK_IDLE_MS, FIELD_TASK_TTL_MS, MAX_LIFETIME_MS } from '../utils/sessionLimits.js';
import { logThrottled } from '../utils/logThrottled.js';

// One account, up to this many devices logged in at once (e.g. phone +
// browser) — logging in on one more evicts only the single oldest
// session, not every other session.
const MAX_SESSIONS_PER_USER = Number(process.env.MAX_SESSIONS_PER_USER || 2);
dotenv.config();

const cookieName = process.env.AUTH_COOKIE_NAME || 'auth_token';
const captchaCookieName = process.env.CAPTCHA_COOKIE_NAME || 'auth_captcha';
const lockoutWindowMs = 15 * 60 * 1000;
const captchaTtlMs = Number(process.env.CAPTCHA_TTL_MS || 5 * 60 * 1000);

// Shared accounts used only by KMC/iGile field-task redirects (multiple
// field staff sign in as the same account, identified afterward by the
// redirect URL's own user_id/title — see Header.jsx's profile dropdown).
// These must never be usable as an ordinary direct login: they're not tied
// to one person, so letting anyone log in with them from the plain login
// form would defeat the whole point of routing field work through KMC's
// own redirect links. Not a hard security boundary against a determined
// attacker forging a redirect string — there's no signed token from KMC to
// verify against — but it does stop the casual/accidental case of someone
// finding the shared credentials and using them outside that flow.
const FIELD_TASK_ONLY_USERNAMES = new Set(
  String(process.env.FIELD_TASK_ONLY_USERNAMES || 'chainage')
    .split(',')
    .map((u) => u.trim().toLowerCase())
    .filter(Boolean)
);

const isFieldTaskRedirectContext = (redirect) => {
  if (typeof redirect !== 'string' || !redirect) return false;
  return redirect.startsWith('/chainage') || /(?:^|[?&])mode=CHAINAGE(?:&|$)/i.test(redirect);
};

const usersTableCache = {
  schema: null,
  table: null,
  columns: null,
};

const quoteIdentifier = (value) => `"${String(value).replace(/"/g, '""')}"`;

const buildCookieOptions = (req, maxAge) => {
  const host = String(req.hostname || req.headers.host || '').toLowerCase();
  const isLocalhost = host.includes('localhost') || host.startsWith('127.0.0.1');
  const isSecureCookie =
    !isLocalhost &&
    (req.secure ||
      String(process.env.COOKIE_SECURE || '').toLowerCase() === 'true' ||
      process.env.NODE_ENV === 'production');
  return {
    httpOnly: true,
    secure: isSecureCookie,
    // 'lax' (not 'strict') so the session cookie is still attached on a
    // top-level GET navigation from an external origin (e.g. the KMC field
    // app opening a fresh /chainage?... deep link) — 'strict' silently
    // withheld an already-valid cookie on that navigation, bouncing a
    // logged-in user back to the login page. Still blocked on cross-site
    // POST/fetch, so CSRF protection is unchanged.
    sameSite: 'lax',
    maxAge,
    path: '/',
  };
};

const sanitizeCaptchaInput = (value) =>
  String(value || '')
    .trim()
    .replace(/[^A-Za-z0-9]/g, '');

const hashCaptchaValue = (value) =>
  crypto.createHash('sha256').update(sanitizeCaptchaInput(value)).digest('hex');

const generateCaptchaText = (length = 5) => {
  // The answer is case-sensitive, so lowercase letters that differ from their
  // capital only in size (c, k, p, s, u, v, w, x, z) are left out, as are i, l, o.
  return Array.from({ length }, () => CAPTCHA_CHARS[crypto.randomInt(CAPTCHA_CHARS.length)]).join('');
};

const consumeCaptcha = async (req, res, captchaValue) => {
  const normalized = sanitizeCaptchaInput(captchaValue);
  if (!normalized) {
    return { ok: false, status: 400, message: 'CAPTCHA is required.' };
  }
  const cookies = parseCookies(req.headers.cookie);
  const captchaId = cookies[captchaCookieName];
  if (!captchaId) {
    return { ok: false, status: 400, message: 'CAPTCHA is required.' };
  }
  const entry = await takeCaptcha(captchaId);
  const cookieOptions = buildCookieOptions(req, captchaTtlMs);
  res.clearCookie(captchaCookieName, cookieOptions);
  if (!entry) {
    return { ok: false, status: 400, message: 'CAPTCHA expired. Please try again.' };
  }
  if (entry.expired) {
    return { ok: false, status: 400, message: 'CAPTCHA expired. Please try again.' };
  }
  if (entry.answerHash !== hashCaptchaValue(normalized)) {
    return { ok: false, status: 400, message: 'Invalid CAPTCHA.' };
  }
  return { ok: true };
};

const resolveColumn = (columnMap, candidates) => {
  for (const candidate of candidates) {
    const match = columnMap.get(candidate.toLowerCase());
    if (match) return match;
  }
  return null;
};

const loadUsersTableInfo = async () => {
  if (usersTableCache.schema && usersTableCache.table && usersTableCache.columns) {
    return usersTableCache;
  }
  const { rows: tableRows } = await pool.query(
    `SELECT table_schema, table_name
     FROM information_schema.tables
     WHERE table_name = 'users' AND table_type = 'BASE TABLE'
     ORDER BY (table_schema = 'public') DESC, table_schema
     LIMIT 1`
  );
  const target = tableRows[0];
  const findBestUserTable = async () => {
    const { rows } = await pool.query(
      `SELECT table_schema, table_name, column_name
       FROM information_schema.columns
       WHERE table_schema NOT IN ('pg_catalog', 'information_schema')`
    );
    const tableMap = new Map();
    rows.forEach((row) => {
      const key = `${row.table_schema}.${row.table_name}`;
      if (!tableMap.has(key)) {
        tableMap.set(key, {
          schema: row.table_schema,
          table: row.table_name,
          columns: new Map(),
        });
      }
      tableMap.get(key).columns.set(row.column_name.toLowerCase(), row.column_name);
    });
    let best = null;
    let bestScore = -1;
    for (const entry of tableMap.values()) {
      const map = entry.columns;
      const usernameCol = resolveColumn(map, ['username', 'user_name', 'login', 'email']);
      const passwordCol = resolveColumn(map, ['password_hash', 'password', 'pass_hash', 'passwd', 'pwd']);
      if (!usernameCol || !passwordCol) continue;
      const roleCol = resolveColumn(map, ['role', 'user_role', 'userrole', 'user_type', 'usertype']);
      const cityCol = resolveColumn(map, ['city', 'city_name', 'city_code', 'citycode', 'ulb', 'ulb_code']);
      const score = 2 + 2 + (roleCol ? 1 : 0) + (cityCol ? 1 : 0);
      if (score > bestScore) {
        bestScore = score;
        best = { ...entry, usernameCol, passwordCol, roleCol, cityCol };
      }
    }
    return best;
  };
  const resolveTarget = async () => {
    if (target) {
      return { schema: target.table_schema, table: target.table_name };
    }
    return null;
  };
  const selectedTarget = await resolveTarget();
  let map;
  let usernameCol;
  let passwordCol;
  let roleCol;
  let cityCol;
  let idCol;
  let failedAttemptsCol;
  let lockUntilCol;
  let mustChangePasswordCol;
  let passwordChangedAtCol;
  let isActiveCol;
  let deletedAtCol;
  if (selectedTarget) {
    const { rows: colRows } = await pool.query(
      `SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2`,
      [selectedTarget.schema, selectedTarget.table]
    );
    map = new Map(colRows.map((r) => [r.column_name.toLowerCase(), r.column_name]));
    usernameCol = resolveColumn(map, ['username', 'user_name', 'login', 'email']);
    passwordCol = resolveColumn(map, ['password_hash', 'password', 'pass_hash', 'passwd', 'pwd']);
    roleCol = resolveColumn(map, ['role', 'user_role', 'userrole', 'user_type', 'usertype']);
    cityCol = resolveColumn(map, ['city', 'city_name', 'city_code', 'citycode', 'ulb', 'ulb_code']);
    idCol = resolveColumn(map, ['user_id', 'id']);
    failedAttemptsCol = resolveColumn(map, ['failed_attempts', 'failed_attempt', 'login_attempts']);
    lockUntilCol = resolveColumn(map, ['lock_until', 'locked_until']);
    mustChangePasswordCol = resolveColumn(map, ['must_change_password']);
    passwordChangedAtCol = resolveColumn(map, ['password_changed_at']);
    isActiveCol = resolveColumn(map, ['is_active']);
    deletedAtCol = resolveColumn(map, ['deleted_at']);
  } else {
    const best = await findBestUserTable();
    if (!best) {
      throw new Error('users table not found');
    }
    map = best.columns;
    usernameCol = best.usernameCol;
    passwordCol = best.passwordCol;
    roleCol = best.roleCol;
    cityCol = best.cityCol;
    idCol = resolveColumn(map, ['user_id', 'id']);
    failedAttemptsCol = resolveColumn(map, ['failed_attempts', 'failed_attempt', 'login_attempts']);
    lockUntilCol = resolveColumn(map, ['lock_until', 'locked_until']);
    mustChangePasswordCol = resolveColumn(map, ['must_change_password']);
    passwordChangedAtCol = resolveColumn(map, ['password_changed_at']);
    isActiveCol = resolveColumn(map, ['is_active']);
    deletedAtCol = resolveColumn(map, ['deleted_at']);
    usersTableCache.schema = best.schema;
    usersTableCache.table = best.table;
  }
  if (!usernameCol || !passwordCol) {
    const missing = [];
    if (!usernameCol) missing.push('username');
    if (!passwordCol) missing.push('password');
    throw new Error(`users table missing required columns: ${missing.join(', ')}`);
  }
  if (!usersTableCache.schema || !usersTableCache.table) {
    usersTableCache.schema = selectedTarget.schema;
    usersTableCache.table = selectedTarget.table;
  }
  usersTableCache.columns = {
    idCol,
    usernameCol,
    passwordCol,
    roleCol,
    cityCol,
    failedAttemptsCol,
    lockUntilCol,
    mustChangePasswordCol,
    passwordChangedAtCol,
    isActiveCol,
    deletedAtCol,
  };
  return usersTableCache;
};

const ADMIN_ROLES = new Set(['admin', 'superadmin']);
const isAdminRole = (role) => ADMIN_ROLES.has(String(role || '').toLowerCase());

// Same policy adminRoutes.js's validatePassword() uses for admin-initiated
// resets — kept in sync manually rather than shared, since these are two
// separate route modules with no existing shared validators module.
const isPasswordPolicyValid = (value) => String(value || '').length >= 6;

const logEvent = (type, username, extra = {}) => {
  try {
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      type,
      username,
      ...extra,
    }) + '\n';
    const logFile = path.join(process.cwd(), 'server', 'logs', 'audit.log');
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    fs.appendFileSync(logFile, line);
  } catch (err) {
    logThrottled(`audit log write failed: ${err.message}`);
  }
};

// Used by the server tests, which run in the same process. No route calls this.
export const peekCaptchaForTest = (captchaId) => readCaptchaAnswer(captchaId);

// Spoken form of the CAPTCHA the caller's cookie points to.
export const getCaptchaAudio = async (req, res) => {
  try {
    const answer = await readCaptchaAnswer(parseCookies(req.headers.cookie)[captchaCookieName]);
    if (!answer) return res.status(404).json({ success: false, message: 'CAPTCHA expired. Please try again.' });
    res.set('Cache-Control', 'no-store');
    return res.type('audio/wav').send(buildCaptchaWav(answer));
  } catch (err) {
    console.error('Could not build CAPTCHA audio:', err.message);
    return res.status(500).json({ success: false, message: 'CAPTCHA audio unavailable. Please try again.' });
  }
};

export const getCaptcha = async (req, res) => {
  const captchaValue = generateCaptchaText();
  const captchaId = crypto.randomUUID();
  try {
    await saveCaptcha(captchaId, hashCaptchaValue(captchaValue), captchaValue, captchaTtlMs);
  } catch (err) {
    console.error('Could not save CAPTCHA:', err.message);
    return res.status(500).json({ success: false, message: 'CAPTCHA unavailable. Please try again.' });
  }
  res.cookie(captchaCookieName, captchaId, buildCookieOptions(req, captchaTtlMs));
  return res.json({
    success: true,
    captcha: {
      image: `data:image/png;base64,${renderCaptchaPng(captchaValue).toString('base64')}`,
      expiresInSeconds: Math.floor(captchaTtlMs / 1000),
    },
  });
};

// is_active left empty counts as active.
const isDisabledUser = (user) => user.is_active === false || Boolean(user.deleted_at);

export const login = async (req, res) => {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    return res.status(500).json({ success: false, message: 'Something went wrong. Please contact administrator.' });
  }
  const { username, password, captcha, redirect } = req.body || {};
  if (!username || !password) {
    return res.status(400).json({ success: false, message: 'Invalid login credentials.' });
  }
  if (FIELD_TASK_ONLY_USERNAMES.has(String(username).toLowerCase()) && !isFieldTaskRedirectContext(redirect)) {
    logEvent('login_failed', username, { ip: getClientIp(req), reason: 'field_task_account_direct_login_blocked' });
    return res.status(403).json({
      success: false,
      message: 'This account is only available through an authorized field-task link.',
    });
  }
  let captchaResult;
  try {
    captchaResult = await consumeCaptcha(req, res, captcha);
  } catch (err) {
    console.error('Could not check CAPTCHA:', err.message);
    return res.status(500).json({ success: false, message: 'Something went wrong. Please try again.' });
  }
  if (!captchaResult.ok) {
    logEvent('login_captcha_failed', username, { ip: getClientIp(req) });
    // Unified user-facing wording regardless of the specific reason
    // (missing/expired/mismatched) — consumeCaptcha's own messages are
    // accurate but more detail than a login form should surface, and none
    // of them ever include the correct captcha value itself.
    return res.status(captchaResult.status).json({
      success: false,
      message: 'Incorrect captcha. Please enter the characters shown.',
    });
  }
  try {
    await ensureActiveTokensTable();
    const info = await loadUsersTableInfo();
    const { schema, table, columns } = info;
    const tableRef = `${quoteIdentifier(schema)}.${quoteIdentifier(table)}`;
    const userIdExpr = columns.idCol
      ? `${quoteIdentifier(columns.idCol)} AS user_id`
      : `${quoteIdentifier(columns.usernameCol)} AS user_id`;
    const roleExpr = columns.roleCol
      ? `${quoteIdentifier(columns.roleCol)} AS role`
      : `NULL AS role`;
    const cityExpr = columns.cityCol
      ? `${quoteIdentifier(columns.cityCol)} AS city`
      : `NULL AS city`;
    const failedAttemptsExpr = columns.failedAttemptsCol
      ? `${quoteIdentifier(columns.failedAttemptsCol)} AS failed_attempts`
      : `NULL AS failed_attempts`;
    const lockUntilExpr = columns.lockUntilCol
      ? `${quoteIdentifier(columns.lockUntilCol)} AS lock_until`
      : `NULL AS lock_until`;
    const mustChangePasswordExpr = columns.mustChangePasswordCol
      ? `${quoteIdentifier(columns.mustChangePasswordCol)} AS must_change_password`
      : `NULL AS must_change_password`;
    const isActiveExpr = columns.isActiveCol
      ? `${quoteIdentifier(columns.isActiveCol)} AS is_active`
      : `NULL AS is_active`;
    const deletedAtExpr = columns.deletedAtCol
      ? `${quoteIdentifier(columns.deletedAtCol)} AS deleted_at`
      : `NULL AS deleted_at`;
    const sql = `
      SELECT
        ${userIdExpr},
        ${quoteIdentifier(columns.usernameCol)} AS username,
        ${quoteIdentifier(columns.passwordCol)} AS password_hash,
        ${roleExpr},
        ${cityExpr},
        ${failedAttemptsExpr},
        ${lockUntilExpr},
        ${mustChangePasswordExpr},
        ${isActiveExpr},
        ${deletedAtExpr}
      FROM ${tableRef}
      WHERE ${quoteIdentifier(columns.usernameCol)} = $1
      LIMIT 1
    `;
    const { rows } = await pool.query(sql, [username]);
    const user = rows[0];
    if (!user || !user.password_hash) {
      logEvent('login_failed', username, { ip: req.ip });
      return res.status(401).json({ success: false, message: 'Invalid login credentials.' });
    }
    // Admin/superadmin accounts are exempt from lockout entirely — never
    // locked, never counted toward it — per the requirement that an admin
    // must always be able to get back in. Failed attempts are still logged
    // below (logEvent runs unconditionally) for audit/debugging.
    const isAdmin = isAdminRole(user.role);
    // The shared field-task account is not locked either: one officer's typing mistakes
    // would lock out all of them. The CAPTCHA and the per-address limit still apply.
    const isFieldTaskAccount = FIELD_TASK_ONLY_USERNAMES.has(String(user.username).toLowerCase());
    const supportsLockout = Boolean(columns.failedAttemptsCol && columns.lockUntilCol) && !isAdmin && !isFieldTaskAccount;
    const lockUntil = user.lock_until ? new Date(user.lock_until) : null;
    if (supportsLockout && lockUntil && lockUntil.getTime() > Date.now()) {
      logEvent('login_failed', username, { ip: req.ip });
      return res.status(429).json({
        success: false,
        message: 'Your account has been locked. Please contact RSAC-UP to unlock your account.',
      });
    }
    const storedHash = String(user.password_hash || '');
    const looksBcrypt = storedHash.startsWith('$2a$') || storedHash.startsWith('$2b$') || storedHash.startsWith('$2y$');
    let match = false;
    if (looksBcrypt) {
      match = await bcrypt.compare(password, storedHash);
    } else {
      match = password === storedHash;
      if (match) {
        const nextHash = await bcrypt.hash(password, 10);
        const updateSql = `
          UPDATE ${tableRef}
          SET ${quoteIdentifier(columns.passwordCol)} = $1
          WHERE ${quoteIdentifier(columns.usernameCol)} = $2
        `;
        await pool.query(updateSql, [nextHash, user.username]);
      }
    }
    if (!match) {
      // supportsLockout is already false for admin accounts (see above), so
      // this increment never touches an admin's failed_attempts/lock_until.
      if (supportsLockout) {
        // Added in the database, so that guesses arriving together are all counted.
        const failed = quoteIdentifier(columns.failedAttemptsCol);
        const lock = quoteIdentifier(columns.lockUntilCol);
        const updateSql = `
          UPDATE ${tableRef}
          SET ${failed} = COALESCE(${failed}, 0) + 1,
              ${lock} = CASE WHEN COALESCE(${failed}, 0) + 1 >= 5 THEN $1::timestamptz ELSE NULL END
          WHERE ${quoteIdentifier(columns.usernameCol)} = $2
        `;
        await pool.query(updateSql, [new Date(Date.now() + lockoutWindowMs), user.username]);
      }
      logEvent('login_failed', username, { ip: req.ip });
      return res.status(401).json({ success: false, message: 'Invalid login credentials.' });
    }
    if (Boolean(columns.failedAttemptsCol && columns.lockUntilCol)) {
      const resetSql = `
        UPDATE ${tableRef}
        SET ${quoteIdentifier(columns.failedAttemptsCol)} = $1,
            ${quoteIdentifier(columns.lockUntilCol)} = $2
        WHERE ${quoteIdentifier(columns.usernameCol)} = $3
      `;
      await pool.query(resetSql, [0, null, user.username]);
    }
    // Checked only after the password, and answered like a wrong password, so
    // that the reply does not tell a stranger which accounts exist.
    if (isDisabledUser(user)) {
      logEvent('login_failed', username, { ip: getClientIp(req), reason: 'account_disabled' });
      return res.status(401).json({ success: false, message: 'Invalid login credentials.' });
    }
    const userIdForToken = user.user_id ?? user.username;
    // Field-task/chainage is one shared login used by many field staff at
    // once, on purpose (see FIELD_TASK_ONLY_USERNAMES above) — the normal
    // 2-session-per-account limit exists to catch a single person's
    // credentials leaking to a second device, which doesn't apply here,
    // and evicting one field worker's session to let another sign in would
    // just break whoever was already mid-task. Whatever password the admin
    // sets for this account is meant to keep working indefinitely too, so
    // it never goes through the forced-change flow even if
    // must_change_password was set on it by a generic admin action.
    const mustChangePassword = isFieldTaskAccount ? false : Boolean(user.must_change_password);
    const payload = {
      user_id: userIdForToken,
      username: user.username,
      role: user.role || 'user',
      // The shared field-task account has no city of its own and is used only by KMC (Kanpur):
      // its sign-in is limited to that city, so a leaked password opens no other.
      city: user.city || (isFieldTaskAccount ? process.env.FIELD_TASK_CITY || 'kanpur' : null),
      must_change_password: mustChangePassword,
    };
    const issuedAt = new Date();
    const lifetimeMs = isFieldTaskAccount
      ? tokenLifetimeMs(issuedAt, issuedAt.getTime(), MAX_LIFETIME_MS, FIELD_TASK_TTL_MS)
      : tokenLifetimeMs(issuedAt);
    const token = jwt.sign({ ...payload, jti: crypto.randomUUID() }, secret, { expiresIn: Math.ceil(lifetimeMs / 1000) });
    await openSession({
      token,
      userId: userIdForToken,
      issuedAt,
      expiresAt: new Date(issuedAt.getTime() + lifetimeMs),
      ip: getClientIp(req),
      userAgent: String(req.headers['user-agent'] || ''),
    }, isFieldTaskAccount || payload.role === 'admin' ? null : MAX_SESSIONS_PER_USER);
    res.cookie(cookieName, token, buildCookieOptions(req, lifetimeMs));
    logEvent('login', user.username, { ip: req.ip, mustChangePassword });
    return res.json({ success: true, role: payload.role, city: payload.city, mustChangePassword, user: payload });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Login failed';
    logEvent('login_failed', username, { ip: req.ip, error: message });
    console.error('Login failed:', message);
    const payload = { success: false, message: 'Something went wrong. Please contact administrator.' };
    return res.status(500).json(payload);
  }
};

// Self-service password change — the counterpart to admin's
// generate-temp-password/reset-password in adminRoutes.js. Reached after a
// user logs in with a temporary password (login() returns
// mustChangePassword: true); also usable any time by an already-logged-in
// user. Requires an existing valid session (verifyToken applied on the
// route), never a plaintext-password-in-URL reset link — this portal has
// no forgot-password flow by design, only admin-initiated resets.
// Used by the forced change after an administrator has set a temporary password;
// that is the only password change the screens offer. Anyone else asks an
// administrator to reset it.
export const changePassword = async (req, res) => {
  const { newPassword, confirmPassword } = req.body || {};
  if (!newPassword || !confirmPassword) {
    return res.status(400).json({ success: false, message: 'Please enter and confirm your new password.' });
  }
  if (newPassword !== confirmPassword) {
    return res.status(400).json({ success: false, message: 'Passwords do not match.' });
  }
  if (!isPasswordPolicyValid(newPassword)) {
    return res.status(400).json({ success: false, message: 'Password must be at least 6 characters.' });
  }
  const username = req.user?.username;
  if (!username) {
    return res.status(401).json({ success: false, message: 'Unauthorized' });
  }
  try {
    const info = await loadUsersTableInfo();
    const { schema, table, columns } = info;
    const tableRef = `${quoteIdentifier(schema)}.${quoteIdentifier(table)}`;
    const select = (column, name) => (column ? `${quoteIdentifier(column)} AS ${name}` : `NULL AS ${name}`);
    const { rows } = await pool.query(
      `SELECT ${select(columns.passwordCol, 'password_hash')}, ${select(columns.roleCol, 'role')},
              ${select(columns.cityCol, 'city')}, ${select(columns.mustChangePasswordCol, 'must_change_password')},
              ${select(columns.isActiveCol, 'is_active')}, ${select(columns.deletedAtCol, 'deleted_at')}
         FROM ${tableRef} WHERE ${quoteIdentifier(columns.usernameCol)} = $1 LIMIT 1`,
      [username]
    );
    const current = rows[0];
    if (!current || isDisabledUser(current)) {
      return res.status(401).json({ success: false, message: 'Unauthorized' });
    }
    if (FIELD_TASK_ONLY_USERNAMES.has(String(username).toLowerCase()) || !current.must_change_password) {
      return res.status(403).json({ success: false, message: 'Please ask your administrator to reset your password.' });
    }
    const stored = String(current.password_hash || '');
    const reused = stored.startsWith('$2') ? await bcrypt.compare(newPassword, stored) : newPassword === stored;
    if (reused) {
      return res.status(400).json({ success: false, message: 'Choose a password different from the temporary one.' });
    }

    const hashed = await bcrypt.hash(newPassword, 10);
    const values = [hashed];
    const setParts = [`${quoteIdentifier(columns.passwordCol)} = $1`];
    if (columns.mustChangePasswordCol) {
      values.push(false);
      setParts.push(`${quoteIdentifier(columns.mustChangePasswordCol)} = $${values.length}`);
    }
    if (columns.passwordChangedAtCol) {
      values.push(new Date());
      setParts.push(`${quoteIdentifier(columns.passwordChangedAtCol)} = $${values.length}`);
    }
    const sql = `
      UPDATE ${tableRef}
      SET ${setParts.join(', ')}
      WHERE ${quoteIdentifier(columns.usernameCol)} = $${values.length + 1}
    `;
    const result = await pool.query(sql, [...values, username]);
    if ((result.rowCount || 0) === 0) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    // Replace every session of this account with one new one. It keeps the
    // sign-in time of the old one, so changing a password does not extend how
    // long a login lasts.
    const secret = process.env.JWT_SECRET;
    if (secret) {
      const issuedAt = (req.token && (await getSessionIssuedAt(req.token))) || new Date();
      const lifetimeMs = tokenLifetimeMs(issuedAt);
      const expiresAt = new Date(Date.now() + lifetimeMs);
      const payload = {
        user_id: req.user.user_id,
        username: req.user.username,
        role: current.role || 'user',
        city: current.city || null,
        must_change_password: false,
      };
      const token = jwt.sign({ ...payload, jti: crypto.randomUUID() }, secret, { expiresIn: Math.ceil(lifetimeMs / 1000) });
      await clearActiveTokensForUser(payload.user_id);
      await storeActiveToken({
        token,
        userId: payload.user_id,
        issuedAt,
        expiresAt,
        lastActivity: new Date(),
        ip: getClientIp(req),
        userAgent: String(req.headers['user-agent'] || ''),
      });
      res.cookie(cookieName, token, buildCookieOptions(req, lifetimeMs));
    }

    logEvent('password_changed', username, { ip: getClientIp(req) });
    return res.json({ success: true, message: 'Password updated successfully.' });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Password change failed';
    logEvent('password_change_failed', username, { ip: getClientIp(req), error: message });
    console.error('Password change failed:', message);
    return res.status(500).json({ success: false, message: 'Something went wrong. Please contact administrator.' });
  }
};

export const logout = async (req, res) => {
  const username = req.user?.username || 'unknown';
  const exp = req.user?.exp;
  res.clearCookie(cookieName, buildCookieOptions(req));
  if (req.token) {
    blacklistToken(req.token, exp);
    try {
      await endSession(req.token, 'logged_out');
    } catch (err) {
      const message = err instanceof Error ? err.message : 'logout_failed';
      logEvent('logout_failed', username, { ip: req.ip, error: message });
      return res.status(500).json({ success: false, message: 'Something went wrong. Please contact administrator.' });
    }
  }
  logEvent('logout', username, { ip: req.ip });
  return res.json({ success: true });
};

// The browser calls this while the user is active, so it is also where the
// session's token is renewed.
export const profile = async (req, res) => {
  if (!req.user) {
    return res.json({ success: false });
  }
  if (req.tokenFromCookie) {
    try {
      const renewed = await rotateSession(req.token, req.user);
      if (renewed) res.cookie(cookieName, renewed.token, buildCookieOptions(req, renewed.lifetimeMs));
    } catch (err) {
      console.error('session renewal failed:', err?.message || err);
    }
  }
  // The browser's own idle timer must use the same limit as the server.
  const idle = FIELD_TASK_ONLY_USERNAMES.has(String(req.user.username || '').toLowerCase())
    ? { idle_ms: FIELD_TASK_IDLE_MS }
    : {};
  return res.json({ success: true, user: { ...req.user, ...idle, session_ends_at: req.sessionEndsAt } });
};
