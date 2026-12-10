/* Dynamic map legend derived from visible layers and cityConfig metadata. */
import React, { useMemo, useState, useEffect } from "react";
import { cityConfig } from "../assets/configs/cityConfig";
import { getLcluInfo } from "../utils/layerCatalog";
import { buildRuleRows, formatUnmatchedNote } from "../utils/legendCounts";
import { useChainageStatus } from "../utils/chainageAvailability";
import { getChainageCityConfig } from "../utils/chainageConfig";
import bankIcon from "../assets/Amenities_Icons/bank_1.png";
import busIcon from "../assets/Amenities_Icons/bus.png";
import graveyardIcon from "../assets/Amenities_Icons/graveyard.png";
import hospitalIcon from "../assets/Amenities_Icons/hospital.png";
import stadiumIcon from "../assets/Amenities_Icons/stadium.webp";
import hotelIcon from "../assets/Amenities_Icons/hotel.png";
import fuelIcon from "../assets/Amenities_Icons/fuel.png";
import metroIcon from "../assets/Amenities_Icons/metro.webp";
import educationIcon from "../assets/Amenities_Icons/education.png";
import religiousIcon from "../assets/Amenities_Icons/religious.webp";
import toiletIcon from "../assets/Amenities_Icons/Community Toilet.png";
import chargingIcon from "../assets/Amenities_Icons/charging.png";
import govIcon from "../assets/Amenities_Icons/Central.png";
import landmarkIcon from "../assets/Amenities_Icons/landmark.png";
import postOfficeIcon from "../assets/Amenities_Icons/post-office.png";
import stateGovIcon from "../assets/Amenities_Icons/State.png";
import mosqueIcon from "../assets/Amenities_Icons/Mosque.png";
import locationIcon from "../assets/Amenities_Icons/location.png";
import manhole from "../assets/Amenities_Icons/manhole.jpg";
import railwayStationIcon from "../assets/Amenities_Icons/railway_station.png";
import lcluBusStopIcon from "../assets/LCLU_Icons/Bus_Stop_Points.png";
import lcluFireStationIcon from "../assets/LCLU_Icons/Fire Station.png";
import lcluCommunicationIcon from "../assets/LCLU_Icons/communication_point.png";
import lcluCommunityToiletIcon from "../assets/LCLU_Icons/community_toilet.png";
import { getGeoserverBase } from "../utils/geoserverBase";
import { cachedFetchJson } from "../utils/cappedCache";

// One shared GetLegendGraphic JSON per url; failures (non-ok / network) are not cached.
const legendJsonCache = new Map();
const fetchLegendJson = (url) =>
  cachedFetchJson(legendJsonCache, url, async (u) => {
    const res = await fetch(u);
    return res.ok ? res.json() : null;
  });
const GEOSERVER_BASE = getGeoserverBase();

const ATTRIBUTE_MAPPING = {
  condition: "condition",
  category: "category",
  material: "material",
  ownership: "ownership",
  cus: "cus_class",
  zone: "zone_no",
  ward: "ward_no",
};

const AMENITY_ICON_MAP = {
  atm_bank: bankIcon,
  bus_stop: busIcon,
  bus_stand: busIcon,
  graveyard: graveyardIcon,
  hospital: hospitalIcon,
  hotel: hotelIcon,
  petrol_pump: fuelIcon,
  stadium: stadiumIcon,
  metro: metroIcon,
  railway_station: railwayStationIcon,
};

const OTHER_ICON_MAP = {
  education: educationIcon,
  religious: religiousIcon,
  post_office: postOfficeIcon,
  state_gov: stateGovIcon,
  central_gov: govIcon,
  cental_gov: govIcon,
  centeral_gov: govIcon,
  landmark: landmarkIcon,
  communication: locationIcon,
  community_toilet: toiletIcon,
  e_charging: chargingIcon,
  car_charging: chargingIcon,
  mosque: mosqueIcon,
  manhole: manhole,
};

