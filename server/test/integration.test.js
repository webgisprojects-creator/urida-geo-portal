// Runs the real server against a throwaway PostGIS database loaded from fixtures.sql.
// Needs DB_HOST, DB_PORT, DB_USER, DB_PASS and DB_NAME (a name ending in "_test").
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';

if (!String(process.env.DB_NAME || '').endsWith('_test')) {
  throw new Error('Refusing to run: DB_NAME must end in "_test" (the tests delete and recreate tables).');
}
Object.assign(process.env, {
  NODE_ENV: 'test',
  NODE_APP_INSTANCE: '1', // no cache warmers or background schedules
  JWT_SECRET: crypto.randomBytes(32).toString('hex'),
  KMC_WRITE_URL: 'http://127.0.0.1:1',
  KMC_API_KEY: 'test',
  GEOSERVER_PROXY_TARGET: 'http://127.0.0.1:1',
  // fixed here so that a developer's own .env cannot change the results
  SESSION_IDLE_TIMEOUT_MS: String(15 * 60 * 1000),
  FIELD_TASK_SESSION_IDLE_TIMEOUT_MS: String(30 * 60 * 1000),
  SESSION_MAX_LIFETIME_MS: '0',
  // renewal after one second, so that it can be watched
  SESSION_ROTATE_AFTER_MS: '1000',
  FIELD_TASK_ONLY_USERNAMES: 'chainage',
  MAX_SESSIONS_PER_USER: '50',
  DB_SSL: 'false',
});

const { pool } = await import('../src/config/db.js');
const { default: app } = await import('../src/app.js');
const { peekCaptchaForTest } = await import('../src/controllers/authController.js');
const { runActiveTokensExpiryCheck, openSession } = await import('../src/middleware/authMiddleware.js');
const { default: bcrypt } = await import('bcryptjs');

const PASSWORD = `T9!${crypto.randomBytes(12).toString('hex')}`;
let server;
let base;
const cookies = {};

const call = async (path, { as, ...options } = {}) => {
  const headers = { ...(options.headers || {}) };
  if (as) headers.cookie = cookies[as];
  const response = await fetch(base + path, { ...options, headers });
  const body = Buffer.from(await response.arrayBuffer());
  let json = null;
  try { json = JSON.parse(body.toString()); } catch { /* not JSON */ }
  return { status: response.status, headers: response.headers, body, json };
};

const newCaptcha = async () => {
  const response = await call('/api/auth/captcha');
  const cookie = response.headers.getSetCookie()[0].split(';')[0];
  return { response, cookie, answer: await peekCaptchaForTest(cookie.split('=')[1]) };
};

const login = async (username, { password = PASSWORD, captchaAs = (a) => a, redirect } = {}) => {
  const { cookie, answer } = await newCaptcha();
  const response = await call('/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ username, password, captcha: captchaAs(answer), redirect }),
  });
  const auth = response.headers.getSetCookie().find((c) => c.startsWith('auth_token='));
  if (auth) cookies[username] = auth.split(';')[0];
  return response;
};

before(async () => {
  await pool.query(fs.readFileSync(new URL('./fixtures.sql', import.meta.url), 'utf8'));
  const hash = await bcrypt.hash(PASSWORD, 4);
  await pool.query(
    `INSERT INTO public.users (username, password, role, city, user_id)
     SELECT u, $1, r, c, u FROM (VALUES ('boss','admin',NULL),('gzb','user','ghaziabad'),('state','state_manager',NULL)) v(u,r,c)`,
    [hash]
  );
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server?.close();
  await pool.end();
});

test('the captcha response never contains the answer', async () => {
  const { response, answer } = await newCaptcha();
  assert.equal(answer.length, 5);
  assert.equal(response.body.toString().includes(answer), false);
  assert.equal(response.json.captcha.audioText, undefined);
  assert.match(response.json.captcha.image, /^data:image\/png;base64,/);
});

test('captcha challenges are shared through the database, without a readable answer', async () => {
  const { cookie, answer } = await newCaptcha();
  const id = cookie.split('=')[1];
  const { rows } = await pool.query('SELECT answer_hash, answer_sealed FROM public.captcha_challenges WHERE id = $1', [id]);
  assert.equal(rows.length, 1);
  assert.equal(JSON.stringify(rows[0]).includes(answer), false);
  const others = await pool.query(
    `SELECT count(*)::int AS n FROM pg_class c, aclexplode(c.relacl) a
      WHERE c.oid = 'public.captcha_challenges'::regclass AND a.grantee <> c.relowner`
  );
  assert.equal(others.rows[0].n, 0);
});

