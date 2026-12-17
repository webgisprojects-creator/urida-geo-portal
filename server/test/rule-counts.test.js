import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRuleFilters, tally, createRuleCounts } from '../src/services/ruleCounts.js';

const rule = (title, filter) => ({ name: title, title, filter, symbolizers: [{ Polygon: { fill: '#f00', stroke: '#000' } }] });
const legend = (...rules) => ({ Legend: [{ layerName: 'x', rules }] });
const ULU = legend(rule('Residential', "[classify = 'Residential']"), rule('Water Body', "[classify = 'Water Body']"), { title: 'Other', symbolizers: [] });

test('parseRuleFilters: equality rules on one attribute; unfiltered rule ignored', () => {
  assert.deepEqual(parseRuleFilters(ULU), {
    attribute: 'classify', rules: [{ title: 'Residential', value: 'Residential' }, { title: 'Water Body', value: 'Water Body' }],
  });
});

test('parseRuleFilters: non-equality, mixed attributes or garbage -> null', () => {
  assert.equal(parseRuleFilters(legend(rule('a', '[area > 5]'))).attribute, null);
  assert.equal(parseRuleFilters(legend(rule('a', "[classify = 'A']"), rule('b', "[kind = 'B']"))).attribute, null);
  assert.equal(parseRuleFilters(legend(rule('a', "[classify = 'A' AND x = 'y']"))).attribute, null);
  assert.equal(parseRuleFilters({}).attribute, null);
  assert.equal(parseRuleFilters(null).attribute, null);
});

const rules = [{ title: 'Residential', value: 'Residential' }, { title: 'Water', value: 'Water Body' }];
const fc = (...v) => ({ features: v.map((c) => ({ properties: { classify: c } })) });

test('tally: matched, unmatched, null, exact case/spacing', () => {
  const r = tally(fc('Residential', 'Residential', 'Vacant Land', null, 'residential', 'Residential '), 'classify', rules);
  assert.equal(r.total, 6);
  assert.deepEqual(r.counts, { Residential: 2, Water: 0 });
  assert.deepEqual(r.unmatched, { 'Vacant Land': 1, '(empty)': 1, residential: 1, 'Residential ': 1 });
  assert.equal(r.unmatchedTotal, 4);
});

test('tally: empty collection', () => {
  assert.deepEqual(tally({ features: [] }, 'classify', rules), { total: 0, counts: { Residential: 0, Water: 0 }, unmatched: {}, unmatchedTotal: 0 });
});

function make(opts = {}) {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    await new Promise((r) => setTimeout(r, 5));
    return { ok: true, json: async () => (url.includes('GetLegendGraphic') ? ULU : fc('Residential', 'Water Body', 'Vacant Land')) };
  };
  return { urls, svc: createRuleCounts({ baseUrl: 'http://g/geoserver/', fetchImpl, ...opts }) };
}

test('getRuleCounts: shape, URLs, bbox rounding cache, single flight, rules reuse', async () => {
  const { urls, svc } = make();
  const [a, b] = await Promise.all([
    svc.getRuleCounts('Amenities:Kanpur_ULU', [100.4, 200, 300, 400]),
    svc.getRuleCounts('Amenities:Kanpur_ULU', [99.9, 200, 300, 400]),
  ]);
  assert.equal(a, b);
  assert.equal(a.attribute, 'classify');
  assert.deepEqual(a.counts, { Residential: 1, 'Water Body': 1 });
  assert.deepEqual(a.unmatched, { 'Vacant Land': 1 });
  assert.equal(urls.length, 2); // one legend + one WFS
  assert.match(urls[1], /propertyName=classify.*bbox=100,200,300,400,EPSG:3857/);
  await svc.getRuleCounts('Amenities:Kanpur_ULU', [100, 200, 300, 400]);
  assert.equal(urls.length, 2);
  await svc.getRuleCounts('Amenities:Kanpur_ULU', [5000, 200, 6000, 400]);
  assert.equal(urls.length, 3); // legend rules reused
});

test('getRuleCounts: truncated flag at cap; counts TTL expiry', async () => {
  const { svc } = make({ maxFeatures: 3 });
  assert.equal((await svc.getRuleCounts('A:b', null)).truncated, true);
  let t = 0;
  const { urls, svc: s2 } = make({ now: () => t });
  await s2.getRuleCounts('A:b', null);
  t = 11 * 60 * 1000;
  await s2.getRuleCounts('A:b', null);
  assert.equal(urls.length, 4); // legend + WFS, both expired, again
});

test('getRuleCounts: failure -> soft shape, not cached', async () => {
  let fail = true;
  const svc = createRuleCounts({
    baseUrl: 'http://g',
    fetchImpl: async () => { if (fail) throw new Error('down'); return { ok: true, json: async () => ULU }; },
  });
  const r = await svc.getRuleCounts('A:b', null);
  assert.equal(r.attribute, null);
  assert.equal(r.warning, 'geoserver-unavailable');
  fail = false;
  assert.equal((await svc.getRuleCounts('A:b', null)).warning, undefined);
});

test('getRuleCounts: cache cap drops oldest', async () => {
  const { urls, svc } = make({ maxEntries: 1 });
  await svc.getRuleCounts('A:b', [0, 0, 1000, 1000]);
  await svc.getRuleCounts('A:b', [0, 0, 2000, 2000]);
  const n = urls.length;
  await svc.getRuleCounts('A:b', [0, 0, 1000, 1000]);
  assert.equal(urls.length, n + 1);
});

test('whole-layer counts live 10 min, bbox counts 60 s', async () => {
  let t = 0;
  const { urls, svc } = make({ now: () => t });
  await svc.getRuleCounts('A:b', null);
  await svc.getRuleCounts('A:b', [0, 0, 1000, 1000]);
  t = 5 * 60 * 1000;
  await svc.getRuleCounts('A:b', null); // still cached
  await svc.getRuleCounts('A:b', [0, 0, 1000, 1000]); // expired
  assert.equal(urls.length, 4); // legend, whole, bbox, bbox again
});

test('prewarm: polygon layers with data only, sequential, deduped, failures swallowed', async () => {
  let active = 0, maxActive = 0;
  const order = [];
  const svc = createRuleCounts({
    baseUrl: 'http://g',
    fetchImpl: async (url) => {
      active += 1; maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 5));
      active -= 1;
      if (url.includes('GetLegendGraphic')) {
        order.push(decodeURIComponent(url.split('LAYER=')[1]));
        if (url.includes('Bad')) throw new Error('down');
        return { ok: true, json: async () => ULU };
      }
      return { ok: true, json: async () => fc('Residential') };
    },
  });
  await svc.prewarm([
    { layerName: 'A:P1', geometry: 'polygon', hasData: true },
    { layerName: 'A:Pt', geometry: 'point', hasData: true },
    { layerName: 'A:Empty', geometry: 'polygon', hasData: false },
    { layerName: 'A:Bad', geometry: 'polygon', hasData: null },
    { layerName: 'A:P1', geometry: 'polygon', hasData: true },
    { layerName: 'A:P2', geometry: 'polygon', hasData: true },
  ]);
  assert.deepEqual(order, ['A:P1', 'A:Bad', 'A:P2']);
  assert.equal(maxActive, 1);
});
