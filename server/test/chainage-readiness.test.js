import test from 'node:test';
import assert from 'node:assert/strict';
import { createChainageReadiness, pickTables } from '../src/services/chainageReadiness.js';

const col = (relname, attname, geomtype = null, reltuples = 100, srid = 4326) => ({ relname, reltuples, attname, geomtype, srid });
const tbl = (name, extra, reltuples = 100) => [col(name, 'road_id', null, reltuples), ...extra.map((e) => (Array.isArray(e) ? col(name, e[0], e[1], reltuples, e[2]) : col(name, e, null, reltuples)))];
const pointsT = (n, r) => tbl(n, ['distance', ['geom', 'POINT']], r);
const segsT = (n, r) => tbl(n, ['segment_id', ['geom', 'LINESTRING']], r);

const cap = (...names) => `<Capability><Layer>${names.map((n) => `<Layer><Name>${n}</Name></Layer>`).join('')}</Layer></Capability>`;
const GOOD = { 'Road_Network/wms': cap('Road_Network:Foo_Chainage_Points', 'Road_Network:Foo_Chainage_Segments'), 'Chainage/wms': cap('Chainage:Other') };

function make({ rows = [...pointsT('foo_chainage'), ...segsT('foo_seg')], ns = [{ nspname: 'Foo' }], extras = {}, exists = { p: true, s: true },
  caps = GOOD, hits = 5, poolErr, geoErr, ...opts } = {}) {
  const calls = { sql: [], fetch: [] };
  let t = 1000;
  const pool = {
    async query(sql, params) {
      calls.sql.push(sql);
      if (poolErr) throw new Error('db down');
      if (sql.includes('pg_namespace WHERE lower')) return { rows: ns };
      if (sql.includes('FROM pg_class c')) return { rows };
      if (sql.includes('SELECT EXISTS (SELECT 1 FROM')) return { rows: [exists] };
      if (sql.includes('to_regclass($1) AS p')) return { rows: [{ p: 'x', s: 'x' }] };
      return { rows: [{ patch_ready: true, project_ready: true, indexed: true, ...extras }] };
    },
  };
  const fetchImpl = async (url) => {
    calls.fetch.push(url);
    if (geoErr) throw new Error('geo down');
    const m = url.match(/\/(\w+)\/wms\?/);
    if (m) return { ok: true, text: async () => caps[`${m[1]}/wms`] };
    return { ok: true, text: async () => `<x numberOfFeatures="${hits}"/>` };
  };
  const r = createChainageReadiness({ pool, fetchImpl, baseUrl: 'http://gs', cityKeys: ['foo', 'kanpur', 'bar'], now: () => t, ...opts });
  return { r, calls, tick: (ms) => { t += ms; } };
}

test('picks the convention tables and builds a safe cfg', async () => {
  const { r } = make({ rows: [...pointsT('foo_chainage', 10), ...pointsT('other_pts', 9999), ...segsT('foo_seg', 10), ...segsT('big_seg', 9999)] });
  const s = await r.getStatus('foo');
  assert.equal(s.available, true);
  assert.equal(s.state, 'ready');
  assert.equal(s.config.chainageTable, 'Foo.foo_chainage'.replace('Foo', '"Foo"'));
  assert.equal(s.config.segmentTable, '"Foo".foo_seg');
  assert.deepEqual(s.features, { view: true, patches: true, projects: true });
  assert.deepEqual(s.layers, { roadLayer: 'Road_Network:Foo_Chainage_Segments', chainageLayer: 'Road_Network:Foo_Chainage_Points', style: 'Kanpur_Chainage' });
});

test('picks by columns (largest) when names differ', () => {
  const t = pickTables('foo', [...pointsT('a', 5), ...pointsT('b', 50), ...segsT('c', 7)]);
  assert.equal(t.points.name, 'b');
  assert.equal(t.segs.name, 'c');
});

test('rejects a table missing segment_id, and unsafe identifiers', async () => {
  assert.equal(pickTables('foo', [...pointsT('p'), ...tbl('s', [['geom', 'LINESTRING']])]), null);
  assert.equal(pickTables('foo', [...pointsT('p'), ...segsT('bad"name')]), null);
  const { r } = make({ rows: [...pointsT('foo_chainage'), ...tbl('foo_seg', [['geom', 'LINESTRING']])] });
  assert.equal((await r.getStatus('foo')).reason, 'no-tables');
});