test('the audio captcha is sound, and only for the holder of the cookie', async () => {
  const { cookie } = await newCaptcha();
  const mine = await call('/api/auth/captcha/audio', { headers: { cookie } });
  assert.equal(mine.status, 200);
  assert.equal(mine.headers.get('content-type'), 'audio/wav');
  assert.equal(mine.headers.get('cache-control'), 'no-store');
  assert.equal((await call('/api/auth/captcha/audio')).status, 404);
});

test('login: correct, wrong password, wrong captcha case', async () => {
  for (const user of ['boss', 'gzb', 'state']) assert.equal((await login(user)).status, 200, user);
  assert.equal((await login('gzb', { password: 'Wrong-password-1!' })).status, 401);
  const swap = (a) => [...a].map((c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase())).join('');
  let refused;
  do { refused = await newCaptcha(); } while (!/[A-Za-z]/.test(refused.answer));
  const response = await call('/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: refused.cookie },
    body: JSON.stringify({ username: 'gzb', password: PASSWORD, captcha: swap(refused.answer) }),
  });
  assert.equal(response.status, 400);
});

test('data needs a login', async () => {
  for (const path of ['/api/road-networks/ghaziabad/dss/streetLight/rows', '/api/ghaziabad/amenities']) {
    assert.equal((await call(path)).status, 401, path);
  }
});

test('a city user is refused other cities on every kind of data route', async () => {
  const paths = [
    '/api/road-networks/agra', '/api/road-networks/AGRA/details', '/api/road-networks/agra/dss/encroachment/rows',
    '/api/road-networks/agra/encroachment-analysis/summary', '/api/agra/amenities', '/api/agra/zone-summary',
    '/api/agra/roads/above10m/geojson',
  ];
  for (const path of paths) assert.equal((await call(path, { as: 'gzb' })).status, 403, path);
  assert.equal((await call('/api/road-networks/agra/amenities-count', { as: 'gzb', method: 'POST' })).status, 403);
  assert.equal((await call('/api/road-networks/ghaziabad/dss/streetLight/rows', { as: 'gzb' })).status, 200);
  for (const user of ['boss', 'state']) {
    assert.equal((await call('/api/road-networks/agra/dss/encroachment/rows', { as: user })).status, 200, user);
  }
});

test('decision support table: totals, paging, legend counts, filters', async () => {
  const root = '/api/road-networks/ghaziabad/dss/streetLight';
  const first = await call(`${root}/rows?includeTotal=1&limit=10`, { as: 'gzb' });
  assert.equal(first.json.total, 30);
  assert.equal(first.json.data.length, 10);
  assert.equal('geom' in first.json.data[0], false);
  const second = await call(`${root}/rows?limit=10&page=2`, { as: 'gzb' });
  assert.notDeepEqual(second.json.data, first.json.data);
  assert.equal((await call(`${root}/rows?limit=0`, { as: 'gzb' })).json.data.length, 30);
  const counts = await call(`${root}/counts/street_light`, { as: 'gzb' });
  assert.equal(counts.json.reduce((sum, row) => sum + row.count, 0), 30);
  const filtered = await call(`${root}/rows?includeTotal=1&filters=${encodeURIComponent('{"ward_no":["10"]}')}`, { as: 'gzb' });
  assert.equal(filtered.json.total, 10);
});

test('hostile table input is refused or harmless, never a server error', async () => {
  const root = '/api/road-networks/ghaziabad/dss/streetLight';
  const filters = (value) => `${root}/rows?filters=${encodeURIComponent(JSON.stringify(value))}`;
  const paths = [
    filters({ 'ward_no") OR 1=1 --': ['1'] }), filters({ ward_no: ["1' OR '1'='1"] }),
    filters({ length_km: { type: 'op', op: '; drop', value: '1' } }), `${root}/rows?filters=not-json`,
    `${root}/rows?page=99999999999999999999`, `${root}/counts/${encodeURIComponent('x" FROM pg_user --')}`,
    '/api/road-networks/ghaziabad/dss/constructor/rows', '/api/ghaziabad/amenities?zone=1&zone=2',
  ];
  for (const path of paths) {
    const response = await call(path, { as: 'boss' });
    assert.ok(response.status < 500, `${response.status} ${decodeURIComponent(path)}`);
    assert.doesNotMatch(response.body.toString(), /pg_user|syntax error/i);
  }
});

