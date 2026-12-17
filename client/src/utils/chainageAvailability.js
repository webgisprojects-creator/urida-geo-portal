import { useEffect, useState } from "react";
import { chainageCityConfig } from "../assets/configs/chainageCityConfig";

// Static config = FALLBACK only. The server's /api/chainage-status/:city is the
// live source so a new city turns on with no code edit.
export function isChainageAvailable(city) {
  return !!chainageCityConfig[String(city || "").toLowerCase()];
}

export function chainageUnavailableMessage(city, reason) {
  const c = city || "this city";
  switch (reason) {
    case "empty":
      return `Chainage data for ${c} is being loaded.`;
    case "layers-missing":
      return `The chainage map layers for ${c} are being published.`;
    case "check-failed":
      return "Chainage could not be checked right now. Please try again in a moment.";
    default:
      return `Chainage is in progress for ${c}. You can continue using other map features.`;
  }
}

const READY_TTL = 5 * 60 * 1000;
const WAIT_TTL = 15 * 1000;
const cache = new Map(); // key -> { at, ttl, value }
const inflight = new Map();
const listeners = new Set();

export function _resetChainageStatusCache() {
  cache.clear();
  inflight.clear();
}

function fallbackStatus(city) {
  const ok = isChainageAvailable(city);
  return {
    city, available: ok, state: ok ? "ready" : "in-progress", reason: "check-failed",
    features: { view: ok, patches: ok, projects: ok }, layers: null, warnings: [],
    fallback: true,
  };
}

export function fetchChainageStatus(city) {
  const key = String(city || "").toLowerCase();
  if (!key) return Promise.resolve(fallbackStatus(city));
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < hit.ttl) return Promise.resolve(hit.value);
  if (inflight.has(key)) return inflight.get(key);
  const p = (async () => {
    let value;
    let ttl = WAIT_TTL;
    try {
      const res = await fetch(`/api/chainage-status/${encodeURIComponent(key)}`, { credentials: "include" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      if (!body || typeof body.available !== "boolean") throw new Error("bad body");
      value = body;
      if (body.available) ttl = READY_TTL;
    } catch {
      value = fallbackStatus(key);
    }
    cache.set(key, { at: Date.now(), ttl, value });
    inflight.delete(key);
    listeners.forEach((l) => l(key, value));
    return value;
  })();
  inflight.set(key, p);
  return p;
}

// { status: null while unknown/loading, loading }. One fetch per mount/city change;
// later fresh fetches (toolbar click, deep link) are pushed in via subscribers.
export function useChainageStatus(city) {
  const [state, setState] = useState({ city: null, status: null });
  useEffect(() => {
    if (!city) return undefined;
    const key = String(city).toLowerCase();
    let dead = false;
    fetchChainageStatus(city).then((s) => !dead && setState({ city, status: s }));
    const sub = (k, v) => { if (!dead && k === key) setState({ city, status: v }); };
    listeners.add(sub);
    return () => { dead = true; listeners.delete(sub); };
  }, [city]);
  const status = state.city === city ? state.status : null;
  return { status, loading: !!city && !status };
}
