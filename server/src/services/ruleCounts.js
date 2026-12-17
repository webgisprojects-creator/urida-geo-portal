import { createLimiter } from '../utils/concurrencyLimiter.js';

export const MAX_FEATURES = 200000;
const EQ = /^\[\s*(\w+)\s*=\s*'((?:[^']|'')*)'\s*\]$/;

// -> { attribute, rules: [{ title, value }] }; attribute null unless every filtered rule is `[attr = 'v']` on ONE attribute.
export function parseRuleFilters(legendJson) {
  const raw = legendJson?.Legend?.[0]?.rules;
  const none = { attribute: null, rules: [] };
  if (!Array.isArray(raw)) return none;
  const rules = [];
  let attribute = null;
  for (const r of raw) {
    if (r.filter == null || r.filter === '') continue; // ELSE / unfiltered rules do not count
    const m = EQ.exec(String(r.filter));
    if (!m || (attribute && attribute !== m[1])) return none;
    attribute = m[1];
    rules.push({ title: String(r.title || r.name), value: m[2].replace(/''/g, "'") });
  }
  return rules.length ? { attribute, rules } : none;
}

// Exact-match tally; rules with no features still appear with 0.
export function tally(fc, attribute, rules) {
  const counts = Object.fromEntries(rules.map((r) => [r.title, 0]));
  const titleOf = new Map(rules.map((r) => [r.value, r.title]));
  const unmatched = {};
  let unmatchedTotal = 0;
  const feats = fc?.features || [];
  for (const f of feats) {
    const v = f?.properties?.[attribute];
    const t = v == null ? undefined : titleOf.get(String(v));
    if (t !== undefined) counts[t] += 1;
    else {
      const k = v == null ? '(empty)' : String(v);
      unmatched[k] = (unmatched[k] || 0) + 1;
      unmatchedTotal += 1;
    }
  }
  return { total: feats.length, counts, unmatched, unmatchedTotal };
}

const soft = (layer, now, warning) => ({
  layer, attribute: null, total: 0, counts: {}, unmatched: {}, unmatchedTotal: 0, truncated: false,
  generatedAt: new Date(now()).toISOString(), ...(warning ? { warning } : {}),
});

export function createRuleCounts({
  baseUrl, fetchImpl = (...a) => globalThis.fetch(...a), now = Date.now, timeoutMs = 20000,
  rulesTtlMs = 10 * 60 * 1000, wholeTtlMs = 10 * 60 * 1000, countsTtlMs = 60 * 1000, maxEntries = 200, maxFeatures = MAX_FEATURES,
}) {
  const base = String(baseUrl || '').replace(/\/$/, '');
  const limiter = createLimiter(2);
  const rulesCache = new Map(); // layer -> { at, parsed }
  const countsCache = new Map(); // key -> { at, body }; insertion order = age
  const inflight = new Map();

  const getJson = (url) => limiter(async () => {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  });

  async function getRules(layer) {
    const c = rulesCache.get(layer);
    if (c && now() - c.at < rulesTtlMs) return c.parsed;
    const parsed = parseRuleFilters(await getJson(
      `${base}/wms?REQUEST=GetLegendGraphic&VERSION=1.0.0&FORMAT=application/json&LAYER=${encodeURIComponent(layer)}`));
    rulesCache.set(layer, { at: now(), parsed });
    return parsed;
  }

  async function compute(layer, bbox) {
    const { attribute, rules } = await getRules(layer);
    if (!attribute) return soft(layer, now);
    let url = `${base}/wfs?service=WFS&version=1.1.0&request=GetFeature&typeName=${encodeURIComponent(layer)}`
      + `&propertyName=${encodeURIComponent(attribute)}&outputFormat=application/json&srsName=EPSG:3857&maxFeatures=${maxFeatures}`;
    if (bbox) url += `&bbox=${bbox.join(',')},EPSG:3857`;
    const fc = await getJson(url);
    return {
      layer, attribute, ...tally(fc, attribute, rules),
      truncated: (fc?.features?.length || 0) >= maxFeatures, generatedAt: new Date(now()).toISOString(),
    };
  }

  return {
    // Sequential on purpose (GeoServer is slow on these); failures are swallowed.
    async prewarm(catalogLayers) {
      const seen = new Set();
      for (const l of catalogLayers || []) {
        if (l.geometry !== 'polygon' || l.hasData === false || seen.has(l.layerName)) continue;
        seen.add(l.layerName);
        await this.getRuleCounts(l.layerName, null).catch(() => {});
      }
    },
    // Never throws: failures become the soft shape (200, attribute null, warning).
    async getRuleCounts(layer, bbox) {
      const rb = bbox ? bbox.map((n) => Math.round(n / 100) * 100) : null;
      const key = `${layer}|${rb ? rb.join(',') : ''}`;
      const hit = countsCache.get(key);
      if (hit && now() - hit.at < (rb ? countsTtlMs : wholeTtlMs)) return hit.body;
      if (!inflight.has(key)) {
        inflight.set(key, compute(layer, rb).then((body) => {
          countsCache.delete(key);
          countsCache.set(key, { at: now(), body });
          if (countsCache.size > maxEntries) countsCache.delete(countsCache.keys().next().value);
          return body;
        }).finally(() => inflight.delete(key)));
      }
      try {
        return await inflight.get(key);
      } catch {
        return soft(layer, now, 'geoserver-unavailable');
      }
    },
  };
}

export const ruleCounts = createRuleCounts({
  baseUrl: process.env.GEOSERVER_PROXY_TARGET || 'http://localhost:8080/geoserver',
});
