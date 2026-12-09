import { citySchemaMap } from '../config/cityConfig.js';
import { parseCapabilities, parseHits } from './layerCatalog.js';

const SAFE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const STYLE = 'Kanpur_Chainage';
const REFERENCE_CITY = 'kanpur';
const WORKSPACES = ['Road_Network', 'Chainage'];
const POS_TTL_MS = 5 * 60 * 1000;
const NEG_TTL_MS = 30 * 1000;
const FAIL_TTL_MS = 10 * 1000;

// Layers that do not follow the <city>_chainage_points/segments naming.
const KNOWN_LAYERS = {
  kanpur: ['Chainage:Kanpur_Chainage_Points', 'Chainage:Kanpur_Chainage_Segments'],
  agra: ['Road_Network:Agra_Chainage_Points', 'Road_Network:Agra_Chainage_Segments'],
  ghaziabad: ['Road_Network:Ghaziabad_Chainage_Points', 'Road_Network:Ghaziabad_Chainage_Segments'],
};

// Identifier safe to interpolate; quoted only when not plain lower-case (static-style names stay unquoted).
const part = (s) => {
  if (!SAFE.test(s)) throw new Error('unsafe identifier');
  return s === s.toLowerCase() ? s : `"${s}"`;
};
const qname = (schema, table) => `${part(schema)}.${part(table)}`;

const POINT = /^(MULTI)?POINT$/i;
const LINE = /^(MULTI)?LINESTRING$/i;

export function pickTables(city, rows) {
  const byTable = new Map();
  for (const r of rows) {
    if (!byTable.has(r.relname)) byTable.set(r.relname, { name: r.relname, est: Number(r.reltuples) || 0, cols: new Map() });
    byTable.get(r.relname).cols.set(r.attname, r);
  }
  const best = (cands, conv) => cands.sort((a, b) => (b.name.toLowerCase() === conv) - (a.name.toLowerCase() === conv) || b.est - a.est)[0];
  const all = [...byTable.values()].filter((t) => SAFE.test(t.name));
  const geo = (t) => [...t.cols.values()].filter((c) => c.geomtype);
  const points = all.filter((t) => t.cols.has('road_id') && t.cols.has('distance') && geo(t).some((c) => POINT.test(c.geomtype)));
  // Routes select `geom` from the segment table, so that column name is required.
  const segs = all.filter((t) => t.cols.has('road_id') && t.cols.has('segment_id') && LINE.test(t.cols.get('geom')?.geomtype || ''));
  if (!points.length || !segs.length) return null;
  const p = best(points, `${city}_chainage`);
  const s = best(segs, `${city}_seg`);
  return { points: p, segs: s, srid0: [...geo(p), ...geo(s)].some((c) => Number(c.srid) === 0) };
}

