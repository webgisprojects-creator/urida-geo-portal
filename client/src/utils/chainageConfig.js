import { chainageCityConfig } from "../assets/configs/chainageCityConfig";

// Static entry wins (kanpur/agra/ghaziabad); otherwise build from the server status.
export function getChainageCityConfig(city, status) {
  const staticCfg = chainageCityConfig[String(city || "").toLowerCase()];
  if (staticCfg) return staticCfg;
  const l = status?.available && status.layers;
  if (!l || !l.roadLayer || !l.chainageLayer) return null;
  return {
    workspace: String(l.roadLayer).split(":")[0],
    roadLayer: l.roadLayer,
    chainageLayer: l.chainageLayer,
    chainageStyle: l.style,
    roadIdField: "road_id",
    chainageField: "distance",
    chainageApi: "/api/chainage",
  };
}

// True only when a real status explicitly says the feature is off (never for Kanpur).
export function chainageFeatureBlocked(city, status, feature) {
  const key = String(city || "").toLowerCase();
  if (key === "kanpur") return false; // the reference city is never gated
  // A static city is only gated by a successful check (available), a discovered one by any real status.
  if (chainageCityConfig[key] && !status?.available) return false;
  return !!status && !status.fallback && status.features?.[feature] === false;
}