test('amenity counts follow the zone and ward filter', async () => {
  assert.equal((await call('/api/ghaziabad/amenities', { as: 'gzb' })).json.atm_bank, 3);
  assert.equal((await call('/api/ghaziabad/amenities?zone=1', { as: 'gzb' })).json.atm_bank, 2);
  assert.equal((await call('/api/ghaziabad/amenities?zone=1&ward=11', { as: 'gzb' })).json.atm_bank, 1);
});

test('encroachment summary gives one row per zone with a percentage', async () => {
  const response = await call('/api/road-networks/agra/encroachment-analysis/summary', { as: 'boss' });
  assert.equal(response.status, 200);
  assert.deepEqual(response.json.zones.map((z) => [z.zone_no, z.total_roads, z.encroached_roads, z.encroachment_percentage]),
    [['1', 8, 2, 25], ['2', 5, 0, 0]]);
});

test('session sweep ends only idle sessions, never one for its age', async () => {
  await pool.query('DELETE FROM active_tokens');
  await pool.query(`
    INSERT INTO active_tokens (token_hash, user_id, issued_at, expires_at, last_activity_time, status) VALUES
      ('fresh',     'gzb',      now() - interval '5 min',  now() + interval '1 hour', now(),                       'active'),
      ('quiet20',   'chainage', now() - interval '25 min', now() + interval '1 hour', now() - interval '20 min',   'active'),
      ('abandoned', 'gzb',      now() - interval '29 min', now() + interval '1 hour', now() - interval '31 min',   'active'),
      ('long_work', 'gzb',      now() - interval '9 hours', now() + interval '1 hour', now(),                      'active')`);
  await runActiveTokensExpiryCheck();
  const { rows } = await pool.query('SELECT token_hash, status FROM active_tokens ORDER BY token_hash');
  assert.deepEqual(Object.fromEntries(rows.map((r) => [r.token_hash, r.status])),
    { abandoned: 'inactivated', fresh: 'active', long_work: 'active', quiet20: 'active' });
});

// ---- login safety ----
const addUser = async (name, extra = {}) => {
  const user = { role: 'user', city: 'ghaziabad', is_active: true, deleted_at: null, must_change_password: false, ...extra };
  await pool.query(
    `INSERT INTO public.users (username, password, role, city, user_id, is_active, deleted_at, must_change_password)
     VALUES ($1, $2, $3, $4, $1, $5, $6, $7)`,
    [name, await bcrypt.hash(PASSWORD, 4), user.role, user.city, user.is_active, user.deleted_at, user.must_change_password]
  );
};
const probe = async (as) => (await call('/api/road-networks/ghaziabad/dss/streetLight/rows?limit=1', { as })).status;
const send = (path, as, method, body) =>
  call(path, { as, method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });

test('disabled and deleted accounts cannot log in; an empty is_active still can', async () => {
  await addUser('off', { is_active: false });
  await addUser('gone', { deleted_at: new Date() });
  await addUser('legacy', { is_active: null });
  for (const name of ['off', 'gone']) {
    const response = await login(name);
    assert.equal(response.status, 401, name);
    assert.equal(response.json.message, 'Invalid login credentials.');
  }
  assert.equal((await login('legacy')).status, 200);
});

test('the admin user list never includes passwords', async () => {
  assert.equal((await login('boss')).status, 200);
  const response = await call('/api/admin/users', { as: 'boss' });
  assert.equal(response.status, 200);
  assert.ok(response.json.users.length > 0);
  for (const user of response.json.users) {
    assert.ok(user.username, 'names are still listed');
    assert.ok(!('password' in user) && !('password_hash' in user), user.username);
  }
  assert.doesNotMatch(response.body.toString(), /\$2[aby]\$\d\d\$/);
});

