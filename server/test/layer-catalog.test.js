import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseCapabilities, classifyLayer, humanizeLabel, bboxHealth, createLayerCatalog, layerCatalog,
} from '../src/services/layerCatalog.js';
import { isKnownGeoserverLayer } from '../src/utils/knownGeoserverLayers.js';

const CITIES = ['kanpur', 'saharanpur', 'prayagraj', 'moradabad', 'agra', 'agra_cantt'];
const lyr = (n, bb = '80.2 26.3 80.5 26.6') => {
  const [a, b, c, d] = bb.split(' ');
  return `<Layer queryable="1"><Name>${n}</Name><Title>x</Title><LatLonBoundingBox minx="${a}" miny="${b}" maxx="${c}" maxy="${d}"/></Layer>`;
};
const XML = `<WMT_MS_Capabilities><Capability><Layer><Title>root</Title>
${lyr('Amenities:Kanpur_Bus_Stop')}${lyr('Amenities:Kanpur_Bridge_Culvert_AMRUT')}${lyr('Amenities:Kanpur_Bus_Stop_Point_AMRUT')}
${lyr('Amenities:Bridge_AMRUT')}${lyr('Other:Kanpur_Secret')}${lyr('Amenities:Agra_Atm', '76.512 0.0002 76.513 0.0003')}
</Layer></Capability></WMT_MS_Capabilities>`;

test('parseCapabilities reads workspace, name and bbox', () => {
  const l = parseCapabilities(XML);
  assert.equal(l.length, 6);
  assert.deepEqual(l[0], { workspace: 'Amenities', name: 'Kanpur_Bus_Stop', layerName: 'Amenities:Kanpur_Bus_Stop', bbox: [80.2, 26.3, 80.5, 26.6] });
});

test('classifyLayer', () => {
  const c = (name) => classifyLayer({ workspace: 'Amenities', name }, CITIES);
  assert.deepEqual(c('Kanpur_Bridge_Culvert_AMRUT'), { city: 'kanpur', group: 'amrut', thing: 'Bridge_Culvert' });
  assert.deepEqual(c('Saharanpur_bus_stop_AMRUT'), { city: 'saharanpur', group: 'amrut', thing: 'bus_stop' });
  assert.equal(c('Prayagraj_Under_Pass_AMRUT').thing, 'Under_Pass');
  assert.equal(c('Saharanpur_culverts_AMRUT').thing, 'culverts');
  assert.deepEqual(c('Bridge_AMRUT'), { city: null, group: 'amrut', thing: 'Bridge' });
  assert.deepEqual(c('Kanpur_Bus_Stop'), { city: 'kanpur', group: 'amenity', thing: 'Bus_Stop' });
  assert.equal(c('Kanpur_Bus_Stop_Point_AMRUT').thing, 'Bus_Stop_Point');
  assert.equal(c('Moradabad_Centeral_Gov').thing, 'Centeral_Gov');
  assert.equal(c('Agra_Cantt_Atm').city, 'agra_cantt'); // longest prefix wins
  assert.equal(c('Agra_Atm').city, 'agra');
  assert.equal(c('Agrapark_Atm').city, null); // needs the underscore boundary
});

test('humanizeLabel', () => {
  const t = {
    Bus_Stop: 'Bus Stop', bus_stop: 'Bus Stop', Bus_Stand: 'Bus Stop', Bus_Stops: 'Bus Stop', Bus_Stop_Point: 'Bus Stop',
    Community_Toilet: 'Community Toilet', Public_Toilet: 'Public Toilet', Bridge_Culvert: 'Bridge & Culvert',
    culverts: 'Culvert', Under_Pass: 'Underpass', Underpass: 'Underpass', Fire_Station: 'Fire Station',
    Communication_Tower: 'Communication Tower', ULU: 'ULU', Centeral_Gov: 'Central Gov', Weird_Thing_X: 'Weird Thing X',
  };
  for (const [k, v] of Object.entries(t)) assert.equal(humanizeLabel(k), v, k);
});

test('bboxHealth', () => {
  assert.equal(bboxHealth([76.512, 0.0002, 76.513, 0.0003]), 'suspect');
  assert.equal(bboxHealth([80.2, 26.3, 80.5, 26.6]), 'ok');
  assert.equal(bboxHealth(null), 'suspect');
});