test('unsafe schema name is rejected', async () => {
  const { r } = make({ ns: [{ nspname: 'fo"o' }] });
  assert.equal((await r.getStatus('foo')).reason, 'no-tables');
});

test('empty table -> reason empty', async () => {
  const { r } = make({ rows: [...pointsT('foo_chainage', 0), ...segsT('foo_seg', 0)], exists: { p: false, s: true } });
  const s = await r.getStatus('foo');
  assert.deepEqual([s.available, s.state, s.reason], [false, 'in-progress', 'empty']);
});

test('layers missing -> layers-missing', async () => {
  const { r } = make({ caps: { 'Road_Network/wms': cap('Road_Network:Foo_Chainage_Points'), 'Chainage/wms': cap() } });
  assert.equal((await r.getStatus('foo')).reason, 'layers-missing');
});

test('project_table missing -> projects false but still available', async () => {
  const { r } = make({ extras: { project_ready: false } });
  const s = await r.getStatus('foo');
  assert.equal(s.available, true);
  assert.equal(s.features.projects, false);
});

test('warnings: no index and srid 0', async () => {
  const { r } = make({ rows: [...tbl('foo_chainage', ['distance', ['geom', 'POINT', 0]]), ...segsT('foo_seg')], extras: { indexed: false } });
  assert.deepEqual((await r.getStatus('foo')).warnings.sort(), ['no-road-id-index', 'srid-0']);
});

test('static city keeps its static cfg', async () => {
  const stat = { schema: 'kanpur', chainageTable: 'Kanpur.chainage_points', segmentTable: 'Kanpur.knn_chainage_segments_clean' };
  const { r } = make({ staticConfig: { kanpur: stat }, caps: { 'Chainage/wms': cap('Chainage:Kanpur_Chainage_Points', 'Chainage:Kanpur_Chainage_Segments'), 'Road_Network/wms': cap() } });
  assert.equal((await r.getStatus('kanpur')).config, stat);
  assert.deepEqual(await r.resolveChainageCfg('kanpur'), { cfg: stat, discovered: false });
});

test('resolveChainageCfg: static first even when not ready; unknown; not ready; discovered', async () => {
  const stat = { schema: 'kanpur' };
  const { r, calls } = make({ staticConfig: { kanpur: stat }, caps: {} });
  assert.equal((await r.resolveChainageCfg('Kanpur')).cfg, stat);
  assert.equal(calls.sql.length, 0, 'static cfg needs no check');
  assert.deepEqual(await r.resolveChainageCfg('nowhere'), { unknown: true });
  const bad = make({ rows: [] });
  assert.deepEqual(await bad.r.resolveChainageCfg('foo'), { cfg: null });
  const good = make();
  const d = await good.r.resolveChainageCfg('foo');
  assert.equal(d.discovered, true);
  assert.equal(d.cfg.roadIdColumn, 'road_id');
});

test('negative cache is short, positive long', async () => {
  const bad = make({ rows: [] });
  await bad.r.getStatus('foo');
  const n = bad.calls.sql.length;
  bad.tick(10_000); await bad.r.getStatus('foo');
  assert.equal(bad.calls.sql.length, n);
  bad.tick(25_000); await bad.r.getStatus('foo');
  assert.ok(bad.calls.sql.length > n, 'negative result re-checked after 30s');

  const good = make();
  await good.r.getStatus('foo');
  const m = good.calls.sql.length;
  good.tick(4 * 60_000); await good.r.getStatus('foo');
  assert.equal(good.calls.sql.length, m);
  good.tick(2 * 60_000); await good.r.getStatus('foo');
  assert.ok(good.calls.sql.length > m, 'positive result re-checked after 5min');
});

test('single-flight per city', async () => {
  const { r, calls } = make();
  await Promise.all([r.getStatus('foo'), r.getStatus('foo'), r.getStatus('foo')]);
  assert.equal(calls.sql.filter((q) => q.includes('pg_namespace WHERE lower')).length, 1);
});