test('admin actions end the sessions of the account at once', async () => {
  const actions = {
    deactivate: (id) => send(`/api/admin/users/${id}/status`, 'boss', 'PATCH', { is_active: false }),
    role: (id) => send(`/api/admin/users/${id}/role`, 'boss', 'PATCH', { role: 'planner' }),
    reset: (id) => send(`/api/admin/users/${id}/reset-password`, 'boss', 'PATCH', { new_password: 'Another-9-password!' }),
    temp: (id) => send(`/api/admin/users/${id}/temp-password`, 'boss', 'POST'),
    remove: (id) => send(`/api/admin/users/${id}`, 'boss', 'DELETE'),
  };
  assert.equal((await login('boss')).status, 200);
  for (const [name, action] of Object.entries(actions)) {
    const user = `act_${name}`;
    await addUser(user);
    assert.equal((await login(user)).status, 200, name);
    assert.equal(await probe(user), 200, name);
    const response = await action(user);
    assert.equal(response.status, 200, `${name} ${response.body}`);
    assert.equal(await probe(user), 401, name);
    assert.equal(await probe('boss'), 200, 'the admin stays signed in');
  }
});

test('an admin cannot lock themselves out through their own account', async () => {
  assert.equal((await login('boss')).status, 200);
  const row = async () => (await pool.query(
    `SELECT id, password, role, is_active, must_change_password FROM public.users WHERE username = 'boss'`)).rows[0];
  const before = await row();
  // by row number (what the admin page sends) and by user_id
  for (const key of [before.id, 'boss'].filter(Boolean)) {
    const attempts = {
      temp: send(`/api/admin/users/${key}/temp-password`, 'boss', 'POST'),
      generate: send(`/api/admin/users/${key}/generate-temp-password`, 'boss', 'POST'),
      role: send(`/api/admin/users/${key}/role`, 'boss', 'PATCH', { role: 'user' }),
      deactivate: send(`/api/admin/users/${key}/status`, 'boss', 'PATCH', { is_active: false }),
      remove: send(`/api/admin/users/${key}`, 'boss', 'DELETE'),
    };
    for (const [name, attempt] of Object.entries(attempts)) {
      assert.equal((await attempt).status, 400, `${name} on ${key}`);
    }
  }
  assert.deepEqual(await row(), before, 'nothing about the account changed');
  assert.equal(await probe('boss'), 200, 'the admin stays signed in');
});

test('an admin can still set their own password to one they know', async () => {
  await addUser('chief', { role: 'admin', city: null });
  assert.equal((await login('chief')).status, 200);
  const next = 'Chosen-9-password!';
  assert.equal((await send('/api/admin/users/chief/reset-password', 'chief', 'PATCH', { new_password: next })).status, 200);
  assert.equal(await probe('chief'), 401, 'signed out');
  const response = await login('chief', { password: next });
  assert.equal(response.status, 200);
});

test('a temporary password allows only choosing a new one', async () => {
  await addUser('fresh', { must_change_password: true });
  assert.equal((await login('fresh')).status, 200);
  const old = cookies.fresh;
  assert.equal(await probe('fresh'), 403);
  await pause(1100); // old enough to be renewed
  const profile = await call('/api/auth/profile', { as: 'fresh' });
  assert.equal(profile.status, 200);
  // like a browser, continue with the renewed cookie
  cookies.fresh = authCookie(profile);
  assert.ok(cookies.fresh && cookies.fresh !== old, 'the token was renewed');
  const change = (value) => send('/api/auth/change-password', 'fresh', 'POST', { newPassword: value, confirmPassword: value });
  assert.equal((await change(PASSWORD)).status, 400, 'the temporary password cannot be kept');
  const { rows: before } = await pool.query("SELECT issued_at FROM active_tokens WHERE user_id = 'fresh' AND status = 'active'");
  await new Promise((resolve) => setTimeout(resolve, 1100));
  const done = await change('Chosen-9-password!');
  assert.equal(done.status, 200, String(done.body));
  cookies.fresh = done.headers.getSetCookie().find((c) => c.startsWith('auth_token=')).split(';')[0];
  assert.equal(await probe('fresh'), 200);
  cookies.stale = old;
  assert.equal(await probe('stale'), 401);
  const { rows: after } = await pool.query("SELECT issued_at FROM active_tokens WHERE user_id = 'fresh' AND status = 'active'");
  assert.equal(after.length, 1);
  assert.equal(after[0].issued_at.getTime(), before[0].issued_at.getTime(), 'the session is not extended');
  assert.equal((await change('Second-9-password!')).status, 403, 'no further change without an admin reset');
});

