import test from 'node:test';
import assert from 'node:assert/strict';
import { createKmcProjects, toProjectInfo, projectInfoHandler } from '../src/services/kmcProjects.js';

const rec = (id, extra = {}) => ({
  project_id: id, project_file_no: 'F-1', project_type_id: 'सड़क', Stage: 'Tender', State: 'Open', fy: '2025-26',
  est_amt: 100, approved_amount: 90, contractor: 'ABC', patches: [11, '12'],
  project_incharge_name: 'SECRET', project_incharge_designation: 'SECRET', project_incharge_email: 'SECRET',
  images: ['x.png'], pre_images: ['y.png'], tender_notice_date: 'z', ...extra,
});
const ok = (data) => ({ ok: true, status: 200, json: async () => ({ success: true, data }) });
function make(over = {}) {
  let t = 0; const calls = [];
  let impl = async () => ok([rec(5), rec(6)]);
  const svc = createKmcProjects({
    fetchImpl: (...a) => { calls.push(a); return impl(...a); },
    getKey: () => 'k', getUrl: () => 'http://kmc/fulldata', now: () => t, ttlMs: 1000, ...over,
  });
  return { svc, calls, tick: (ms) => { t += ms; }, setImpl: (f) => { impl = f; } };
}

test('whitelist drops personal, image and tender fields', () => {
  const info = toProjectInfo(rec(5));
  const json = JSON.stringify(info);
  assert.ok(!json.includes('SECRET'));
  for (const k of ['images', 'pre_images', 'tender_notice_date', 'project_incharge_email']) assert.ok(!(k in info));
  assert.equal(info.file_no, 'F-1');
  assert.equal(info.est_amount, 100);
  assert.deepEqual(info.patches, ['11', '12']);
});

test('finds a project, returns null for unknown, sends key and {} body', async () => {
  const { svc, calls } = make();
  assert.equal((await svc.getProject('5')).project_id, 5);
  assert.equal(await svc.getProject(3417), null);
  assert.equal(calls[0][1].method, 'POST');
  assert.equal(calls[0][1].headers['X-API-KEY'], 'k');
  assert.equal(calls[0][1].body, '{}');
});

test('single-flight and cache: one fetch for concurrent calls, refetch after ttl', async () => {
  const { svc, calls, tick } = make();
  await Promise.all([svc.getProject(5), svc.getProject(6), svc.getProject(5)]);
  assert.equal(calls.length, 1);
  await svc.getProject(5);
  assert.equal(calls.length, 1);
  tick(1001);
  await svc.getProject(5);
  assert.equal(calls.length, 2);
});

test('stale-if-error serves old data; no cache means the error surfaces', async () => {
  const { svc, tick, setImpl } = make();
  setImpl(async () => { throw new Error('down'); });
  await assert.rejects(svc.getProject(5), /down/);
  setImpl(async () => ok([rec(5)]));
  assert.equal((await svc.getProject(5)).project_id, 5);
  tick(2000);
  setImpl(async () => ({ ok: false, status: 500 }));
  assert.equal((await svc.getProject(5)).project_id, 5);
});

test('missing key rejects without fetching', async () => {
  const { svc, calls } = make({ getKey: () => '' });
  await assert.rejects(svc.getProject(5), /not configured/);
  assert.equal(calls.length, 0);
});

function run(user, id, service) {
  const res = { code: 200, body: null, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  return projectInfoHandler({ user, params: { projectId: id } }, res, service).then(() => res);
}

test('handler: roles, validation, not-found, 503', async () => {
  const { svc } = make();
  assert.equal((await run({ role: 'user', username: 'bob' }, '5', svc)).code, 403);
  assert.equal((await run({ role: 'user', username: 'chainage' }, 'abc', svc)).code, 400);
  const a = await run({ role: 'admin', username: 'x' }, '5', svc);
  assert.equal(a.body.found, true);
  assert.ok(!JSON.stringify(a.body).includes('SECRET'));
  const f = await run({ role: 'user', username: 'Chainage' }, '3417', svc);
  assert.deepEqual(f.body, { found: false, reason: 'not-found' });
  const nk = make({ getKey: () => '' });
  const r = await run({ role: 'admin' }, '5', nk.svc);
  assert.equal(r.code, 503);
  assert.equal(r.body.error, 'KMC integration is not configured');
});

test('warm() loads the list before anyone asks and does nothing while it is fresh', async () => {
  const { svc, calls, tick } = make();
  await svc.warm();
  assert.equal(calls.length, 1);
  assert.equal((await svc.getProject(5)).project_id, 5);
  assert.equal(calls.length, 1);
  await svc.warm();
  assert.equal(calls.length, 1);
  tick(1001);
  await svc.warm();
  assert.equal(calls.length, 2);
  const noKey = make({ getKey: () => '' });
  await noKey.svc.warm();
  assert.equal(noKey.calls.length, 0);
});

test('a stale list is answered at once while the refresh runs in the background', async () => {
  const { svc, calls, tick, setImpl } = make();
  await svc.getProject(5);
  tick(1001);
  let release;
  setImpl(() => new Promise((resolve) => { release = () => resolve(ok([rec(5, { project_file_no: 'NEW' })])); }));
  const old = await svc.getProject(5); // does not wait for the slow refresh
  assert.equal(old.file_no, 'F-1');
  assert.equal(calls.length, 2);
  release();
  await new Promise((r) => setImmediate(r));
  assert.equal((await svc.getProject(5)).file_no, 'NEW');
});