test('DB and GeoServer failures -> check-failed, no throw, logged, short cache', async () => {
  const errs = [];
  const db = make({ poolErr: true, onError: (c, e) => errs.push(e.message) });
  const s = await db.r.getStatus('foo');
  assert.deepEqual([s.available, s.state, s.reason], [false, 'in-progress', 'check-failed']);
  assert.deepEqual(errs, ['db down']);
  const geo = make({ geoErr: true });
  assert.equal((await geo.r.getStatus('foo')).reason, 'check-failed');
  geo.tick(11_000);
  const n = geo.calls.sql.length;
  await geo.r.getStatus('foo');
  assert.ok(geo.calls.sql.length > n, 'failure retried after ~10s');
});

test('public status never contains table names or config', async () => {
  const { r } = make();
  const pub = r.publicStatus(await r.getStatus('foo'));
  assert.deepEqual(Object.keys(pub).sort(), ['available', 'checkedAt', 'city', 'features', 'layers', 'reason', 'state', 'warnings']);
  assert.ok(!/foo_chainage|foo_seg|"Foo"/.test(JSON.stringify(pub)));
});

test('workspace-scoped capabilities with unprefixed names (real GeoServer shape)', async () => {
  const both = (c) => [`${c}_Chainage_Points`, `${c}_Chainage_Segments`];
  const caps = {
    'Road_Network/wms': cap(...['Agra', 'Ayodhya', 'Ghaziabad', 'Kanpur', 'Shahjahanpur', 'Foo'].flatMap(both)).replace(/<Name>/g, '<Name>'),
    'Chainage/wms': cap('Kanpur_Chainage_Points', 'Kanpur_Chainage_Segments', 'Ghaziabad_Chainage_Points', 'Ghaziabad_Chainage_Segment'),
  };
  const stat = (c) => ({ schema: c, chainageTable: `${c}.a`, segmentTable: `${c}.b` });
  const { r } = make({ caps, staticConfig: { kanpur: stat('kanpur'), ghaziabad: stat('ghaziabad'), agra: stat('agra') } });
  const L = async (c) => (await r.getStatus(c)).layers;
  assert.deepEqual(await L('kanpur'), { roadLayer: 'Chainage:Kanpur_Chainage_Segments', chainageLayer: 'Chainage:Kanpur_Chainage_Points', style: 'Kanpur_Chainage' });
  assert.equal((await L('ghaziabad')).roadLayer, 'Road_Network:Ghaziabad_Chainage_Segments');
  assert.equal((await L('agra')).roadLayer, 'Road_Network:Agra_Chainage_Segments');
  assert.equal((await L('foo')).chainageLayer, 'Road_Network:Foo_Chainage_Points');
});

test('static city (not Kanpur) is gated on a measured missing feature; a failed check never gates; Kanpur never', async () => {
  const stat = { schema: 'foo', chainageTable: 'Foo.foo_chainage', segmentTable: 'Foo.foo_seg' };
  const noProj = make({ staticConfig: { foo: stat }, extras: { project_ready: false } });
  const r1 = await noProj.r.resolveChainageCfg('foo', true);
  assert.equal(r1.cfg, stat);
  assert.deepEqual(r1.features, { view: true, patches: true, projects: false });
  assert.equal((await noProj.r.resolveChainageCfg('foo')).features, undefined, 'no check unless a feature is needed');
  const down = make({ staticConfig: { foo: stat }, poolErr: true });
  assert.equal((await down.r.resolveChainageCfg('foo', true)).features, null, 'failed check -> not gated');
  const k = make({ staticConfig: { kanpur: stat }, extras: { project_ready: false } });
  const rk = await k.r.resolveChainageCfg('kanpur', true);
  assert.equal(rk.features, undefined);
  assert.equal(k.calls.sql.length, 0);
});

test('warnings: patch table without a unique key, narrow user_id', async () => {
  const { r } = make({ extras: { patch_unique: false, narrow_user_id: true } });
  assert.deepEqual((await r.getStatus('foo')).warnings.sort(), ['patch-no-unique-key', 'user-id-narrow']);
});