const LCLU_ICON_MAP = {
  bus_stop_point: lcluBusStopIcon,
  bus_stop_points: lcluBusStopIcon,
  communication_point: lcluCommunicationIcon,
  community_toilet: lcluCommunityToiletIcon,
  fire_station: lcluFireStationIcon,
};
// Same suffix-normalization as MapContainer's getLcluIcon: LCLU config ids
// carry a per-city prefix (Kanpur_LCLU_Bus_Stop_Point, ...), the icon map
// is keyed by the stable type suffix.
const LCLU_KEY_ICON_MAP = {
  bus_stop: lcluBusStopIcon,
  communication_tower: lcluCommunicationIcon,
  communication_point: lcluCommunicationIcon,
  community_toilet: lcluCommunityToiletIcon,
  fire_station: lcluFireStationIcon,
};
const getLcluIcon = (id, keyById) => {
  const suffix = String(id || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .split("lclu_")
    .pop();
  return LCLU_ICON_MAP[suffix] || LCLU_KEY_ICON_MAP[keyById?.[id]] || null;
};

// One AMRUT/LCLU legend row. A layer drawn from GeoServer's own style (no built-in icon) whose style has
// several rules (e.g. the ULU land-use classes) gets an open/close list of those classes, read from GeoServer.
const LcluLegendEntry = ({ item, icon, count, city }) => {
  const [rules, setRules] = useState([]);
  const [open, setOpen] = useState(true);
  const [ruleCounts, setRuleCounts] = useState(null);
  const [countsDone, setCountsDone] = useState(false);
  useEffect(() => {
    if (icon || !item.layer) { setRules([]); return undefined; }
    let alive = true;
    const styleParam = item.style ? `&STYLE=${encodeURIComponent(item.style)}` : "";
    fetchLegendJson(`${GEOSERVER_BASE}/wms?REQUEST=GetLegendGraphic&VERSION=1.0.0&FORMAT=application/json&LAYER=${encodeURIComponent(item.layer)}${styleParam}`)
      .then((json) => {
        if (!alive) return;
        const list = (json?.Legend?.[0]?.rules || []).map((rule) => {
          const sym = rule.symbolizers?.[0];
          const color = sym?.Polygon?.fill || sym?.Line?.stroke || sym?.Point?.graphics?.[0]?.mark?.fill || "#ccc";
          const label = String(rule.title || rule.name || "").trim();
          const iconUrl = `${GEOSERVER_BASE}/wms?REQUEST=GetLegendGraphic&VERSION=1.0.0&FORMAT=image/png&WIDTH=20&HEIGHT=20&LAYER=${encodeURIComponent(item.layer)}${styleParam}${rule.name ? `&RULE=${encodeURIComponent(rule.name)}` : ""}&LEGEND_OPTIONS=forceLabels:off`;
          return { label, color, iconUrl };
        }).filter((r) => r.label);
        setRules(list);
      })
      .catch(() => { if (alive) setRules([]); });
    return () => { alive = false; };
  }, [item.layer, item.style, icon]);

  const legendUrl = item.layer
    ? `${GEOSERVER_BASE}/wms?REQUEST=GetLegendGraphic&VERSION=1.0.0&FORMAT=image/png&WIDTH=20&HEIGHT=20&LAYER=${encodeURIComponent(
      item.layer
    )}${item.style ? `&STYLE=${encodeURIComponent(item.style)}` : ""}&LEGEND_OPTIONS=forceLabels:off`
    : "";
  const hasRules = rules.length > 1;
  useEffect(() => {
    if (!hasRules || !open || !item.layer || !city) return undefined;
    const ctrl = new AbortController();
    // Whole-layer (city) totals: one request per open, no bbox (server caches it).
    fetch(`/api/layer-catalog/${encodeURIComponent(String(city).toLowerCase())}/rule-counts?layer=${encodeURIComponent(item.layer)}`, { signal: ctrl.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => { if (!ctrl.signal.aborted) { setRuleCounts(json && json.attribute ? json : null); setCountsDone(true); } })
      .catch(() => { if (!ctrl.signal.aborted) { setRuleCounts(null); setCountsDone(true); } });
    return () => ctrl.abort();
  }, [hasRules, open, item.layer, city]);
  const { rows, hasCounts } = useMemo(() => buildRuleRows(rules, ruleCounts), [rules, ruleCounts]);
  const unmatchedNote = hasCounts ? formatUnmatchedNote(ruleCounts) : "";
  const fmt = (n) => Number(n).toLocaleString("en-IN");
  return (
    <div
      style={{
        background: "rgba(255,255,255,0.88)",
        borderRadius: "6px",
        padding: "4px 6px",
        border: "1px solid rgba(0,0,0,0.08)",
      }}
    >
      <div
        style={{ display: "flex", alignItems: "center", gap: "8px", cursor: hasRules ? "pointer" : "default" }}
        onClick={hasRules ? () => setOpen((v) => !v) : undefined}
        role={hasRules ? "button" : undefined}
        aria-expanded={hasRules ? open : undefined}
      >
        {icon ? (
          <img src={icon} alt={item.label} style={{ width: "16px", height: "16px", objectFit: "contain" }} />
        ) : legendUrl && !hasRules ? (
          <img
            src={legendUrl}
            alt={item.label}
            style={{ width: "16px", height: "16px", objectFit: "contain" }}
            onError={(e) => {
              const img = e.currentTarget;
              if (img) img.style.display = "none";
            }}
          />
        ) : null}
        <div style={{ display: "flex", justifyContent: "space-between", flex: 1, fontSize: "12px", color: "#1e2b3a" }}>
          <span>{item.label}{hasRules ? ` (${rules.length})` : ""}</span>
          <span style={{ fontWeight: 600 }}>{hasRules && hasCounts ? <span title="city total">{fmt(ruleCounts.total)}</span> : count === null ? "—" : count}</span>
        </div>
        {hasRules && <span style={{ fontSize: "10px", color: "#1e2b3a" }}>{open ? "▲" : "▼"}</span>}
      </div>
      {hasRules && open && (
        <div style={{ display: "flex", flexDirection: "column", gap: "3px", marginTop: "6px", paddingLeft: "6px" }}>
          {rows.map((rule) => (
            <div
              key={rule.label}
              title={hasCounts ? `${rule.label}: ${fmt(rule.count)}` : rule.label}
              style={{ position: "relative", display: "flex", alignItems: "center", gap: "8px", fontSize: "11px", color: "#1e2b3a", opacity: rule.empty ? 0.45 : 1, padding: "1px 0" }}
            >
              {hasCounts && (
                <span
                  aria-hidden="true"
                  style={{ position: "absolute", left: 0, bottom: 0, height: "2px", width: `${rule.pct}%`, background: rule.color, borderRadius: "1px", transition: "width 0.3s" }}
                />
              )}
              <img
                src={rule.iconUrl}
                alt=""
                style={{ width: "16px", height: "16px", objectFit: "contain", background: rule.color, borderRadius: "2px" }}
                onError={(e) => { if (e.currentTarget) e.currentTarget.style.display = "none"; }}
              />
              <span style={{ flex: 1 }}>{rule.label}</span>
              {hasCounts ? <span style={{ fontWeight: 600, fontVariantNumeric: "tabular-nums" }}>{fmt(rule.count)}</span> : !countsDone && <span style={{ color: "#6b7785", fontSize: "10px" }}>counting...</span>}
            </div>
          ))}
          {unmatchedNote && (
            <div title={unmatchedNote} style={{ fontSize: "10px", color: "#6b7785", marginTop: "2px" }}>{unmatchedNote}</div>
          )}
        </div>
      )}
    </div>
  );
};

// Component to fetch and render dynamic legend
const DynamicLegendItem = ({ item, city, roadFilter, extent, specializedTableData, tableDataset, specializedColumnFilters }) => {
  const [legendItems, setLegendItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [counts, setCounts] = useState({});
  const [useImageFallback, setUseImageFallback] = useState(false);

  // 1. Fetch Legend Graphics (Colors)
  useEffect(() => {
    let isMounted = true;
    setLoading(true);

    const fetchLegendGraphic = async () => {
      try {
        const styleParam = item.style ? `&STYLE=${encodeURIComponent(item.style)}` : "";
        const wmsUrl = `${GEOSERVER_BASE}/wms?REQUEST=GetLegendGraphic&VERSION=1.0.0&FORMAT=application/json&LAYER=${encodeURIComponent(
          item.layer
        )}${styleParam}`;

        const json = await fetchLegendJson(wmsUrl);
        if (!json) throw new Error("JSON legend not supported");

        if (!isMounted) return;

        const rules = json?.Legend?.[0]?.rules || [];
        const items = rules.map((rule) => {
          const title = String(rule.title || rule.name || "").trim();
          const sym = rule.symbolizers?.[0];
          let color = "#ccc";

          if (sym?.Polygon?.fill) color = sym.Polygon.fill;
          else if (sym?.Line?.stroke) color = sym.Line.stroke;
          else if (sym?.Point?.graphics?.[0]?.mark?.fill) color = sym.Point.graphics[0].mark.fill;

          let iconUrl = `${GEOSERVER_BASE}/wms?REQUEST=GetLegendGraphic&VERSION=1.0.0&FORMAT=image/png&WIDTH=20&HEIGHT=20&LAYER=${encodeURIComponent(item.layer)}${styleParam}&LEGEND_OPTIONS=forceLabels:off`;
          if (rule.name) {
            iconUrl += `&RULE=${encodeURIComponent(rule.name)}`;
          }

          return { label: title, name: rule.name, color, iconUrl };
        });

        setLegendItems(items);
        setLoading(false);
      } catch (err) {
        console.log(`[Legend] JSON fetch failed for ${item.layer}, using image fallback`);
        if (isMounted) {
          setUseImageFallback(true);
          setLoading(false);
        }
      }
    };

    fetchLegendGraphic();
    return () => { isMounted = false; };
  }, [item.layer, item.style]);

  // 2. Fetch Summary Counts (Table Data)
  useEffect(() => {
    let isMounted = true;
    setLoading(true);

    // For specialized networks (drainage, slum, etc.), extract counts from table data
    if (item.noCounts && specializedTableData && tableDataset?.kind === "specialized") {
      const attributeMap = {};

      // Apply the same column filters the table uses so the legend tracks
      // exactly what the user sees — same string-equality semantics as
      // Dashboard's applySpecializedFilters (previously only drainage's
      // zone_no filter was honored here, and it wasn't in the deps array
      // below, so the legend never re-ran when filters changed).
      const filterEntries = Object.entries(specializedColumnFilters || {})
        .filter(([, v]) => Array.isArray(v) && v.length > 0);

      specializedTableData.forEach(row => {
        for (const [colKey, vals] of filterEntries) {
          const cell = row?.[colKey];
          const cellStr = cell === null || cell === undefined ? "" : String(cell);
          if (!vals.map(String).includes(cellStr)) return;
        }

        let value;

        // Map specialized network options to their corresponding table columns
        if (tableDataset.networkId === "drainage") {
          if (tableDataset.option === "condition") value = row.condition;
          else if (tableDataset.option === "material") value = row.material;
          else if (tableDataset.option === "status") value = row.status;
          else if (tableDataset.option === "type") value = row.type;
          else if (tableDataset.option === "ownership") value = row.ownership;
          else if (tableDataset.option === "network") value = row.zone_no; // fallback
          else value = row[tableDataset.option];
        } else if (tableDataset.networkId === "slum") {
          if (tableDataset.option === "roads") value = row.condition || row.category;
          else if (tableDataset.option === "boundary") value = row.type || row.category;
          else value = row[tableDataset.option];
        } else {
          // Generic fallback for other specialized networks
          value = row[tableDataset.option] || row.condition || row.category || row.type;
        }

        if (value !== null && value !== undefined && value !== "") {
          const key = String(value).toLowerCase().trim();
          attributeMap[key] = (attributeMap[key] || 0) + 1;
        }
      });

      if (isMounted) {
        setCounts(attributeMap);
        setLoading(false);
      }
      return () => { isMounted = false; };
    }

    // For specialized networks without table data, skip counting
    if (item.noCounts) {
      if (isMounted) {
        setCounts({});
        setLoading(false);
      }
      return () => { isMounted = false; };
    }

    // Standard API fetch for road classifications
    const fetchCounts = async () => {
      try {
        const params = new URLSearchParams();
        if (roadFilter) {
          params.set("filter", roadFilter);
        }
        // Live extent sync: keep this badge's count matching the map's
        // current viewport, same as the bottom table
        if (Array.isArray(extent) && extent.length === 4) {
          params.set("bbox", extent.join(","));
        }

        const url = `/api/road-networks/${city.toLowerCase()}/summary?${params.toString()}`;
        const res = await fetch(url);
        if (!res.ok) throw new Error("Failed to fetch summary");

        const data = await res.json();

        if (!isMounted) return;

        let mapping = {};
        const getCountMap = (arr) => {
          const map = {};
          if (Array.isArray(arr)) {
            arr.forEach(obj => {
              map[String(obj.label).toLowerCase()] = obj.count;
            });
          }
          return map;
        };

        if (item.attribute === "condition") mapping = getCountMap(data.byCondition);
        else if (item.attribute === "category") mapping = getCountMap(data.byCategory);
        else if (item.attribute === "material") mapping = getCountMap(data.byMaterial);
        else if (item.attribute === "ownership") mapping = getCountMap(data.byOwnership);
        else if (item.attribute === "cus_class") mapping = getCountMap(data.byCus);
        else if (item.attribute === "zone_no") mapping = getCountMap(data.byZone);
        else if (item.attribute === "ward_no") mapping = getCountMap(data.byWard);

        setCounts(mapping);
      } catch (err) {
        setCounts({});
      } finally {
        if (isMounted) setLoading(false);
      }
    };

    fetchCounts();
    return () => { isMounted = false; };
  }, [city, item.attribute, roadFilter, item.noCounts, extent, specializedTableData, tableDataset, specializedColumnFilters]);

  if (loading && legendItems.length === 0 && !useImageFallback) return <div style={{ fontSize: '11px', color: '#888' }}>Loading...</div>;

  // If using image fallback, show the full legend image
  if (useImageFallback) {
    const styleParam = item.style ? `&STYLE=${encodeURIComponent(item.style)}` : "";
    const legendUrl = `${GEOSERVER_BASE}/wms?REQUEST=GetLegendGraphic&VERSION=1.0.0&FORMAT=image/png&WIDTH=200&HEIGHT=300&LAYER=${encodeURIComponent(item.layer)}${styleParam}&LEGEND_OPTIONS=forceLabels:on;fontSize:11`;
    console.log(`[Legend] Using image fallback for ${item.layer} with style ${item.style}:`, legendUrl);
    return (
      <img
        src={legendUrl}
        alt={item.label}
        style={{
          maxWidth: "100%",
          display: "block",
          background: "rgba(255,255,255,0.88)",
          borderRadius: "6px",
          padding: "4px 6px",
          border: "1px solid rgba(0,0,0,0.08)",
        }}
        onLoad={(e) => console.log(`[Legend] Image loaded successfully for ${item.layer}`)}
        onError={(e) => {
          console.error(`[Legend] Image failed to load for ${item.layer}:`, e);
          const img = e.currentTarget;
          if (img) img.style.display = "none";
        }}
      />
    );
  }

  // Create a merged list
  let displayItems = [];

  // Special handling for Ward/Zone breakdown when WMS legend is generic
  const explodeAttributeLabel = item.attribute === "ward_no"
    ? "Ward No."
    : item.attribute === "zone_no"
      ? "Zone No."
      : null;
  const hasManyCounts = Object.keys(counts).length > 0;
  const hasFewLegendItems = legendItems.length <= 1;

  if (explodeAttributeLabel && hasManyCounts && hasFewLegendItems) {
    // Explode counts into legend items using the generic style
    let template = legendItems[0];

    if (!template) {
      const genericIconUrl = `${GEOSERVER_BASE}/wms?REQUEST=GetLegendGraphic&VERSION=1.0.0&FORMAT=image/png&WIDTH=20&HEIGHT=20&LAYER=${encodeURIComponent(item.layer)}&LEGEND_OPTIONS=forceLabels:off`;
      template = { color: '#ccc', iconUrl: genericIconUrl };
    }

    displayItems = Object.entries(counts).map(([label, count]) => ({
      label: `${explodeAttributeLabel} ${label}`,
      name: label,
      color: template.color,
      iconUrl: template.iconUrl,
      count
    }));

    displayItems.sort((a, b) => {
      const na = parseInt(a.name, 10);
      const nb = parseInt(b.name, 10);
      if (!isNaN(na) && !isNaN(nb)) return na - nb;
      return a.name.localeCompare(b.name, undefined, { numeric: true });
    });

  } else {
    // Standard matching: match WMS legend items to counts
    displayItems = legendItems.map(lItem => {
      const count = counts[String(lItem.label).toLowerCase().trim()] || 0;
      const label = explodeAttributeLabel && /^\d+$/.test(String(lItem.label).trim())
        ? `${explodeAttributeLabel} ${lItem.label.trim()}`
        : lItem.label;
      return { ...lItem, label, count };
    });
  }

  // Specialized-network legends (drainage, slum, ...) set noCounts to skip
  // the road summary API, but they DO get counts from the loaded table rows.
  // When the counted values actually match this legend's labels, show those
  // counts and drop the categories the table filters removed.
  const isSpecializedTableItem =
    item.noCounts &&
    tableDataset?.kind === "specialized" &&
    item.id === tableDataset.networkId;
  const countsMatchLegend =
    isSpecializedTableItem && displayItems.some((i) => (i.count || 0) > 0);
  const tableFiltersActive =
    isSpecializedTableItem &&
    Object.values(specializedColumnFilters || {}).some(
      (v) => Array.isArray(v) && v.length > 0
    );
  const showCounts = !item.noCounts || countsMatchLegend;

  // Filter out zero counts if we have at least some data
  const hasAnyCounts = Object.keys(counts).length > 0 && !item.noCounts;

  let finalItems;
  if (isSpecializedTableItem) {
    if (countsMatchLegend) {
      finalItems = displayItems.filter((i) => i.count > 0);
    } else if (tableFiltersActive && Object.keys(counts).length === 0) {
      finalItems = [];
    } else {
      finalItems = displayItems;
    }
  } else {
    finalItems = hasAnyCounts
      ? displayItems.filter(i => i.count > 0)
      : displayItems;
  }

  if (finalItems.length === 0) {
    const emptyMsg = isSpecializedTableItem
      ? (tableDataset?.networkId === "drainage" ? "No matching drains" : "No matching features")
      : (item.noCounts ? "No legend available" : "No matching features in area");
    return <div style={{ fontSize: '11px', color: '#888' }}>{emptyMsg}</div>;
  }

  return (
    <div className="dynamic-legend-grid" style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
      {finalItems.map((lItem, idx) => {
        const valToUse = lItem.name || lItem.label;
        const safeVal = `'${valToUse.replace(/'/g, "''")}'`;
        const filterExpr = `${item.attribute}=${safeVal}`;
        const isClickable = item.onApply && !item.noCounts;

        return (
          <div
            key={idx}
            style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: isClickable ? 'pointer' : 'default' }}
            onClick={() => isClickable && item.onApply(filterExpr)}
            title={isClickable ? `Filter by ${lItem.label} (${lItem.count})` : lItem.label}
          >
            {lItem.iconUrl ? (
              <img
                src={lItem.iconUrl}
                alt={lItem.label}
                style={{ width: '20px', height: '20px', objectFit: 'contain' }}
                onError={(e) => {
                  const img = e.currentTarget;
                  if (!img) return;
                  img.style.display = "none";

                  const parent = img.parentNode;
                  if (!parent) return;

                  if (parent.querySelector('.fallback-color-box')) return;

                  const span = document.createElement('span');
                  span.className = 'fallback-color-box';
                  span.style.width = '20px';
                  span.style.height = '20px';
                  span.style.backgroundColor = lItem.color || '#ccc';
                  span.style.display = 'inline-block';
                  span.style.borderRadius = '2px';
                  parent.insertBefore(span, img);
                }}
              />
            ) : (
              <div style={{ width: '20px', height: '20px', backgroundColor: lItem.color || '#ccc', borderRadius: '2px' }}></div>
            )}
            <div style={{ display: 'flex', justifyContent: 'space-between', flex: 1, fontSize: '11px' }}>
              <span>{lItem.label}</span>
              {showCounts && (
                <span style={{ fontWeight: 'bold', marginLeft: '4px' }}>
                  {lItem.count.toLocaleString()}
                  {!item.noCounts && ` ${lItem.count === 1 ? "road" : "roads"}`}
                  {item.noCounts && tableDataset?.networkId === "drainage" &&
                    ` ${lItem.count === 1 ? "drain" : "drains"}`}
                </span>
              )}
            </div>
          </div>
        )
      })}
    </div>
  );
};

const BoundaryLegendItem = ({ item, colorOverride }) => {
  const [legendColor, setLegendColor] = useState(colorOverride || "#ccc");
  const [iconUrl, setIconUrl] = useState("");
  const [loading, setLoading] = useState(!colorOverride);

  useEffect(() => {
    // MapContainer already resolved (and applied to the actual rendered
    // layer) the correct color for zone/ward boundaries — use that instead
    // of independently fetching, which previously hit a different
    // GeoServer endpoint and could show a different color than the map.
    if (colorOverride) {
      setLegendColor(colorOverride);
      setLoading(false);
      return;
    }
    let isMounted = true;

    const fetchLegendGraphic = async () => {
      try {
        const wmsUrl = `${GEOSERVER_BASE}/wms?REQUEST=GetLegendGraphic&VERSION=1.0.0&FORMAT=application/json&LAYER=${encodeURIComponent(
          item.layer
        )}`;

        const json = await fetchLegendJson(wmsUrl);

        if (!isMounted) return;

        const rules = json?.Legend?.[0]?.rules || [];
        const rule = rules.find((r) => r?.symbolizers?.[0]) || rules[0];
        const sym = rule?.symbolizers?.[0];
        let color = "#ccc";

        if (sym?.Polygon?.fill) color = sym.Polygon.fill;
        else if (sym?.Line?.stroke) color = sym.Line.stroke;
        else if (sym?.Point?.graphics?.[0]?.mark?.fill) color = sym.Point.graphics[0].mark.fill;

        if (!isMounted) return;
        setLegendColor(color || "#ccc");
        setIconUrl(
          `${GEOSERVER_BASE}/wms?REQUEST=GetLegendGraphic&VERSION=1.0.0&FORMAT=image/png&WIDTH=20&HEIGHT=20&LAYER=${encodeURIComponent(
            item.layer
          )}&LEGEND_OPTIONS=forceLabels:off`
        );
      } catch (err) {
        if (isMounted) {
          setLegendColor("#ccc");
          setIconUrl("");
        }
      } finally {
        if (isMounted) setLoading(false);
      }
    };

    fetchLegendGraphic();
    return () => { isMounted = false; };
  }, [item.layer, item.label, colorOverride]);

  if (loading) {
    return <div style={{ fontSize: '11px', color: '#888' }}>Loading...</div>;
  }

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
      {iconUrl ? (
        <img
          src={iconUrl}
          alt={item.label}
          style={{ width: '18px', height: '18px', objectFit: 'contain' }}
          onError={(e) => {
            const img = e.currentTarget;
            if (img) img.style.display = 'none';
          }}
        />
      ) : (
        <div
          style={{
            width: '14px',
            height: '14px',
            borderRadius: '3px',
            border: `2px solid ${legendColor || '#ccc'}`,
            background: 'transparent',
            boxSizing: 'border-box'
          }}
        ></div>
      )}
      <div style={{ fontSize: '11px', color: '#1e2b3a' }}>{item.label}</div>
    </div>
  );
};

