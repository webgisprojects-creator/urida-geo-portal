import { useEffect, useMemo, useState } from "react";

const TTL_MS = 10 * 60 * 1000;

export const isCatalogEnabled = () => {
  try {
    if (typeof localStorage !== "undefined" && localStorage.getItem("urida:layerCatalog") === "off") return false;
  } catch { /* storage blocked: treat as enabled */ }
  return process.env.REACT_APP_LAYER_CATALOG !== "off";
};

// Catalog AMRUT layers (with data) replace the legacy config entries; otherwise config is used unchanged.
export function resolveLcluLayers(cfg, catalog) {
  const listed = isCatalogEnabled() && Array.isArray(catalog?.layers)
    ? catalog.layers.filter((l) => l && l.group === "amrut" && l.id && l.layerName)
    : [];
  const amrut = listed.filter((l) => l.hasData !== false);
  if (!listed.length) {
    const legacy = cfg?.LCLUClassifications || {};
    return { ids: Object.keys(legacy), layerNameById: { ...legacy }, labelById: {}, geometryById: {}, keyById: {}, source: "config" };
  }
  const info = { ids: [], layerNameById: {}, labelById: {}, geometryById: {}, keyById: {}, source: "catalog", heading: "AMRUT" };
  amrut.forEach((l) => {
    info.ids.push(l.id);
    info.layerNameById[l.id] = l.layerName;
    info.labelById[l.id] = l.label;
    info.geometryById[l.id] = l.geometry;
    info.keyById[l.id] = l.key;
  });
  return info;
}

// Components rendered without the prop (e.g. DSS) behave exactly as before.
export const getLcluInfo = (info, cfg) => info || resolveLcluLayers(cfg, null);

// Changes when the layer set or any geometry changes, so MapContainer swaps its LCLU layers.
export const lcluSig = (info) => (info?.source === "catalog" ? info.ids.map((id) => `${id}:${info.geometryById[id]}`).join("|") : "config");

const memory = new Map(); // city -> { at, catalog }

function readCache(city) {
  const hit = memory.get(city);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.catalog;
  try {
    const raw = JSON.parse(sessionStorage.getItem(`urida:layerCatalog:${city}`) || "null");
    if (raw && Date.now() - raw.at < TTL_MS) { memory.set(city, raw); return raw.catalog; }
  } catch { /* ignore */ }
  return null;
}

export function useLayerCatalog(city) {
  const [state, setState] = useState(() => ({ city, catalog: isCatalogEnabled() ? readCache(city) : null }));
  useEffect(() => {
    if (!city || !isCatalogEnabled()) return undefined;
    const cached = readCache(city);
    if (cached) { setState({ city, catalog: cached }); return undefined; }
    const ctrl = new AbortController();
    fetch(`/api/layer-catalog/${encodeURIComponent(city)}`, { credentials: "include", signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((catalog) => {
        if (!catalog || !Array.isArray(catalog.layers)) return;
        const rec = { at: Date.now(), catalog };
        memory.set(city, rec);
        try { sessionStorage.setItem(`urida:layerCatalog:${city}`, JSON.stringify(rec)); } catch { /* quota */ }
        setState({ city, catalog });
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, [city]);
  return { catalog: state.city === city ? state.catalog : null, loading: !state.catalog };
}

export function useLcluLayers(city, cfg) {
  const { catalog } = useLayerCatalog(city);
  return useMemo(() => resolveLcluLayers(cfg, catalog), [cfg, catalog]);
}
