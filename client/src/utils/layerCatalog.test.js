import { resolveLcluLayers, getLcluInfo } from "./layerCatalog";

const cfg = { name: "Kanpur", LCLUClassifications: { Kanpur_LCLU_Bus_Stop_Point: "Amenities:Kanpur_Bus_Stop_Point_AMRUT", Kanpur_LCLU_ULU: "Amenities:Kanpur_ULU_AMRUT" } };
const L = (label, extra = {}) => ({
  id: `amenities_x_${label.toLowerCase().replace(/\W+/g, "_")}_amrut`, layerName: `Amenities:X_${label}_AMRUT`, group: "amrut",
  label, key: label.toLowerCase().replace(/\W+/g, "_"), geometry: "point", count: 5, hasData: true, ...extra,
});

afterEach(() => { localStorage.clear(); });

test("no catalog -> legacy config unchanged", () => {
  const r = resolveLcluLayers(cfg, null);
  expect(r.source).toBe("config");
  expect(r.ids).toEqual(Object.keys(cfg.LCLUClassifications));
  expect(r.layerNameById).toEqual(cfg.LCLUClassifications);
  expect(resolveLcluLayers(cfg, { layers: "bad" }).source).toBe("config");
  expect(getLcluInfo(undefined, cfg).ids).toEqual(r.ids);
});

test("catalog amrut layers replace legacy; amenity group ignored", () => {
  const r = resolveLcluLayers(cfg, { layers: [L("Bus Stop"), L("Bus Stop", { group: "amenity", id: "a" }), L("Bridge & Culvert", { geometry: "line" })] });
  expect(r.source).toBe("catalog");
  expect(r.ids).toEqual(["amenities_x_bus_stop_amrut", "amenities_x_bridge_culvert_amrut"]);
  expect(r.labelById.amenities_x_bridge_culvert_amrut).toBe("Bridge & Culvert");
  expect(r.geometryById.amenities_x_bridge_culvert_amrut).toBe("line");
  expect(r.keyById.amenities_x_bridge_culvert_amrut).toBe("bridge_culvert");
  expect(r.layerNameById.amenities_x_bus_stop_amrut).toBe("Amenities:X_Bus Stop_AMRUT");
});

test("hasData false hidden, null kept; all empty -> nothing (legacy names are gone)", () => {
  const r = resolveLcluLayers(cfg, { layers: [L("Fire Station", { hasData: false }), L("ULU", { hasData: null })] });
  expect(r.ids).toEqual(["amenities_x_ulu_amrut"]);
  const none = resolveLcluLayers(cfg, { layers: [L("Fire Station", { hasData: false })] });
  expect([none.source, none.ids]).toEqual(["catalog", []]);
});

test("no layers and no legacy -> empty", () => {
  const r = resolveLcluLayers({ name: "Lucknow" }, { layers: [] });
  expect(r.ids).toEqual([]);
  expect(r.source).toBe("config");
});

test("separate (Saharanpur) vs combined (Kanpur) labels, stable ids", () => {
  const sep = resolveLcluLayers({}, { layers: ["Bridge", "Culvert", "Flyover", "Underpass"].map((n) => L(n, { geometry: "line" })) });
  expect(Object.values(sep.labelById)).toEqual(["Bridge", "Culvert", "Flyover", "Underpass"]);
  const a = resolveLcluLayers({}, { layers: [L("Bridge & Culvert")] });
  const b = resolveLcluLayers({}, { layers: [L("Bridge & Culvert")] });
  expect(a.ids).toEqual(b.ids);
  Object.values(a.labelById).forEach((l) => expect(l).not.toMatch(/lclu|amrut|_/i));
});

test("kill switch forces config", () => {
  localStorage.setItem("urida:layerCatalog", "off");
  expect(resolveLcluLayers(cfg, { layers: [L("Bus Stop")] }).source).toBe("config");
});

test("catalog with only amenity-group layers -> config", () => {
  expect(resolveLcluLayers(cfg, { layers: [L("Bus Stop", { group: "amenity" })] }).source).toBe("config");
});
