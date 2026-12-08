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

// True only when a status explicitly says the feature is off for a DISCOVERED city.
export function chainageFeatureBlocked(city, status, feature) {
  if (chainageCityConfig[String(city || "").toLowerCase()]) return false;
  return !!status && !status.fallback && status.features?.[feature] === false;
}