test('the login limit cannot be avoided by writing a forwarding header', async () => {
  await addUser('target');
  const statuses = [];
  for (let attempt = 0; attempt < 7; attempt += 1) {
    const { cookie, answer } = await newCaptcha();
    // the load balancer appends the real address after whatever the caller sent
    const response = await call('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, 'x-forwarded-for': `10.0.0.${attempt}, 203.0.113.7` },
      body: JSON.stringify({ username: 'target', password: 'Wrong-9-password!', captcha: answer }),
    });
    statuses.push(response.status);
  }
  assert.equal(statuses.at(-1), 429, statuses.join(','));
});

// ---- sessions that last while in use ----

const authCookie = (response) => response.headers.getSetCookie().find((c) => c.startsWith('auth_token='))?.split(';')[0];
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sessionsOf = async (user, status = 'active') => (await pool.query(
  'SELECT issued_at, expires_at FROM active_tokens WHERE user_id = $1 AND status = $2', [user, status])).rows;

test('an active session is renewed with a new token and keeps working past its old age limit', async () => {
  await addUser('worker');
  assert.equal((await login('worker')).status, 200);
  const first = cookies.worker;
  // signed in nine hours ago, still in use
  await pool.query("UPDATE active_tokens SET issued_at = now() - interval '9 hours' WHERE user_id = 'worker'");
  await pause(1100);
  const renewed = await call('/api/auth/profile', { as: 'worker' });
  assert.equal(renewed.status, 200);
  const next = authCookie(renewed);
  assert.ok(next && next !== first, 'a new token is issued');
  cookies.worker = next;
  assert.equal(await probe('worker'), 200);
  assert.equal((await sessionsOf('worker')).length, 1, 'still one device');
  cookies.old = first;
  assert.equal(await probe('old'), 200, 'the old token works briefly, for requests already sent');
  await pool.query("UPDATE active_tokens SET expires_at = now() - interval '1 second' WHERE user_id = 'worker' AND status = 'rotated'");
  await pause(5200); // past the five-second session cache
  assert.equal(await probe('old'), 401, 'then it stops');
  assert.equal(await probe('worker'), 401, 'and the whole sign-in ends, as the token may have been copied');
  const after = await call('/api/auth/profile', { as: 'worker' });
  assert.equal(after.json.reason, 'token_reused');
});

test('requests arriving together renew a session only once', async () => {
  await addUser('parallel');
  assert.equal((await login('parallel')).status, 200);
  await pause(1100);
  const replies = await Promise.all(Array.from({ length: 5 }, () => call('/api/auth/profile', { as: 'parallel' })));
  assert.deepEqual(replies.map((r) => r.status), [200, 200, 200, 200, 200]);
  assert.equal(replies.filter(authCookie).length, 1);
  assert.equal((await sessionsOf('parallel')).length, 1);
});

test('signing out also ends the replaced token', async () => {
  await addUser('leaver');
  assert.equal((await login('leaver')).status, 200);
  cookies.old = cookies.leaver;
  await pause(1100);
  cookies.leaver = authCookie(await call('/api/auth/profile', { as: 'leaver' }));
  assert.equal((await send('/api/auth/logout', 'leaver', 'POST')).status, 200);
  assert.equal(await probe('leaver'), 401);
  assert.equal(await probe('old'), 401);
});

test('an idle session ends and says why', async () => {
  await addUser('sleeper');
  assert.equal((await login('sleeper')).status, 200);
  await pool.query("UPDATE active_tokens SET last_activity_time = now() - interval '16 minutes' WHERE user_id = 'sleeper'");
  const response = await call('/api/auth/profile', { as: 'sleeper' });
  assert.equal(response.status, 401);
  assert.equal(response.json.reason, 'inactivated');
});

test('logins arriving together cannot pass the device limit', async () => {
  const session = (n) => ({
    token: `race-${n}`, userId: 'racer', issuedAt: new Date(Date.now() + n),
    expiresAt: new Date(Date.now() + 60000),
  });
  await Promise.all([1, 2, 3, 4, 5, 6].map((n) => openSession(session(n), 2)));
  assert.equal((await sessionsOf('racer')).length, 2);
});

test('the login attempt count is kept in the database for all app processes', async () => {
  const { rows } = await pool.query("SELECT hits FROM public.rate_limits WHERE key LIKE 'login:%:target'");
  assert.ok(rows[0]?.hits >= 5);
});