const res = (body, ok = true) => ({ ok, status: ok ? 200 : 500, text: async () => body });
const fakeFetch = (over = {}) => {
  const calls = [];
  const f = async (url) => {
    calls.push(url);
    if (over.caps && url.includes('GetCapabilities')) return over.caps(url);
    if (url.includes('GetCapabilities')) return res(XML);
    if (url.includes('DescribeFeatureType')) return over.desc ? over.desc(url) : res('<element type="gml:MultiPointPropertyType"/>');
    return over.hits ? over.hits(url) : res('<wfs:FeatureCollection numberOfFeatures="3"/>');
  };
  f.calls = calls;
  return f;
};
const mk = (f, extra = {}) => createLayerCatalog({ baseUrl: 'http://gs/geoserver/', fetchImpl: f, cityKeys: CITIES, ...extra });

test('catalog success: groups, labels, ids, unassigned, allowed workspaces only', async () => {
  const cat = mk(fakeFetch());
  const { layers, warnings } = await cat.getCatalog('Kanpur');
  assert.deepEqual(layers.map((l) => [l.group, l.label]), [['amenity', 'Bus Stop'], ['amrut', 'Bridge & Culvert'], ['amrut', 'Bus Stop']]);
  const bc = layers.find((l) => l.combined);
  assert.equal(bc.id, 'amenities_kanpur_bridge_culvert_amrut');
  assert.deepEqual(layers.map((l) => l.key), ['bus_stop', 'bridge_culvert', 'bus_stop']);
  assert.deepEqual([bc.geometry, bc.count, bc.hasData, bc.health], ['point', 3, true, 'ok']);
  assert.ok(warnings.includes('unassigned:Amenities:Bridge_AMRUT'));
  assert.deepEqual([...cat.getDiscoveredLayerSet()].filter((n) => !n.startsWith('Amenities:')), []);
  assert.ok(!cat.getDiscoveredLayerSet().has('Other:Kanpur_Secret'));
});

test('GeoServer down: empty + warning; later failure serves last good', async () => {
  let t = 0;
  const down = mk(fakeFetch({ caps: () => res('', false) }), { now: () => t });
  assert.deepEqual(await down.getCatalog('kanpur'), { layers: [], warnings: ['geoserver-unavailable'] });

  let fail = false;
  const f = fakeFetch({ caps: () => (fail ? res('', false) : res(XML)) });
  const cat = mk(f, { now: () => t });
  assert.equal((await cat.getCatalog('kanpur')).layers.length, 3);
  fail = true;
  t = 11 * 60 * 1000;
  const r = await cat.getCatalog('kanpur');
  assert.equal(r.layers.length, 3);
  assert.ok(r.warnings.includes('geoserver-stale'));
});

test('single flight: concurrent calls fetch capabilities once', async () => {
  const f = fakeFetch();
  const cat = mk(f);
  await Promise.all([cat.getCatalog('kanpur'), cat.getCatalog('agra')]);
  assert.equal(f.calls.filter((u) => u.includes('GetCapabilities')).length, 1);
});

test('geometry/count failures degrade to unknown', async () => {
  const cat = mk(fakeFetch({ desc: () => res('', false), hits: () => { throw new Error('boom'); } }));
  const { layers } = await cat.getCatalog('kanpur');
  assert.equal(layers.length, 3);
  for (const l of layers) assert.deepEqual([l.geometry, l.count, l.hasData], ['unknown', null, null]);
});

test('allowlist: config layer stays known, arbitrary name stays unknown, discovered names added', async () => {
  assert.equal(isKnownGeoserverLayer('Amenities:Agra_Bus_Stop'), true);
  assert.equal(isKnownGeoserverLayer('Evil:Anything'), false);
  const orig = globalThis.fetch;
  globalThis.fetch = fakeFetch();
  try { await layerCatalog.warm(); } finally { globalThis.fetch = orig; }
  assert.ok(layerCatalog.getDiscoveredLayerSet().size > 0);
  assert.equal(isKnownGeoserverLayer('Amenities:Kanpur_Bridge_Culvert_AMRUT'), true);
  assert.equal(isKnownGeoserverLayer('Amenities:Agra_Bus_Stop'), true);
  assert.equal(isKnownGeoserverLayer('Evil:Anything'), false);
});