export function createChainageReadiness({
  pool, fetchImpl = (...a) => globalThis.fetch(...a), baseUrl, cityKeys = Object.keys(citySchemaMap),
  staticConfig = {}, now = Date.now, timeoutMs = 10000,
  posTtlMs = POS_TTL_MS, negTtlMs = NEG_TTL_MS, failTtlMs = FAIL_TTL_MS, onError = () => {},
}) {
  const base = String(baseUrl || '').replace(/\/$/, '');
  const cache = new Map(); // city -> { at, ttl, status }
  const inflight = new Map();
  const q = async (sql, params) => (await pool.query(sql, params)).rows;
  const getText = async (url) => {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.text();
  };

  async function dbCheck(city) {
    const stat = staticConfig[city];
    const warnings = [];
    let cfg; let schema; let est = false;
    if (stat) {
      const [r] = await q('SELECT to_regclass($1) AS p, to_regclass($2) AS s', [stat.chainageTable, stat.segmentTable]);
      if (!r.p || !r.s) return { reason: 'no-tables' };
      cfg = stat; schema = stat.schema;
    } else {
      const ns = await q('SELECT nspname FROM pg_namespace WHERE lower(nspname) = lower($1)', [city]);
      if (!ns.length) return { reason: 'no-tables' };
      schema = ns[0].nspname;
      const rows = await q(
        `SELECT c.relname, c.reltuples, a.attname, gc.type AS geomtype, gc.srid
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
           LEFT JOIN geometry_columns gc ON gc.f_table_schema = n.nspname AND gc.f_table_name = c.relname AND gc.f_geometry_column = a.attname
          WHERE n.nspname = $1 AND c.relkind IN ('r','v','m','p','f')`, [schema]);
      const t = pickTables(city, rows);
      if (!t) return { reason: 'no-tables' };
      try {
        cfg = {
          schema: part(schema), chainageTable: qname(schema, t.points.name), segmentTable: qname(schema, t.segs.name),
          roadIdColumn: 'road_id', distanceColumn: 'distance', segmentIdColumn: 'segment_id',
        };
      } catch { return { reason: 'no-tables' }; }
      if (t.srid0) warnings.push('srid-0');
      est = t.points.est > 0 && t.segs.est > 0;
    }
    if (!est) {
      const [r] = await q(`SELECT EXISTS (SELECT 1 FROM ${cfg.chainageTable} LIMIT 1) AS p, EXISTS (SELECT 1 FROM ${cfg.segmentTable} LIMIT 1) AS s`);
      if (!r.p || !r.s) return { reason: 'empty' };
    }
    const sp = part(schema);
    // What the patch/project routes really need (routes/chainage.js): the INSERT columns, jsonb `attributes`, and the
    // unique key that `ON CONFLICT (project_id, user_id, road_id, patch_id)` is matched against. A missing piece would
    // make patch creation fail with a 500 only when someone tries it, so it is reported here as "not ready" instead.
    const [x] = await q(
      `WITH cols AS (
         SELECT c.rel, a.attname::text AS name, a.atttypid, a.atttypmod
           FROM (VALUES ($1::text, 'patch'), ($2::text, 'project')) AS c(t, rel)
           JOIN pg_attribute a ON a.attrelid = to_regclass(c.t) AND a.attnum > 0 AND NOT a.attisdropped),
       ok AS (
         SELECT (SELECT count(*) FROM cols WHERE rel = 'patch' AND name IN ('patch_id','road_id','segment_id','geom','attributes')) = 5
                AND EXISTS (SELECT 1 FROM cols WHERE rel = 'patch' AND name = 'attributes' AND atttypid IN ('jsonb'::regtype, 'json'::regtype)) AS patch_cols,
                (SELECT count(*) FROM cols WHERE rel = 'project' AND name IN ('project_id','user_id','road_id','patch_id','created_at')) = 5 AS project_cols,
                EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = to_regclass($2) AND i.indisunique AND i.indpred IS NULL AND i.indexprs IS NULL
                          AND i.indnatts = 4 AND (SELECT array_agg(a.attname::text ORDER BY a.attname) FROM pg_attribute a
                               WHERE a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)) = ARRAY['patch_id','project_id','road_id','user_id']) AS project_key,
                EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = to_regclass($1) AND i.indisunique) AS patch_unique,
                EXISTS (SELECT 1 FROM cols WHERE rel = 'project' AND name = 'user_id' AND atttypid = 'varchar'::regtype AND atttypmod BETWEEN 5 AND 9) AS narrow_user_id)
       SELECT patch_cols AS patch_ready, (patch_cols AND project_cols AND project_key) AS project_ready, patch_unique, narrow_user_id,
              EXISTS (SELECT 1 FROM pg_index i JOIN pg_class ic ON ic.oid = i.indexrelid JOIN pg_am am ON am.oid = ic.relam
                       WHERE i.indrelid = to_regclass($3) AND am.amname = 'btree'
                         AND i.indkey[0] = (SELECT attnum FROM pg_attribute WHERE attrelid = i.indrelid AND attname = 'road_id')) AS indexed
         FROM ok`,
      [`${sp}.patch_table`, `${sp}.project_table`, cfg.chainageTable]);
    if (x.patch_ready && x.patch_unique === false) warnings.push('patch-no-unique-key');
    if (x.narrow_user_id) warnings.push('user-id-narrow');
    if (!x.indexed) warnings.push('no-road-id-index');
    return { cfg, warnings, patches: !!x.patch_ready, projects: !!x.project_ready };
  }

  async function geoCheck(city) {
    const results = await Promise.allSettled(WORKSPACES.map(async (ws) =>
      parseCapabilities((await getText(`${base}/${ws}/wms?service=WMS&version=1.1.1&request=GetCapabilities`))
        // workspace-scoped capabilities list bare names; parseCapabilities needs <ws>:<name>
        .replace(/<Name>\s*([^<\s:]+)\s*<\/Name>/g, `<Name>${ws}:$1</Name>`))));
    const names = results.flatMap((r) => (r.status === 'fulfilled' ? r.value.map((l) => l.layerName) : []));
    const known = KNOWN_LAYERS[city] || [];
    const find = (suffix, k) => names
      .filter((n) => n === known[k] || ((l) => l.startsWith(`${city}_`) && l.includes('chainage') && suffix.test(l))(n.split(':')[1].toLowerCase()))
      .sort((a, b) => (b === known[k]) - (a === known[k]))[0] || null;
    const chainageLayer = find(/points?$/, 0);
    const roadLayer = find(/segments?$/, 1);
    if (!chainageLayer || !roadLayer) {
      // A failed workspace fetch means we cannot say "missing", only "unknown".
      if (results.some((r) => r.status === 'rejected')) throw new Error('GeoServer capabilities unavailable');
      return null;
    }
    for (const l of [chainageLayer, roadLayer]) {
      const hits = parseHits(await getText(`${base}/wfs?service=WFS&version=1.1.0&request=GetFeature&typeName=${encodeURIComponent(l)}&resultType=hits`));
      if (hits === null) throw new Error('GeoServer hits unknown');
      if (hits === 0) return { empty: true };
    }
    return { roadLayer, chainageLayer, style: STYLE };
  }

  async function compute(city) {
    const checkedAt = new Date(now()).toISOString();
    const out = (reason, extra = {}) => ({
      city, available: false, state: 'in-progress', reason, features: { view: false, patches: false, projects: false },
      config: null, layers: null, warnings: [], checkedAt, ...extra,
    });
    try {
      const db = await dbCheck(city);
      if (db.reason) return out(db.reason);
      const layers = await geoCheck(city);
      const features = { view: true, patches: db.patches, projects: db.projects };
      if (!layers) return out('layers-missing', { features, config: db.cfg, warnings: db.warnings });
      if (layers.empty) return out('empty', { features, config: db.cfg, warnings: db.warnings });
      return { city, available: true, state: 'ready', reason: null, features, config: db.cfg, layers, warnings: db.warnings, checkedAt };
    } catch (err) {
      onError(city, err);
      return out('check-failed');
    }
  }

  function getStatus(city) {
    city = String(city || '').toLowerCase();
    const c = cache.get(city);
    if (c && now() - c.at < c.ttl) return Promise.resolve(c.status);
    if (!inflight.has(city)) {
      inflight.set(city, compute(city).then((status) => {
        const ttl = status.reason === 'check-failed' ? failTtlMs : status.available ? posTtlMs : negTtlMs;
        cache.set(city, { at: now(), ttl, status });
        return status;
      }).finally(() => inflight.delete(city)));
    }
    return inflight.get(city);
  }

  // Static cfg is authoritative and never gated; otherwise the discovered cfg once the city is ready.
  // Returns { cfg } , { cfg: null } (not ready) or { unknown: true }.
  // `needFeatures`: the caller will use patches/projects. A static city (other than the Kanpur reference, which is
  // never gated) then also gets its measured features, but only when the check succeeded: a failed check must not block.
  async function resolveChainageCfg(city, needFeatures = false) {
    city = String(city || '').toLowerCase();
    if (staticConfig[city]) {
      if (!needFeatures || city === REFERENCE_CITY) return { cfg: staticConfig[city], discovered: false };
      const s = await getStatus(city);
      return { cfg: staticConfig[city], discovered: false, features: s.available ? s.features : null };
    }
    if (!cityKeys.includes(city)) return { unknown: true };
    const s = await getStatus(city);
    return s.available ? { cfg: s.config, discovered: true, features: s.features } : { cfg: null };
  }

  const publicStatus = ({ city, available, state, reason, features, layers, warnings, checkedAt }) =>
    ({ city, available, state, reason, features, layers, warnings, checkedAt });

  return { getStatus, resolveChainageCfg, publicStatus };
}