test('a replaced token cannot be renewed, change a password or run admin requests', async () => {
  await addUser('holder', { role: 'admin', city: null });
  assert.equal((await login('holder')).status, 200);
  cookies.old = cookies.holder;
  await pause(1100);
  cookies.holder = authCookie(await call('/api/auth/profile', { as: 'holder' }));
  // the owner has used the new token, so the old one is not the lost-reply case
  assert.equal(await probe('holder'), 200);
  await pool.query("UPDATE active_tokens SET last_activity_time = last_activity_time + interval '10 seconds' WHERE user_id = 'holder' AND status = 'active'");
  const again = await call('/api/auth/profile', { as: 'old' });
  assert.equal(again.status, 200, 'still accepted during the overlap');
  assert.equal(authCookie(again), undefined, 'but never renewed');
  assert.equal((await call('/api/admin/users', { as: 'old' })).status, 401);
  assert.equal((await send('/api/auth/change-password', 'old', 'POST', {})).status, 401);
  assert.equal((await call('/api/admin/users', { as: 'holder' })).status, 200);
});

test('a lost reply is recovered: the old token gets a fresh one while the new one is unused', async () => {
  await addUser('lossy');
  assert.equal((await login('lossy')).status, 200);
  cookies.old = cookies.lossy;
  await pause(1100);
  const lost = authCookie(await call('/api/auth/profile', { as: 'lossy' }));
  assert.ok(lost && lost !== cookies.old, 'renewed, but this reply never reaches the browser');
  await pause(3200); // a retry sent within 3 s may have been sent before the new token could arrive
  const retry = await call('/api/auth/profile', { as: 'old' });
  assert.equal(retry.status, 200);
  const fresh = authCookie(retry);
  assert.ok(fresh && fresh !== lost && fresh !== cookies.old, 'a fresh token is issued');
  cookies.lossy = fresh;
  assert.equal(await probe('lossy'), 200);
  assert.equal((await sessionsOf('lossy')).length, 1, 'the session was not ended');
});

test('an admin has no device limit', async () => {
  await addUser('bigboss', { role: 'admin', city: null });
  for (let n = 0; n < 50; n += 1) {
    await openSession({
      token: `admin-${n}`, userId: 'bigboss', issuedAt: new Date(Date.now() + n),
      expiresAt: new Date(Date.now() + 60000),
    }, null);
  }
  assert.equal((await login('bigboss')).status, 200); // would evict one if the limit of 50 applied
  assert.equal((await sessionsOf('bigboss')).length, 51);
});

test('a session ended by a newer sign-in says why', async () => {
  await addUser('evictee');
  assert.equal((await login('evictee')).status, 200);
  await openSession({
    token: 'evictor-1', userId: 'evictee', issuedAt: new Date(Date.now() + 1000),
    expiresAt: new Date(Date.now() + 60000),
  }, 1);
  const response = await call('/api/auth/profile', { as: 'evictee' });
  assert.equal(response.status, 401);
  assert.equal(response.json.reason, 'session_limit_evicted');
});

test('two tabs renewing at once get one new token, and the session goes on', async () => {
  await addUser('twotabs');
  assert.equal((await login('twotabs')).status, 200);
  cookies.t0 = cookies.twotabs;
  await pause(1100);
  const [a, b] = await Promise.all([call('/api/auth/profile', { as: 't0' }), call('/api/auth/profile', { as: 't0' })]);
  assert.deepEqual([a.status, b.status], [200, 200]);
  const fresh = [authCookie(a), authCookie(b)].filter(Boolean);
  assert.equal(fresh.length, 1, 'one token is issued, both tabs share the browser cookie');
  cookies.twotabs = fresh[0];
  assert.equal(await probe('twotabs'), 200);
  assert.equal((await sessionsOf('twotabs')).length, 1);
});

test('a signed-out token cannot be used again', async () => {
  await addUser('replay');
  assert.equal((await login('replay')).status, 200);
  assert.equal(await probe('replay'), 200);
  assert.equal((await send('/api/auth/logout', 'replay', 'POST')).status, 200);
  assert.equal(await probe('replay'), 401);
  assert.equal((await call('/api/auth/profile', { as: 'replay' })).status, 401);
});

test('wrong passwords sent together are all counted', async () => {
  await addUser('guessed');
  await Promise.all([1, 2, 3, 4, 5].map(() => login('guessed', { password: 'Wrong-9-password!' })));
  const { rows } = await pool.query("SELECT failed_attempts, lock_until > now() AS locked FROM public.users WHERE username = 'guessed'");
  assert.deepEqual(rows[0], { failed_attempts: 5, locked: true });
  assert.equal((await login('guessed')).status, 429, 'the right password waits too');
});

