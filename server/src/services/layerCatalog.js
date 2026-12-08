import { createLimiter } from '../utils/concurrencyLimiter.js';
import { citySchemaMap } from '../config/cityConfig.js';

const attr = (s, n) => (s.match(new RegExp(`\\b${n}="([^"]*)"`)) || [])[1];

export function parseCapabilities(xml) {
  const out = [];
  // Layers nest, so split on the opening tag; each chunk's first Name/bbox belong to its own layer.
  for (const chunk of String(xml).split(/<Layer\b/).slice(1)) {
    const full = (chunk.match(/<Name>\s*([^<\s]+)\s*<\/Name>/) || [])[1];
    if (!full || !full.includes(':')) continue;
    const i = full.indexOf(':');
    const bb = chunk.match(/<LatLonBoundingBox\b[^>]*>/);
    const bbox = bb ? ['minx', 'miny', 'maxx', 'maxy'].map((k) => Number(attr(bb[0], k))) : null;
    out.push({ workspace: full.slice(0, i), name: full.slice(i + 1), layerName: full, bbox: bbox && bbox.every(Number.isFinite) ? bbox : null });
  }
  return out;
}

export function classifyLayer({ name }, cityKeys) {
  const lower = name.toLowerCase();
  let city = null;
  for (const k of cityKeys) {
    const key = k.toLowerCase();
    if (lower.startsWith(key + '_') && (!city || key.length > city.length)) city = key;
  }
  const group = /_amrut$/i.test(name) ? 'amrut' : 'amenity';
  const thing = (city ? name.slice(city.length + 1) : name).replace(/_AMRUT$/i, '');
  return { city, group, thing };
}

const SYNONYMS = {
  bus_stand: 'Bus Stop', bus_stops: 'Bus Stop', bus_stop_point: 'Bus Stop',
  under_pass: 'Underpass', underpass: 'Underpass', culverts: 'Culvert',
  centeral_gov: 'Central Gov', centeral_govt: 'Central Gov', central_govt: 'Central Gov',
};
const ACRONYMS = new Set(['ulu', 'lclu', 'stp', 'wtp', 'atm']);
const CONCEPTS = new Set(['bridge', 'culvert', 'culverts', 'flyover', 'underpass']);
const title = (w) => (ACRONYMS.has(w) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1));

export function humanizeLabel(thing) {
  const key = String(thing).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
  if (SYNONYMS[key]) return SYNONYMS[key];
  const words = key.split('_').filter(Boolean);
  if (words.length === 2 && words.every((w) => CONCEPTS.has(w))) {
    return words.map((w) => humanizeLabel(w)).join(' & ');
  }
  return words.map(title).join(' ');
}

// Only "outside Uttar Pradesh" counts as suspect: tiny extents are legitimate for 1-2 features.
export function bboxHealth(bbox) {
  if (!bbox || bbox.length !== 4 || !bbox.every(Number.isFinite)) return 'suspect';
  const [minx, miny, maxx, maxy] = bbox;
  const inUp = (x, y) => x >= 76.5 && x <= 85.5 && y >= 23 && y <= 31.5;
  return inUp(minx, miny) && inUp(maxx, maxy) ? 'ok' : 'suspect';
}

export function parseGeometry(xml) {
  const m = String(xml).match(/type="gml:(\w+PropertyType)"/);
  if (!m) return 'unknown';
  if (/Point/.test(m[1])) return 'point';
  if (/LineString|Curve/.test(m[1])) return 'line';
  if (/Polygon|Surface/.test(m[1])) return 'polygon';
  return 'unknown';
}

export function parseHits(xml) {
  const m = String(xml).match(/numberOfFeatures="(\d+)"|numberMatched="(\d+)"/);
  return m ? Number(m[1] ?? m[2]) : null;
}

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
const FAIL_RETRY_MS = 30 * 1000;
const DETAIL_FAIL_TTL_MS = 60 * 1000;

export function createLayerCatalog({
  baseUrl, fetchImpl = (...a) => globalThis.fetch(...a), cityKeys = Object.keys(citySchemaMap),
  allowedWorkspaces = ['Amenities'], ttlMs = 10 * 60 * 1000, now = Date.now, timeoutMs = 10000,
}) {
  const base = String(baseUrl || '').replace(/\/$/, '');
  const limiter = createLimiter(4);
  let good = null; // { at, layers }
  let failedAt = 0;
  let inflight = null;
  const details = new Map(); // layerName -> { at, ttl, geometry, count }

  const getText = async (url) => {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.text();
  };

  async function refreshCaps() {
    try {
      const xml = await getText(`${base}/wms?service=WMS&version=1.1.1&request=GetCapabilities`);
      const layers = parseCapabilities(xml).filter((l) => allowedWorkspaces.includes(l.workspace));
      if (!layers.length) throw new Error('no layers parsed');
      good = { at: now(), layers };
      failedAt = 0;
    } catch {
      failedAt = now();
    }
  }

  async function loadCaps() {
    if (good && now() - good.at < ttlMs) return;
    if (failedAt && now() - failedAt < FAIL_RETRY_MS) return; // back off after a failure
    inflight ??= refreshCaps().finally(() => { inflight = null; });
    await inflight;
  }

  async function getDetails(layerName) {
    const d = details.get(layerName);
    if (d && now() - d.at < d.ttl) return d;
    const q = encodeURIComponent(layerName);
    const [geometry, count] = await Promise.all([
      limiter(() => getText(`${base}/wfs?service=WFS&version=1.1.0&request=DescribeFeatureType&typeName=${q}`)).then(parseGeometry, () => 'unknown'),
      limiter(() => getText(`${base}/wfs?service=WFS&version=1.1.0&request=GetFeature&typeName=${q}&resultType=hits`)).then(parseHits, () => null),
    ]);
    const fresh = { at: now(), ttl: geometry === 'unknown' || count === null ? DETAIL_FAIL_TTL_MS : ttlMs, geometry, count };
    details.set(layerName, fresh);
    return fresh;
  }

  return {
    async getCatalog(city) {
      await loadCaps();
      if (!good) return { layers: [], warnings: ['geoserver-unavailable'] };
      const warnings = failedAt ? ['geoserver-stale'] : [];
      const want = String(city).toLowerCase();
      const mine = [];
      for (const l of good.layers) {
        const c = classifyLayer(l, cityKeys);
        if (!c.city) warnings.push(`unassigned:${l.layerName}`);
        else if (c.city === want) mine.push({ l, c });
      }
      const layers = await Promise.all(mine.map(async ({ l, c }) => {
        const d = await getDetails(l.layerName);
        const label = humanizeLabel(c.thing);
        return {
          id: slug(l.layerName), layerName: l.layerName, workspace: l.workspace, name: l.name,
          group: c.group, label, key: slug(label), combined: label.includes(' & '), bbox: l.bbox, health: bboxHealth(l.bbox),
          geometry: d.geometry, count: d.count, hasData: d.count === null ? null : d.count > 0,
        };
      }));
      layers.sort((a, b) => a.group.localeCompare(b.group) || a.label.localeCompare(b.label));
      return { layers, warnings };
    },
    getDiscoveredLayerSet: () => new Set(good ? good.layers.map((l) => l.layerName) : []),
    warm: loadCaps,
  };
}

// Shared instance used by the route and the tile allowlist.
export const layerCatalog = createLayerCatalog({
  baseUrl: process.env.GEOSERVER_PROXY_TARGET || 'http://localhost:8080/geoserver',
});
export const getDiscoveredLayerSet = () => layerCatalog.getDiscoveredLayerSet();
