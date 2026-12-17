// First screen for a KMC (field-task) link: where should the map look?
// See docs/KMC_CHAINAGE_INTEGRATION.md, section 4.
//
//   point      the link's lat/long is inside (or right next to) the assigned ward
//              -> zoom to that point, show the pin
//   ward       no usable lat/long -> fit the map to the assigned ward
//   ward-away  lat/long is somewhere else (another ward, or far away)
//              -> fit to the assigned ward, drop the pin, tell the officer
//   none       the ward polygon is unknown -> keep whatever the map already does
//
// KMC links must only carry a ward and a point that belong together. When they
// do not (seen on a real link: ward 1, coordinates inside ward 12), the old code
// zoomed into empty land and the officer saw no roads at all.

export const NEAR_WARD_METERS = 300;

export function chooseEntryView({ hasPoint, wardKnown, insideWard, distanceToWardM }) {
  if (!wardKnown) return "none";
  if (!hasPoint) return "ward";
  if (insideWard) return "point";
  if (Number.isFinite(distanceToWardM) && distanceToWardM <= NEAR_WARD_METERS) return "point";
  return "ward-away";
}

// A KMC link always names a project and a KMC officer; a plain dashboard URL does not.
export function isKmcLinkSearch(search) {
  const params = new URLSearchParams(search || "");
  return !!(params.get("project_id") && params.get("user_id"));
}

// KMC is Kanpur only, so a KMC link without ?city= means Kanpur (not the app default).
export function cityForSearch(search, appDefault = "Lucknow") {
  const params = new URLSearchParams(search || "");
  const city = params.get("city");
  if (city) return city;
  return isKmcLinkSearch(search) ? "Kanpur" : appDefault;
}
