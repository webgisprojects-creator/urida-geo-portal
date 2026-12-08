#!/usr/bin/env node
// Read-only health check of the GeoServer layers the portal uses (Amenities workspace).
// For every layer it checks: bbox inside Uttar Pradesh, feature count, that the layer really
// paints at its first feature through WMS, and through GWC (the tile cache the portal uses).
// It would have caught the Kanpur ULU (wrong declared srs -> blank map) and the culvert GWC 400.
//
//   node scripts/geoserver-layer-health.mjs [baseUrl] [--city kanpur] [--workspace Amenities]
//   baseUrl defaults to GEOSERVER_PROXY_TARGET or http://127.0.0.1:8060/geoserver. Exit 1 if any layer is not OK.
import { parseCapabilities, bboxHealth } from '../server/src/services/layerCatalog.js';

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : null; };
const base = (args.find((a) => /^https?:/.test(a)) || process.env.GEOSERVER_PROXY_TARGET || 'http://127.0.0.1:8060/geoserver').replace(/\/$/, '');
const workspace = opt('workspace') || 'Amenities';
const city = (opt('city') || '').toLowerCase();
if (/^https:/.test(base)) process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'; // internal GeoServer with its own certificate

const get = async (url, ms = 60000) => {
  const res = await fetch(url, { signal: AbortSignal.timeout(ms) });
  return { status: res.status, buf: Buffer.from(await res.arrayBuffer()) };
};
const R = 6378137;
const toMerc = (lon, lat) => [R * (lon * Math.PI) / 180, R * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))];
const tileBox = (lon, lat, z) => {
  const n = 2 ** z, size = (2 * Math.PI * R) / n, [mx, my] = toMerc(lon, lat);
  const x = Math.floor((mx + Math.PI * R) / size), y = Math.floor((Math.PI * R - my) / size);
  const minx = -Math.PI * R + x * size, maxy = Math.PI * R - y * size;
  return [minx, maxy - size, minx + size, maxy].join(',');
};
const q = (o) => Object.entries(o).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');

const caps = await get(`${base}/wms?service=WMS&version=1.1.1&request=GetCapabilities`, 120000);
const layers = parseCapabilities(caps.buf.toString('utf8')).filter((l) => l.workspace === workspace && (!city || l.name.toLowerCase().startsWith(`${city}_`)));
let reference = null; // size of a transparent tile: the same request far away from any data

const check = async (l) => {
  const out = { layer: l.layerName, problems: [] };
  if (bboxHealth(l.bbox) !== 'ok') out.problems.push('bbox outside Uttar Pradesh (wrong srs or stale bounds)');
  const hits = await get(`${base}/wfs?${q({ service: 'WFS', version: '1.1.0', request: 'GetFeature', typeName: l.layerName, resultType: 'hits' })}`);
  out.count = Number((hits.buf.toString().match(/numberOfFeatures="(\d+)"/) || [])[1]);
  if (!Number.isFinite(out.count)) { out.problems.push('feature count not readable'); return out; }
  if (out.count === 0) { out.problems.push('no data'); return out; }
  const one = await get(`${base}/wfs?${q({ service: 'WFS', version: '1.1.0', request: 'GetFeature', typeName: l.layerName, outputFormat: 'application/json', maxFeatures: 1, srsName: 'EPSG:4326' })}`);
  let pt;
  try {
    const g = JSON.parse(one.buf.toString()).features?.[0]?.geometry;
    let c = g.coordinates;
    while (Array.isArray(c[0])) c = c[0]; // first vertex of a point, line or polygon
    pt = [Number(c[0]), Number(c[1])];
  } catch { out.problems.push('first feature unreadable'); return out; }
  const wms = (bbox) => get(`${base}/${workspace}/wms?${q({ service: 'WMS', version: '1.1.1', request: 'GetMap', layers: l.layerName, styles: '', bbox, width: 256, height: 256, srs: 'EPSG:3857', format: 'image/png', transparent: 'true' })}`);
  if (reference === null) reference = (await wms('0,0,1000,1000')).buf.length;
  const z = 15, box = tileBox(pt[0], pt[1], z);
  const w = await wms(box);
  if (w.status !== 200 || w.buf.length <= reference + 20) out.problems.push('WMS draws nothing at its own first feature');
  const g = await get(`${base}/gwc/service/wms?${q({ service: 'WMS', version: '1.1.1', request: 'GetMap', layers: l.layerName, bbox: box, width: 256, height: 256, srs: 'EPSG:3857', format: 'image/png', transparent: 'true', tiled: 'true' })}`);
  if (g.status !== 200) out.problems.push(`GWC answers ${g.status} (tile cache broken for this layer)`);
  else if (w.buf.length > reference + 20 && g.buf.length <= 600) out.problems.push('GWC tile is blank where WMS draws (stale GWC extent or cache)');
  return out;
};

const results = [];
for (const l of layers) results.push(await check(l)); // one at a time: GeoServer is small
const bad = results.filter((r) => r.problems.length);
for (const r of results) console.log(`${r.problems.length ? 'PROBLEM' : 'ok     '} ${r.layer}${Number.isFinite(r.count) ? ` (${r.count})` : ''}${r.problems.length ? ' - ' + r.problems.join('; ') : ''}`);
console.log(`\n${results.length} layers checked, ${bad.length} with problems`);
process.exit(bad.length ? 1 : 0);