// Shared section-title treatment - bold, uppercase, underlined - so every
// group in the legend (Administrative Boundaries, Chainage, DSS, Amenities,
// Others, per-item labels) reads as a clearly separated block instead of
// blending together under the same plain small-caption style.
const SectionTitle = ({ children }) => (
  <div
    style={{
      fontSize: "11px",
      fontWeight: 700,
      marginBottom: "8px",
      paddingBottom: "5px",
      color: "#16233a",
      letterSpacing: "0.4px",
      textTransform: "uppercase",
      borderBottom: "1px solid rgba(255, 255, 255, 0.4)",
    }}
  >
    {children}
  </div>
);

const MapLegend = ({
  city, mode, hasSelectedChainageRoad, layerVisibility, roadFilter,
  onApplyFilter, amenityCounts, otherCounts, utilityCounts, lcluCounts, lcluInfo, extent, dssLegend,
  analysisLegend,
  zoneBoundaryColor, wardBoundaryColor, restrictedMode = false,
  specializedTableData, tableDataset, specializedColumnFilters // Add specializedColumnFilters
}) => {
  // Draggable & Minimized State
  const [position, setPosition] = useState(null); // {x, y} or null
  const [isDragging, setIsDragging] = useState(false);
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 });
  // Field-task redirects target a small mobile screen — start collapsed so
  // it doesn't eat map space until someone actually wants to check it;
  // normal dashboard use is unaffected (still starts expanded).
  const [minimized, setMinimized] = useState(restrictedMode);
  const [isMobileView, setIsMobileView] = useState(window.innerWidth <= 768);

  const legendRef = React.useRef(null);

  // Handle global mouse move/up
  useEffect(() => {
    const handlePointerMove = (e) => {
      if (!isDragging) return;
      e.preventDefault();
      setPosition({
        x: e.clientX - dragOffset.x,
        y: e.clientY - dragOffset.y,
      });
    };

    const handlePointerUp = () => {
      setIsDragging(false);
    };

    if (isDragging) {
      document.addEventListener("pointermove", handlePointerMove);
      document.addEventListener("pointerup", handlePointerUp);
      document.addEventListener("pointercancel", handlePointerUp);
    }

    return () => {
      document.removeEventListener("pointermove", handlePointerMove);
      document.removeEventListener("pointerup", handlePointerUp);
      document.removeEventListener("pointercancel", handlePointerUp);
    };
  }, [isDragging, dragOffset]);

  useEffect(() => {
    const handleResize = () => {
      setIsMobileView(window.innerWidth <= 768);
    };
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  const handlePointerDown = (e) => {
    e.stopPropagation();
    // Only allow dragging from the header
    if (legendRef.current) {
      const rect = legendRef.current.getBoundingClientRect();

      // If position is null (first drag), set it to current rect
      if (!position) {
        setPosition({ x: rect.left, y: rect.top });
      }

      setDragOffset({
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
      });
      setIsDragging(true);
    }
  };

  const { status: chainageStatus } = useChainageStatus(city);
  const legendItems = useMemo(() => {
    const items = [];
    const cityKey = city?.toLowerCase();
    const cfg = cityConfig[cityKey] || {};
    const chainageCfg = getChainageCityConfig(cityKey, chainageStatus);

    if (cfg.zoneLayer) {
      items.push({
        id: "zone_boundary",
        label: "Zone Boundary",
        layer: cfg.zoneLayer,
        boundary: true,
      });
    }
    if (cfg.wardLayer) {
      items.push({
        id: "ward_boundary",
        label: "Ward Boundary",
        layer: cfg.wardLayer,
        boundary: true,
      });
    }

    // Note: no legend entry for chainageCfg.roadLayer (roadLayerRef in
    // MapContainer) — that layer is intentionally always invisible except
    // for the zone/ward deep-link case; it exists only to answer identify
    // clicks, never to be drawn, so it shouldn't appear in the legend either.

    if (mode === "CHAINAGE" && hasSelectedChainageRoad && chainageCfg?.chainageLayer) {
      items.push({
        id: "chainage_points",
        label: "Selected Road Chainage",
        layer: chainageCfg.chainageLayer,
        // Must match the STYLES override MapContainer actually applies to
        // this layer once a road is selected (see chainageSource.updateParams
        // in openChainageForRoadId) — the layer's own default GeoServer style
        // renders differently, which is what made the legend swatch not
        // match what's actually drawn on the map.
        style: "chainage_distance_label",
        group: "chainage",
      });
    }

    // 1. Amenities
    const formatAmenityLabel = (value) =>
      String(value || "")
        .split("_")
        .map((part) => (part ? part.charAt(0).toUpperCase() + part.slice(1) : ""))
        .join(" ");

    if (layerVisibility?.amenities) {
      Object.entries(layerVisibility.amenities).forEach(([key, visible]) => {
        if (visible && Object.prototype.hasOwnProperty.call(cfg.amenities || {}, key)) {
          items.push({
            id: key,
            label: formatAmenityLabel(key),
            layer: cfg.amenities[key] || "",
            group: "amenities",
          });
        }
      });
    }

    // 2. Others
    if (layerVisibility?.others) {
      Object.entries(layerVisibility.others).forEach(([key, visible]) => {
        if (visible && Object.prototype.hasOwnProperty.call(cfg.others || {}, key)) {
          items.push({
            id: key,
            label: formatAmenityLabel(key),
            layer: cfg.others[key] || "",
            group: "others",
          });
        }
      });
    }

    // 2B. Utilities
    if (layerVisibility?.utility) {
      Object.entries(layerVisibility.utility).forEach(([key, visible]) => {
        if (visible && Object.prototype.hasOwnProperty.call(cfg.utilities || {}, key)) {
          const utilCfg = cfg.utilities[key];
          const isGroup = utilCfg && typeof utilCfg === "object" && utilCfg.options;
          const activeOption = layerVisibility?.specializedOptions?.[key];
          const effectiveOption = activeOption || (isGroup ? Object.keys(utilCfg.options)[0] : null);

          console.log(`[Legend] Utility ${key}: visible=${visible}, isGroup=${isGroup}, activeOption=${activeOption}, effectiveOption=${effectiveOption}`);

          let layerName = "";
          let label = formatAmenityLabel(key);
          let style = "";

          if (isGroup) {
            const opt = utilCfg.options[effectiveOption];
            layerName = typeof opt === "string" ? opt : (opt?.layer || "");
            style = typeof opt === "object" ? (opt?.style || "") : "";
            const optLabel = typeof opt === "string" ? effectiveOption : String(opt?.label || effectiveOption);
            const utilLabel = typeof utilCfg === "object" ? String(utilCfg.label) : key;
            label = `${String(utilLabel || label)} (${String(optLabel)})`;
            console.log(`[Legend] Utility group ${key}: opt=`, opt, `layerName=`, layerName, `style=`, style);
          } else {
            layerName = typeof utilCfg === "string" ? utilCfg : (utilCfg?.layer || "");
            label = typeof utilCfg === "object" ? String(utilCfg.label || formatAmenityLabel(key)) : formatAmenityLabel(key);
          }

          if (layerName) {
            items.push({
              id: key,
              label: label,
              layer: layerName,
              group: "utilities",
              style: style,
            });
          }
        }
      });
    }

    // 2A. LCLU
    if (layerVisibility?.lclu) {
      const cityPrefix = String(cfg.name || "").replace(/\s+/g, "_");
      const prefix = cityPrefix ? `${cityPrefix}_` : "";
      const { layerNameById: lcluLayerNames, labelById: lcluLabels } = getLcluInfo(lcluInfo, cfg);
      Object.entries(layerVisibility.lclu).forEach(([key, visible]) => {
        if (visible && Object.prototype.hasOwnProperty.call(lcluLayerNames, key)) {
          const shortKey = prefix && String(key).startsWith(prefix) ? String(key).slice(prefix.length) : key;
          items.push({
            id: key,
            // Sidebar renders these as "LCLU Bus Stop Point" — match that
            // instead of formatAmenityLabel's "Lclu Bus Stop Point".
            label: lcluLabels[key] || formatAmenityLabel(shortKey).replace(/^Lclu\b/, "LCLU"),
            layer: lcluLayerNames[key] || "",
            group: "lclu",
          });
        }
      });
    }

    // 3. Network Layers (Specialized)
    if (layerVisibility?.network) {
      Object.entries(cfg.specializedNetworks || {}).forEach(([id, specCfg]) => {
        if (layerVisibility.network[id]) {
          const isGroup = specCfg && typeof specCfg === "object" && specCfg.options;
          const activeOption = layerVisibility?.specializedOptions?.[id];
          const defaultNoneGroup = id === "drainage" || id === "slum";
          const requiresExplicitOption = id === "sewage";

          if (
            isGroup &&
            (String(activeOption) === "none" ||
              (defaultNoneGroup && (activeOption === undefined || activeOption === null)) ||
              (requiresExplicitOption && (activeOption === undefined || activeOption === null)))
          ) {
            return;
          }

          let layerName = "";
          let label = specCfg.label || id.split('_').map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');

          if (isGroup) {
            const optKey = activeOption || Object.keys(specCfg.options)[0];
            const opt = specCfg.options[optKey];
            layerName = typeof opt === "string" ? opt : (opt?.layer || "");
            const optLabel = typeof opt === "string" ? optKey : String(opt?.label || optKey);
            label = `${label} (${optLabel})`;
          } else {
            layerName = typeof specCfg === "string" ? specCfg : (specCfg.layer || "");
          }

          if (layerName) {
            items.push({
              id: id,
              label: label,
              layer: layerName,
              isDynamic: true,
              noCounts: true,
            });
          }
        }
      });
    }

    // 3A. Road Classification Legends via Sidebar toggles
    if (layerVisibility?.roadClassifications) {
      Object.entries(layerVisibility.roadClassifications).forEach(
        ([key, visible]) => {
          if (
            visible &&
            cfg.roadClassifications?.[key] &&
            ["category", "condition", "material", "ownership", "cus", "zone", "ward"].includes(
              key
            )
          ) {
            const rcfg = cfg.roadClassifications?.[key];
            const layerName = rcfg && typeof rcfg === "object" ? rcfg.layer : "";
            const styleName = rcfg && typeof rcfg === "object" ? (rcfg.style || "") : "";
            if (!layerName) return;
            items.push({
              id: `road_${key}`,
              label: `Road ${key.charAt(0).toUpperCase() + key.slice(1)}`,
              layer: layerName,
              style: styleName,
              isDynamic: true,
              attribute: ATTRIBUTE_MAPPING[key] || key,
              onApply: (filterExpr) => {
                if (!onApplyFilter) return;

                // Parse current roadFilter to preserve spatial context (zone/ward)
                // unless the new filter overrides it.
                const currentFilter = roadFilter || "";
                const parts = [];

                // Support both quoted and unquoted values (robustness)
                const zoneMatch = currentFilter.match(/zone_no\s*=\s*(?:'[^']+'|"[^"]+"|\d+)/);
                const wardMatch = currentFilter.match(/ward_no\s*=\s*(?:'[^']+'|"[^"]+"|\d+)/);

                const isZoneFilter = filterExpr.startsWith("zone_no");
                const isWardFilter = filterExpr.startsWith("ward_no");

                // Keep zone if we are not setting a new zone
                if (zoneMatch && !isZoneFilter) {
                  parts.push(zoneMatch[0]);
                }

                // Keep ward if we are not setting a new ward
                // (Also, usually ward implies zone, but if we change ward we might drop old ward)
                if (wardMatch && !isWardFilter) {
                  parts.push(wardMatch[0]);
                }

                parts.push(filterExpr);
                onApplyFilter(parts.join(" AND "));
              },
            });
          }
        }
      );
    }

    // 3B. Road Layers via Filter (Base or Classification) - ONLY IF NO CLASSIFICATION VISIBLE
    // If we have any classification visible, we skip this to avoid duplicates or showing "Road Network"
    const hasClassificationVisible = items.some(i => i.id.startsWith("road_"));

    if (roadFilter && !hasClassificationVisible) {
      const filterLower = roadFilter.toLowerCase();
      let activeKey = null;

      if (filterLower.includes("condition")) activeKey = "condition";
      else if (filterLower.includes("category")) activeKey = "category";
      else if (filterLower.includes("material")) activeKey = "material";
      else if (filterLower.includes("ownership")) activeKey = "ownership";
      else if (filterLower.includes("cus_class")) activeKey = "cus";
      else if (filterLower.includes("zone")) activeKey = "zone";
      else if (filterLower.includes("ward_no")) activeKey = "ward";

      if (activeKey && cfg.roadClassifications?.[activeKey]) {
        // Case A: Classification Layer
        // Avoid duplicate legend when the same classification is already toggled in the sidebar
        const alreadyToggled =
          !!layerVisibility?.roadClassifications?.[activeKey];
        if (!alreadyToggled) {
          const rcfg = cfg.roadClassifications?.[activeKey];
          const layerName = rcfg && typeof rcfg === "object" ? rcfg.layer : "";
          const styleName = rcfg && typeof rcfg === "object" ? (rcfg.style || "") : "";
          if (!layerName) return;
          items.push({
            id: `road_${activeKey}`,
            label: `Road by ${activeKey.charAt(0).toUpperCase() + activeKey.slice(1)}`,
            layer: layerName,
            style: styleName,
            isDynamic: true,
            attribute: ATTRIBUTE_MAPPING[activeKey] || activeKey,
            onApply: (filterExpr) => {
              if (!onApplyFilter) return;

              // Parse current roadFilter to preserve spatial context (zone/ward)
              const currentFilter = roadFilter || "";
              const parts = [];

              // Support both quoted and unquoted values (robustness)
              const zoneMatch = currentFilter.match(/zone_no\s*=\s*(?:'[^']+'|"[^"]+"|\d+)/);
              const wardMatch = currentFilter.match(/ward_no\s*=\s*(?:'[^']+'|"[^"]+"|\d+)/);

              const isZoneFilter = filterExpr.startsWith("zone_no");
              const isWardFilter = filterExpr.startsWith("ward_no");

              if (zoneMatch && !isZoneFilter) parts.push(zoneMatch[0]);
              if (wardMatch && !isWardFilter) parts.push(wardMatch[0]);

              parts.push(filterExpr);
              onApplyFilter(parts.join(" AND "));
            },
          });
        }
      } else if (cfg.roadLayer) {
        // Case B: Base Road Network (Search Mode)
        // If we are filtering by Ward or Zone but don't have a specific classification layer for it,
        // we can still explode the base layer legend (e.g. "Ward 1", "Ward 2") if the filter is active.
        let inferredAttribute = null;
        if (activeKey === "ward") inferredAttribute = "ward_no";
        else if (activeKey === "zone") inferredAttribute = "zone_no";

        items.push({
          id: "road_network",
          label: inferredAttribute ? `Road by ${inferredAttribute === 'ward_no' ? 'Ward' : 'Zone'}` : "Road Network",
          layer: cfg.roadLayer,
          attribute: inferredAttribute, // This triggers the explosion logic in DynamicLegendItem if counts exist
          isDynamic: !!inferredAttribute, // ⭐ Enable dynamic mode if we have an attribute to explode
        });
      }
    }

    return items;
  }, [city, mode, hasSelectedChainageRoad, layerVisibility, roadFilter, lcluInfo, chainageStatus]);

  // Road-analysis overlays (Analysis tab): {id: {label, color, count}} fed
  // by MapContainer once each overlay's features load.
  const analysisRows = Object.entries(analysisLegend || {})
    .map(([id, row]) => ({ id, ...(row || {}) }))
    .filter((row) => row.label);
  const dssGroups = Array.isArray(dssLegend) ? dssLegend.filter(Boolean) : [];

  if (legendItems.length === 0 && analysisRows.length === 0 && dssGroups.length === 0) return null;

  const headerTitle = legendItems.length === 1 ? legendItems[0].label : "Legend";
  const hideItemLabel = legendItems.length === 1;
  const safeItems = (legendItems || []).filter(Boolean);
  const boundaryItems = safeItems.filter((item) => item.boundary);
  const chainageItems = safeItems.filter((item) => item.group === "chainage");
  const amenityItems = safeItems.filter((item) => item.group === "amenities");
  const otherItems = safeItems.filter((item) => item.group === "others");
  const utilityItems = safeItems.filter((item) => item.group === "utilities");
  const lcluItems = safeItems.filter((item) => item.group === "lclu");
  const remainingItems = safeItems.filter(
    (item) => !item.boundary && item.group !== "chainage" && item.group !== "amenities" && item.group !== "others" && item.group !== "utilities" && item.group !== "lclu"
  );

  return (
    <div
      id="map-legend-panel"
      ref={legendRef}
      style={{
        position: "fixed",
        // If we have a position state, use it (dragged mode)
        // Otherwise, fallback to initial bottom-right (anchored mode).
        // Field-task mode always shows the bottom data table, which the
        // normal mobile bottom-anchored legend sits directly underneath
        // (invisible and unreachable) — anchor to the top instead, same as
        // desktop, since there's no toolbar row competing for that space
        // on this restricted layout.
        left: position ? position.x : undefined,
        top: position ? position.y : (isMobileView && !restrictedMode ? undefined : "70px"),
        bottom: position ? undefined : (isMobileView && !restrictedMode ? "80px" : undefined),
        right: position ? undefined : "10px",

        background: "linear-gradient(149deg, rgba(54, 209, 214, 0.78) 15%, rgba(91, 134, 229, 0.78) 55%)",
        backdropFilter: "blur(10px)",
        border: "1px solid rgba(255, 255, 255, 0.6)",
        borderRadius: "8px",
        boxShadow: "0 6px 18px rgba(0,0,0,0.28)",
        zIndex: 4000, // Higher than summary table (3000)
        // Collapsed state only needs to fit the title + one icon button —
        // no reason for it to claim the same width the expanded content
        // view needs, and on a phone that width reads as chunky/oversized
        // for what's just a toggle.
        minWidth: isMobileView ? (minimized ? "110px" : "170px") : "200px",
        maxWidth: isMobileView ? "220px" : "250px",
        display: "flex",
        flexDirection: "column",
        maxHeight: minimized ? "auto" : (isMobileView ? "40vh" : "500px"),
        transition: isDragging ? "none" : "max-height 0.3s ease",
      }}
    >
      {/* Draggable Header */}
      <div
        onPointerDown={handlePointerDown}
        style={{
          padding: isMobileView ? "6px 9px" : "9px 12px",
          background: "rgba(255, 255, 255, 0.18)",
          borderBottom: minimized ? "none" : "1px solid rgba(255, 255, 255, 0.4)",
          borderRadius: "8px 8px 0 0",
          cursor: isDragging ? "grabbing" : "grab",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          userSelect: "none",
          touchAction: "none",
        }}
      >
        <h4 style={{ margin: 0, display: "flex", alignItems: "center", gap: "6px", fontSize: isMobileView ? "12px" : "13px", fontWeight: 700, color: "#203148", letterSpacing: "0.2px" }}>
          <i className="fas fa-layer-group" style={{ fontSize: isMobileView ? "11px" : "12px", opacity: 0.75 }} />
          {headerTitle}
        </h4>
        <div style={{ display: "flex", gap: "6px" }}>
          <button
            onClick={(e) => {
              e.stopPropagation(); // Prevent drag start
              setMinimized(!minimized);
            }}
            onMouseEnter={(e) => { e.currentTarget.style.background = "rgba(255,255,255,0.4)"; }}
            onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; }}
            title={minimized ? "Expand" : "Minimize"}
            style={{
              border: "none",
              background: "transparent",
              borderRadius: "5px",
              cursor: "pointer",
              color: "#1f2a3a",
              padding: 0,
              width: isMobileView ? "17px" : "20px",
              height: isMobileView ? "17px" : "20px",
              transition: "background 0.15s ease",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <i className={`fas fa-${minimized ? "plus" : "minus"}`} style={{ fontSize: isMobileView ? "11px" : "12px" }} />
          </button>
        </div>
      </div>

      {/* Content */}
      {!minimized && (
        <div
          className="legend-scroll"
          style={{
            padding: "12px",
            overflowY: "auto",
            maxHeight: "450px"
          }}
        >
          <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
            {boundaryItems.length > 0 && (
              <div>
                <SectionTitle>Administrative Boundaries</SectionTitle>
                <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                  {boundaryItems.map((item) => (
                    <div key={item.id}>
                      <BoundaryLegendItem
                        item={item}
                        colorOverride={
                          item.id === "zone_boundary"
                            ? zoneBoundaryColor
                            : item.id === "ward_boundary"
                              ? wardBoundaryColor
                              : undefined
                        }
                      />
                    </div>
                  ))}
                </div>
              </div>
            )}
            {chainageItems.length > 0 && (
              <div>
                <SectionTitle>Chainage</SectionTitle>
                <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                  {chainageItems.map((item) => (
                    <div key={item.id}>
                      <img
                        src={`${GEOSERVER_BASE}/wms?REQUEST=GetLegendGraphic&VERSION=1.0.0&FORMAT=image/png&WIDTH=20&HEIGHT=20&LAYER=${encodeURIComponent(
                          item.layer
                        )}&LEGEND_OPTIONS=forceLabels:on;fontName:Arial;fontSize:11;fontAntiAliasing:true`}
                        alt={item.label}
                        style={{
                          maxWidth: "100%",
                          display: "block",
                          background: "rgba(255,255,255,0.88)",
                          borderRadius: "6px",
                          padding: "4px 6px",
                          border: "1px solid rgba(0,0,0,0.08)",
                        }}
                        onError={(e) => {
                          const img = e.currentTarget;
                          if (img) img.style.display = "none";
                        }}
                      />
                    </div>
                  ))}
                </div>
              </div>
            )}
            {dssGroups.length > 0 && (
              <div>
                <SectionTitle>DSS</SectionTitle>
                <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                  {dssGroups.map((group) => (
                    <div key={group.id}>
                      <div style={{ fontSize: "12px", fontWeight: 600, marginBottom: "6px", color: "#1e2b3a" }}>
                        {group.title}
                      </div>
                      <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                        {(group.rows || []).filter(Boolean).map((row, idx) => (
                          <div
                            key={`${group.id}-${idx}`}
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: "8px",
                              background: "rgba(255,255,255,0.88)",
                              borderRadius: "6px",
                              padding: "4px 6px",
                              border: "1px solid rgba(0,0,0,0.08)",
                            }}
                          >
                            <span
                              style={{
                                width: "12px",
                                height: "12px",
                                borderRadius: "3px",
                                background: row.color || "#94a3b8",
                                border: "1px solid rgba(0,0,0,0.12)",
                                flex: "0 0 auto",
                              }}
                            />
                            <div style={{ display: "flex", justifyContent: "space-between", flex: 1, fontSize: "12px", color: "#1e2b3a" }}>
                              <span>{row.label}</span>
                              <span style={{ fontWeight: 600 }}>
                                {typeof row.count === "number" ? row.count : "—"}
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {analysisRows.length > 0 && (
              <div>
                <SectionTitle>Road Analysis</SectionTitle>
                <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                  {analysisRows.map((row) => {
                    const legendUrl = row.layer
                      ? `${GEOSERVER_BASE}/wms?REQUEST=GetLegendGraphic&VERSION=1.0.0&FORMAT=image/png&WIDTH=20&HEIGHT=20&LAYER=${encodeURIComponent(
                        row.layer
                      )}&LEGEND_OPTIONS=forceLabels:off`
                      : "";
                    return (
                      <div
                        key={row.id}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: "8px",
                          background: "rgba(255,255,255,0.88)",
                          borderRadius: "6px",
                          padding: "4px 6px",
                          border: "1px solid rgba(0,0,0,0.08)",
                        }}
                      >
                        {legendUrl ? (
                          <img
                            src={legendUrl}
                            alt={row.label}
                            style={{ width: "20px", height: "20px", objectFit: "contain" }}
                            onError={(e) => {
                              const img = e.currentTarget;
                              if (!img) return;
                              img.style.display = "none";

                              const parent = img.parentNode;
                              if (!parent || parent.querySelector('.fallback-color-box')) return;

                              const span = document.createElement('span');
                              span.className = 'fallback-color-box';
                              span.style.width = '20px';
                              span.style.height = '20px';
                              span.style.backgroundColor = row.color || '#ccc';
                              span.style.display = 'inline-block';
                              span.style.borderRadius = '2px';
                              parent.insertBefore(span, img);
                            }}
                          />
                        ) : (
                          <span
                            style={{
                              width: "20px",
                              height: "20px",
                              borderRadius: "2px",
                              background: row.color || "#94a3b8",
                              flex: "0 0 auto",
                            }}
                          />
                        )}
                        <div style={{ display: "flex", justifyContent: "space-between", flex: 1, fontSize: "12px", color: "#1e2b3a" }}>
                          <span>{row.label}</span>
                          <span style={{ fontWeight: 600 }}>
                            {typeof row.count === "number" ? row.count.toLocaleString() : "—"}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
            {amenityItems.length > 0 && (
              <div>
                <SectionTitle>Amenities</SectionTitle>
                <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                  {amenityItems.map((item) => {
                    if (!item) return null;
                    const icon = AMENITY_ICON_MAP[item.id];
                    const count = typeof amenityCounts?.[item.id] === "number" ? amenityCounts[item.id] : null;
                    const legendUrl = item.layer
                      ? `${GEOSERVER_BASE}/wms?REQUEST=GetLegendGraphic&VERSION=1.0.0&FORMAT=image/png&WIDTH=20&HEIGHT=20&LAYER=${encodeURIComponent(
                        item.layer
                      )}${item.style ? `&STYLE=${encodeURIComponent(item.style)}` : ""}&LEGEND_OPTIONS=forceLabels:off`
                      : "";
                    return (
                      <div
                        key={item.id}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: "8px",
                          background: "rgba(255,255,255,0.88)",
                          borderRadius: "6px",
                          padding: "4px 6px",
                          border: "1px solid rgba(0,0,0,0.08)",
                        }}
                      >
                        {icon ? (
                          <img
                            src={icon}
                            alt={item.label}
                            style={{ width: "16px", height: "16px", objectFit: "contain" }}
                          />
                        ) : legendUrl ? (
                          <img
                            src={legendUrl}
                            alt={item.label}
                            style={{ width: "16px", height: "16px", objectFit: "contain" }}
                            onError={(e) => {
                              const img = e.currentTarget;
                              if (img) img.style.display = "none";
                            }}
                          />
                        ) : null}
                        <div style={{ display: "flex", justifyContent: "space-between", flex: 1, fontSize: "12px", color: "#1e2b3a" }}>
                          <span>{item.label}</span>
                          <span style={{ fontWeight: 600 }}>{count === null ? "—" : count}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
            {lcluItems.length > 0 && (
              <div>
                <SectionTitle>LCLU</SectionTitle>
                <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                  {lcluItems.map((item) => {
                    if (!item) return null;
                    const icon = getLcluIcon(item.id, lcluInfo?.keyById);
                    const count = typeof lcluCounts?.[item.id] === "number" ? lcluCounts[item.id] : null;
                    return <LcluLegendEntry key={item.id} item={item} icon={icon} count={count} city={city} />;
                  })}
                </div>
              </div>
            )}
            {otherItems.length > 0 && (
              <div>
                <SectionTitle>Others</SectionTitle>
                <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                  {otherItems.map((item) => {
                    if (!item) return null;
                    const icon = OTHER_ICON_MAP[item.id];
                    const count = typeof otherCounts?.[item.id] === "number" ? otherCounts[item.id] : null;
                    const legendUrl = item.layer
                      ? `${GEOSERVER_BASE}/wms?REQUEST=GetLegendGraphic&VERSION=1.0.0&FORMAT=image/png&WIDTH=20&HEIGHT=20&LAYER=${encodeURIComponent(
                        item.layer
                      )}${item.style ? `&STYLE=${encodeURIComponent(item.style)}` : ""}&LEGEND_OPTIONS=forceLabels:off`
                      : "";
                    return (
                      <div
                        key={item.id}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: "8px",
                          background: "rgba(255,255,255,0.88)",
                          borderRadius: "6px",
                          padding: "4px 6px",
                          border: "1px solid rgba(0,0,0,0.08)",
                        }}
                      >
                        {icon ? (
                          <img
                            src={icon}
                            alt={item.label}
                            style={{ width: "16px", height: "16px", objectFit: "contain" }}
                          />
                        ) : legendUrl ? (
                          <img
                            src={legendUrl}
                            alt={item.label}
                            style={{ width: "16px", height: "16px", objectFit: "contain" }}
                            onError={(e) => {
                              const img = e.currentTarget;
                              if (img) img.style.display = "none";
                            }}
                          />
                        ) : null}
                        <div style={{ display: "flex", justifyContent: "space-between", flex: 1, fontSize: "12px", color: "#1e2b3a" }}>
                          <span>{item.label}</span>
                          <span style={{ fontWeight: 600 }}>{count === null ? "—" : count}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
            {utilityItems.length > 0 && (
              <div>
                <SectionTitle>Utilities</SectionTitle>
                <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                  {utilityItems.map((item) => {
                    if (!item) return null;
                    const icon = OTHER_ICON_MAP[item.id];
                    const count = typeof utilityCounts?.[item.id] === "number" ? utilityCounts[item.id] : null;

                    console.log(`[Legend] Utility item:`, item);

                    // For utility layers with styles, use DynamicLegendItem to fetch and parse SLD values
                    if (item.style) {
                      return (
                        <div key={item.id}>
                          <div style={{ fontSize: "12px", fontWeight: 600, marginBottom: "6px", color: "#1e2b3a" }}>
                            {item.label}
                          </div>
                          <DynamicLegendItem
                            item={{
                              ...item,
                              isDynamic: true,
                              noCounts: true,
                            }}
                            city={city}
                            roadFilter={roadFilter}
                            extent={extent}
                            specializedTableData={specializedTableData}
                            tableDataset={tableDataset}
                            specializedColumnFilters={specializedColumnFilters}
                          />
                        </div>
                      );
                    }

                    // For simple utility layers without styles
                    const legendUrl = item.layer
                      ? `${GEOSERVER_BASE}/wms?REQUEST=GetLegendGraphic&VERSION=1.0.0&FORMAT=image/png&WIDTH=20&HEIGHT=20&LAYER=${encodeURIComponent(
                        item.layer
                      )}${item.style ? `&STYLE=${encodeURIComponent(item.style)}` : ""}&LEGEND_OPTIONS=forceLabels:off`
                      : "";
                    return (
                      <div
                        key={item.id}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: "8px",
                          background: "rgba(255,255,255,0.88)",
                          borderRadius: "6px",
                          padding: "4px 6px",
                          border: "1px solid rgba(0,0,0,0.08)",
                        }}
                      >
                        {icon ? (
                          <img
                            src={icon}
                            alt={item.label}
                            style={{ width: "16px", height: "16px", objectFit: "contain" }}
                          />
                        ) : legendUrl ? (
                          <img
                            src={legendUrl}
                            alt={item.label}
                            style={{ width: "16px", height: "16px", objectFit: "contain" }}
                            onError={(e) => {
                              const img = e.currentTarget;
                              if (img) img.style.display = "none";
                            }}
                          />
                        ) : null}
                        <div style={{ display: "flex", justifyContent: "space-between", flex: 1, fontSize: "12px", color: "#1e2b3a" }}>
                          <span>{item.label}</span>
                          <span style={{ fontWeight: 600 }}>{count === null ? "—" : count}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
            {remainingItems.filter(Boolean).map((item) => (
              <div key={item.id}>
                {!hideItemLabel && !item.boundary && (
                  <SectionTitle>{item.label}</SectionTitle>
                )}
                {item.isDynamic ? (
                  <DynamicLegendItem
                    item={item}
                    city={city}
                    roadFilter={roadFilter}
                    extent={extent}
                    specializedTableData={specializedTableData}
                    tableDataset={tableDataset}
                    specializedColumnFilters={specializedColumnFilters}
                  />
                ) : (
                  <img
                    src={`${GEOSERVER_BASE}/wms?REQUEST=GetLegendGraphic&VERSION=1.0.0&FORMAT=image/png&WIDTH=20&HEIGHT=20&LAYER=${encodeURIComponent(
                      item.layer
                    )}${item.style ? `&STYLE=${encodeURIComponent(item.style)}` : ""}&LEGEND_OPTIONS=forceLabels:on;fontName:Arial;fontSize:11;fontAntiAliasing:true`}
                    alt={item.label}
                    style={{
                      maxWidth: "100%",
                      display: "block",
                      background: "rgba(255,255,255,0.88)",
                      borderRadius: "6px",
                      padding: "4px 6px",
                      border: "1px solid rgba(0,0,0,0.08)",
                    }}
                    onError={(e) => {
                      const img = e.currentTarget;
                      if (img) img.style.display = "none";
                    }}
                  />
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

export default MapLegend;