const createPatch = (body) => send('/api/create-patch', 'boss', 'POST', { city: 'kanpur', road_id: 'RK1', ...body });
const mapPatches = (user_id, project_id, patchIds) =>
  send('/api/map-project-patches', 'boss', 'POST', { city: 'kanpur', project_id, user_id, patchIds });
const mapped = async () =>
  (await pool.query('SELECT project_id, user_id, patch_id FROM kanpur.project_table ORDER BY project_id, user_id, patch_id')).rows;

test('create-patch refuses the same road and range written in another id style', async () => {
  await login('boss');
  const same = await createPatch({ startPoint: 0, endPoint: 130 });
  assert.equal(same.status, 409);
  assert.deepEqual([same.json.alreadyExists, same.json.patch_id], [true, 'RK1P0.0T130.0']);
  const fresh = await createPatch({ startPoint: 20, endPoint: 60 });
  assert.equal(fresh.status, 200);
  assert.equal(fresh.json.patch_id, 'RK1P20T60');
  const again = await createPatch({ startPoint: 20, endPoint: 60 });
  assert.deepEqual([again.status, again.json.patch_id], [409, 'RK1P20T60']);
});

test('map-project-patches skips a patch another user already mapped to the same project', async () => {
  await pool.query('DELETE FROM kanpur.project_table');
  const first = await mapPatches('u1', 7, ['RK1P20T60']);
  assert.deepEqual(first.json, { success: true });
  const repeat = await mapPatches('u1', 7, ['RK1P20T60']);
  assert.deepEqual(repeat.json, { success: true });
  const other = await mapPatches('u2', 7, ['RK1P20T60', 'RK1P0.0T130.0']);
  assert.deepEqual(other.json, { success: true, skipped: [{ patch_id: 'RK1P20T60', road_id: 'RK1', mapped_by: 'u1' }] });
  const otherProject = await mapPatches('u2', 8, ['RK1P20T60']);
  assert.deepEqual(otherProject.json, { success: true });
  assert.deepEqual(await mapped(), [
    { project_id: 7, user_id: 'u1', patch_id: 'RK1P20T60' },
    { project_id: 7, user_id: 'u2', patch_id: 'RK1P0.0T130.0' },
    { project_id: 8, user_id: 'u2', patch_id: 'RK1P20T60' },
  ]);
});

// ---- KMC field-task sign-in ----
test('the field-task sign-in lasts, is never renewed and tells the browser its idle limit', async () => {
  await addUser('chainage', { city: null });
  const signedIn = await login('chainage', { redirect: '/chainage?project_id=1' });
  assert.equal(signedIn.status, 200);
  const cookie = signedIn.headers.getSetCookie().find((c) => c.startsWith('auth_token='));
  assert.equal(Number(/Max-Age=(\d+)/i.exec(cookie)[1]), 30 * 24 * 60 * 60);
  await new Promise((resolve) => setTimeout(resolve, 1200)); // past SESSION_ROTATE_AFTER_MS
  const profile = await call('/api/auth/profile', { as: 'chainage' });
  assert.equal(profile.status, 200);
  assert.equal(profile.headers.getSetCookie().some((c) => c.startsWith('auth_token=')), false);
  assert.equal(profile.json.user.idle_ms, 30 * 60 * 1000);
  assert.equal(profile.json.user.city, 'kanpur');
  const other = await call('/api/road-networks/ghaziabad/dss/streetLight/rows?limit=1', { as: 'chainage' });
  assert.equal(other.status, 403, 'no other city');
});

test('wrong passwords never lock the shared field-task account', async () => {
  const redirect = '/chainage?project_id=1';
  for (let i = 0; i < 6; i += 1) {
    assert.equal((await login('chainage', { password: 'Wrong-9-password!', redirect })).status, 401);
  }
  assert.equal((await login('chainage', { redirect })).status, 200);
});

test('the old KMC link path leads to the field-task page with its query', async () => {
  const response = await fetch(`${base}/login/Login2.html?project_id=5&zone=1&title=A%20B`, { redirect: 'manual' });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('location'), '/chainage?project_id=5&zone=1&title=A%20B');
});
