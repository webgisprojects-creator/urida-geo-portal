// src/pages/Dashboard.jsx
/* Dashboard feature hub: header/menu, sidebar layer toggles, map/toolbar, table, exports, summaries. */
import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { useLocation } from "react-router-dom";
import { exportToPDF, exportToExcel, exportToKML, captureMapCanvas, drawWatermark } from "../utils/gisExport";
import { cityForSearch } from "../utils/kmcEntryView";
import { getIsLowBandwidth } from "../utils/networkStatus";
import { logEvent } from "../utils/telemetry";
import { saveAs } from "file-saver";

import "../assets/styles/Dashboard.css";
import rsacBanner from "../assets/Login/rsac_banner2.png";
import Header from "../components/Header";
import Sidebar from "../components/Sidebar";
import MapContainer from "../components/MapContainer";
import MapToolbar from "../components/MapToolbar";
import Footer from "../components/Footer";
import SummaryTable from "../components/SummaryTable";
import ChartPanel from "../components/ChartPanel";

import { cityConfig } from "../assets/configs/cityConfig.js";
import { useLcluLayers } from "../utils/layerCatalog";
import KmcProjectInfo from "../components/KmcProjectInfo";
import FieldTaskRoadCards, { useIsPhone } from "../components/FieldTaskRoadCards";
import { getGeoserverBase } from "../utils/geoserverBase";
import { fetchChainageStatus, chainageUnavailableMessage } from "../utils/chainageAvailability"; //chainage
import { isStreetViewAvailable, streetViewUnavailableMessage } from "../utils/streetViewAvailability";
import {
  resolveDssModule,
  dssPendingToastMessage,
  DSS_STATUS,
  DSS_MODULE_ORDER,
  checkDssLayerAvailability,
  buildDssWfsTableUrl,
  flattenDssFeatures,
  buildDssLegendCounts,
  buildDssLegendCountsFromGroups,
  buildDssColumns,
  dssLegendKeyFromRule,
} from "../assets/configs/dssLayerConfig.js";
const GEOSERVER_BASE = getGeoserverBase();

// ⭐ Internal Component for Filter Dropdown
const NUMERIC_COLS = ['yoc', 'row_meter', 'carriage_w', 'length_km'];

// Preferred column order for the drainage specialized table. Any columns
// present in the data but not listed here are appended after these (see
// genericTableColumns), so name variants are safe to include.
const DRAINAGE_COLUMN_ORDER = [
  "gis_id", "gisid",
  "zone_no", "zone_name",
  "ward_no", "ward_name",
  "ownership", "status", "type",
  "const_year", "constyear",
  "condition", "material",
  "length", "length_km",
  "depth", "width",
];

// Keeps the top-loading-strip message short and readable regardless of how
// many things happen to be loading at once — a long comma-joined list of
// layer titles can overflow no matter how generous the CSS truncation is,
// so cap it at two names and summarize the rest instead of ellipsis-cutting
// mid-word.
function formatLoadingMessage(labels) {
  const list = (labels || []).filter(Boolean);
  if (!list.length) return "Loading, please wait…";
  if (list.length === 1) return `Loading ${list[0]}, please wait…`;
  if (list.length === 2) return `Loading ${list[0]} and ${list[1]}, please wait…`;
  return `Loading ${list[0]}, ${list[1]} and ${list.length - 2} more, please wait…`;
}

const getLegendRuleColor = (rule) => {
  const symbolizers = Array.isArray(rule?.symbolizers) ? rule.symbolizers : [];
  for (const sym of symbolizers) {
    if (sym?.Polygon?.fill) return sym.Polygon.fill;
    if (sym?.Line?.stroke) return sym.Line.stroke;
    if (sym?.Point?.graphics?.[0]?.mark?.fill) return sym.Point.graphics[0].mark.fill;
  }
  return null;
};
// Maps a GeoServer legend rule to the DSS legend item key — shared logic
// lives in dssLayerConfig (dssLegendKeyFromRule) so map styles and legend
// swatches always agree on which class a rule colors.
const getDssLegendKeyFromRule = (moduleKey, rule) =>
  dssLegendKeyFromRule(moduleKey, rule?.title) ||
  dssLegendKeyFromRule(moduleKey, rule?.name);

const RangeSlider = ({ col, min, max, value, onChange }) => {
  const [lo, setLo] = React.useState(value?.[0] ?? min);
  const [hi, setHi] = React.useState(value?.[1] ?? max);
  const range = max - min || 1;
  const loPercent = ((lo - min) / range) * 100;
  const hiPercent = ((hi - min) / range) * 100;
  const trackRef = React.useRef(null);
  const debounceRef = React.useRef(null);

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const toValue = (clientX) => {
    const r = trackRef.current?.getBoundingClientRect();
    if (!r) return min;
    const ratio = (clientX - r.left) / r.width;
    return clamp(min + ratio * range, min, max);
  };

  const dragging = React.useRef(null);
  const onMouseDown = (which) => (e) => {
    e.preventDefault();
    dragging.current = which;
    const move = (ev) => {
      const v = toValue(ev.clientX);
      if (dragging.current === 'lo') setLo(clamp(Number(v.toFixed(2)), min, hi));
      else setHi(clamp(Number(v.toFixed(2)), lo, max));
    };
    const up = () => { dragging.current = null; window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  // Debounced onChange — don't emit on every pixel drag
  React.useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => onChange([lo, hi]), 150);
    return () => clearTimeout(debounceRef.current);
  }, [lo, hi]);

  const handleLoInput = (e) => {
    const v = Number(e.target.value);
    if (Number.isFinite(v)) setLo(clamp(v, min, hi));
  };
  const handleHiInput = (e) => {
    const v = Number(e.target.value);
    if (Number.isFinite(v)) setHi(clamp(v, lo, max));
  };

  const inputStyle = { width: 60, padding: '3px 6px', borderRadius: 4, border: '1px solid #cbd5e1', fontSize: 12, textAlign: 'center', fontWeight: 600, color: '#1e40af' };
  const trackStyle = { position: 'relative', height: 6, borderRadius: 4, background: '#e2e8f0', margin: '10px 8px', cursor: 'pointer' };
  const fillStyle = { position: 'absolute', height: '100%', left: `${loPercent}%`, width: `${hiPercent - loPercent}%`, background: '#3b82f6', borderRadius: 4 };
  const handleStyle = (pct) => ({
    position: 'absolute', top: '50%', left: `${pct}%`,
    transform: 'translate(-50%, -50%)',
    width: 18, height: 18, borderRadius: '50%',
    background: 'white', border: '2px solid #3b82f6',
    boxShadow: '0 1px 4px rgba(0,0,0,0.2)', cursor: 'grab',
  });

  return (
    <div style={{ padding: '12px 8px 4px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
        <input type="number" value={lo} onChange={handleLoInput} step="0.01" style={inputStyle} />
        <span style={{ fontSize: 11, color: '#1e40af', fontWeight: 600 }}>{col.label}</span>
        <input type="number" value={hi} onChange={handleHiInput} step="0.01" style={inputStyle} />
      </div>
      <div ref={trackRef} style={trackStyle}>
        <div style={fillStyle} />
        <div style={handleStyle(loPercent)} onMouseDown={onMouseDown('lo')} />
        <div style={handleStyle(hiPercent)} onMouseDown={onMouseDown('hi')} />
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: '#64748b', marginTop: 4 }}>
        <span>Min: {min}</span><span>Max: {max}</span>
      </div>
    </div>
  );
};

const FilterDropdown = ({ column, currentFilters, onApply, onClose, position, city, baseFilter, columnFilters, onRangePreview, datasetKind, localRows, networkId, dssModule, dssSearch }) => {
  const isSpecialized = datasetKind === "specialized";
  const isDrainage = isSpecialized && networkId === "drainage";
  // DSS tables are server-paginated — localRows only holds the fetched
  // batch, so distinct options must come from a server-side DISTINCT query
  // over the whole DSS view instead of the loaded rows.
  const isDssDataset = datasetKind === "dss";
  // Local datasets (specialized networks, analysis results) filter their
  // already-loaded rows client-side — they get distinct-value lists from
  // localRows and never the numeric range slider (range produces CQL for
  // the road_net server query, which a local table can't evaluate).
  const isLocalDataset = isSpecialized || datasetKind === "analysis";
  // DSS numeric columns (yoc, row_meter, carriage_w, length_km) get the same
  // range UI as the road table — the range is shipped to the DSS endpoints
  // as a { type: "range" } filter instead of CQL.
  const isNumericCol = !isLocalDataset && NUMERIC_COLS.includes(column.key);
  // {type:"range"}/{type:"op"} objects are valid filter values (slider /
  // Query panel) but have no checkbox state — only seed from real arrays.
  const [selected, setSelected] = useState(Array.isArray(currentFilters) ? currentFilters : []);
  const [distinctValues, setDistinctValues] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [searchTerm, setSearchTerm] = useState("");
  const [rangeValue, setRangeValue] = useState(null); // [lo, hi] for numeric
  const [yocYears, setYocYears] = useState([]); // distinct YOC years for the To/From selects

  const sortDistinctValues = (values) => {
    if (isNumericCol) return values; // skip sort for numeric — only need min/max
    return values.slice().sort((a, b) => {
      const aNum = Number(a);
      const bNum = Number(b);
      const aIsNum = Number.isFinite(aNum);
      const bIsNum = Number.isFinite(bNum);
      if (aIsNum && bIsNum) return aNum - bNum;
      if (aIsNum) return -1;
      if (bIsNum) return 1;
      return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
    });
  };

  // Reduce a distinct-value list to the [min, max] pair the range UI needs —
  // for YOC also the sorted list of real year values for the To/From selects.
  const applyNumericDistinct = (raw) => {
    const nums = raw.map(Number).filter(Number.isFinite);
    if (column.key === "yoc") {
      // YOC rows contain non-year junk (0, 5, 2026 etc.) — the
      // To/From selects and Min/Max labels only use values that
      // are actually years present in the column.
      const years = [...new Set(
        nums.filter((n) => Number.isInteger(n) && n >= 1900 && n <= 2100)
      )].sort((a, b) => a - b);
      setYocYears(years);
      const minV = years.length ? years[0] : 0;
      const maxV = years.length ? years[years.length - 1] : 0;
      setDistinctValues([minV, maxV]);
      setRangeValue([minV, maxV]);
    } else {
      const minV = nums.length ? Math.min(...nums) : 0;
      const maxV = nums.length ? Math.max(...nums) : 0;
      setDistinctValues([minV, maxV]);
      setRangeValue([minV, maxV]);
    }
  };

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);

    if (isLocalDataset) {
      const rows = Array.isArray(localRows) ? localRows : [];
      const uniq = new Set();

      // For drainage: if ward_no is being filtered and zone_no is selected, filter wards by zone
      if (isDrainage && column.key === "ward_no" && columnFilters?.zone_no && columnFilters.zone_no.length > 0) {
        const selectedZones = new Set(columnFilters.zone_no.map(String));
        for (const row of rows) {
          if (!row || typeof row !== "object") continue;
          const zoneNo = String(row?.zone_no || "");
          if (!selectedZones.has(zoneNo)) continue; // Skip rows not in selected zones
          const v = row[column.key];
          if (v === null || v === undefined || v === "") continue;
          uniq.add(String(v));
        }
      } else {
        // Normal behavior for all other cases
        for (const row of rows) {
          if (!row || typeof row !== "object") continue;
          const v = row[column.key];
          if (v === null || v === undefined || v === "") continue;
          uniq.add(String(v));
        }
      }

      const values = sortDistinctValues(Array.from(uniq));
      if (active) {
        setDistinctValues(values);
        setLoading(false);
      }
      return () => {
        active = false;
      };
    }

    if (isDssDataset) {
      const otherFilters = { ...(columnFilters || {}) };
      delete otherFilters[column.key];
      const params = new URLSearchParams({
        search: String(dssSearch || ""),
        filters: JSON.stringify(otherFilters),
      });
      // Non-YOC numeric columns only need min/max — computed server-side so
      // a >5000-value distinct list can't truncate the range endpoints.
      const numericParam = isNumericCol && column.key !== "yoc" ? "&numeric=1" : "";
      fetch(`/api/road-networks/${city}/dss/${dssModule}/distinct/${encodeURIComponent(column.key)}?${params}${numericParam}`)
        .then(res => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return res.json();
        })
        .then(data => {
          if (!active) return;
          if (data.error) { setError(data.error); setLoading(false); return; }
          const raw = (Array.isArray(data) ? data : [])
            .filter(v => v !== null && v !== undefined && v !== "");
          if (isNumericCol) {
            applyNumericDistinct(raw);
          } else {
            setDistinctValues(sortDistinctValues(raw.map(v => String(v))));
          }
          setLoading(false);
        })
        .catch(err => {
          console.error("Error fetching DSS distinct values:", err);
          if (active) { setError(err.message); setLoading(false); }
        });
      return () => {
        active = false;
      };
    }

    const otherFilters = { ...columnFilters };
    delete otherFilters[column.key];

    const colParts = Object.entries(otherFilters).map(([colKey, vals]) => {
      if (!vals) return null;
      if (vals?.type === "range") return vals.cql;
      if (vals.length === 0) return null;
      const numericColumns = ["road_id", "yoc", "row_meter", "carriage_w", "length_km"];
      const isNum = numericColumns.includes(colKey);
      if (isNum) {
        return `${colKey} IN (${vals.map(v => String(v)).join(",")})`;
      } else {
        return `${colKey} IN (${vals.map(v => `'${String(v).replace(/'/g, "''")}'`).join(",")})`;
      }
    }).filter(Boolean);

    const parts = [];
    if (baseFilter && baseFilter !== "INCLUDE") parts.push(baseFilter);
    if (colParts.length > 0) parts.push(colParts.join(" AND "));
    const filterStr = parts.join(" AND ");

    const url = `/api/road-networks/${city}/distinct/${column.key}?filter=${encodeURIComponent(filterStr)}${isNumericCol ? "&numeric=true" : ""}`;

    fetch(url)
      .then(res => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then(data => {
        if (active) {
          if (data.error) { setError(data.error); setLoading(false); return; }
          const raw = (Array.isArray(data) ? data : [])
            .filter(v => v !== null && v !== undefined && v !== "");

          if (isNumericCol) {
            applyNumericDistinct(raw);
          } else {
            const valid = raw.map(v => {
              if (["row_meter", "carriage_w", "length_km"].includes(column.key)) return Number(v).toFixed(2);
              return String(v);
            });
            setDistinctValues(sortDistinctValues(valid));
          }
          setLoading(false);
        }
      })
      .catch(err => {
        console.error("Error fetching distinct values:", err);
        if (active) { setError(err.message); setLoading(false); }
      });

    return () => { active = false; };
  }, [column.key, city, baseFilter, columnFilters, isLocalDataset, localRows, isDssDataset, dssModule, dssSearch]);

  const filteredValues = isNumericCol ? [] : distinctValues.filter(val =>
    val.toLowerCase().includes(searchTerm.toLowerCase())
  );

  const toggleValue = (val) => {
    setSelected((prev) =>
      prev.includes(val) ? prev.filter((v) => v !== val) : [...prev, val]
    );
  };

  // Numeric min/max from stored [min,max] pair
  const numMin = isNumericCol && distinctValues.length === 2 ? Number(distinctValues[0]) : 0;
  const numMax = isNumericCol && distinctValues.length === 2 ? Number(distinctValues[1]) : 0;

  const buildCombinedFilter = (range) => {
    const otherFilters = { ...columnFilters };
    delete otherFilters[column.key];

    const colParts = Object.entries(otherFilters).map(([colKey, vals]) => {
      if (!vals) return null;
      if (vals?.type === "range") return vals.cql;
      if (vals.length === 0) return null;
      const numericColumns = ["road_id", "yoc", "row_meter", "carriage_w", "length_km"];
      const isNum = numericColumns.includes(colKey);
      if (isNum) {
        return `${colKey} IN (${vals.map(v => String(v)).join(",")})`;
      }
      return `${colKey} IN (${vals.map(v => `'${String(v).replace(/'/g, "''")}'`).join(",")})`;
    }).filter(Boolean);

    const parts = [];
    if (baseFilter && baseFilter !== "INCLUDE") parts.push(baseFilter);
    if (colParts.length > 0) parts.push(colParts.join(" AND "));
    if (range && Number.isFinite(range[0]) && Number.isFinite(range[1])) {
      parts.push(`${column.key} >= ${range[0]} AND ${column.key} <= ${range[1]}`);
    }
    return parts.join(" AND ");
  };

  return (
    <div
      className="filter-dropdown"
      style={{
        position: "fixed",
        zIndex: 100002,
        top: position.top,
        bottom: position.bottom,
        left: position.left,
        maxHeight: position.maxHeight ? `${position.maxHeight}px` : "300px",
        display: "flex",
        flexDirection: "column",
        backgroundColor: "white",
        boxShadow: "0 4px 16px rgba(0,0,0,0.12)",
        borderRadius: "8px",
        border: "1px solid #e2e8f0",
        minWidth: "220px",
        maxWidth: "240px",
      }}
      onClick={(e) => e.stopPropagation()}
    >
      {!isNumericCol && (
        <div style={{ padding: "8px", borderBottom: "1px solid #eee" }}>
          <input
            type="text"
            placeholder={`Search ${column.label}...`}
            value={searchTerm}
            onChange={e => setSearchTerm(e.target.value)}
            style={{ width: "100%", padding: "4px", borderRadius: 4, border: "1px solid #e2e8f0" }}
            autoFocus
          />
        </div>
      )}

      <div style={{ overflowY: isNumericCol ? "hidden" : "auto", flex: 1, padding: isNumericCol ? 0 : "8px" }}>
        {loading ? (
          <div style={{ padding: "12px", color: "#666", fontSize: 13 }}>Loading...</div>
        ) : error ? (
          <div style={{ padding: "8px", color: "red", fontSize: 12 }}>Error: {error}</div>
        ) : isNumericCol ? (
          column.key === "yoc" ? (
            // YOC: To/From selects listing the years that actually exist
            // in the YOC column (first box is To, second is From).
            <div style={{ padding: "12px 8px", display: "flex", flexDirection: "column", gap: 8 }}>
              {[{ label: "To", idx: 1 }, { label: "From", idx: 0 }].map(({ label, idx }) => (
                <div key={label} style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span style={{ width: 38, fontSize: 12, fontWeight: 600, color: "#1e40af" }}>{label}</span>
                  <select
                    value={(rangeValue || [numMin, numMax])[idx]}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      const cur = rangeValue || [numMin, numMax];
                      const next = idx === 0 ? [v, cur[1]] : [cur[0], v];
                      setRangeValue(next);
                      if (onRangePreview) onRangePreview(buildCombinedFilter(next));
                    }}
                    style={{ flex: 1, padding: "4px 8px", borderRadius: 4, border: "1px solid #cbd5e1", fontSize: 12, color: "#1e40af", fontWeight: 600 }}
                  >
                    {yocYears.map((y) => (
                      <option key={y} value={y}>{y}</option>
                    ))}
                  </select>
                </div>
              ))}
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 10, color: "#64748b" }}>
                <span>Min: {numMin}</span><span>Max: {numMax}</span>
              </div>
            </div>
          ) : (
            <RangeSlider
              col={column}
              min={numMin}
              max={numMax}
              value={rangeValue || [numMin, numMax]}
              onChange={(nextRange) => {
                setRangeValue(nextRange);
                if (onRangePreview) {
                  onRangePreview(buildCombinedFilter(nextRange));
                }
              }}
            />
          )
        ) : filteredValues.length > 0 ? (
          <>
            <label style={{ display: "block", marginBottom: "6px", cursor: "pointer", fontSize: 13, fontWeight: 600, color: "#3b82f6", borderBottom: "1px solid #e2e8f0", paddingBottom: 4 }}>
              <input
                type="checkbox"
                checked={selected.length === filteredValues.length && filteredValues.length > 0}
                onChange={() => {
                  if (selected.length === filteredValues.length) {
                    setSelected([]);
                  } else {
                    setSelected([...filteredValues]);
                  }
                }}
              />{" "}
              {selected.length === filteredValues.length ? "Deselect All" : "Select All"}
              <span style={{ fontSize: 11, color: "#94a3b8", marginLeft: 6 }}>({filteredValues.length})</span>
            </label>
            {filteredValues.map((val) => (
              <label key={val} style={{ display: "block", marginBottom: "4px", cursor: "pointer", fontSize: 13 }}>
                <input
                  type="checkbox"
                  checked={selected.includes(val)}
                  onChange={() => toggleValue(val)}
                />{" "}
                {val}
              </label>
            ))}
          </>
        ) : (
          <div style={{ padding: "8px", color: "#999", fontSize: 13 }}>No options found</div>
        )}
      </div>

      <div className="filter-actions" style={{ borderTop: "1px solid #e2e8f0", padding: "8px", display: "flex", justifyContent: "space-between", background: "#fff", borderRadius: "0 0 8px 8px", gap: 6 }}>
        <button
          className="filter-btn clear-btn"
          style={{ flex: 1, padding: "5px 8px", background: "transparent", border: "1px solid #cbd5e1", borderRadius: 6, cursor: "pointer", fontSize: 12, color: "#475569" }}
          onClick={() => {
            setSelected([]);
            setRangeValue(numMin !== numMax ? [numMin, numMax] : null);
            onApply([]);
            if (onRangePreview) onRangePreview("");
            onClose();
          }}
        >
          Clear
        </button>
        <button
          className="filter-btn apply-btn"
          style={{ flex: 1, padding: "5px 8px", background: "#3b82f6", color: "white", border: "none", borderRadius: 6, cursor: "pointer", fontSize: 12, fontWeight: 600 }}
          onClick={() => {
            if (isNumericCol && rangeValue) {
              const [a, b] = rangeValue;
              if (Number.isFinite(a) && Number.isFinite(b)) {
                const lo = Math.min(a, b);
                const hi = Math.max(a, b);
                onApply(`${column.key} >= ${lo} AND ${column.key} <= ${hi}`);
              } else {
                onApply([]);
              }
            } else {
              onApply(selected);
            }
            if (onRangePreview) onRangePreview("");
            onClose();
          }}
        >
          Apply
        </button>
      </div>
    </div>
  );
};

const DashboardPage = () => {
  const location = useLocation();
  const queryParams = new URLSearchParams(location.search);
  const city = cityForSearch(location.search).toLowerCase(); // KMC links without ?city= are Kanpur
  const lcluInfo = useLcluLayers(city, cityConfig[city]);

  // A field-task deep link (KMC/iGile redirect) carries project_id/user_id
  // alongside mode=CHAINAGE — a plain manual "Chainage" button click never
  // has these. This is what distinguishes "someone was sent here to work on
  // one specific patch" from "a logged-in user is browsing Chainage mode
  // normally," which is why the whole restricted-chrome/scoped-data mode
  // below hangs off this specific combination, not just `mode` alone.
  const urlProjectId = queryParams.get("project_id");
  const urlUserId = queryParams.get("user_id");
  const urlZone = queryParams.get("zone");
  const urlWard = queryParams.get("ward");
  const urlTaskTitle = queryParams.get("title");
  const isFieldTaskMode =
    queryParams.get("mode") === "CHAINAGE" && !!(urlProjectId && urlUserId);

  // DSS (Decision Support System) is a normal Dashboard mode available to
  // every dashboard user in every city — it is not admin-only and must not
  // be confused with the field-task Chainage redirect above, which stays
  // driven by isFieldTaskMode/restrictedMode alone.

  useEffect(() => {
    logEvent("dashboard_opened", { city });
  }, [city]);

  const [showRoadSearch, setShowRoadSearch] = useState(false);
  // const [roadOptions, setRoadOptions] = useState([]);
  const [selectedRoad, setSelectedRoad] = useState("");

  // Shared by roadFilter/baseFilter's initial state just below — field-task
  // deep links need this value available synchronously on the very first
  // render, not one tick later via the "combine filters" effect further
  // down. roadFilter in particular is read directly by MapContainer's own
  // effects (the WFS hit-test fetch, the road layer's CQL) — if it started
  // at "" and only got the real value a render later, those effects fired
  // at least once fully unfiltered (a real, observed burst of "every road
  // in the city" requests) before catching up.
  const computeFieldTaskZoneWardFilter = () => {
    const params = new URLSearchParams(location.search);
    if (params.get("mode") !== "CHAINAGE") return "";
    const rawZone = params.get("zone");
    const rawWard = params.get("ward");
    const zoneNum = rawZone ? Number(rawZone) : NaN;
    const wardNum = rawWard ? Number(rawWard) : NaN;
    const parts = [];
    if (Number.isFinite(zoneNum)) parts.push(`zone_no=${zoneNum}`);
    if (Number.isFinite(wardNum)) parts.push(`ward_no=${wardNum}`);
    return parts.length ? parts.join(" AND ") : "";
  };
  const [roadFilter, setRoadFilter] = useState(computeFieldTaskZoneWardFilter); // ⭐ FILTER FOR WMS LAYER
  const [zoomFilter, setZoomFilter] = useState(""); // ⭐ FILTER FOR AUTO-ZOOM
  // Field-task deep links seed the road table/road-layer filter straight
  // from the URL's zone/ward on first render — without this, the table's
  // own data-fetch effect (driven entirely by baseFilter/roadFilter) has no
  // idea a specific zone/ward was requested and would load/export the
  // whole city's ~30k roads instead of the one patch task's area.
  const [baseFilter, setBaseFilter] = useState(computeFieldTaskZoneWardFilter); // ⭐ NEW: Base filter from Sidebar/Search
  // Starts as just the URL's own ward (fast, matches the initial baseFilter
  // above) then widens once /adjacent-wards resolves — loading roads for
  // the assigned ward plus whichever wards actually border it keeps the
  // "reduce load" goal while still showing a sensible working area instead
  // of a single ward isolated with no surrounding context.
  const [fieldTaskWardList, setFieldTaskWardList] = useState(() =>
    isFieldTaskMode && urlWard ? [String(urlWard)] : []
  );
  useEffect(() => {
    if (!isFieldTaskMode || !urlZone || !urlWard) return;
    let cancelled = false;
    fetch(
      `/api/road-networks/${city}/adjacent-wards?zone=${encodeURIComponent(urlZone)}&ward=${encodeURIComponent(urlWard)}`
    )
      .then((res) => (res.ok ? res.json() : []))
      .then((rows) => {
        if (cancelled) return;
        const wards = Array.isArray(rows)
          ? [...new Set(rows.map((r) => String(r.ward_no)).filter(Boolean))]
          : [];
        if (wards.length) setFieldTaskWardList(wards);
      })
      .catch(() => { });
    return () => {
      cancelled = true;
    };
  }, [isFieldTaskMode, city, urlZone, urlWard]);
  // Recomputed whenever fieldTaskWardList changes (single ward → widened
  // adjacency list) so both the "still untouched default" zoom-guard below
  // and the effect that pushes this into baseFilter stay in sync through
  // that transition.
  const fieldTaskDefaultFilter = isFieldTaskMode
    ? (() => {
      const zoneNum = urlZone ? Number(urlZone) : NaN;
      const parts = [];
      if (Number.isFinite(zoneNum)) parts.push(`zone_no=${zoneNum}`);
      const wardNums = fieldTaskWardList.map(Number).filter(Number.isFinite);
      if (wardNums.length === 1) parts.push(`ward_no=${wardNums[0]}`);
      else if (wardNums.length > 1) parts.push(`ward_no IN (${wardNums.join(",")})`);
      return parts.length ? parts.join(" AND ") : null;
    })()
    : null;
  useEffect(() => {
    if (!isFieldTaskMode || !fieldTaskDefaultFilter) return;
    setBaseFilter(fieldTaskDefaultFilter);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fieldTaskDefaultFilter, isFieldTaskMode]);
  const [queryVersion, setQueryVersion] = useState(0);
  const [showChainage, setShowChainage] = useState(false); //chainage
  // In-place Chainage mode toggle — replaces navigating to a separate
  // /chainage page. "/chainage" deep links (e.g. from the mobile field-task
  // app) redirect here with ?mode=CHAINAGE preserved, so this also picks
  // that up on load. //chainage
  const [mode, setMode] = useState(() => {
    // mode=DSS is restored on refresh too — the DSS-mode persistence
    // effect below keeps the URL in sync as the user toggles modes/modules.
    const urlMode = new URLSearchParams(location.search).get("mode");
    return urlMode === "CHAINAGE" ? "CHAINAGE" : urlMode === "DSS" ? "DSS" : "DASHBOARD";
  }); //chainage
  const handleChainageToggle = () => {
    setMode((m) => {
      if (m === "CHAINAGE") {
        // Turning Chainage off must take its whole panel/patch-selection
        // state with it — otherwise a road clicked while Chainage was on
        // leaves its panel stranded open after exit. Same cleanup routine
        // the panel's own ✕ button and "Clear" already use.
        mapRef.current?.closeChainagePanel?.();
        return "DASHBOARD";
      }
      if (!hasVisibleRoadLayer) {
        mapRef.current?.showFeatureNotice?.({
          feature: "Chainage",
          message: "Please open a road layer first — patch creation only works on a road layer.",
          dedupeKey: `chainage-no-road-layer|${city}|${Date.now()}`,
          autoDismissMs: 4500,
        });
        return m;
      }
      return "CHAINAGE";
    });
  }; //chainage

  // Deep link (?mode=CHAINAGE) to a city whose chainage is not ready: say so
  // once and stay on the normal map. A failed check falls back to the static config.
  useEffect(() => {
    if (!city || new URLSearchParams(location.search).get("mode") !== "CHAINAGE") return undefined;
    let dead = false;
    fetchChainageStatus(city).then((st) => {
      if (dead || st.available) return;
      setMode((m) => (m === "CHAINAGE" ? "DASHBOARD" : m));
      mapRef.current?.showFeatureNotice?.({
        feature: "Chainage",
        message: chainageUnavailableMessage(city, st.reason),
        dedupeKey: `${city}|chainage-deeplink-unavailable`,
      });
    });
    return () => { dead = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [city]);

  // DSS mode: a plain in-place Dashboard toggle, same shape as Chainage's
  // above but with no restrictedMode/role gating and no road-layer guard —
  // every dashboard user can turn it on. isDssMode intentionally does NOT
  // reuse restrictedMode; that flag must stay scoped to isFieldTaskMode only.
  const isDssMode = mode === "DSS";
  // Which DSS module (streetLight/underdeveloped/roadMaintenance/
  // encroachment) is currently rendered as a GeoServer WMS layer on the map.
  // Only ever set to a module that has already been confirmed READY by a
  // live WFS probe (see handleDssModuleSelect) — never set optimistically.
  const [activeDssModule, setActiveDssModule] = useState(null);
  const activeDssModuleConfig = isDssMode && activeDssModule
    ? resolveDssModule(activeDssModule, city)
    : null;

  // DSS table (GeoServer WFS, current map BBOX only — never a whole-city
  // fetch and never the DB-rendered /api/road-networks path). rows are
  // flattened WFS features (see flattenDssFeatures) so they can reuse the
  // exact same `row[col.key]` rendering the rest of this file uses.
  const [dssAllRows, setDssAllRows] = useState([]);
  const [dssColumnFilters, setDssColumnFilters] = useState({});
  const [dssLegendColorMap, setDssLegendColorMap] = useState({});
  const [dssTableStatus, setDssTableStatus] = useState(null); // null | "loading" | "ready" | "empty" | "error"
  const [dssTableMessage, setDssTableMessage] = useState("");
  const [dssTableMinimized, setDssTableMinimized] = useState(false);
  const [dssSearchQuery, setDssSearchQuery] = useState("");
  //s2

const dssPageSize = 100;
const [dssCurrentPage, setDssCurrentPage] = useState(1);
const [dssTotalRows, setDssTotalRows] = useState(0);
const [dssTotalLengthKm, setDssTotalLengthKm] = useState(null);

// Remember the first 1000 records.
const dssFirstBatchRef = useRef(null);

// Pages 1-10 use batch 1.
// Pages 11+ request their own page.
const dssRequestPage = dssCurrentPage <= 10
  ? 1
  : dssCurrentPage;

const [dssDebouncedSearch, setDssDebouncedSearch] = useState("");

useEffect(() => {
  const timer = setTimeout(() => {
    setDssDebouncedSearch(dssSearchQuery.trim());
  }, 350);

  return () => clearTimeout(timer);
}, [dssSearchQuery]);

  const dssTableAbortRef = useRef(null);
  const dssAvailabilityAbortRef = useRef(null);

  // Per city+module availability, cached across clicks (never assumed —
  // populated only by a real WFS probe, except Encroachment's confirmed
  // whitelist, which needs no round trip to know it's missing).
  const dssStatusCacheRef = useRef({});
  const [dssStatusVersion, setDssStatusVersion] = useState(0);
  const [dssCheckingModule, setDssCheckingModule] = useState(null);
  const getDssModuleStatus = useCallback(
    (moduleKey) => dssStatusCacheRef.current[`${city}|${moduleKey}`] || DSS_STATUS.UNKNOWN,
    [city]
  );
  const setDssModuleStatus = useCallback((moduleKey, status) => {
    dssStatusCacheRef.current[`${city}|${moduleKey}`] = status;
    setDssStatusVersion((v) => v + 1);
  }, [city]);
  const dssModuleStatusMap = useMemo(
    () => Object.fromEntries(DSS_MODULE_ORDER.map((k) => [k, getDssModuleStatus(k)])),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [city, dssStatusVersion, getDssModuleStatus]
  );
  // Encroachment's availability is knowable from the confirmed-layer
  // whitelist alone — seed it per city without waiting for a click.
  useEffect(() => {
    const resolved = resolveDssModule("encroachment", city);
    if (resolved?.knownUnavailable) setDssModuleStatus("encroachment", DSS_STATUS.LAYER_MISSING);
  }, [city, setDssModuleStatus]);

  // Wipes the active DSS WMS layer (via activeDssModule -> null, consumed
  // by MapContainer), table rows, legend/counts, and any in-flight table
  // fetch — used both mid module-switch (before resolving the new module)
  // and on Exit DSS. Never touches roadFilter/baseFilter/columnFilters or
  // any Chainage state.
  const clearDssDisplayState = useCallback(() => {
    dssTableAbortRef.current?.abort();
    setDssAllRows([]);
    //s2
     dssFirstBatchRef.current = null;
  setDssTotalRows(0);
  setDssTotalLengthKm(null);
  setDssCurrentPage(1);
    setDssColumnFilters({});
    setDssTableStatus(null);
    setDssTableMessage("");
    setDssSearchQuery("");
    setDssTableMinimized(false);
    // Drop a lingering DSS column-filter dropdown so a stale "dss:<col>"
    // pointer isn't left open against rows that just got cleared out. This
    // only ever runs from DSS-mode call sites, so it's safe to unconditionally
    // clear — a normal-table dropdown can't be open at the same time DSS
    // state is being cleared (the two tables are mutually exclusive).
    setActiveFilterColumn(null);
    setFilterPosition(null);
  }, []);

  const handleDssToggle = () => {
    setMode((m) => {
      if (m === "DSS") {
        setActiveDssModule(null);
        clearDssDisplayState();
        dssAvailabilityAbortRef.current?.abort();
        setDssCheckingModule(null);
        // A road picked via the DSS search/map belongs to the DSS picture —
        // drop it on exit so the shared zoom/selection state doesn't get
        // re-fetched against the road-network endpoints as a stale remnant.
        setZoomFilter("");
        setSelectedRoad("");
        setSelectedRoadId(null);
        setSelectedRoadIds([]);
        return "DASHBOARD";
      }
      return "DSS";
    });
  };

  // Layer-switching rule: clear the previously active DSS WMS layer/table/
  // legend/info immediately, THEN resolve the clicked module's GeoServer
  // availability with a live WFS probe, THEN either activate it (WMS +
  // table) or leave the map with no DSS layer and show the pending toast.
  // Never leaves a stale module's layer/table/legend on screen while a new
  // one is being checked.
  // Returns true when the module was actually activated — the Query panel
  // awaits this before applying filters to a not-yet-active DSS layer.
  const handleDssModuleSelect = async (moduleKey) => {
    setActiveDssModule(null);
    clearDssDisplayState();

    const resolved = resolveDssModule(moduleKey, city);
    if (!resolved || !resolved.layer || resolved.knownUnavailable) {
      setDssModuleStatus(moduleKey, DSS_STATUS.LAYER_MISSING);
      mapRef.current?.showFeatureNotice?.({
        feature: "DSS",
        message: dssPendingToastMessage(resolved?.label || moduleKey, city),
        dedupeKey: `dss-pending|${city}|${moduleKey}`,
        autoDismissMs: 4000,
      });
      return false;
    }

    // Already confirmed READY earlier this city session — activate
    // immediately instead of depending on a second live WFS round trip
    // succeeding. This is what makes clicking back to an already-working
    // module (e.g. Street Light, after trying an unavailable one) instant
    // and reliable rather than re-probing GeoServer every single click.
    if (getDssModuleStatus(moduleKey) === DSS_STATUS.READY) {
      setActiveDssModule(moduleKey);
      return true;
    }

    dssAvailabilityAbortRef.current?.abort();
    const controller = new AbortController();
    dssAvailabilityAbortRef.current = controller;
    setDssCheckingModule(moduleKey);
    let status;
    try {
      status = await checkDssLayerAvailability(GEOSERVER_BASE, resolved.layer, { signal: controller.signal });
    } catch (err) {
      if (err?.name === "AbortError") return false; // superseded by a newer click
      status = DSS_STATUS.WFS_ERROR;
    }
    if (controller.signal.aborted) return false;
    setDssCheckingModule(null);
    setDssModuleStatus(moduleKey, status);

    if (status !== DSS_STATUS.READY) {
      mapRef.current?.showFeatureNotice?.({
        feature: "DSS",
        message: dssPendingToastMessage(resolved.label, city),
        dedupeKey: `dss-pending|${city}|${moduleKey}`,
        autoDismissMs: 4000,
      });
      return false;
    }

    setActiveDssModule(moduleKey);
    return true;
  };

  // Keep the DSS mode + active module mirrored in the URL so a browser
  // refresh lands back on the same DSS page instead of falling back to
  // the road network. Written via history.replaceState (not navigate) so
  // react-router's `location` — and every effect keyed on
  // location.search — stays stable; the params are only read back by the
  // mount-time mode init above and the restore effect below on the next
  // full page load. Other params (city, chainage deep-link params) are
  // never touched: a non-DSS mode only deletes the params this effect
  // owns.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const before = params.toString();
    if (mode === "DSS") {
      params.set("mode", "DSS");
      if (activeDssModule) params.set("dss_module", activeDssModule);
      else params.delete("dss_module");
    } else {
      if (params.get("mode") === "DSS") params.delete("mode");
      params.delete("dss_module");
    }
    const next = params.toString();
    if (next !== before) {
      window.history.replaceState(
        null,
        "",
        `${window.location.pathname}${next ? `?${next}` : ""}${window.location.hash}`
      );
    }
  }, [mode, activeDssModule]);

  // Refresh restore: when the page loads straight into DSS mode
  // (mode=DSS in the URL), re-run the normal module-selection path —
  // live WFS availability probe + table/legend setup — for the module
  // saved in dss_module. Once only, so a later manual DSS toggle doesn't
  // re-trigger it.
  const dssModuleRestoreRef = useRef(false);
  useEffect(() => {
    if (dssModuleRestoreRef.current || !isDssMode) return;
    dssModuleRestoreRef.current = true;
    const mod = new URLSearchParams(window.location.search).get("dss_module");
    if (mod && resolveDssModule(mod, city)) handleDssModuleSelect(mod);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDssMode]);

  // ⭐ NEW: Generic Layer Filters (for Attribute Query)
  const [layerFilters, setLayerFilters] = useState({});

  // ⭐ NEW: Draw Mode State (for Spatial Query)
  const [drawMode, setDrawMode] = useState(null); // { layer: "...", type: "Polygon" }

  // ⭐ Lifted state for LayerSwitcher target to ensure it exists before Map uses it
  const mapRef = useRef(null);
  const [baseMap, setBaseMap] = useState("osm");
  const [overlayVisibility, setOverlayVisibility] = useState({
    zoneBoundary: true,
    wardBoundary: true,
  });
  const [layerVisibility, setLayerVisibility] = useState({
    network: {}, // Roads OFF by default per user request
    amenities: {},
    others: {},
    utility: {},
    lclu: {},
    roadClassifications: {},
    specializedOptions: {}, // e.g. { sewage: 'diameter' }
  });
  // LCLU-only transparency control — a single slider covers whichever LCLU
  // sub-layer(s) are currently toggled on, rather than one per layer
  // (there's normally only one active at a time anyway, and the sidebar
  // only shows this control while at least one is). 1 = fully opaque,
  // matching every other layer's default rendering.
  const [lcluOpacity, setLcluOpacity] = useState(1);
  // Chainage/patch creation only makes sense once some road layer is on the
  // map — it needs a road to click. Covers the main Road Network toggle, any
  // road-classification (category) layer, and the "INCLUDE" sentinel
  // baseFilter uses when roads are shown via a filter/summary-chart click. //chainage
  const hasVisibleRoadLayer =
    !!layerVisibility?.network?.roads ||
    Object.values(layerVisibility?.roadClassifications || {}).some(Boolean) ||
    baseFilter === "INCLUDE" ||
    (!!roadFilter && roadFilter.trim() !== ""); //chainage
  const [currentPage, setCurrentPage] = useState(1);
  // Field-task/KMC deep-link sessions (the "redirection page") get a
  // smaller page size - that flow is used on phones in the field, where a
  // 100-row page is unwieldy. The normal dashboard table keeps 100.
  const recordsPerPage = isFieldTaskMode ? 25 : 100;
  // Live extent sync: [minLon, minLat, maxLon, maxLat] of the map's current
  // viewport, reported (debounced) by MapContainer via onMapExtentChange.
  const [mapExtent, setMapExtent] = useState(null);
  const handleMapExtentChange = useCallback((extent) => {
    setMapExtent((prev) => {
      if (prev && prev.length === 4 && extent.every((v, i) => Math.abs(v - prev[i]) < 1e-6)) {
        return prev;
      }
      return extent;
    });
  }, []);
  const [isTableMinimized, setIsTableMinimized] = useState(false);
  const isPhone = useIsPhone();
  const [selectedRoadId, setSelectedRoadId] = useState(null);
  const [selectedRoadIds, setSelectedRoadIds] = useState([]);
  const [isMultiSelectMode, setIsMultiSelectMode] = useState(false);
  // Adjacent-but-not-yet-selected roads from fetchAndApplyMultiRoadCandidates
  // — rendered by MapContainer at a middle dimming tier (dimmed background,
  // but distinguishable from fully-irrelevant roads) so a field worker can
  // see what's pickable next, not just what's already selected. //chainage
  const [multiSelectCandidateRoadIds, setMultiSelectCandidateRoadIds] = useState([]);

  const normalizeLayerName = (value) => String(value || "").replace(/\s*:\s*/g, ":").trim();

  // ⭐ NEW: table data state
  const [tableDataset, setTableDataset] = useState({
    kind: "roads",
    title: "Road Network",
    networkId: null,
    option: null,
    layerName: null,
    columns: null,
  });
  const [tableRows, setTableRows] = useState([]);
  // True when `tableRows` holds exactly ONE server-side page of the
  // filtered result set (fetched with page/limit - see the road-table
  // fetch effect). Pagination then skips client-side slicing and every
  // page navigation fetches its own page from /details. False when
  // tableRows is a complete local result set (analysis / spatial query /
  // specialized flows) that still needs client-side slicing.
  const [tableRowsAreServerPage, setTableRowsAreServerPage] = useState(false);
  const [globalTableMetrics, setGlobalTableMetrics] = useState({ total_roads: 0, total_length_km: 0 });

  // Debug logging for tableRows changes
  useEffect(() => {
    console.log("Dashboard: tableRows updated to", tableRows.length, "rows");
  }, [tableRows]);
  const [liveTableMetrics, setLiveTableMetrics] = useState(null);
  const liveMetricsRef = useRef({ requestId: 0, controller: null });
  const liveMetricsTimerRef = useRef(null);
  const [shouldFetchTable, setShouldFetchTable] = useState(true);
  const [columnFilters, setColumnFilters] = useState({});
  const [specializedAllRows, setSpecializedAllRows] = useState([]);
  const [specializedColumnFilters, setSpecializedColumnFilters] = useState({});
  // Analysis-table filters live in their own bucket — they must filter
  // the loaded analysis rows locally, never the whole road_net table.
  const [analysisColumnFilters, setAnalysisColumnFilters] = useState({});
  const [isLoading, setIsLoading] = useState(false); // ⭐ NEW: Global loading state
  const [loadingLabels, setLoadingLabels] = useState([]); // Friendly names of whatever's currently loading
  // Reference-counted loading registry: any number of independent things
  // (map tiles/layers, table fetches, future features) can be loading at
  // once — each keeps its own key so one finishing early doesn't hide the
  // indicator while another is still in flight. To show a spinner/loading
  // strip for a new feature, just call beginLoading('myKey', 'Friendly
  // label') / endLoading('myKey') around it; no other wiring needed.
  const loadingRegistryRef = useRef(new Map());
  const loadingStartedAtRef = useRef(new Map());
  const recomputeLoading = useCallback(() => {
    const labels = Array.from(new Set(loadingRegistryRef.current.values()));
    setLoadingLabels(labels);
    setIsLoading(labels.length > 0);
  }, []);
  const beginLoading = useCallback((key, label) => {
    loadingRegistryRef.current.set(key, label || "Loading");
    loadingStartedAtRef.current.set(key, performance.now());
    // "map" is logged with per-layer detail by mapLoadingTracker.js already
    // — logging it again here would just be a redundant, less-detailed
    // duplicate of the same event.
    if (key !== "map") logEvent("table_load_start", { key, label });
    recomputeLoading();
  }, [recomputeLoading]);
  const endLoading = useCallback((key) => {
    loadingRegistryRef.current.delete(key);
    const startedAt = loadingStartedAtRef.current.get(key);
    loadingStartedAtRef.current.delete(key);
    if (key !== "map" && startedAt !== undefined) {
      logEvent("table_load_end", { key, durationMs: Math.round(performance.now() - startedAt) });
    }
    recomputeLoading();
  }, [recomputeLoading]);
  const handleMapLoadingChange = useCallback((loading, labels) => {
    if (loading) beginLoading("map", (labels && labels.length ? labels : ["map"]).join(", "));
    else endLoading("map");
  }, [beginLoading, endLoading]);
  const [isDownloading, setIsDownloading] = useState(false); // ⭐ Download in progress
  // Excel export scope choice ("current filtered view" vs "complete city
  // data") — null when closed. counts/estimates are filled in async right
  // after opening (see openExcelScopeModal), so the dialog first renders
  // with a loading state rather than blocking on the network before
  // showing anything.
  const [excelScopeModal, setExcelScopeModal] = useState(null);
  const [activeFilterColumn, setActiveFilterColumn] = useState(null);
  const [filterPosition, setFilterPosition] = useState(null);
  // Only one bottom table (road table vs. chainage patch table) may be
  // visible at a time — set true while the patch table is open so the road
  // table's render condition below can hide itself. //chainage
  const [patchTableActive, setPatchTableActive] = useState(false); //chainage
  const prevTableStateRef = useRef(null);
  const lastStableStateRef = useRef(null);
  const mapFilterActiveRef = useRef(false);
  const lastFilterSourceRef = useRef(null);
  const tableFetchIdRef = useRef(0);
  const capturePrevState = useCallback(() => {
    const map =
      mapRef.current?.instance || mapRef.current?.map || mapRef.current;
    const view = map?.getView ? map.getView() : null;
    return {
      baseFilter,
      columnFilters,
      roadFilter,
      zoomFilter,
      tableRows,
      tableRowsAreServerPage,
      currentPage,
      selectedRoad,
      selectedRoadId,
      selectedRoadIds,
      isMultiSelectMode,
      layerVisibility,
      mapView: view
        ? {
          center: view.getCenter(),
          zoom: view.getZoom(),
          rotation: view.getRotation(),
        }
        : null,
    };
  }, [
    baseFilter,
    columnFilters,
    roadFilter,
    zoomFilter,
    tableRows,
    tableRowsAreServerPage,
    currentPage,
    selectedRoad,
    selectedRoadId,
    selectedRoadIds,
    isMultiSelectMode,
    layerVisibility,
  ]);

  // Close dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = () => {
      setActiveFilterColumn(null);
      setFilterPosition(null);
    };
    window.addEventListener("click", handleClickOutside);
    return () => window.removeEventListener("click", handleClickOutside);
  }, []);

  const roadTableColumns = [
    { label: "Road Id", key: "road_id" },
    { label: "Zone No.", key: "zone_no", filterable: true },
    { label: "Zone Name", key: "zone_name" },
    { label: "Ward No.", key: "ward_no", filterable: true },
    { label: "Ward Name", key: "ward_name" },
    { label: "Ownership", key: "ownership", filterable: true },
    { label: "Road Name", key: "road_name" },
    { label: "Condition", key: "condition", filterable: true },
    { label: "Category", key: "category", filterable: true },
    { label: "Material", key: "material", filterable: true },
    { label: "Years Of Constructions", key: "yoc", filterable: true },
    { label: "Scheme", key: "cus_class", filterable: true },
    { label: "Row(m)", key: "row_meter", filterable: true },
    { label: "Carriage Way", key: "carriage_w", filterable: true },
    { label: "Length (km)", key: "length_km", filterable: true },
  ];

  const formatGenericColumnLabel = (value) =>
    String(value || "")
      .replace(/_/g, " ")
      .replace(/\b\w/g, (c) => c.toUpperCase());

  const genericTableColumns = useMemo(() => {
    if (tableDataset.kind !== "specialized") return [];

    const payloadColumns = Array.isArray(tableDataset.columns) ? tableDataset.columns : null;
    const hidden = new Set(["geometry", "geom", "gid", "id"]);

    const baseKeys = (payloadColumns && payloadColumns.length > 0)
      ? payloadColumns.filter((k) => k && !hidden.has(String(k).toLowerCase()))
      : (() => {
        const keys = new Set();
        (tableRows || []).slice(0, 50).forEach((row) => {
          if (!row || typeof row !== "object") return;
          Object.keys(row).forEach((k) => {
            if (!k) return;
            if (hidden.has(String(k).toLowerCase())) return;
            keys.add(k);
          });
        });
        return Array.from(keys);
      })();

    const order = Array.isArray(tableDataset.columnOrder) ? tableDataset.columnOrder : null;
    const labelMap =
      tableDataset.columnLabelMap && typeof tableDataset.columnLabelMap === "object"
        ? tableDataset.columnLabelMap
        : null;
    if (order && order.length > 0) {
      const present = new Set(baseKeys);
      const ordered = order.filter((k) => present.has(k));
      const remaining = baseKeys.filter((k) => !ordered.includes(k));
      const finalKeys = [...ordered, ...remaining];
      return finalKeys.map((key) => ({
        label: (labelMap && labelMap[key]) ? labelMap[key] : formatGenericColumnLabel(key),
        key,
        filterable: true,
      }));
    }

    return baseKeys.map((key) => ({ label: formatGenericColumnLabel(key), key, filterable: true }));
  }, [tableDataset.kind, tableDataset.columns, tableDataset.columnOrder, tableDataset.columnLabelMap, tableRows]);

  const tableColumns = tableDataset.kind === "specialized" ? genericTableColumns : roadTableColumns;
  const showRoadCards = isPhone && isFieldTaskMode && tableDataset.kind === "roads";

  // ⭐ NEW: Combine Base Filter + Column Filters
  useEffect(() => {
    // 1. Build CQL from column filters
    const colParts = Object.entries(columnFilters).map(([colKey, vals]) => {
      if (!vals) return null;
      if (vals?.type === "range") return vals.cql;
      if (vals.length === 0) return null;

      const numericColumns = ["road_id", "yoc", "row_meter", "carriage_w", "length_km"];
      const isNumeric = numericColumns.includes(colKey);

      if (isNumeric) {
        const inClause = vals.map(v => String(v)).join(",");
        return `${colKey} IN (${inClause})`;
      } else {
        const inClause = vals.map(v => `'${String(v).replace(/'/g, "''")}'`).join(",");
        return `${colKey} IN (${inClause})`;
      }
    }).filter(Boolean);

    const colCql = colParts.length > 0 ? colParts.join(" AND ") : "";

    // 2. Combine with Base Filter
    const parts = [];
    if (baseFilter) parts.push(baseFilter);
    if (colCql) parts.push(colCql);

    const finalFilter = parts.join(" AND ");

    setRoadFilter(finalFilter);

    // Sync zoom filter if main filter changes (except when clicking rows which handles zoom separately)
    // Note: We check if finalFilter differs to avoid loops, though setRoadFilter does that too.
    const isUntouchedFieldTaskDefault =
      fieldTaskDefaultFilter &&
      finalFilter === fieldTaskDefaultFilter &&
      lastFilterSourceRef.current === null;
    if (
      finalFilter !== roadFilter &&
      lastFilterSourceRef.current !== "map" &&
      // "table-candidates" already set its own selection-only zoomFilter
      // (see fetchAndApplyMultiRoadCandidates) — this generic sync would
      // otherwise immediately overwrite it with the full candidate-pool
      // filter, reintroducing the zoom-out-to-fit-everything bug.
      lastFilterSourceRef.current !== "table-candidates" &&
      !isUntouchedFieldTaskDefault
    ) {
      setZoomFilter(finalFilter);
    }
  }, [baseFilter, columnFilters, queryVersion, fieldTaskDefaultFilter]); // Removed roadFilter from dependency to avoid loop

  const requestLiveMetrics = useCallback((filterExpr) => {
    if (liveMetricsTimerRef.current) {
      clearTimeout(liveMetricsTimerRef.current);
    }
    if (!filterExpr || !String(filterExpr).trim()) {
      if (liveMetricsRef.current.controller) {
        liveMetricsRef.current.controller.abort();
        liveMetricsRef.current.controller = null;
      }
      setLiveTableMetrics(null);
      return;
    }
    liveMetricsTimerRef.current = setTimeout(() => {
      if (liveMetricsRef.current.controller) {
        liveMetricsRef.current.controller.abort();
      }
      const controller = new AbortController();
      const requestId = liveMetricsRef.current.requestId + 1;
      liveMetricsRef.current = { requestId, controller };
      fetch(`/api/road-networks/${city}/details?filter=${encodeURIComponent(filterExpr)}&page=1&limit=1`, { signal: controller.signal })
        .then((res) => res.json())
        .then((data) => {
          if (controller.signal.aborted) return;
          if (requestId !== liveMetricsRef.current.requestId) return;
          setLiveTableMetrics({
            total_roads: data.total || 0,
            total_length_km: data.total_length_km || 0
          });
        })
        .catch((err) => {
          if (controller.signal.aborted) return;
          console.error("Live metrics error:", err);
        });
    }, 300);
  }, [city]);

  useEffect(() => {
    if (!activeFilterColumn) {
      setLiveTableMetrics(null);
    }
  }, [activeFilterColumn]);

  useEffect(() => {
    setLiveTableMetrics(null);
  }, [roadFilter]);

  useEffect(() => () => {
    if (liveMetricsTimerRef.current) clearTimeout(liveMetricsTimerRef.current);
    if (liveMetricsRef.current.controller) liveMetricsRef.current.controller.abort();
  }, []);

  const applySpecializedFilters = useCallback((rows, filters) => {
    const src = Array.isArray(rows) ? rows : [];
    const entries = Object.entries(filters || {}).filter(([, v]) => Array.isArray(v) && v.length > 0);
    console.log("applySpecializedFilters called:", {
      totalRows: src.length,
      filters: filters,
      activeEntries: entries
    });
    if (entries.length === 0) return src;

    const filtered = src.filter((row) => {
      if (!row || typeof row !== "object") return false;
      for (const [colKey, vals] of entries) {
        const cell = row[colKey];
        const cellStr = cell === null || cell === undefined ? "" : String(cell);
        if (!vals.map(String).includes(cellStr)) return false;
      }
      return true;
    });
    console.log("Filtered result:", filtered.length, "rows");
    return filtered;
  }, []);

  // BBOX-aware DSS table fetch — reruns whenever the active module or the
  // current map viewport (mapExtent, already debounced upstream by
  // MapContainer's own moveend handler) changes. Aborts any in-flight
  // request from a previous module/extent. Reads the module's MV via
  // /api/road-networks — the DSS table comes from the DB; the map layer
  // and legend colors come from GeoServer.
  //s2

useEffect(() => {
  if (!isDssMode || !activeDssModule) return undefined;

  const key = JSON.stringify([
    city,
    activeDssModule,
    dssDebouncedSearch,
    dssColumnFilters
  ]);

  // Reuse cached 1000 records on pages 1-10.
  if (
    dssRequestPage === 1 &&
    dssFirstBatchRef.current?.key === key
  ) {
    const cached = dssFirstBatchRef.current;
    setDssAllRows(cached.rows);
    setDssTotalRows(cached.total);
    setDssTotalLengthKm(cached.totalLengthKm ?? null);
    setDssTableStatus(cached.rows.length ? "ready" : "empty");
    return undefined;
  }

  const controller = new AbortController();
  dssTableAbortRef.current = controller;

  setDssTableStatus("loading");
  setDssTableMessage("");

  const firstBatch = dssRequestPage === 1;

  const params = new URLSearchParams({
    page: String(dssRequestPage),
    limit: String(firstBatch ? 1000 : 100),
    includeTotal: firstBatch ? "1" : "0",
    search: dssDebouncedSearch,
    filters: JSON.stringify(dssColumnFilters)
  });

  fetch(
    `/api/road-networks/${city}/dss/${activeDssModule}/rows?${params}`,
    { signal: controller.signal }
  )
    .then(res => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    })
    .then(result => {
      if (controller.signal.aborted) return;

      const rows = result.data || [];

      if (firstBatch) {
        const total = result.total ?? 0;
        const totalLengthKm = result.total_length_km ?? null;

        dssFirstBatchRef.current = { key, rows, total, totalLengthKm };
        setDssTotalRows(total);
        setDssTotalLengthKm(totalLengthKm);
      }

      setDssAllRows(rows);
      setDssTableStatus(rows.length ? "ready" : "empty");
      setDssTableMessage(
        rows.length ? "" : "No matching DSS records."
      );
    })
    .catch(err => {
      if (controller.signal.aborted) return;

      console.error("DSS fetch error:", err);
      setDssTableStatus("error");
      setDssTableMessage("Unable to load DSS data.");
    });

  return () => controller.abort();
}, [
  isDssMode,
  activeDssModule,
  city,
  dssRequestPage,
  dssDebouncedSearch,
  dssColumnFilters
]);


  //s2
  const dssFilteredRows = dssAllRows;

  const dssColumns = useMemo(
    () => (activeDssModule ? buildDssColumns(activeDssModule, dssFilteredRows) : []),
    [activeDssModule, dssFilteredRows]
  );
  // Server-side GROUP BY counts for the module's category column — the
  // table is server-paginated, so counting loaded rows (dssAllRows) would
  // only ever reflect the fetched batch. Honors the same search + filters
  // as the rows endpoint so legend counts mirror the filtered view.
  const [dssCategoryGroups, setDssCategoryGroups] = useState(null);
  const dssCategoryField = activeDssModuleConfig?.categoryField || null;
  useEffect(() => {
    if (!isDssMode || !activeDssModule || !dssCategoryField) {
      setDssCategoryGroups(null);
      return undefined;
    }
    const controller = new AbortController();
    const params = new URLSearchParams({
      search: dssDebouncedSearch,
      filters: JSON.stringify(dssColumnFilters),
    });
    fetch(
      `/api/road-networks/${city}/dss/${activeDssModule}/counts/${encodeURIComponent(dssCategoryField)}?${params}`,
      { signal: controller.signal }
    )
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((data) => {
        if (!controller.signal.aborted) setDssCategoryGroups(Array.isArray(data) ? data : []);
      })
      .catch(() => {
        // Keep null (not []) on failure so the legend falls back to
        // row-counting instead of rendering all-zero counts.
        if (!controller.signal.aborted) setDssCategoryGroups(null);
      });
    return () => controller.abort();
  }, [isDssMode, activeDssModule, dssCategoryField, city, dssDebouncedSearch, dssColumnFilters]);

  const dssLegendItems = useMemo(() => {
    if (!activeDssModule) return [];
    const grouped = dssCategoryGroups
      ? buildDssLegendCountsFromGroups(activeDssModule, dssCategoryGroups)
      : null;
    if (grouped) return grouped;
    return buildDssLegendCounts(activeDssModule, dssFilteredRows);
  }, [activeDssModule, dssCategoryGroups, dssFilteredRows]);
  // Legend swatch colors for EVERY DSS module come from the active
  // layer's GeoServer style (GetLegendGraphic) — no hard-coded palette.
  useEffect(() => {
    if (!isDssMode || !activeDssModule || !activeDssModuleConfig?.layer) {
      setDssLegendColorMap({});
      return;
    }
    const controller = new AbortController();
    const url = `${GEOSERVER_BASE}/wms?REQUEST=GetLegendGraphic&VERSION=1.0.0&FORMAT=application/json&LAYER=${encodeURIComponent(activeDssModuleConfig.layer)}`;
    fetch(url, { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        const rules = json?.Legend?.[0]?.rules || [];
        const next = {};
        rules.forEach((rule) => {
          const key = getDssLegendKeyFromRule(activeDssModule, rule);
          const color = getLegendRuleColor(rule);
          if (key && color) next[key] = color;
        });
        setDssLegendColorMap(next);
      })
      .catch((err) => {
        if (err?.name !== "AbortError") setDssLegendColorMap({});
      });
    return () => controller.abort();
  }, [isDssMode, activeDssModule, activeDssModuleConfig?.layer]);
  const effectiveDssLegendItems = useMemo(
    () => dssLegendItems.map((item) => ({ ...item, color: dssLegendColorMap[item.key] || item.color })),
    [dssLegendItems, dssLegendColorMap]
  );
  const dssLegendGroups = useMemo(() => {
    if (!activeDssModule || !effectiveDssLegendItems.length) return [];
    return [{
      id: activeDssModule,
      title: activeDssModuleConfig?.label || activeDssModule,
      rows: effectiveDssLegendItems.map(({ label, color, count }) => ({ label, color, count })),
    }];
  }, [activeDssModule, activeDssModuleConfig, effectiveDssLegendItems]);

  const handleDssColumnFilterChange = (key, selectedValues) => {
    setDssColumnFilters((prev) => {
      const next = { ...prev };
      // Numeric range filters arrive as a CQL fragment ("yoc >= 2007 AND
      // yoc <= 2025") — same shape the road table emits — but stored as a
      // structured { type: "range" } so the DSS endpoints can parameterize it.
      const rangeMatch = typeof selectedValues === "string"
        ? /^\s*([A-Za-z_]\w*)\s*>=\s*(-?\d+(?:\.\d+)?)\s+AND\s+\1\s*<=\s*(-?\d+(?:\.\d+)?)\s*$/i.exec(selectedValues)
        : null;
      if (rangeMatch && rangeMatch[1].toLowerCase() === String(key).toLowerCase()) {
        next[key] = { type: "range", min: Number(rangeMatch[2]), max: Number(rangeMatch[3]) };
      } else if (Array.isArray(selectedValues) && selectedValues.length > 0) {
        next[key] = selectedValues.map(String);
      } else {
        delete next[key];
      }
      return next;
    });
    setDssCurrentPage(1);
  };

  
  //s2

useEffect(() => {
  setDssCurrentPage(1);
}, [activeDssModule, city, dssDebouncedSearch, dssColumnFilters]);

const dssTotalPages = Math.max(
  1,
  Math.ceil(dssTotalRows / dssPageSize)
);

const dssCurrentRecords = dssCurrentPage <= 10
  ? dssAllRows.slice(
      (dssCurrentPage - 1) * dssPageSize,
      dssCurrentPage * dssPageSize
    )
  : dssAllRows;

const dssIndexOfFirst =
  (dssCurrentPage - 1) * dssPageSize;

const dssIndexOfLast =
  dssIndexOfFirst + dssCurrentRecords.length;


  const specializedLayerNameRef = useRef(null);
  const buildSpecializedCqlFilter = useCallback((filters) => {
    const entries = Object.entries(filters || {}).filter(([, v]) => Array.isArray(v) && v.length > 0);
    if (!entries.length) return "";
    const numericRe = /^-?\d+(?:\.\d+)?$/;
    return entries
      .map(([key, vals]) => {
        const parts = vals.map((v) => String(v).trim()).filter(Boolean);
        if (!parts.length) return null;
        const isNumeric = parts.every((v) => numericRe.test(v));
        if (isNumeric) return `${key} IN (${parts.join(",")})`;
        const quoted = parts.map((v) => `'${v.replace(/'/g, "''")}'`).join(",");
        return `${key} IN (${quoted})`;
      })
      .filter(Boolean)
      .join(" AND ");
  }, []);

  // CQL mirror of dssColumnFilters for the DSS WMS layer — values are
  // always quoted because MV column types vary per module (GeoServer
  // coerces string literals to numeric bindings, but not the reverse).
  const dssCqlFilter = useMemo(() => {
    const isRange = (v) =>
      v && typeof v === "object" && !Array.isArray(v) && v.type === "range" &&
      Number.isFinite(Number(v.min)) && Number.isFinite(Number(v.max));
    const isOp = (v) =>
      v && typeof v === "object" && !Array.isArray(v) && v.type === "op";
    const entries = Object.entries(dssColumnFilters || {}).filter(
      ([, v]) => (Array.isArray(v) && v.length > 0) || isRange(v) || isOp(v)
    );
    if (!entries.length) return "";
    const esc = (s) => `'${String(s ?? "").replace(/'/g, "''")}'`;
    return entries
      .map(([key, vals]) => {
        if (isRange(vals)) {
          return `${key} >= ${Number(vals.min)} AND ${key} <= ${Number(vals.max)}`;
        }
        if (isOp(vals)) {
          // Query-panel operators. Values stay quoted — the comment above
          // on numeric coercion applies here too.
          const op = String(vals.op || "").toUpperCase();
          if (op === "ILIKE") {
            const needle = String(vals.value ?? "").replace(/[%_]/g, "");
            return `${key} ILIKE ${esc(`%${needle}%`)}`;
          }
          if (op === "BETWEEN") {
            return `${key} BETWEEN ${esc(vals.value)} AND ${esc(vals.value2)}`;
          }
          return `${key} ${op} ${esc(vals.value)}`;
        }
        const quoted = vals
          .map((v) => `'${String(v).trim().replace(/'/g, "''")}'`)
          .join(",");
        return `${key} IN (${quoted})`;
      })
      .join(" AND ");
  }, [dssColumnFilters]);

  useEffect(() => {
    if (tableDataset.kind !== "specialized") {
      const prevLayer = specializedLayerNameRef.current;
      if (prevLayer) {
        setLayerFilters((prev) => {
          const next = { ...prev };
          delete next[prevLayer];
          return next;
        });
        specializedLayerNameRef.current = null;
      }
      return;
    }

    const layerName = normalizeLayerName(tableDataset.layerName);
    if (!layerName) return;

    const prevLayer = specializedLayerNameRef.current;
    if (prevLayer && prevLayer !== layerName) {
      setLayerFilters((prev) => {
        const next = { ...prev };
        delete next[prevLayer];
        return next;
      });
    }
    specializedLayerNameRef.current = layerName;

    const cql = buildSpecializedCqlFilter(specializedColumnFilters);
    setLayerFilters((prev) => {
      const next = { ...prev };
      if (cql) next[layerName] = cql;
      else delete next[layerName];
      return next;
    });

    const networkId = tableDataset.networkId;
    if (networkId) {
      setLayerVisibility((prev) => {
        const next = { ...prev };
        next.network = { ...(prev.network || {}), [networkId]: true };
        if (tableDataset.option) {
          next.specializedOptions = {
            ...(prev.specializedOptions || {}),
            [networkId]: tableDataset.option,
          };
        }
        return next;
      });
    }
  }, [
    tableDataset.kind,
    tableDataset.layerName,
    tableDataset.networkId,
    tableDataset.option,
    specializedColumnFilters,
    buildSpecializedCqlFilter,
  ]);

  const handleColumnFilterChange = (key, selectedValues) => {
    if (tableDataset.kind === "specialized") {
      console.log("handleColumnFilterChange (specialized):", { key, selectedValues });
      const newFilters = { ...specializedColumnFilters };

      // For drainage: clear ward filter when zone filter changes
      if (tableDataset.networkId === "drainage" && key === "zone_no") {
        delete newFilters.ward_no;
      }

      if (Array.isArray(selectedValues) && selectedValues.length > 0) {
        newFilters[key] = selectedValues.map(String);
      } else {
        delete newFilters[key];
      }
      console.log("New filters:", newFilters);
      console.log("specializedAllRows length:", specializedAllRows.length);
      setSpecializedColumnFilters(newFilters);
      const nextRows = applySpecializedFilters(specializedAllRows, newFilters);
      setTableRows(nextRows);
      setTableRowsAreServerPage(false);
      setGlobalTableMetrics({ total_roads: nextRows.length, total_length_km: 0 });
      setCurrentPage(1);
      setActiveFilterColumn(null);
      setFilterPosition(null);
      setShouldFetchTable(true);
      setIsTableMinimized(false);

      // For drainage: zoom to filtered data on map using zone/ward filter
      if (tableDataset.networkId === "drainage" && Object.keys(newFilters).length > 0) {
        const cqlParts = Object.entries(newFilters).map(([colKey, vals]) => {
          return `${colKey} IN (${vals.map(v => `'${String(v).replace(/'/g, "''")}'`).join(",")})`;
        });
        const cql = cqlParts.join(" AND ");
        console.log("Setting CQL filter for drainage map zoom:", cql);
        setZoomFilter(cql);
      } else if (tableDataset.networkId === "drainage" && Object.keys(newFilters).length === 0) {
        // Clear zoom filter when filters are cleared
        setZoomFilter("");
      }

      return;
    }

    if (tableDataset.kind === "analysis") {
      // Analysis tables hold a complete local result set — column filters
      // run against those rows only and must never fall through to the
      // road_net server fetch below (which would swap the whole city
      // table back in).
      const newFilters = { ...analysisColumnFilters };
      if (Array.isArray(selectedValues) && selectedValues.length > 0) {
        newFilters[key] = selectedValues.map(String);
      } else {
        delete newFilters[key];
      }
      setAnalysisColumnFilters(newFilters);
      const nextRows = applySpecializedFilters(Object.values(analysisResults).flat(), newFilters);
      setTableRows(nextRows);
      setTableRowsAreServerPage(false);
      setGlobalTableMetrics({
        total_roads: nextRows.length,
        total_length_km: nextRows.reduce((sum, r) => sum + (Number(r?.length_km) || 0), 0),
      });
      setCurrentPage(1);
      setActiveFilterColumn(null);
      setFilterPosition(null);
      setIsTableMinimized(false);
      return;
    }

    lastFilterSourceRef.current = "table";
    setTableDataset({ kind: "roads", title: "Road Network", networkId: null, option: null, layerName: null });
    const newFilters = { ...columnFilters };
    const isRangeFilter = typeof selectedValues === "string" && selectedValues.includes(">=");
    if (selectedValues && selectedValues.length > 0) {
      newFilters[key] = isRangeFilter
        ? { type: "range", cql: selectedValues }
        : selectedValues;
    } else {
      delete newFilters[key];
    }
    if (Object.keys(columnFilters).length === 0 && Object.keys(newFilters).length > 0 && !prevTableStateRef.current) {
      prevTableStateRef.current = capturePrevState();
    }
    if (Object.keys(newFilters).length === 0) {
      prevTableStateRef.current = null;
    }
    setColumnFilters(newFilters);
    setLiveTableMetrics(null);
    if (Object.keys(newFilters).length > 0) {
      setLayerVisibility((prev) => ({
        ...prev,
        roadClassifications: {},
        network: {
          ...prev.network,
          roads: true
        }
      }));
    }
    setActiveFilterColumn(null); // Close dropdown
    setFilterPosition(null);
    setShouldFetchTable(true);
    setIsTableMinimized(false);
  };

  useEffect(() => {
    if (!mapFilterActiveRef.current) {
      lastStableStateRef.current = capturePrevState();
    }
  }, [capturePrevState]);

  // ⭐ NEW: Store analysis results per layer
  const [analysisResults, setAnalysisResults] = useState({});

  // GeoServer-resolved layer colors pushed up from MapContainer once its
  // color-sync fetch lands — the Sidebar Analysis icons tint with the same
  // color the map overlays use so both always match.
  const [geoserverLayerColors, setGeoserverLayerColors] = useState({});

  const handleAnalysisDataLoaded = (id, data) => {
    setAnalysisResults(prev => {
      const next = { ...prev };
      if (data) {
        next[id] = data;
      } else {
        delete next[id];
      }
      return next;
    });
  };

  // The same local column filters applied per analysis layer — the map
  // overlay and legend count consume this via analysisFilteredRows so the
  // table, the drawn roads, and the "N roads" badge all agree.
  const analysisFilteredRowsById = useMemo(() => {
    const out = {};
    Object.entries(analysisResults).forEach(([id, rows]) => {
      out[id] = applySpecializedFilters(rows || [], analysisColumnFilters);
    });
    return out;
  }, [analysisResults, analysisColumnFilters, applySpecializedFilters]);

  // ⭐ NEW: Effect to update tableRows when analysisResults change
  useEffect(() => {
    if (tableDataset.kind === "specialized") return;

    const analysisRows = Object.values(analysisFilteredRowsById).flat();

    // Only update if we are NOT using a road filter (search mode)
    // If roadFilter is active, it takes precedence in the other effect
    if (!roadFilter) {
      if (analysisRows.length > 0) {
        setTableDataset({ kind: "analysis", title: "Analysis", networkId: null, option: null, layerName: null });
        setTableRows(analysisRows);
        setTableRowsAreServerPage(false);
        setCurrentPage(1);
      } else {
        if (tableDataset.kind === "analysis") {
          setTableRows([]);
          if (Object.keys(analysisColumnFilters).length > 0) {
            setAnalysisColumnFilters({});
          }
        }
      }
    }
  }, [analysisFilteredRowsById, analysisColumnFilters, roadFilter, tableDataset.kind]);

  // The column-filter set that applies to the table currently on screen:
  // "roads" filters feed the road_net server query, while "specialized"
  // and "analysis" are local-only buckets applied to loaded rows.
  const activeTableColumnFilters =
    tableDataset.kind === "specialized" ? specializedColumnFilters :
    tableDataset.kind === "analysis" ? analysisColumnFilters :
    columnFilters;
  const analysisFlatRows = Object.values(analysisResults).flat();

  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  // ⭐ NEW: Track Road Network Panel visibility
  const [showRoadNetworkPanel, setShowRoadNetworkPanel] = useState(false);
  const [showSummary, setShowSummary] = useState(false);
  const [showChartPanel, setShowChartPanel] = useState(false);
  // Minimize keeps the panel mounted (filters/zones/layers preserved) but
  // visually hidden; only an explicit Close actually resets everything.
  const [chartPanelMinimized, setChartPanelMinimized] = useState(false);
  // ⭐ NEW: Lift zone/ward selection state to Dashboard for MapContainer access
  const [selectedZone, setSelectedZone] = useState("");
  const [selectedWard, setSelectedWard] = useState("");
  // City switches (/dashboard?city=X reuses this component) must drop the
  // previous city's zone/ward selection - a leftover zone_no from a zoned
  // city keeps polluting the CQL in zone-less cities, where ward_no is
  // the only valid tier ("zone_no=3 AND ward_no=20" matches nothing).
  useEffect(() => {
    setSelectedZone("");
    setSelectedWard("");
  }, [city]);
  //s1
  // const handleChartPanelToggle = () => {
  //   logEvent("chart_panel_toggle", { wasOpen: showChartPanel, wasMinimized: chartPanelMinimized });
  //   setShowChartPanel((prev) => {
  //     if (prev && chartPanelMinimized) {
  //       setChartPanelMinimized(false); // was minimized — restore, don't close
  //       return true;
  //     }
  //     if (prev) return false; // was open — toolbar click closes it fully
  //     setChartPanelMinimized(false);
  //     return true; // was closed — open fresh
  //   });
  // };

  const handleChartPanelToggle = () => {
    logEvent("chart_panel_toggle", {
      wasOpen: showChartPanel,
      wasMinimized: chartPanelMinimized
    });

    if (!showChartPanel || chartPanelMinimized) {
      setShowRoadNetworkPanel(false);
      setChartPanelMinimized(false);
      setShowChartPanel(true);
    } else {
      setShowChartPanel(false);
    }
  };

  // Exclusive tool switching: every toolbar button funnels through
  // MapToolbar's openExclusive -> onToolSwitch, so opening a tool closes
  // every other panel, drops the layers/filters that tool added, and
  // refreshes the map instead of stacking panels and layers on top of
  // each other.
  const closeAllMapTools = useCallback((options) => {
    setShowChartPanel(false);
    setChartPanelMinimized(false);
    setShowRoadNetworkPanel(false);
    setShowRoadSearch(false);
    setStreetViewVisible(false);
    // Tool modes — DSS teardown mirrors handleDssToggle's exit path, but
    // only for road-network tools: DSS-aware tools (Query, Search, Layers)
    // pass keepDssMode so opening them doesn't drop the DSS session.
    if (mode === "DSS" && !options?.keepDssMode) {
      setActiveDssModule(null);
      clearDssDisplayState();
      dssAvailabilityAbortRef.current?.abort();
      setDssCheckingModule(null);
      setMode("DASHBOARD");
    } else if (mode === "CHAINAGE") {
      setMode("DASHBOARD");
    }
    mapRef.current?.closeChainagePanel?.();
    mapRef.current?.clearPopup?.();
    setSelectedRoad("");
    setSelectedRoadId(null);
    setSelectedRoadIds([]);
    setMultiSelectCandidateRoadIds([]);
    setZoomFilter("");
    setBaseFilter(isFieldTaskMode ? fieldTaskDefaultFilter || "" : "");
    setColumnFilters({});
    setLayerFilters({});
    setCurrentPage(1);
    if (!isFieldTaskMode) setTableRows([]);
    setSelectedZone("");
    setSelectedWard("");
    // Tool-owned layers only — `network`/`lclu` are sidebar/base-map
    // layers and stay as the user left them.
    setLayerVisibility((prev) => ({
      ...prev,
      amenities: {},
      others: {},
      utility: {},
      roadClassifications: {},
      specializedOptions: {},
    }));
    (mapRef.current?.map || mapRef.current?.instance)?.updateSize?.();
  }, [mode, isFieldTaskMode, fieldTaskDefaultFilter, clearDssDisplayState]);

  // Chainage: once ONE road is selected, the map and the chainage panel are the work area. A table of a single
  // road should not take a third of the screen, so it collapses to its title bar (the officer can expand it).
  useEffect(() => {
    if (mode === "CHAINAGE" && selectedRoadId) setIsTableMinimized(true);
  }, [mode, selectedRoadId]);
  const handleChartPanelChartClick = useCallback((col, val) => {
    if (val) handleColumnFilterChange(col, [val]);
    else handleColumnFilterChange(col, []);
  }, [handleColumnFilterChange]);
  const handleChartPanelFilterChange = useCallback((filter) => {
    if (!filter) {
      setBaseFilter("");
      setTableRows([]);
      setShouldFetchTable(false);
      return;
    }
    setShouldFetchTable(true);
    setBaseFilter(filter);
    setIsTableMinimized(false);
    setCurrentPage(1);
  }, []);
  const handleChartPanelAmenityToggle = useCallback((amenityKey) => {
    setLayerVisibility((prev) => ({
      ...prev,
      amenities: {
        ...(prev.amenities || {}),
        [amenityKey]: !prev.amenities?.[amenityKey],
      },
    }));
  }, []);
  const [streetViewVisible, setStreetViewVisible] = useState(false);

  const handleStreetViewToggle = useCallback((newState) => {
    if (newState && !isStreetViewAvailable(city)) {
      alert(streetViewUnavailableMessage(city));
      return;
    }
    setStreetViewVisible(newState);
  }, [city]);

  const toggleSidebar = () => {
    setIsSidebarOpen((prev) => {
      logEvent("sidebar_toggle", { opening: !prev });
      return !prev;
    });
  };

  const loadSpecializedNetworkTable = useCallback(
    async (networkId, optionKey) => {
      const cityKey = String(city || "").toLowerCase();
      const cfg = cityConfig[cityKey] || {};
      const specCfg = cfg.specializedNetworks?.[networkId];
      const isGroup = specCfg && typeof specCfg === "object" && specCfg.options;

      if (!isGroup) return;

      if (!optionKey || String(optionKey) === "none") {
        if (tableDataset.kind === "specialized" && tableDataset.networkId === networkId) {
          setTableRows([]);
          setCurrentPage(1);
          setTableDataset({ kind: "roads", title: "Road Network", networkId: null, option: null, layerName: null });
        }
        return;
      }

      const opt = specCfg.options?.[optionKey];
      const layerName = normalizeLayerName(typeof opt === "string" ? opt : (opt?.layer || ""));
      const optLabel = typeof opt === "string" ? optionKey : (opt?.label || optionKey);
      if (!layerName) return;

      setSelectedRoadId(null);
      setSelectedRoadIds([]);
      setIsMultiSelectMode(false);
      setSelectedRoad("");
      setActiveFilterColumn(null);
      setFilterPosition(null);
      setColumnFilters({});
      setSpecializedColumnFilters({});
      setSpecializedAllRows([]);
      setTableRows([]);
      setGlobalTableMetrics({ total_roads: 0, total_length_km: 0 });
      setCurrentPage(1);
      setTableDataset({
        kind: "specialized",
        title: `${specCfg.label || formatGenericColumnLabel(networkId)} (${optLabel})`,
        networkId,
        option: optionKey,
        layerName,
        columns: null,
        columnOrder: networkId === "drainage" ? DRAINAGE_COLUMN_ORDER : null,
      });
      setShouldFetchTable(true);
      setIsTableMinimized(false);

      beginLoading("specializedTable", specCfg.label || formatGenericColumnLabel(networkId));
      try {
        const pageLimit = getIsLowBandwidth() ? 500 : 5000;
        const url = `/api/road-networks/${cityKey}/specialized-details?network=${encodeURIComponent(
          networkId
        )}&option=${encodeURIComponent(optionKey)}&layer=${encodeURIComponent(layerName)}&page=1&limit=${pageLimit}`;
        const res = await fetch(url);
        const payload = await res.json();
        if (!res.ok) throw new Error(payload?.error || `HTTP ${res.status}`);

        const rows = payload?.data || [];

        setTableDataset({
          kind: "specialized",
          title: `${specCfg.label || formatGenericColumnLabel(networkId)} (${optLabel})`,
          networkId,
          option: optionKey,
          layerName,
          columns: payload?.columns || null,
          columnOrder: networkId === "drainage" ? DRAINAGE_COLUMN_ORDER : null,
        });
        setSpecializedAllRows(rows);
        setTableRows(rows);
        setTableRowsAreServerPage(false);
        setGlobalTableMetrics({ total_roads: payload?.total || rows.length, total_length_km: 0 });
        setCurrentPage(1);
        setShouldFetchTable(true);
        setIsTableMinimized(false);
      } catch (err) {
        console.error("Specialized network table load error:", err);
      } finally {
        endLoading("specializedTable");
      }
    },
    [city, tableDataset.kind, tableDataset.networkId]
  );

  const handleLayerToggle = (group, id, checked, option = null) => {
    console.log(
      "[Sidebar] Layer toggle",
      "city:",
      city,
      "group:",
      group,
      "id:",
      id,
      "checked:",
      checked,
      "option:",
      option
    );
    logEvent("layer_toggle", { group, id, checked, option });
    if (group === "roadClassifications") {
      if (id === "none") {
        setLayerVisibility((prev) => ({
          ...prev,
          roadClassifications: { none: true },
        }));
        lastFilterSourceRef.current = null;
        mapFilterActiveRef.current = false;
        prevTableStateRef.current = null;
        setBaseFilter("");
        setColumnFilters({});
        setRoadFilter("");
        setZoomFilter("");
        setSelectedRoad("");
        setSelectedRoadId(null);
        setSelectedRoadIds([]);
        setIsMultiSelectMode(false);
        setIsTableMinimized(true);
        setCurrentPage(1);
        setShowRoadNetworkPanel(false);
        setShouldFetchTable(false);
        return;
      }

      setLayerVisibility((prev) => ({
        ...prev,
        roadClassifications: checked ? { [id]: true } : {},
      }));
      return;
    }
    // Only clear road table state when toggling a non-network layer ON
    // AND the road network layer is NOT currently active.
    // If roads are already visible, amenity/others/analysis toggles must NOT
    // destroy the road table data or filters.
    if (checked && group !== "network" && !layerVisibility.network?.roads) {
      lastFilterSourceRef.current = null;
      mapFilterActiveRef.current = false;
      prevTableStateRef.current = null;
      setBaseFilter("");
      setColumnFilters({});
      setZoomFilter("");
      setSelectedRoad("");
      setSelectedRoadId(null);
      setTableRows([]);
      setCurrentPage(1);
    }
    setLayerVisibility((prev) => {
      const next = {
        ...prev,
        [group]: {
          ...(prev[group] || {}),
          [id]: checked,
        },
      };

      if (group === "network") {
        if (option) {
          next.specializedOptions = {
            ...(prev.specializedOptions || {}),
            [id]: option,
          };
        } else if (!checked && (prev.specializedOptions?.[id] !== undefined)) {
          const updatedOptions = { ...(prev.specializedOptions || {}) };
          delete updatedOptions[id];
          next.specializedOptions = updatedOptions;
        } else if (checked && !prev.specializedOptions?.[id]) {
          const cfg = cityConfig[city.toLowerCase()]?.specializedNetworks?.[id];
          if (cfg && cfg.options) {
            const requiresExplicitOption = id === "sewage";
            if (!requiresExplicitOption) {
              const defaultOpt = id === "slum" ? "none" : Object.keys(cfg.options)[0];
              next.specializedOptions = {
                ...(prev.specializedOptions || {}),
                [id]: defaultOpt,
              };
            }
          }
        }
      }

      if (group === "utility") {
        if (option) {
          next.specializedOptions = {
            ...(prev.specializedOptions || {}),
            [id]: option,
          };
        } else if (!checked && (prev.specializedOptions?.[id] !== undefined)) {
          const updatedOptions = { ...(prev.specializedOptions || {}) };
          delete updatedOptions[id];
          next.specializedOptions = updatedOptions;
        } else if (checked && !prev.specializedOptions?.[id]) {
          const cfg = cityConfig[city.toLowerCase()]?.utilities?.[id];
          if (cfg && cfg.options) {
            const defaultOpt = Object.keys(cfg.options)[0];
            next.specializedOptions = {
              ...(prev.specializedOptions || {}),
              [id]: defaultOpt,
            };
          }
        }
      }

      return next;
    });
    if (group === "network" && id === "slum" && checked) {
      if (option) {
        loadSpecializedNetworkTable(id, option);
      }
    }

    if (group === "network" && id === "roads") {
      if (checked) {
        setTableDataset({ kind: "roads", title: "Road Network", networkId: null, option: null, layerName: null });
        // Road layer turned ON → restore table
        setIsTableMinimized(false);
        setShouldFetchTable(true);
        setBaseFilter("INCLUDE");
        setShowRoadNetworkPanel(false);
      } else {
        // Road layer turned OFF → minimize table only, preserve data
        // setTableRows([]) is intentionally NOT called here.
        // Only the × close button may destroy table data.
        setIsTableMinimized(true);
        setBaseFilter("");
        setShowRoadNetworkPanel(false);
      }
    }
  };

  const handleSearchClick = () => {
    const cfg = cityConfig[city.toLowerCase()];
    if (!cfg || !(cfg.roadSearchEnabled || cfg.roadLayer)) {
      alert("Road search is not enabled for this city.");
      return;
    }
    setShowRoadSearch(true);
  };

  const handleLatLngSearch = (coords) => {
    if (!coords) return;
    mapRef.current?.zoomToLatLng?.(coords.lat, coords.lng);
  };

  const handlePlaceSearch = (place) => {
    if (!place) return;
    mapRef.current?.zoomToPlace?.(place);
  };

  // ⭐ LOAD ROAD NAMES FOR SEARCH
  useEffect(() => {
    if (!showRoadSearch) return;

    const cfg = cityConfig[city.toLowerCase()];
    if (!cfg) return;
    const typeName =
      cfg.roadLayer ||
      `Road_Network:${city.charAt(0).toUpperCase() + city.slice(1).toLowerCase()
      }_Road_Network`;
    const wfsUrl = `${GEOSERVER_BASE}/wfs?service=WFS&version=1.1.0&request=GetFeature&typeName=${encodeURIComponent(
      typeName
    )}&propertyName=road_name&outputFormat=application/json`;

    fetch(wfsUrl)
      .then((res) => res.json())
      .then((data) => {
        const names = (data.features || [])
          .map((f) => f.properties?.road_name)
          .filter(Boolean);

        // const unique = Array.from(new Set(names)).sort();
        // setRoadOptions(unique);
      })
      .catch((err) => console.error("Error loading road names:", err));
  }, [showRoadSearch, city]);

  // Stage 1 chainage candidate guidance context — MapContainer's own local
  // state (Road 1/Road 2/candidate ids), mirrored here purely for table
  // tinting/ordering. Deliberately separate from selectedRoadIds/
  // isMultiSelectMode (the table's own Multi/Apply flow) — never read or
  // written by that flow, and it never reads or writes this one. Declared
  // ahead of the road-table fetch effect below since that effect's own
  // bbox-skip logic needs it.
  const [chainageCandidateContext, setChainageCandidateContext] = useState({
    active: false,
    road1Id: null,
    road2Id: null,
    candidateRoadIds: [],
  });
  const handleChainageCandidateContextChange = useCallback((ctx) => {
    setChainageCandidateContext(ctx || { active: false, road1Id: null, road2Id: null, candidateRoadIds: [] });
  }, []);

  useEffect(() => {
    if (tableDataset.kind !== "roads") return;

    console.log("Table filter effect triggered. roadFilter:", roadFilter);

    if (!roadFilter || roadFilter.trim() === "") {
      console.log("No filter provided, clearing table");
      tableFetchIdRef.current += 1;
      // ⭐ Only clear if no analysis results are present
      if (Object.keys(analysisResults).length === 0) {
        setTableRows([]);
        setTableRowsAreServerPage(false);
        setCurrentPage(1); // Reset to first page
      }
      return;
    }

    // Skip table fetch for spatial filters (INTERSECTS)
    // The MapContainer handles spatial query results directly via handleSpatialQueryResults
    if (roadFilter.includes("INTERSECTS")) {
      console.log("Skipping table fetch for spatial filter (handled by MapContainer)");
      return;
    }

    if (!shouldFetchTable) {
      console.log("Skipping table fetch as shouldFetchTable is false");
      setTableRows([]);
      setTableRowsAreServerPage(false);
      return;
    }

    console.log("Fetching table data with filter:", roadFilter);

    const fetchId = tableFetchIdRef.current + 1;
    tableFetchIdRef.current = fetchId;
    const controller = new AbortController();

    beginLoading("roadTable", "Road Network data");
    // Server-side pagination: fetch exactly the page the user is on
    // (recordsPerPage rows). The old behaviour pulled one fixed batch
    // (limit=1000) and paged it client-side, but totalPages came from the
    // full filtered count - every page beyond the loaded batch rendered
    // empty. currentPage in the dep array below makes each page
    // navigation fetch its own page.
    // Live extent sync: whenever the table is open, only ask for roads
    // actually within the current map viewport instead of the whole
    // filtered set - MapContainer reports this (debounced) via
    // onMapExtentChange, so this effect re-fetches as the user pans/zooms.
    // Skipped while Chainage candidate guidance is active: opening Road 1
    // auto-zooms the map in tight around just that road, so a bbox-scoped
    // fetch here would return almost nothing beyond Road 1 itself — the
    // candidate/Road 2 rows only reappear because they're separately
    // merged in further down (chainageCandidateTableRows), which made the
    // table look like it had shrunk to "just the candidates" rather than
    // its normal filtered set. includeRoadId below only guarantees one id
    // (the backend param doesn't support a list), so bbox has to be the
    // one that backs off here instead.
    const bboxParam = (mapExtent && !chainageCandidateContext.active)
      ? `&bbox=${encodeURIComponent(mapExtent.join(","))}`
      : "";
    // A road click typically also pans/zooms the map, which changes
    // mapExtent and re-triggers this same fetch - guarantee the just-
    // clicked/selected road is always in the result (even if its exact
    // geometry sits just outside the computed bbox) by OR-ing it into the
    // server-side filter directly, in the same query. Without this, that
    // second fetch's plain bbox filter can race the separate "missing road"
    // prepend-fetch below and silently drop the road (and its table
    // highlight) right after a click.
    const includeRoadIdParam = (!isMultiSelectMode && selectedRoadId)
      ? `&includeRoadId=${encodeURIComponent(selectedRoadId)}`
      : "";
    fetch(
      `/api/road-networks/${city}/details?filter=${encodeURIComponent(roadFilter)}&page=${currentPage}&limit=${recordsPerPage}${bboxParam}${includeRoadIdParam}`,
      { signal: controller.signal }
    )
      .then((res) => res.json())
      .then((data) => {
        if (fetchId !== tableFetchIdRef.current) return;
        console.log("Table data received:", data);
        setTableRows(data.data || []);
        setTableRowsAreServerPage(true);
        setGlobalTableMetrics({
          total_roads: data.total || (data.data || []).length,
          total_length_km: data.total_length_km || 0
        });
        endLoading("roadTable");
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        console.error("Table load error:", err);
        endLoading("roadTable");
      });
    return () => controller.abort();
  }, [roadFilter, city, shouldFetchTable, analysisResults, mapExtent, selectedRoadId, isMultiSelectMode, chainageCandidateContext.active, currentPage, recordsPerPage]);

  const buildSelectionFilter = useCallback((ids) => {
    if (!ids || ids.length === 0) return "";
    const column = "road_id";
    const values = ids.map((id) => String(id).trim()).filter(Boolean);
    const isNumeric = values.length > 0 && values.every((v) => /^-?\d+(?:\.\d+)?$/.test(v));
    const list = isNumeric
      ? values.join(",")
      : values.map((v) => `'${v.replace(/'/g, "''")}'`).join(",");
    return `${column} IN (${list})`;
  }, []);

  // Pagination controls
  // const paginate = (pageNumber) => setCurrentPage(pageNumber);
  const goToPreviousPage = () => {
    logEvent("table_page_change", { direction: "previous" });
    setCurrentPage((prev) => Math.max(prev - 1, 1));
  };
  const goToNextPage = () => {
    logEvent("table_page_change", { direction: "next" });
    setCurrentPage((prev) => Math.min(prev + 1, totalPages));
  };

  const getRowSelectionId = (row) =>
    row?.road_id ??
    row?.roadId ??
    row?.roadid ??
    row?.ROAD_ID ??
    row?.gis_id ??
    row?.gisId ??
    row?.gid ??
    null;

  // Stage 1 chainage candidate guidance — Road 2/candidate ids may not be
  // present in the currently loaded/filtered tableRows at all (different
  // filter, different BBOX, different page). Fetch just those missing rows
  // via the existing /details endpoint + buildSelectionFilter, purely for
  // display — never touches tableRows/baseFilter/roadFilter themselves.
  const [chainageCandidateTableRows, setChainageCandidateTableRows] = useState([]);
  useEffect(() => {
    if (!chainageCandidateContext.active) {
      if (chainageCandidateTableRows.length) setChainageCandidateTableRows([]);
      return undefined;
    }
    const wantedIds = [
      chainageCandidateContext.road1Id,
      chainageCandidateContext.road2Id,
      ...(chainageCandidateContext.candidateRoadIds || []),
    ].filter(Boolean).map(String);
    const presentIds = new Set(tableRows.map((r) => String(getRowSelectionId(r))));
    const missingIds = wantedIds.filter((id) => !presentIds.has(id));
    if (!missingIds.length) {
      if (chainageCandidateTableRows.length) setChainageCandidateTableRows([]);
      return undefined;
    }
    const controller = new AbortController();
    fetch(`/api/road-networks/${city}/details?filter=${encodeURIComponent(buildSelectionFilter(missingIds))}`, {
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : { data: [] }))
      .then((data) => setChainageCandidateTableRows(Array.isArray(data?.data) ? data.data : []))
      .catch(() => {
        // Purely a display-completeness aid — leave the merge as-is on error.
      });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chainageCandidateContext, city, tableRows, buildSelectionFilter]);

  // Display-only reordering: Selected road first, then chainage candidates,
  // then everything else in its existing order.
  // Never mutates tableRows/baseFilter/roadFilter/zoomFilter/columnFilters.
  const orderedTableRows = useMemo(() => {
    const byId = new Map();
    tableRows.forEach((r) => byId.set(String(getRowSelectionId(r)), r));
    chainageCandidateTableRows.forEach((r) => {
      const id = String(getRowSelectionId(r));
      if (!byId.has(id)) byId.set(id, r);
    });

    const priority = (id) => {
      // Selected road (not in chainage mode) goes first
      if (!chainageCandidateContext.active && selectedRoadId && String(selectedRoadId) === String(id)) {
        return 0;
      }
      // Chainage mode: Road 2 first
      if (chainageCandidateContext.active) {
        const { road2Id, candidateRoadIds } = chainageCandidateContext;
        const candidateSet = new Set((candidateRoadIds || []).map(String));
        if (road2Id && id === String(road2Id)) return 0;
        if (candidateSet.has(id)) return 1;
      }
      return 2;
    };
    return Array.from(byId.values()).sort(
      (a, b) => priority(String(getRowSelectionId(a))) - priority(String(getRowSelectionId(b)))
    );
  }, [tableRows, chainageCandidateTableRows, chainageCandidateContext, selectedRoadId]);

  // Pagination calculations — sourced from orderedTableRows so candidate
  // rows merged/reordered above actually surface on page 1 instead of
  // wherever they'd fall in the untouched tableRows order.
  const indexOfLastRecord = currentPage * recordsPerPage;
  const indexOfFirstRecord = indexOfLastRecord - recordsPerPage;
  // Server-paged rows already ARE the current page - slicing them again
  // with global indices would return empty for every page > 1.
  const currentRecords = tableRowsAreServerPage
    ? orderedTableRows
    : orderedTableRows.slice(indexOfFirstRecord, indexOfLastRecord);
  // For server-paged rows, globalTableMetrics.total_roads is the total of
  // the exact query the page came from (bbox included). liveTableMetrics
  // is only a live-typing preview and ignores the bbox scope, so trusting
  // it here creates phantom pages with no rows.
  const tableTotalRows = tableRowsAreServerPage
    ? globalTableMetrics.total_roads
    : ((liveTableMetrics?.total_roads ?? globalTableMetrics.total_roads) || orderedTableRows.length);
  const totalPages = Math.ceil(tableTotalRows / recordsPerPage);

  console.log("Dashboard pagination:", {
    orderedTableRowsLength: orderedTableRows.length,
    currentPage,
    recordsPerPage,
    indexOfFirstRecord,
    indexOfLastRecord,
    currentRecordsLength: currentRecords.length,
    totalPages
  });

  // Field-task mode's multi-road patch selection: fetches roads adjacent to
  // every currently-selected road and narrows the table's own filter down
  // to exactly (selection + candidates) — so picking the next road for the
  // patch only ever means picking from what's already visible in the
  // table, never browsing the whole ward. Growing the selection re-runs
  // this with the new, larger set, which is what makes the candidate pool
  // expand road-by-road along the connected chain instead of staying fixed
  // to the first road's own neighbors.
  const fetchAndApplyMultiRoadCandidates = async (selectedIds) => {
    // Selection is capped at 2 roads (see handleRowClick) — once both slots
    // are filled there's no third road to connect to, so the candidate
    // pool (and the extra WMS/table load it costs) is no longer needed.
    // Narrow everything down to exactly the 2 selected roads instead —
    // this is the actual point of the cap: less data in flight, not just
    // a smaller visible selection.
    if (selectedIds.length >= 2) {
      lastFilterSourceRef.current = "table-candidates";
      const onlySelected = buildSelectionFilter(selectedIds);
      setBaseFilter(onlySelected);
      setZoomFilter(onlySelected);
      setMultiSelectCandidateRoadIds([]);
      setQueryVersion((v) => v + 1);
      return;
    }
    const wardNums = (fieldTaskWardList || []).map(Number).filter(Number.isFinite);
    const wardsParam = wardNums.length ? `&wards=${wardNums.join(",")}` : "";
    try {
      const results = await Promise.all(
        selectedIds.map((id) =>
          fetch(`/api/road-networks/${city}/adjacent-roads?road_id=${encodeURIComponent(id)}${wardsParam}`)
            .then((res) => (res.ok ? res.json() : []))
            .catch(() => [])
        )
      );
      const candidateIds = new Set(selectedIds.map(String));
      results.forEach((list) => {
        (Array.isArray(list) ? list : []).forEach((r) => candidateIds.add(String(r.road_id)));
      });
      // "table-candidates" (not "table") so the roadFilter/zoomFilter
      // combinator effect below skips its own auto-zoom sync — the table's
      // filter includes every adjacent candidate so they're pickable, but
      // the map should only ever fit the roads actually selected so far,
      // not the whole candidate pool (that was the map "zooming out" bug).
      lastFilterSourceRef.current = "table-candidates";
      setBaseFilter(buildSelectionFilter([...candidateIds]));
      setZoomFilter(buildSelectionFilter(selectedIds));
      const selectedIdSet = new Set(selectedIds.map(String));
      setMultiSelectCandidateRoadIds(
        [...candidateIds].filter((id) => !selectedIdSet.has(id))
      );
      setQueryVersion((v) => v + 1);
    } catch {
      // Leave the table on whatever filter it already had — worst case the
      // candidate pool just doesn't narrow further this round.
    }
  };

  const handleRowClick = (row) => {
    const rowId = getRowSelectionId(row);

    // Chainage mode: route table clicks through the exact same Road1/Road2
    // pairing + 2-road cap + "not connected" toast gatekeeper a map click
    // goes through (handleChainageRoadClick in MapContainer), instead of
    // falling through to the plain single/multi-select logic below. That
    // logic used to run unopposed on table clicks, which both broke the
    // Road2/candidate table highlight (it overwrote selectedRoadId without
    // updating chainageCandidateContext) and let more than 2 roads get
    // selected from the table. Skipped while the older table Multi/Apply
    // flow (isMultiSelectMode) is active — that flow has its own, separate
    // 2-road cap below and is deliberately uncoupled from this one (see the
    // chainageRoad1Id/chainageRoad2Id comment in MapContainer.jsx). //chainage
    if (mode === "CHAINAGE" && !isMultiSelectMode && rowId != null && rowId !== "") {
      mapRef.current?.handleChainageRoadClick?.(rowId, row);
      return;
    }

    // No-op if clicking the already-selected road in single-select mode
    if (!isMultiSelectMode && rowId != null && String(rowId) === String(selectedRoadId)) return;

    if (isMultiSelectMode) {
      if (!rowId) return;
      setSelectedRoadIds((prev) => {
        const idStr = String(rowId);
        const alreadySelected = prev.includes(idStr);
        // Capped at 2 roads (a patch spanning more than one intersection
        // isn't supported yet) — block a 3rd pick with an explanation
        // rather than silently accepting it or letting the selection grow
        // unbounded. Deselecting either road frees the slot back up.
        if (!alreadySelected && isFieldTaskMode && prev.length >= 2) {
          mapRef.current?.showFeatureNotice?.({
            feature: "Chainage",
            message: "You can select at most 2 connected roads for a patch. Deselect one first to pick a different road.",
            dedupeKey: `multi-road-cap|${Date.now()}`,
            autoDismissMs: 4000,
          });
          return prev;
        }
        const next = alreadySelected
          ? prev.filter((id) => id !== idStr)
          : [...prev, idStr];
        if (isFieldTaskMode && next.length) {
          fetchAndApplyMultiRoadCandidates(next);
        }
        return next;
      });
      return;
    }

    setSelectedRoadIds([]);
    setSelectedRoadId(rowId);
    setSelectedRoad(row?.road_name ?? row?.roadName ?? row?.roadname ?? "");

    // Zoom map to the selected road
    if (rowId != null && rowId !== "") {
      const idStr = String(rowId);
      const isNumeric = /^-?\d+(?:\.\d+)?$/.test(idStr);
      setZoomFilter(isNumeric ? `road_id=${idStr}` : `road_id='${idStr.replace(/'/g, "''")}'`);
    }

    // The selected row is highlighted via CSS.
  };

  // DSS rows carry the same road_id as the road table — selecting one goes
  // through the exact same pipeline a road-table row click uses (orange map
  // highlight + auto-zoom + details popup, plus selected-row tinting here).
  // Rows without a resolvable id (e.g. encroachment's per-zone summaries)
  // are a no-op instead of clearing the current selection.
  const handleDssRowClick = (row) => {
    const rowId = getRowSelectionId(row);
    if (rowId == null || rowId === "") return;
    handleRowClick(row);
  };

  const restorePrevTableState = () => {
    const isMapSelection =
      mapFilterActiveRef.current ||
      /gis_id\s*=|INTERSECTS\(/i.test(
        String(baseFilter || "")
      );
    const prev = isMapSelection
      ? prevTableStateRef.current ||
      lastStableStateRef.current
      : prevTableStateRef.current;
    if (prev) {
      setBaseFilter(prev.baseFilter);
      setColumnFilters(prev.columnFilters);
      setRoadFilter(prev.roadFilter);
      setZoomFilter(prev.zoomFilter);
      setTableRows(prev.tableRows);
      setTableRowsAreServerPage(!!prev.tableRowsAreServerPage);
      setCurrentPage(prev.currentPage);
      setSelectedRoad(prev.selectedRoad);
      setSelectedRoadId(prev.selectedRoadId);
      setSelectedRoadIds(prev.selectedRoadIds || []);
      setIsMultiSelectMode(!!prev.isMultiSelectMode);
      setLayerVisibility(prev.layerVisibility);
      setShouldFetchTable(true);
      mapFilterActiveRef.current = false;
      if (prev.mapView) {
        const map =
          mapRef.current?.instance ||
          mapRef.current?.map ||
          mapRef.current;
        const view = map?.getView ? map.getView() : null;
        if (view) {
          view.setCenter(prev.mapView.center);
          view.setZoom(prev.mapView.zoom);
          view.setRotation(prev.mapView.rotation);
        }
      }
      if (mapRef.current?.clearPopup) {
        mapRef.current.clearPopup();
      }
      prevTableStateRef.current = null;
      lastStableStateRef.current = null;
      return true;
    }
    return false;
  };

  // Table-state stacking around the chainage patch table: reuses the same
  // snapshot/restore mechanism as the road-detail table's Back/Close flow
  // above, just triggered from the patch table's own open/close instead. //chainage
  const handlePatchTableOpen = () => {
    prevTableStateRef.current = capturePrevState();
    setPatchTableActive(true);
  }; //chainage
  const handlePatchTableClose = () => {
    setPatchTableActive(false);
    restorePrevTableState();
  }; //chainage

  const applyMultiSelection = () => {
    if (!selectedRoadIds.length) return;

    if (isFieldTaskMode) {
      // Multi-road patch creation — hand the selected roads to
      // MapContainer's existing preview -> confirm -> save flow (the same
      // one the single-road Create Patch form uses) instead of just
      // filtering the table/map to show them.
      if (selectedRoadIds.length < 2) {
        mapRef.current?.showFeatureNotice?.({
          feature: "Chainage",
          message: "Select at least one more connected road before creating a multi-road patch.",
          dedupeKey: `multi-road-too-few|${Date.now()}`,
          autoDismissMs: 4000,
        });
        return;
      }
      const roadInfos = selectedRoadIds.map((id) => {
        const row = tableRows.find((r) => String(getRowSelectionId(r)) === String(id));
        return { road_id: id, road_name: row?.road_name || row?.roadName || row?.roadname || id };
      });
      mapRef.current?.createMultiRoadPatch?.(roadInfos);
      return;
    }

    if (!prevTableStateRef.current) {
      prevTableStateRef.current = capturePrevState();
    }
    const filter = buildSelectionFilter(selectedRoadIds);
    lastFilterSourceRef.current = "table";
    setBaseFilter(filter);
    setZoomFilter(filter);
    setSelectedRoadId(null);
    setSelectedRoad("");
    setCurrentPage(1);
    setIsTableMinimized(false);
    setShouldFetchTable(true);
  };

  const clearMultiSelection = () => {
    if (isFieldTaskMode) {
      // Drop back to the normal ward-scoped view (target ward + neighbors)
      // instead of the generic "no filter"/"INCLUDE" reset, which would
      // otherwise lose the field-task scope entirely.
      mapRef.current?.closeChainagePanel?.();
      setSelectedRoadIds([]);
      setMultiSelectCandidateRoadIds([]);
      setBaseFilter(fieldTaskDefaultFilter || "");
      setColumnFilters({});
      setQueryVersion((v) => v + 1);
      setSelectedRoadId(null);
      setSelectedRoad("");
      return;
    }
    if (
      lastFilterSourceRef.current === "table" &&
      /road_id\s+in\s*\(/i.test(String(baseFilter || ""))
    ) {
      if (restorePrevTableState()) return;
      setBaseFilter(layerVisibility?.network?.roads ? "INCLUDE" : "");
      setZoomFilter("");
    }
    setSelectedRoadIds([]);
    if (isMultiSelectMode) {
      setSelectedRoadId(null);
      setSelectedRoad("");
    }
  };

  const toggleMultiSelectMode = () => {
    if (tableDataset.kind !== "roads") return;
    setIsMultiSelectMode((prev) => {
      const next = !prev;
      if (next) {
        if (selectedRoadId !== null && selectedRoadId !== undefined) {
          const seedId = String(selectedRoadId);
          setSelectedRoadIds([seedId]);
          if (isFieldTaskMode) {
            // Narrow the table to the seed road + whatever's actually
            // connected to it — same "adjacent, not everything" principle
            // as the ward scoping, just at road granularity.
            fetchAndApplyMultiRoadCandidates([seedId]);
          }
        } else if (isFieldTaskMode) {
          mapRef.current?.showFeatureNotice?.({
            feature: "Chainage",
            message: "Select a road first, then turn on Multi to add connected roads to the same patch.",
            dedupeKey: `multi-road-no-selection|${Date.now()}`,
            autoDismissMs: 4000,
          });
        }
      } else {
        setSelectedRoadIds([]);
        if (isFieldTaskMode) {
          setBaseFilter(fieldTaskDefaultFilter || "");
          setQueryVersion((v) => v + 1);
        }
      }
      return next;
    });
  };

  const inferClassificationKey = (filterText) => {
    const lower = String(filterText || "").toLowerCase();
    if (lower.includes("condition")) return "condition";
    if (lower.includes("category")) return "category";
    if (lower.includes("material")) return "material";
    if (lower.includes("ownership")) return "ownership";
    if (lower.includes("cus_class")) return "cus";
    if (lower.includes("zone_no")) return "zone";
    if (lower.includes("ward_no")) return "ward";
    return null;
  };

  const handleRoadFilterChange = (filter, source) => {
    setTableDataset({ kind: "roads", title: "Road Network", networkId: null, option: null, layerName: null });
    lastFilterSourceRef.current = source || null;
    if (mapRef.current?.applyRoadFilterImmediate) {
      mapRef.current.applyRoadFilterImmediate(filter);
    }
    const filterText = String(filter || "");
    const isMapFilter =
      source === "map" || /gis_id\s*=|INTERSECTS\(/i.test(filterText);
    if (!isMapFilter) {
      const cfg = cityConfig[city.toLowerCase()] || {};
      const inferred = inferClassificationKey(filterText);
      if (inferred && cfg.roadClassifications?.[inferred]) {
        handleClassificationChange(inferred);
      }
    }
    if (!filter) {
      prevTableStateRef.current = null;
      mapFilterActiveRef.current = false;
      lastFilterSourceRef.current = null;
      setBaseFilter(filter);
      return;
    }
    if (isMapFilter && !prevTableStateRef.current) {
      mapFilterActiveRef.current = true;
      prevTableStateRef.current =
        lastStableStateRef.current || capturePrevState();
    }
    setBaseFilter(filter);
  };

  const handlePopupClosed = () => {
    // Simply clear the road selection and zoom — do NOT restore or refetch table data.
    // The table should remain as-is with the current filter/pagination intact.
    setZoomFilter("");
    setSelectedRoad("");
    setSelectedRoadId(null);
    setSelectedRoadIds([]);
    setIsMultiSelectMode(false);
    setIsTableMinimized(false);
  };

  // ⭐ NEW: Robust pagination and missing road sync + move selected road to top
  useEffect(() => {
    // DSS selection sets selectedRoadId too (for the map highlight) — but
    // the road table isn't the target here, and this fetch would hit the
    // road-network /details endpoint for a DSS road_id.
    if (isDssMode) return;
    // Only run if we actually have data and an active single-road selection
    if (tableRows.length === 0 || !selectedRoadId || isMultiSelectMode) return;

    const idx = tableRows.findIndex(r => String(r.road_id) === String(selectedRoadId));
    if (idx >= 0) {
      // Road exists in table - move it to the top if not already there
      if (idx !== 0) {
        setTableRows(prev => {
          const newRows = [...prev];
          const [selectedRow] = newRows.splice(idx, 1);
          return [selectedRow, ...newRows];
        });
      }
      // Always stay on page 1 when a road is selected (since it's at the top)
      if (currentPage !== 1) {
        setCurrentPage(1);
      }
    } else {
      // Road is selected but not in current 1000 rows. Fetch and prepend!
      console.log("[Auto-Pagination] Road not in current table, fetching it from server...");
      const filter = `road_id='${selectedRoadId}'`;
      fetch(`/api/road-networks/${city}/details?filter=${encodeURIComponent(filter)}`)
        .then(res => res.json())
        .then(data => {
          if (data && data.data && data.data.length > 0) {
            const fetchedRoad = data.data[0];
            setTableRows(prev => {
              if (prev.some(r => String(r.road_id) === String(fetchedRoad.road_id))) {
                // Already exists, move to top
                const newRows = [...prev];
                const existingIdx = newRows.findIndex(r => String(r.road_id) === String(fetchedRoad.road_id));
                if (existingIdx > 0) {
                  const [selectedRow] = newRows.splice(existingIdx, 1);
                  return [selectedRow, ...newRows];
                }
                return newRows;
              }
              return [fetchedRoad, ...prev];
            });
            setCurrentPage(1);
          }
        })
        .catch(err => console.error("[Auto-Pagination] Failed to fetch missing road:", err));
    }
  }, [tableRows, selectedRoadId, isMultiSelectMode, recordsPerPage, city, currentPage, isDssMode]);

  // DSS counterpart of the pin-to-top effect above: the DSS table is
  // server-paginated (100/page over thousands of rows), so a road picked
  // from search or the map is almost never on the loaded page — pin it to
  // the top of page 1 the same way. A row already in the loaded batch is
  // moved up; a missing row is fetched singly through the DSS rows
  // endpoint (road_id filter) and prepended. The first-batch cache is
  // updated identically so a later cache restore doesn't drop the pin.
  useEffect(() => {
    if (!isDssMode || !activeDssModule || !selectedRoadId || isMultiSelectMode) return;
    const idStr = String(selectedRoadId);
    const pinToTop = (rows) => {
      const i = rows.findIndex((r) => String(getRowSelectionId(r)) === idStr);
      if (i <= 0) return rows;
      const next = [...rows];
      const [sel] = next.splice(i, 1);
      return [sel, ...next];
    };
    const idx = dssAllRows.findIndex((r) => String(getRowSelectionId(r)) === idStr);
    if (idx >= 0) {
      if (idx !== 0) setDssAllRows((prev) => pinToTop(prev));
      if (dssFirstBatchRef.current?.rows) {
        dssFirstBatchRef.current = {
          ...dssFirstBatchRef.current,
          rows: pinToTop(dssFirstBatchRef.current.rows),
        };
      }
      if (dssCurrentPage !== 1) setDssCurrentPage(1);
      return;
    }
    const params = new URLSearchParams({
      page: "1",
      limit: "1",
      includeTotal: "0",
      search: "",
      filters: JSON.stringify({ road_id: [idStr] }),
    });
    fetch(`/api/road-networks/${city}/dss/${activeDssModule}/rows?${params}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((result) => {
        const row = result?.data?.[0];
        if (!row) return;
        setDssAllRows((prev) =>
          prev.some((r) => String(getRowSelectionId(r)) === idStr)
            ? prev
            : [row, ...prev]
        );
        if (
          dssFirstBatchRef.current?.rows &&
          !dssFirstBatchRef.current.rows.some((r) => String(getRowSelectionId(r)) === idStr)
        ) {
          dssFirstBatchRef.current = {
            ...dssFirstBatchRef.current,
            rows: [row, ...dssFirstBatchRef.current.rows],
          };
        }
        setDssCurrentPage(1);
      })
      .catch(() => {});
  }, [isDssMode, activeDssModule, selectedRoadId, isMultiSelectMode, dssAllRows, dssCurrentPage, city]);

  // Table-row-highlight-only counterpart to handleRoadSelectedFromMap, used
  // specifically by field-task mode's chainage click flow (openChainageForRoadId)
  // instead of the full callback above, since that one resets baseFilter/
  // zoomFilter in ways that would fight field-task's own ward-scoped default
  // filter. Mirrors the table's own selection state so clicking a road on the
  // map highlights the same row a table click on that road would.
  //
  // Passing null clears the highlight - this is required, not optional: the
  // road-panel's own close (X) button only clears MapContainer's local
  // selectedRoad state, but this component's own "armed mode" effect
  // re-opens the panel automatically whenever selectedRoadId (this state)
  // is still set and doesn't match the current selectedRoad. Without
  // clearing selectedRoadId here too, closing the panel via X immediately
  // reopens it.
  const handleFieldTaskRoadHighlight = useCallback((roadId) => {
    setSelectedRoadId(roadId == null ? null : String(roadId));
  }, []);

  const handleRoadSelectedFromMap = useCallback((road) => {
    if (!road) return;
    let roadId = road.road_id ?? null;
    const gisId = road.gis_id ?? null;
    const roadName = road.road_name ?? null;
    logEvent("road_selected_on_map", { roadId, gisId });

    console.log("[handleRoadSelectedFromMap] received:", JSON.stringify(road), "roadId:", roadId, "gisId:", gisId, "tableRows:", tableRows.length);

    // If road_id not provided by the map feature, try to find it from the loaded table data
    if (!roadId && tableRows.length > 0) {
      let match = null;
      if (gisId != null) {
        match = tableRows.find(r => String(r.gis_id) === String(gisId));
      }
      if (!match && roadName) {
        match = tableRows.find(r => String(r.road_name).toLowerCase() === String(roadName).toLowerCase());
      }
      if (match) {
        roadId = match.road_id;
        console.log("[handleRoadSelectedFromMap] resolved road_id from table:", roadId);
      }
    }

    // DSS mode: keep the pick scoped to the DSS picture — the same orange
    // highlight + zoom + popup as a road click via selectedRoadId/
    // zoomFilter, but WITHOUT touching baseFilter/table state. A truthy
    // baseFilter would feed roadFilter into MapContainer, whose
    // road-visibility effect then force-shows the plain road network + its
    // labels layer on top of the DSS thematic layer.
    if (isDssMode) {
      setSelectedRoadIds([]);
      setSelectedRoadId(roadId ?? gisId);
      if (road.road_name) {
        setSelectedRoad(road.road_name);
      }
      const dssZf = roadId ? `road_id='${roadId}'` : gisId ? `gis_id='${gisId}'` : "";
      if (dssZf) setZoomFilter(dssZf);
      return;
    }

    // Ensure table opens up if it was closed
    setShouldFetchTable(true);
    setIsTableMinimized(false);

    // No-op if clicking the same road that is already selected
    if (!isMultiSelectMode && roadId != null && String(roadId) === String(selectedRoadId)) {
      if (!baseFilter) setBaseFilter("INCLUDE");
      return;
    }

    if (!baseFilter) {
      setBaseFilter("INCLUDE");
    }

    if (isMultiSelectMode) {
      if (!roadId) return;
      const idStr = String(roadId);

      setSelectedRoadIds((prev) => {
        const isTogglingOff = prev.includes(idStr);
        const next = isTogglingOff
          ? prev.filter((id) => id !== idStr)
          : [...prev, idStr];

        // Update focus (selectedRoadId)
        if (isTogglingOff) {
          if (String(selectedRoadId) === idStr) {
            setSelectedRoadId(next.length > 0 ? next[next.length - 1] : null);
          }
        } else {
          setSelectedRoadId(idStr);
        }

        setSelectedRoad(
          next.length === 1 && road.road_name
            ? road.road_name
            : next.length
              ? "Multiple roads"
              : ""
        );
        setCurrentPage(1);

        setTableRows((currentRows) => {
          const selected = [];
          const unselected = [];
          currentRows.forEach((r) => {
            if (next.includes(String(r.road_id))) {
              selected.push(r);
            } else {
              unselected.push(r);
            }
          });
          return [...selected, ...unselected];
        });

        // 🟢 Conditional Fetching: Only if toggling ON and road is missing from tableRows
        if (!isTogglingOff && roadId != null) {
          const alreadyInTable = tableRows.some((r) => String(r.road_id) === idStr);
          if (!alreadyInTable) {
            const filter = roadId ? `road_id='${roadId}'` : `gis_id='${gisId}'`;
            beginLoading("roadDetailFetch", "Road details");
            fetch(`/api/road-networks/${city}/details?filter=${encodeURIComponent(filter)}`)
              .then((res) => res.json())
              .then((data) => {
                if (data && data.data && data.data.length > 0) {
                  const fetchedRoad = data.data[0];
                  setTableRows((prev) => {
                    if (prev.some((r) => String(r.road_id) === String(fetchedRoad.road_id))) {
                      return prev;
                    }
                    return [fetchedRoad, ...prev];
                  });
                }
                endLoading("roadDetailFetch");
              })
              .catch((err) => {
                console.error("[handleRoadSelectedFromMap] multi-select fetch failed:", err);
                endLoading("roadDetailFetch");
              });
          }
        }

        return next;
      });

      return;
    }

    // Single-select: highlight in table, zoom on map
    setIsMultiSelectMode(false);
    setSelectedRoadIds([]);
    // Fall back to gis_id when the clicked feature carries no road_id —
    // MapContainer caches the clicked geometry under both keys, so the
    // orange highlight layer can still resolve it.
    setSelectedRoadId(roadId ?? gisId);
    if (road.road_name) {
      setSelectedRoad(road.road_name);
    }

    // Set zoom filter for map animation
    const zf = roadId ? `road_id='${roadId}'` : gisId ? `gis_id='${gisId}'` : "";
    if (zf) setZoomFilter(zf);

  }, [buildSelectionFilter, handleRoadFilterChange, isMultiSelectMode, selectedRoadId, tableRows, recordsPerPage, city, isDssMode]);

  // ⭐ ADDED: Handle zoom to filter for road network selections
  const handleZoomToFilter = (filter) => {
    setZoomFilter(filter);
  };

  // ⭐ ADDED: Handle classification layer switch from Toolbar
  const handleClassificationChange = (classificationKey) => {
    console.log("Switching classification to:", classificationKey);
    setLayerVisibility((prev) => {
      // If null, we want NO classification layers (just base road)
      if (!classificationKey) {
        return {
          ...prev,
          roadClassifications: {}
        };
      }

      // Otherwise, enable ONLY the selected one
      return {
        ...prev,
        roadClassifications: {
          [classificationKey]: true
        }
      };
    });
  };

  const handleBaseMapChange = (selectedBaseMap) => {
    logEvent("basemap_switch", { from: baseMap, to: selectedBaseMap });
    const map =
      mapRef.current?.instance || mapRef.current?.map || mapRef.current;
    if (!map || typeof map.getLayers !== "function") {
      setBaseMap(selectedBaseMap);
      return;
    }

    const baseGroup = map
      .getLayers()
      .getArray()
      .find((layer) => layer?.get?.("title") === "Base Maps");
    const baseLayers = baseGroup?.getLayers?.()?.getArray?.() || map
      .getLayers()
      .getArray()
      .filter((layer) => layer?.get?.("type") === "base");

    baseLayers.forEach((layer) => layer?.setVisible?.(false));

    baseLayers.forEach((layer) => {
      const title = layer?.get?.("title");
      if (selectedBaseMap === "osm" && title === "OpenStreetMap") {
        layer.setVisible(true);
      } else if (selectedBaseMap === "satellite" && title === "Satellite + Labels") {
        layer.setVisible(true);
      } else if (selectedBaseMap === "positron" && title === "CartoDB Positron") {
        layer.setVisible(true);
      } else if (selectedBaseMap === "toner" && title === "Toner") {
        layer.setVisible(true);
      } else if (selectedBaseMap === "topo" && title === "Topo") {
        layer.setVisible(true);
      }
    });

    if (baseGroup?.setVisible) baseGroup.setVisible(true);

    // Esri reference labels are a standalone top-level layer now (not
    // nested inside the "Satellite + Labels" base group above) — see
    // MapContainer.jsx's map-init effect — specifically so it can sit at
    // its own zIndex above the LCLU overlay instead of being buried
    // underneath it. Its visibility has to be driven from here too since
    // it's no longer inherited from a parent group's visibility.
    const labelsLayer = map
      .getLayers()
      .getArray()
      .find((layer) => layer?.get?.("title") === "Labels (Esri Reference)");
    labelsLayer?.setVisible?.(selectedBaseMap === "satellite");

    map.renderSync?.();
    setBaseMap(selectedBaseMap);
  };

  const handleOverlayToggle = (key) => {
    setOverlayVisibility((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      const map =
        mapRef.current?.instance || mapRef.current?.map || mapRef.current;
      if (!map || typeof map.getLayers !== "function") return next;

      const adminGroup = map
        .getLayers()
        .getArray()
        .find((layer) => layer?.get?.("title") === "Administrative Layers");
      const targetLayer = adminGroup
        ?.getLayers?.()
        ?.getArray?.()
        ?.find((layer) => {
          const title = layer?.get?.("title");
          if (key === "zoneBoundary") return title === "Zone Boundary";
          if (key === "wardBoundary") return title === "Ward Boundary";
          return false;
        });

      if (targetLayer?.setVisible) {
        targetLayer.setVisible(next[key]);
        map.renderSync?.();
      }

      return next;
    });
  };

  useEffect(() => {
    if (!mapRef.current) return;
    const timer = setTimeout(() => {
      handleBaseMapChange(baseMap);
    }, 0);
    return () => clearTimeout(timer);
  }, [city, baseMap]);

  useEffect(() => {
    const map =
      mapRef.current?.instance || mapRef.current?.map || mapRef.current;
    if (!map || typeof map.getLayers !== "function") return;

    const adminGroup = map
      .getLayers()
      .getArray()
      .find((layer) => layer?.get?.("title") === "Administrative Layers");
    const layers = adminGroup?.getLayers?.()?.getArray?.() || [];

    layers.forEach((layer) => {
      const title = layer?.get?.("title");
      if (title === "Zone Boundary") {
        layer.setVisible(overlayVisibility.zoneBoundary !== false);
      } else if (title === "Ward Boundary") {
        layer.setVisible(overlayVisibility.wardBoundary !== false);
      }
    });
    map.renderSync?.();
  }, [overlayVisibility, city]);

  // Reverse lookup: which DSS module owns a given GeoServer layer name for
  // this city — the Query panel can target any DSS layer, not just the
  // currently active module's.
  const dssModuleKeyForLayer = (layerName) =>
    DSS_MODULE_ORDER.find(
      (k) => resolveDssModule(k, city)?.layer === layerName
    ) || null;

  const handleQuery = async (queryData) => {
    console.log("Dashboard received query:", queryData);

    if (queryData.type === "attribute") {
      // Check if it's the road layer
      const cfg = cityConfig[city.toLowerCase()];

      // DSS mode: the Query panel lists every DSS module layer — translate
      // the attribute query into dssColumnFilters so it drives the DSS
      // table, legend counts and WMS CQL through the existing pipeline,
      // instead of opening the road-network table. When the picked layer
      // isn't the active module, switch to it first (the same live-probe
      // path the toolbar buttons use).
      const dssTarget = isDssMode ? dssModuleKeyForLayer(queryData.layer) : null;
      if (dssTarget) {
        const attr = queryData.attribute;
        const op = String(queryData.operator || "").toUpperCase();
        if (!attr) return;
        if (dssTarget !== activeDssModule) {
          const activated = await handleDssModuleSelect(dssTarget);
          if (!activated) return;
        }
        if (op === "BETWEEN") {
          setDssColumnFilters({
            [attr]: { type: "op", op: "BETWEEN", value: queryData.value, value2: queryData.value2 },
          });
        } else if (op === "=") {
          setDssColumnFilters({ [attr]: [String(queryData.value)] });
        } else {
          const mapped = op === "LIKE" ? "ILIKE" : op === "!=" ? "<>" : op;
          setDssColumnFilters({
            [attr]: { type: "op", op: mapped, value: queryData.value },
          });
        }
        setDssTableMinimized(false);
        setDssCurrentPage(1);
        return;
      }

      if (cfg && queryData.layer === cfg.roadLayer) {
        setTableDataset({ kind: "roads", title: "Road Network", networkId: null, option: null, layerName: null });
        setBaseFilter(queryData.filter);
        setQueryVersion((prev) => prev + 1);
        setShouldFetchTable(true);
        setIsTableMinimized(false);
        setCurrentPage(1);
        // setZoomFilter(queryData.filter); // Handled by useEffect

        // ⭐ NEW: Switch classification layer based on attribute
        const attr = queryData.attribute;
        let classKey = null;
        if (attr === "category") classKey = "category";
        else if (attr === "condition") classKey = "condition";
        else if (attr === "material") classKey = "material";
        else if (attr === "ownership") classKey = "ownership";
        else if (attr === "cus_class") classKey = "cus";

        if (classKey) {
          handleClassificationChange(classKey);
        }
      } else {
        // For other layers, update generic filters
        setLayerFilters((prev) => ({
          ...prev,
          [queryData.layer]: queryData.filter,
        }));
      }
    } else if (queryData.type === "draw") {
      // Enable draw mode in MapContainer
      setDrawMode({
        layer: queryData.layer,
        type: queryData.shape,
      });
    }
  };

  // ⭐ ADDED: Handle Spatial Query Results from MapContainer
  const handleSpatialQueryResults = async (features) => {
    console.log("Spatial query results:", features);
    const cfg = cityConfig[city.toLowerCase()];
    const isRoadLayer = drawMode && drawMode.layer === cfg.roadLayer;

    // DSS draw query: results are DSS features — filter the DSS table +
    // WMS to those roads via road_id instead of opening the road table.
    // Capped because each road_id lands in the WMS CQL_FILTER URL. When the
    // drawn layer isn't the active module, switch to it first.
    const dssTarget = isDssMode && drawMode ? dssModuleKeyForLayer(drawMode.layer) : null;
    if (dssTarget) {
      const ids = [...new Set(
        (features || [])
          .map((f) => {
            const p = f?.values_ || f?.properties || {};
            const k = Object.keys(p).find((kk) => kk.toLowerCase() === "road_id");
            return k ? p[k] : null;
          })
          .filter((v) => v !== null && v !== undefined && String(v).trim() !== "")
          .map(String)
      )];
      if (ids.length && ids.length <= 200) {
        if (dssTarget !== activeDssModule) {
          const activated = await handleDssModuleSelect(dssTarget);
          if (!activated) { setDrawMode(null); return; }
        }
        setDssColumnFilters({ road_id: ids });
        setDssTableMinimized(false);
        setDssCurrentPage(1);
      } else {
        alert(`Found ${features.length} features.`);
      }
      setDrawMode(null);
      return;
    }

    if (isRoadLayer) {
      setTableDataset({ kind: "roads", title: "Road Network", networkId: null, option: null, layerName: null });
      // Normalize property keys to lowercase to avoid case-sensitivity issues (e.g., Length_km vs length_km)
      const rows = features.map(f => {
        const props = f.values_ || f.properties || {};
        const normalized = {};
        Object.keys(props).forEach(key => {
          normalized[key.toLowerCase()] = props[key];
        });
        return normalized;
      });
      setTableRows(rows);
      setTableRowsAreServerPage(false);
      setIsTableMinimized(false);
      setShouldFetchTable(true);
    } else {
      alert(`Found ${features.length} features.`);
    }

    setDrawMode(null);
  };

  // ─── Helper: fetch full road data from backend ───────────────────────────
  // filterOverride lets a caller bypass the currently-active roadFilter
  // entirely (empty string = every road in the city) — used by the Excel
  // "complete city data" scope choice below, which is deliberately NOT
  // what the map/table are currently filtered to. bboxOverride mirrors the
  // same mapExtent-based viewport scoping the live table itself already
  // uses (see the bboxParam usage above) — "current view" should mean
  // what's actually on screen right now (filter AND extent), not just the
  // attribute filter with whatever's panned off-screen still included.
  const fetchExportData = async (includeGeom = false, filterOverride = undefined, bboxOverride = undefined) => {
    const effectiveFilter =
      filterOverride !== undefined
        ? filterOverride
        : roadFilter && roadFilter !== "INCLUDE" ? roadFilter : "";
    const effectiveBbox = bboxOverride !== undefined ? bboxOverride : mapExtent;
    const bboxParam = effectiveBbox ? `&bbox=${encodeURIComponent(effectiveBbox.join(","))}` : "";
    const url = `/api/road-networks/${city}/details?filter=${encodeURIComponent(
      effectiveFilter
    )}${includeGeom ? "&include_geom=true" : ""}${bboxParam}&limit=0`;
    const res = await fetch(url);
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(errText || `HTTP ${res.status}`);
    }
    return await res.json(); // { data: [...], total, page, limit }
  };

  // Cheap row-count probe (limit=1 — the endpoint always computes `total`
  // via its own COUNT(*) regardless of limit, so this returns the real
  // total without transferring the full dataset) used to show the Excel
  // scope-choice dialog's row counts and time estimate before committing
  // to the actual export fetch.
  const fetchExportCount = async (filterOverride, bboxOverride) => {
    const bboxParam = bboxOverride ? `&bbox=${encodeURIComponent(bboxOverride.join(","))}` : "";
    const url = `/api/road-networks/${city}/details?filter=${encodeURIComponent(
      filterOverride
    )}${bboxParam}&limit=1`;
    const res = await fetch(url);
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    return Number.isFinite(data?.total) ? data.total : null;
  };

  // Rough, deliberately conservative heuristic — not a measured rate —
  // just enough to give the user a realistic "this will take a moment"
  // expectation instead of an unlabeled spinner for a 50k-row city-wide
  // export. Rounded up to whole seconds, floor of 2s so it never claims
  // something misleadingly instantaneous.
  const estimateExportSeconds = (count) =>
    Number.isFinite(count) ? Math.max(2, Math.ceil(count / 1500)) : null;
  const formatExportCount = (count) => (Number.isFinite(count) ? count.toLocaleString() : "an unknown number of");

  const openExcelScopeModal = async () => {
    const currentFilter = roadFilter && roadFilter !== "INCLUDE" ? roadFilter : "";
    setExcelScopeModal({ loadingCounts: true, currentCount: null, completeCount: null });
    // "Current View" mirrors exactly what the live table is showing right
    // now — filter AND the map's current pan/zoom extent — not just the
    // attribute filter with off-screen roads still silently included.
    const [currentCount, completeCount] = await Promise.all([
      fetchExportCount(currentFilter, mapExtent),
      fetchExportCount(""),
    ]);
    setExcelScopeModal((prev) =>
      prev ? { ...prev, loadingCounts: false, currentCount, completeCount } : prev
    );
  };

  const runExcelExport = async (scope) => {
    setExcelScopeModal(null);
    setIsDownloading(true);
    const downloadStartedAt = performance.now();
    logEvent("download_start", { action: "excel", scope });
    try {
      const currentFilter = roadFilter && roadFilter !== "INCLUDE" ? roadFilter : "";
      const result = await fetchExportData(
        false,
        scope === "complete" ? "" : currentFilter,
        scope === "complete" ? null : mapExtent
      );
      const rows = result?.data || [];
      if (!rows.length) {
        alert("No data to export. Please adjust your filter and try again.");
        return;
      }
      await exportToExcel(rows, city, {
        title: scope === "complete" ? `${city}_complete_road_data` : (tableDataset.title || "table_data"),
      });
    } catch (err) {
      console.error("Download error:", err);
      alert(`Export failed: ${err.message}`);
      logEvent("download_error", { action: "excel", scope, message: err.message });
    } finally {
      logEvent("download_end", { action: "excel", scope, durationMs: Math.round(performance.now() - downloadStartedAt) });
      setIsDownloading(false);
    }
  };

  // Every row of the active DSS module's filtered set (limit=0 → no
  // server-side limit, same convention /details uses for exports) so a
  // DSS export isn't truncated to the table's loaded page batch. Honors
  // the same search + column filters the table/legend are using.
  const fetchDssExportRows = async () => {
    const params = new URLSearchParams({
      page: "1",
      limit: "0",
      includeTotal: "0",
      search: dssDebouncedSearch,
      filters: JSON.stringify(dssColumnFilters),
    });
    const res = await fetch(
      `/api/road-networks/${city}/dss/${activeDssModule}/rows?${params}`
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const result = await res.json();
    return result?.data || [];
  };

  // DSS-mode counterpart to the road-network branches in
  // handleDownloadAction: excel/pdf export the active module's filtered
  // rows, kml pulls geometry from the DSS layer itself (WFS GetFeature on
  // activeDssLayer honoring the same column filters) — never the
  // road-network /details export path.
  const handleDssDownload = async (action) => {
    const dssTitle = `DSS_${activeDssModuleConfig?.label || activeDssModule}`;
    const downloadStartedAt = performance.now();
    logEvent("download_start", { action, dssModule: activeDssModule });
    setIsDownloading(true);
    try {
      if (action === "excel" || action === "pdf") {
        const rows = await fetchDssExportRows();
        if (!rows.length) {
          alert("No data to export. Please adjust your filter and try again.");
          return;
        }
        if (action === "excel") {
          await exportToExcel(rows, city, { title: dssTitle });
        } else {
          // The PDF's filter-context line only understands scalars and
          // 2-element arrays — reshape {type:"range"} filters to [min,max].
          const pdfColumnFilters = Object.fromEntries(
            Object.entries(dssColumnFilters || {}).map(([k, v]) => [
              k,
              v && typeof v === "object" && !Array.isArray(v) && v.type === "range"
                ? [v.min, v.max]
                : v,
            ])
          );
          await exportToPDF({
            mapRef,
            rows,
            city,
            watermarkSrc: rsacBanner,
            layerVisibility,
            overlayVisibility,
            roadFilter: "",
            columnFilters: pdfColumnFilters,
            title: dssTitle,
          });
        }
      } else if (action === "kml") {
        const wfsUrl =
          `${GEOSERVER_BASE}/wfs?service=WFS&version=1.1.0&request=GetFeature` +
          `&typeName=${encodeURIComponent(activeDssModuleConfig?.layer || "")}` +
          `&outputFormat=application/json` +
          `&CQL_FILTER=${encodeURIComponent(dssCqlFilter || "INCLUDE")}` +
          `&maxFeatures=50000`;
        const res = await fetch(wfsUrl);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        const rows = (json?.features || []).map((f) => ({
          ...(f?.properties || {}),
          geom: f?.geometry || null,
        }));
        if (!rows.length) {
          alert("No data to export. Please adjust your filter and try again.");
          return;
        }
        const { skippedCount } = exportToKML(rows, city);
        if (skippedCount > 0) {
          alert(`KML exported. Note: ${skippedCount} feature${skippedCount > 1 ? "s" : ""} had no geometry and were skipped.`);
        }
      }
    } catch (err) {
      console.error("Download error:", err);
      alert(`Export failed: ${err.message}`);
      logEvent("download_error", { action, dssModule: activeDssModule, message: err.message });
    } finally {
      logEvent("download_end", { action, dssModule: activeDssModule, durationMs: Math.round(performance.now() - downloadStartedAt) });
      setIsDownloading(false);
    }
  };

  // ⭐ Handle Download Actions — delegates to gisExport utility
  const handleDownloadAction = async (action) => {
    console.log("Download action triggered:", action);

    // DSS mode: excel/pdf/kml all export the active DSS module's data —
    // the road-network export endpoints and the Excel scope modal belong
    // to road/specialized datasets only. Print stays on the shared path
    // below since it captures whatever the map is already rendering (the
    // DSS WMS layer in this mode).
    if (isDssMode && action !== "print") {
      if (!activeDssModule) {
        alert("Select a DSS layer first, then download.");
        return;
      }
      await handleDssDownload(action);
      return;
    }

    // Excel export against the live road-network table asks the user to
    // pick a scope first (current filtered view vs. the whole city) with a
    // time estimate for each — runExcelExport (below) owns the rest of
    // this action's lifecycle (isDownloading, logEvent, the actual fetch),
    // so this returns immediately rather than falling into the generic
    // handling below. Specialized/table datasets (drainage etc.) have no
    // "whole city" equivalent, so they keep the old immediate-export path.
    if (action === "excel" && tableDataset.kind === "roads") {
      await openExcelScopeModal();
      return;
    }

    const downloadStartedAt = performance.now();
    logEvent("download_start", { action });

    setIsDownloading(true);
    try {
      if (action === "print") {
        try {
          const canvas = await captureMapCanvas(mapRef);
          await drawWatermark(canvas, rsacBanner);
          const ctx = canvas.getContext("2d");
          const fontSize = Math.max(11, Math.round(canvas.width * 0.013));
          ctx.save();
          ctx.font = `bold ${fontSize}px Arial, sans-serif`;
          ctx.fillStyle = "rgba(255,255,255,0.85)";
          ctx.strokeStyle = "rgba(0,0,0,0.5)";
          ctx.lineWidth = 3;
          const label = `${city.toUpperCase()} Nagar Nigam${isDssMode && activeDssModuleConfig?.label ? `  |  DSS: ${activeDssModuleConfig.label}` : ""}  |  ${new Date().toLocaleDateString("en-IN")}`;
          ctx.strokeText(label, 12, canvas.height - 10);
          ctx.fillText(label, 12, canvas.height - 10);
          ctx.restore();
          const dataUrl = canvas.toDataURL("image/png");
          const w = window.open("", "_blank");
          if (!w) {
            throw new Error("Popup blocked. Please allow popups to print.");
          }
          w.document.open();
          w.document.write(`
<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Print Map</title>
    <style>
      html, body { margin: 0; padding: 0; }
      img { width: 100%; height: auto; display: block; }
      @page { margin: 10mm; }
    </style>
  </head>
  <body>
    <img id="print-img" src="${dataUrl}" alt="Map" />
    <script>
      const img = document.getElementById('print-img');
      img.onload = () => { window.focus(); window.print(); };
      window.onafterprint = () => { window.close(); };
    </script>
  </body>
</html>
          `);
          w.document.close();
        } catch (err) {
          console.error("Screenshot error:", err);
          alert(`Failed to print: ${err.message}`);
        }

      } else if (action === "excel") {
        // Only reachable for non-"roads" (specialized) datasets — the
        // roads case is short-circuited to openExcelScopeModal() above,
        // before isDownloading/logEvent for this generic path even starts.
        const rows = Array.isArray(tableRows) ? tableRows : [];
        if (!rows || rows.length === 0) {
          alert("No data to export. Please adjust your filter and try again.");
          return;
        }
        await exportToExcel(rows, city, { title: tableDataset.title || "table_data" });

      } else if (action === "pdf") {
        let rows = [];
        if (tableDataset.kind === "roads") {
          const result = await fetchExportData(false);
          rows = result?.data || [];
        } else {
          rows = Array.isArray(tableRows) ? tableRows : [];
        }
        if (!rows || rows.length === 0) {
          alert("No data to export. Please adjust your filter and try again.");
          return;
        }
        await exportToPDF({
          mapRef,
          rows,
          city,
          watermarkSrc: rsacBanner,
          layerVisibility,
          overlayVisibility,
          roadFilter: tableDataset.kind === "roads" ? roadFilter : "",
          columnFilters: activeTableColumnFilters,
          title: tableDataset.title || (tableDataset.kind === "roads" ? "Road Attribute Table" : "Table Export"),
        });

      } else if (action === "kml") {
        const result = await fetchExportData(true); // include_geom=true
        const rows = result?.data;
        if (!rows || rows.length === 0) {
          alert("No data to export. Please adjust your filter and try again.");
          return;
        }
        const { skippedCount } = exportToKML(rows, city);
        if (skippedCount > 0) {
          alert(`KML exported. Note: ${skippedCount} road${skippedCount > 1 ? "s" : ""} had no geometry and were skipped.`);
        }
      }
    } catch (err) {
      console.error("Download error:", err);
      alert(`Export failed: ${err.message}`);
      logEvent("download_error", { action, message: err.message });
    } finally {
      logEvent("download_end", { action, durationMs: Math.round(performance.now() - downloadStartedAt) });
      setIsDownloading(false);
    }
  };



  // Extracted so the reopen affordance below can use the exact inverse of
  // the table's own render condition, instead of a second, driftable copy.
  // DSS mode has its own separate table (below) and must never show the
  // normal road table underneath/behind it.
  const showRoadTable =
    !isDssMode &&
    !patchTableActive &&
    shouldFetchTable &&
    (tableDataset.kind === "specialized" ||
      baseFilter ||
      Object.keys(columnFilters || {}).length > 0 ||
      tableRows.length > 0);

  console.log("Dashboard showRoadTable check:", {
    isDssMode,
    patchTableActive,
    shouldFetchTable,
    tableDatasetKind: tableDataset.kind,
    baseFilter,
    columnFiltersCount: Object.keys(columnFilters || {}).length,
    tableRowsLength: tableRows.length,
    showRoadTable
  });

  // Field-task/redirected sessions have no toolbar/menu route back to the
  // road table once its own close button is used — on a phone that left
  // the user stuck looking at a bare map with no way back. Restores the
  // same ward-scoped default view clearMultiSelection already uses for
  // "back to normal" in this mode.
  const reopenRoadTable = () => {
    setBaseFilter(fieldTaskDefaultFilter || "");
    setShouldFetchTable(true);
    setQueryVersion((v) => v + 1);
  };

  return (
    <div
      className="dashboard-page"
      style={{ display: "flex", flexDirection: "column", minHeight: "100vh" }}
    >
      <Header
        city={city}
        onMenuClick={toggleSidebar}
        onSearchClick={handleSearchClick}
        onDownloadAction={handleDownloadAction}
        isDownloading={isDownloading}
        hideBack={isFieldTaskMode}
        hideHamburger={isFieldTaskMode}
        hideDownload={isFieldTaskMode}
        isFieldTaskMode={isFieldTaskMode}
        fieldTaskLabel={isFieldTaskMode ? urlTaskTitle || null : null}
        kmcUserId={isFieldTaskMode ? urlUserId : null}
      />

      {isFieldTaskMode && <KmcProjectInfo projectId={urlProjectId} title={urlTaskTitle} />}

      {isLoading && (
        <div className="top-loading-strip">
          <span className="top-loading-strip-message">
            <span className="top-loading-strip-spinner" aria-hidden="true" />
            {formatLoadingMessage(loadingLabels)}
          </span>
        </div>
      )}

      {isSidebarOpen && (
        <Sidebar
          isOpen={isSidebarOpen}
          onClose={() => {
            setIsSidebarOpen(false);
          }}
          city={city}
          onLayerToggle={handleLayerToggle}
          layerVisibility={layerVisibility}
          lcluOpacity={lcluOpacity}
          lcluInfo={lcluInfo}
          onLcluOpacityChange={setLcluOpacity}
          tableVisible={tableRows.length > 0 && !isTableMinimized}
          tableMinimized={isTableMinimized}
          tableHasRows={tableRows.length > 0}
          layerColors={geoserverLayerColors}
          drainageController={{
            setLayerVisibility,
            tableDataset,
            setIsLoading: (v) => (v ? beginLoading("drainFilter", "Drain data") : endLoading("drainFilter")),
            setSelectedRoadId,
            setSelectedRoadIds,
            setIsMultiSelectMode,
            setSelectedRoad,
            setActiveFilterColumn,
            setFilterPosition,
            setColumnFilters,
            setSpecializedColumnFilters,
            setSpecializedAllRows,
            setTableRows,
            setGlobalTableMetrics,
            setCurrentPage,
            setTableDataset,
            setShouldFetchTable,
            setIsTableMinimized,
          }}
        />
      )}

      <div
        style={{
          flex: 1,
          position: "relative",
          display: "flex",
          flexDirection: "column",
        }}
      >
        {/* <div style={{ flex: 1, position: "relative" }}> */}
        {/* ⭐ MAP WITH FILTER + ZOOM */}
        <MapContainer
          ref={mapRef}
          city={city}
          mode={mode} //chainage
          baseMap={baseMap} // ⭐ Passed for adaptive colors
          layerVisibility={layerVisibility}
          lcluOpacity={lcluOpacity}
          lcluInfo={lcluInfo}
          streetViewVisible={streetViewVisible}
          selectedRoadName={selectedRoad}
          roadFilter={roadFilter}
          zoomFilter={zoomFilter} // ⭐ Passed for auto-zoom
          selectedRoadId={selectedRoadId} // Add this
          selectedRoadIds={selectedRoadIds} // ⭐ ADDED for multi-select highlights
          isMultiSelectMode={isMultiSelectMode} // ⭐ ADDED for multi-select highlights
          multiSelectCandidateRoadIds={multiSelectCandidateRoadIds} //chainage
          tableFilterActive={Object.keys(columnFilters || {}).length > 0}
          isSidebarOpen={isSidebarOpen}
          tableHasRows={tableRows.length > 0}
          tableMinimized={isTableMinimized}
          onRoadFilterChange={handleRoadFilterChange}
          layerFilters={layerFilters} // ⭐ NEW
          drawMode={drawMode} // ⭐ NEW
          onSpatialQueryResults={handleSpatialQueryResults} // ⭐ NEW
          onAnalysisDataLoaded={handleAnalysisDataLoaded} // ⭐ NEW
          onLayerColorsLoaded={setGeoserverLayerColors} // GeoServer colors for Sidebar icons
          analysisFilteredRows={analysisFilteredRowsById} // per-layer filtered rows for map + legend
          onRoadSelected={handleRoadSelectedFromMap}
          onPopupClosed={handlePopupClosed}
          onMapLoadingChange={handleMapLoadingChange} // ⭐ NEW: Map loading prop
          showChainage={showChainage} //chainage
          onPatchTableOpen={handlePatchTableOpen} //chainage
          onPatchTableClose={handlePatchTableClose} //chainage
          onFieldTaskRoadHighlight={handleFieldTaskRoadHighlight} //chainage
          onChainageCandidateContextChange={handleChainageCandidateContextChange} //chainage
          onMapExtentChange={handleMapExtentChange}
          fieldTaskWardList={isFieldTaskMode ? fieldTaskWardList : null} //chainage
          isMultiSelectModeProp={isMultiSelectMode} //chainage
          activeDssModule={isDssMode ? activeDssModule : null}
          activeDssLayer={activeDssModuleConfig?.layer || null}
          dssCqlFilter={dssCqlFilter}
          dssLegendGroups={isDssMode ? dssLegendGroups : null}
          specializedAllRows={specializedAllRows} // Add this
          tableDataset={tableDataset} // Add this
          specializedColumnFilters={specializedColumnFilters} // Add this for legend filtering
          selectedZone={selectedZone} // ⭐ NEW: Pass zone selection to MapContainer
          selectedWard={selectedWard} // ⭐ NEW: Pass ward selection to MapContainer
        />

        {/* ⭐ TOOLBAR — updated */}
        <MapToolbar
          city={city}
          mapRef={mapRef}
          restrictedMode={isFieldTaskMode}
          lockedZone={isFieldTaskMode ? urlZone : null}
          lockedWardList={isFieldTaskMode ? fieldTaskWardList : null}
          primaryWard={isFieldTaskMode ? urlWard : null}
          onChainageToggle={handleChainageToggle} //chainage
          chainageActive={mode === "CHAINAGE"} //chainage
          chainageDisabled={!hasVisibleRoadLayer} //chainage
          showRoadNetworkPanel={showRoadNetworkPanel} // ⭐ Pass state
          //s1
          // onToggleRoadNetworkPanel={setShowRoadNetworkPanel} // ⭐ Pass setter
          onToggleRoadNetworkPanel={(value) => {
            const next = typeof value === "function"
        ? value(showRoadNetworkPanel)
        : value;

        if (next) {
          setShowChartPanel(false);
          setChartPanelMinimized(false);
          setBaseFilter("");
          setColumnFilters({});
          setZoomFilter("");
          // Clear map layers activated through Summary
          setLayerVisibility(prev => ({
            ...prev,
            roadClassifications: {},
            amenities: {},
            network: { ...prev.network, roads: false }
          }));
        }

        setShowRoadNetworkPanel(next);
  }}
          chartPanelOpen={showChartPanel}
          onToolSwitch={closeAllMapTools}
          baseMap={baseMap}
          overlayVisibility={overlayVisibility}
          roadNetworkVisible={!!layerVisibility?.network?.roads}
          onBaseMapChange={handleBaseMapChange}
          onOverlayToggle={handleOverlayToggle}
          onRoadNetworkToggle={(checked) => handleLayerToggle("network", "roads", checked)}
          streetViewVisible={streetViewVisible}
          onStreetViewToggle={handleStreetViewToggle}
          onDssRoad={handleDssToggle}
          isDssMode={isDssMode}
          activeDssModule={isDssMode ? activeDssModule : null}
          activeDssLayer={isDssMode ? activeDssModuleConfig?.layer || null : null}
          dssModuleLabel={isDssMode ? activeDssModuleConfig?.label || null : null}
          onDssModuleSelect={handleDssModuleSelect}
          dssModuleStatus={dssModuleStatusMap}
          dssCheckingModule={dssCheckingModule}
          // Search-box road picks go through the same selection pipeline a
          // map click uses (handleRoadSelectedFromMap): sets selectedRoadId
          // (orange map highlight + selected-row class + row pinned to the
          // top of the table), selectedRoad name, and zoomFilter — which
          // also drives the auto-zoom + details popup.
          onRoadSelected={handleRoadSelectedFromMap}
          onApplyRoadFilter={(filter) => {
            console.log("APPLY FILTER:", filter);
            lastFilterSourceRef.current = "toolbar";
            if (mapRef.current?.applyRoadFilterImmediate) {
              mapRef.current.applyRoadFilterImmediate(filter);
            }
            const cfg = cityConfig[city.toLowerCase()] || {};
            const inferred = inferClassificationKey(filter);
            if (inferred && cfg.roadClassifications?.[inferred]) {
              handleClassificationChange(inferred);
            }
            setShouldFetchTable(true);
            setBaseFilter(filter);
            setIsTableMinimized(false);
            setCurrentPage(1);
          }}
          onZoomToFilter={handleZoomToFilter} // ⭐ ADDED: Pass zoom handler
          onClassificationChange={handleClassificationChange} // ⭐ ADDED: Pass classification handler
          onShowTable={(filter) => {
            setShouldFetchTable(true);
            if (filter) {
              setBaseFilter(filter);
            } else {
              setBaseFilter("INCLUDE"); // Show all roads in table
            }
            setIsTableMinimized(false);
            setCurrentPage(1);
          }} // ⭐ NEW: Show table when classification options are clicked
          onClear={() => {
            console.log("Clearing road selection");
            setSelectedRoad("");
            // If chainage is open because a road was selected, Clear must
            // drop that selection too — otherwise the panel stays stranded
            // open pointing at a road no longer reflected by the (now
            // reset) filters/table. closeChainagePanel also nulls out
            // selectedRoadId (via onFieldTaskRoadHighlight), so the
            // explicit resets just below are belt-and-suspenders for the
            // non-chainage-panel case (e.g. table row selection only).
            mapRef.current?.closeChainagePanel?.();
            setSelectedRoadId(null);
            setSelectedRoadIds([]);
            setMultiSelectCandidateRoadIds([]);
            // Field-task mode: "Clear" undoes a category/condition/etc.
            // drill-down, not the whole redirect scope — resetting to ""
            // dropped the ward filter entirely, which hid the road layer
            // and let the view fall back toward the full zone/city instead
            // of staying on the assigned ward + its neighbors.
            setBaseFilter(isFieldTaskMode ? fieldTaskDefaultFilter || "" : "");
            setStreetViewVisible(false);
            // setZoomFilter(""); // ⭐ Handled by useEffect
            setColumnFilters({}); // ⭐ Clear column filters
            if (isFieldTaskMode) {
              // Table should keep showing the ward-scoped rows, not go
              // blank — if baseFilter ends up the same value as before (no
              // drill-down was active), the combine-filters effect wouldn't
              // otherwise re-run and refetch on its own.
              setQueryVersion((v) => v + 1);
            } else {
              setTableRows([]); // ⭐ Clear table
            }
            setShowRoadSearch(false);
            setShowRoadNetworkPanel(false); // ⭐ Ensure Road Network panel and its legend are closed
            setLayerFilters({}); // ⭐ Clear generic filters

            // ⭐ NEW: Clear classifications and hide base layer to prevent "full layer" load
            setLayerVisibility(prev => ({
              ...prev,
              roadClassifications: {},
              network: {
                ...prev.network,
                roads: isFieldTaskMode ? true : false
              }
            }));
          }}
          onSearch={handleSearchClick}
          onCloseSearch={() => setShowRoadSearch(false)}
          onLatLngSearch={handleLatLngSearch}
          onPlaceSearch={handlePlaceSearch}
          onDataAnalysis={handleChartPanelToggle}
          onQuery={handleQuery}
          onSummary={handleChartPanelToggle} // Re-routed to new consolidated ChartPanel
        />


        
{showChartPanel && (
  <div className={chartPanelMinimized ? "summary-minimized" : ""}>
    <ChartPanel
      city={city}
      isOpen={true}

              tableOpen={tableRows.length > 0 && !isTableMinimized}
              onClose={() => {
                setShowChartPanel(false);
                setChartPanelMinimized(false);
                //s1
                setBaseFilter("");
                setColumnFilters({ });
                setRoadFilter("");
                setZoomFilter("");
                // the map's amenity layers follow this selection
                setSelectedZone("");
                setSelectedWard("");
                // Clear Summary map layers
                setLayerVisibility(prev => ({
                    ...prev,
                    roadClassifications: { }
                }));
              }}
              onMinimize={() => setChartPanelMinimized(prev => !prev)}
              panelSide="left"
              onChartClick={handleChartPanelChartClick}
              onFilterChange={handleChartPanelFilterChange}
              onClassificationChange={handleClassificationChange}
              layerVisibility={layerVisibility}
              onAmenityToggle={handleChartPanelAmenityToggle}
              selectedZone={selectedZone}
              selectedWard={selectedWard}
              onZoneChange={setSelectedZone}
              onWardChange={setSelectedWard}
            />
          </div>
        )}
      </div>

      {/* ⭐ NEW BOTTOM TABLE */}
      {showRoadTable && (
        <div
          className={`bottom-table ${isTableMinimized ? "minimized" : ""} ${isFieldTaskMode ? "field-task-table" : ""} ${showRoadCards ? "field-task-cards" : ""} ${showRoadCards && isMultiSelectMode ? "field-task-cards--multi" : ""}`}
        >
          {/* ADD PAGINATION CONTROLS HERE */}
          {/* Simplified Pagination Controls */}
          <div
            className="pagination-controls"
            style={{
              order: 0,
              borderTop: isTableMinimized ? "none" : "1px solid rgba(0,0,0,0.1)",
              borderBottom: "1px solid rgba(0,0,0,0.1)",
            }}
          >
            <div className="pagination-info" style={{ display: "flex", alignItems: "center", gap: "15px" }}>
              {/* Hidden on narrow screens (see the 720px rule) — redundant
                  with the "N Roads" badge right next to it, and the two
                  together were wrapping onto two lines on a phone. */}
              <span className="pagination-entries-text">
                Showing {indexOfFirstRecord + 1} to{" "}
                {Math.min(indexOfLastRecord, indexOfFirstRecord + currentRecords.length)} of{" "}
                {(liveTableMetrics?.total_roads ?? globalTableMetrics.total_roads) || tableRows.length} entries
              </span>
              <div className="road-count-badge" style={{
                background: "rgba(74, 144, 226, 0.1)",
                padding: "4px 12px",
                borderRadius: "12px",
                border: "1px solid rgba(74, 144, 226, 0.3)",
                color: "#2c3e50",
                fontWeight: "bold",
                fontSize: "13px",
                display: "flex",
                gap: "10px"
              }}>
                <span title={`Total number of currently filtered ${tableDataset.kind === "specialized" && tableDataset.networkId === "drainage" ? "drains" : "roads"}`}>
                  <i className={`fas ${tableDataset.kind === "specialized" && tableDataset.networkId === "drainage" ? "fa-faucet" : "fa-road"} road-count-badge__icon`} style={{ marginRight: "4px", color: "black" }}></i>
                  {(liveTableMetrics?.total_roads ?? globalTableMetrics.total_roads) || tableRows.length} {tableDataset.kind === "specialized" && tableDataset.networkId === "drainage" ? "Drains" : "Roads"}
                </span>
                <span style={{ color: "rgba(0,0,0,0.2)" }}>|</span>
                <span title={`Total length of currently filtered ${tableDataset.kind === "specialized" && tableDataset.networkId === "drainage" ? "drains" : "roads"}`}>
                  <i className="fas fa-ruler-horizontal road-count-badge__icon" style={{ marginRight: "4px", color: "black" }}></i>
                  {(() => {
                    if (tableDataset.kind === "specialized" && tableDataset.networkId === "drainage") {
                      // For drainage, calculate length from 'length' column (in meters, convert to km)
                      const totalLengthMeters = tableRows.reduce((sum, r) => sum + (Number(r?.length) || 0), 0);
                      return (totalLengthMeters / 1000).toFixed(2);
                    }
                    // For roads, use existing logic
                    return ((liveTableMetrics?.total_length_km ?? globalTableMetrics.total_length_km) > 0
                      ? Number(liveTableMetrics?.total_length_km ?? globalTableMetrics.total_length_km).toFixed(2)
                      : tableRows.reduce((sum, r) => sum + (Number(r.length_km) || 0), 0).toFixed(2));
                  })()} km
                </span>
              </div>
              {/* Active Filter Badge + Clear All */}
              {Object.keys(activeTableColumnFilters).length > 0 && (
                <div style={{
                  background: "rgba(239, 68, 68, 0.1)",
                  padding: "4px 10px",
                  borderRadius: "12px",
                  border: "1px solid rgba(239, 68, 68, 0.3)",
                  color: "#dc2626",
                  fontWeight: "bold",
                  fontSize: "12px",
                  display: "flex",
                  alignItems: "center",
                  gap: "6px",
                  cursor: "pointer",
                }} onClick={() => {
                  if (tableDataset.kind === "specialized") {
                    setSpecializedColumnFilters({});
                    setTableRows(specializedAllRows);
                    setTableRowsAreServerPage(false);
                    setZoomFilter("");
                  } else if (tableDataset.kind === "analysis") {
                    setAnalysisColumnFilters({});
                    setTableRows(analysisFlatRows);
                    setTableRowsAreServerPage(false);
                  } else {
                    setColumnFilters({});
                  }
                  setShouldFetchTable(true);
                }} title="Click to clear all column filters">
                  <i className="fas fa-filter" style={{ fontSize: 11 }}></i>
                  {Object.keys(activeTableColumnFilters).length} filter{Object.keys(activeTableColumnFilters).length > 1 ? 's' : ''} active
                  <span style={{ marginLeft: 2, fontSize: 14 }}>×</span>
                </div>
              )}
            </div>
            <div className="pagination-buttons">
              <button
                onClick={goToPreviousPage}
                disabled={currentPage === 1}
                className="pagination-btn pagination-btn--arrow"
                title="Previous page"
                aria-label="Previous page"
              >
                <i className="fas fa-chevron-left" />
              </button>

              <span className="page-numbers" title={`Page ${currentPage} of ${totalPages}`}>
                {currentPage}/{totalPages}
              </span>

              <button
                onClick={goToNextPage}
                disabled={currentPage === totalPages}
                className="pagination-btn pagination-btn--arrow"
                title="Next page"
                aria-label="Next page"
              >
                <i className="fas fa-chevron-right" />
              </button>
            </div>
            {/* Close Button */}
            <div className="table-controls">
              <button
                className="table-back-btn"
                disabled={!prevTableStateRef.current && !lastStableStateRef.current}
                onClick={() => {
                  restorePrevTableState();
                }}
              >
                Back
              </button>
              <button
                className="table-multi-btn"
                onClick={toggleMultiSelectMode}
              >
                {isMultiSelectMode ? "Single" : "Multi"}
              </button>
              <button
                className="table-apply-btn"
                disabled={!selectedRoadIds.length}
                onClick={applyMultiSelection}
              >
                Apply
              </button>
              <button
                className="table-clear-btn"
                disabled={!selectedRoadIds.length}
                onClick={clearMultiSelection}
              >
                Clear
              </button>
              <button
                className="table-maximize-btn"
                // Add this debugging line to your maximize button onClick
                onClick={() => {
                  console.log(
                    "Current isTableMinimized:",
                    isTableMinimized
                  );
                  setIsTableMinimized(!isTableMinimized);
                }}
              >
                {isTableMinimized ? "▲" : "▼"}
              </button>
              <button
                className="table-close-btn"
                onClick={() => {
                  // Field-task/redirected chainage sessions have no obvious
                  // way to "switch off Chainage mode" — their whole session
                  // is scoped to it — so only block the close here for the
                  // general, manually-toggled-in-app chainage flow. //chainage
                  if (mode === "CHAINAGE" && !isFieldTaskMode) {
                    mapRef.current?.showFeatureNotice?.({
                      feature: "Chainage",
                      message: "Please switch off Chainage mode before closing this table.",
                      dedupeKey: `chainage-table-close-blocked|${city}|${Date.now()}`,
                      autoDismissMs: 4500,
                    });
                    return;
                  }
                  if (restorePrevTableState()) return;

                  // Securely hide the table and reset selection state
                  setShouldFetchTable(false);
                  setTableRows([]);
                  setCurrentPage(1);
                  setColumnFilters({});
                  setSpecializedColumnFilters({});
                  setZoomFilter("");
                  setSelectedRoad("");
                  setSelectedRoadId(null);
                  setSelectedRoadIds([]);
                  setIsMultiSelectMode(false);
                  mapFilterActiveRef.current = false;
                  lastStableStateRef.current = null;

                  // Restore road filter to include all roads
                  if (layerVisibility?.network?.roads) {
                    setBaseFilter("INCLUDE");
                  } else {
                    setBaseFilter("");
                  }

                  if (mapRef.current?.clearPopup) {
                    mapRef.current.clearPopup();
                  }
                  setLayerVisibility((prevState) => ({
                    ...prevState,
                    roadClassifications: {},
                  }));
                }}
              >
                ×
              </button>
            </div>
          </div>

          {showRoadCards && !isTableMinimized && (
            <div className="table-wrapper" style={{ order: 1 }}>
              <FieldTaskRoadCards
                rows={currentRecords}
                onSelect={handleRowClick}
                isSelected={(row) =>
                  isMultiSelectMode
                    ? selectedRoadIds.includes(String(getRowSelectionId(row)))
                    : selectedRoadId != null && String(selectedRoadId) === String(row.road_id)
                }
                getRowClass={(row) =>
                  !chainageCandidateContext.active
                    ? ""
                    : String(getRowSelectionId(row)) === String(chainageCandidateContext.road2Id)
                      ? "chainage-road2-row"
                      : chainageCandidateContext.candidateRoadIds.includes(String(getRowSelectionId(row)))
                        ? "chainage-candidate-row"
                        : ""
                }
              />
            </div>
          )}

          {!showRoadCards && (
          <div className="table-wrapper" style={{
            order: 1,
            maxHeight: isTableMinimized ? "35px" : "none",
            overflow: isTableMinimized ? "hidden" : "auto"
          }}>
            <table>
              <thead>
                <tr>
                  {isMultiSelectMode && (
                    <th>Select</th>
                  )}
                  {tableColumns.map((col) => {
                    const activeFilters = activeTableColumnFilters;
                    return (
                      <th key={col.key}>
                        <div
                          className={`column-header ${col.filterable ? 'filterable' : ''}`}
                          onClick={(e) => {
                            if (!col.filterable) return;
                            e.stopPropagation();
                            if (activeFilterColumn === col.key) {
                              setActiveFilterColumn(null);
                              setFilterPosition(null);
                            } else {
                              const rect = e.currentTarget.getBoundingClientRect();
                              const viewportHeight = window.innerHeight;
                              const spaceBelow = viewportHeight - rect.bottom;
                              const spaceAbove = rect.top;
                              const dropdownHeight = 300;
                              const dropdownWidth = 220;

                              // Horizontal: anchor left unless it would overflow right edge
                              const spaceRight = window.innerWidth - rect.left;
                              const left = spaceRight < dropdownWidth
                                ? rect.right - dropdownWidth
                                : rect.left;

                              const isNumeric = NUMERIC_COLS.includes(col.key);
                              let pos = { left: Math.max(0, left) };

                              // Vertical: place above if more space there
                              if (spaceBelow < dropdownHeight && spaceAbove > spaceBelow) {
                                pos.bottom = viewportHeight - rect.top;
                                pos.maxHeight = isNumeric ? 280 : Math.min(250, spaceAbove - 20);
                              } else {
                                pos.top = rect.bottom;
                                pos.maxHeight = isNumeric ? 280 : Math.min(250, spaceBelow - 20);
                              }

                              setFilterPosition(pos);
                              setActiveFilterColumn(col.key);
                            }
                          }}
                        >
                          {col.label}
                          {col.filterable && (
                            <span className={`filter-icon ${activeFilters[col.key] ? 'active' : ''}`}>
                              ▼
                            </span>
                          )}
                        </div>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {currentRecords.length === 0 ? (
                  <tr>
                    <td colSpan={tableColumns.length + (isMultiSelectMode ? 1 : 0)}>
                      No results found
                    </td>
                  </tr>
                ) : (
                  currentRecords.map((row, i) => (
                    <tr
                      key={indexOfFirstRecord + i}
                      onClick={() => handleRowClick(row)}
                      className={[
                        (isMultiSelectMode
                          ? selectedRoadIds.includes(String(getRowSelectionId(row)))
                          : (selectedRoadId != null &&
                            String(selectedRoadId) === String(row.road_id)))
                          ? "selected-row"
                          : "",
                        // Stage 1 chainage candidate guidance — Road 1 already
                        // gets "selected-row" above (selectedRoadId is set to
                        // it by openChainageForRoadId itself), so it doesn't
                        // need its own tint. Road 2 and connected candidates
                        // aren't covered by that existing highlight, so they
                        // get their own classes here.
                        chainageCandidateContext.active &&
                          String(getRowSelectionId(row)) === String(chainageCandidateContext.road2Id)
                          ? "chainage-road2-row"
                          : chainageCandidateContext.active &&
                            chainageCandidateContext.candidateRoadIds.includes(String(getRowSelectionId(row)))
                            ? "chainage-candidate-row"
                            : "",
                      ].filter(Boolean).join(" ")}
                      style={{ cursor: "pointer" }}
                    >
                      {isMultiSelectMode && (
                        <td>
                          <input
                            type="checkbox"
                            checked={selectedRoadIds.includes(String(getRowSelectionId(row)))}
                            onClick={(e) => e.stopPropagation()}
                            onChange={() => handleRowClick(row)}
                          />
                        </td>
                      )}
                      {tableColumns.map((col) => (
                        <td key={col.key} title={row[col.key] === null || row[col.key] === undefined ? "" : String(row[col.key])}>
                          {["row_meter", "carriage_w", "length_km"].includes(col.key) &&
                            row[col.key] !== null &&
                            row[col.key] !== undefined
                            ? Number(row[col.key]).toFixed(2)
                            : row[col.key]}
                        </td>
                      ))}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          )}
        </div>
      )}

      {/* DSS table — GeoServer WFS rows for the active module, scoped to the
          current map BBOX. Deliberately separate state from the road table
          above (dssAllRows/dssColumnFilters/etc.) so DSS never touches
          roadFilter/baseFilter/columnFilters or any Chainage table state. */}
      {isDssMode && activeDssModule && (
        <div className={`bottom-table ${dssTableMinimized ? "minimized" : ""}`}>
          <div
            className="pagination-controls"
            style={{
              order: 0,
              borderTop: dssTableMinimized ? "none" : "1px solid rgba(0,0,0,0.1)",
              borderBottom: "1px solid rgba(0,0,0,0.1)",
            }}
          >
            <div className="pagination-info" style={{ display: "flex", alignItems: "center", gap: "15px", flexWrap: "wrap" }}>
              {/* s2 */}
<span className="pagination-entries-text">
  {activeDssModuleConfig?.label || "DSS"} — Showing{" "}
  {dssCurrentRecords.length ? dssIndexOfFirst + 1 : 0} to{" "}
  {dssIndexOfLast} of {dssTotalRows} entries
</span>
              <div className="road-count-badge" style={{
                background: "rgba(74, 144, 226, 0.1)",
                padding: "4px 12px",
                borderRadius: "12px",
                border: "1px solid rgba(74, 144, 226, 0.3)",
                color: "#2c3e50",
                fontWeight: "bold",
                fontSize: "13px",
                display: "flex",
                gap: "10px"
              }}>
                <span title="Total number of currently filtered records">
                  <i className="fas fa-layer-group road-count-badge__icon" style={{ marginRight: "4px", color: "black" }}></i>
                  {dssTotalRows} Records
                </span>
                <span style={{ color: "rgba(0,0,0,0.2)" }}>|</span>
                <span title="Total length (km) of currently filtered records">
                  <i className="fas fa-ruler-horizontal road-count-badge__icon" style={{ marginRight: "4px", color: "black" }}></i>
                  {dssTotalLengthKm != null ? Number(dssTotalLengthKm).toFixed(2) : "—"} km
                </span>
              </div>
              {Object.keys(dssColumnFilters).length > 0 && (
                <div
                  style={{
                    background: "rgba(239, 68, 68, 0.1)",
                    padding: "4px 10px",
                    borderRadius: "12px",
                    border: "1px solid rgba(239, 68, 68, 0.3)",
                    color: "#dc2626",
                    fontWeight: "bold",
                    fontSize: "12px",
                    display: "flex",
                    alignItems: "center",
                    gap: "6px",
                    cursor: "pointer",
                  }}
                  onClick={() => setDssColumnFilters({})}
                  title="Click to clear all column filters"
                >
                  <i className="fas fa-filter" style={{ fontSize: 11 }}></i>
                  {Object.keys(dssColumnFilters).length} filter{Object.keys(dssColumnFilters).length > 1 ? "s" : ""} active
                  <span style={{ marginLeft: 2, fontSize: 14 }}>×</span>
                </div>
              )}
            </div>
            <div className="pagination-buttons">
              <button
                onClick={() => setDssCurrentPage((p) => Math.max(1, p - 1))}
                disabled={dssCurrentPage === 1}
                className="pagination-btn pagination-btn--arrow"
                title="Previous page"
                aria-label="Previous page"
              >
                <i className="fas fa-chevron-left" />
              </button>
              <span className="page-numbers" title={`Page ${dssCurrentPage} of ${dssTotalPages}`}>
                {dssCurrentPage}/{dssTotalPages}
              </span>
              <button
                onClick={() => setDssCurrentPage((p) => Math.min(dssTotalPages, p + 1))}
                disabled={dssCurrentPage === dssTotalPages}
                className="pagination-btn pagination-btn--arrow"
                title="Next page"
                aria-label="Next page"
              >
                <i className="fas fa-chevron-right" />
              </button>
            </div>
            {/* Same table-controls group the road-network table uses —
                minimize + close live here, not in pagination-buttons. */}
            <div className="table-controls">
              <button
                className="table-maximize-btn"
                onClick={() => setDssTableMinimized((v) => !v)}
                title={dssTableMinimized ? "Expand table" : "Minimize table"}
              >
                {dssTableMinimized ? "▲" : "▼"}
              </button>
              <button
                className="table-close-btn"
                onClick={() => {
                  // Closing the table also deactivates the module (not just
                  // hides the table) — otherwise the next BBOX refetch on
                  // pan/zoom would silently repopulate it while the WMS
                  // layer stayed on with no visible table for it.
                  setActiveDssModule(null);
                  clearDssDisplayState();
                }}
                title="Close DSS layer"
              >
                ×
              </button>
            </div>
          </div>

          <div
            className="table-wrapper"
            style={{ order: 1, maxHeight: dssTableMinimized ? "35px" : "none", overflow: dssTableMinimized ? "hidden" : "auto" }}
          >
            {dssTableStatus === "loading" ? (
              <div style={{ padding: 16, fontSize: 13, color: "#475569" }}>Loading DSS data…</div>
            ) : dssTableStatus === "error" ? (
              <div style={{ padding: 16, fontSize: 13, color: "#dc2626" }}>{dssTableMessage}</div>
            ) : dssFilteredRows.length === 0 ? (
              <div style={{ padding: 16, fontSize: 13, color: "#475569" }}>
                {dssTableMessage || "No results found"}
              </div>
            ) : (
              <table>
                <thead>
                  <tr>
                    {dssColumns.map((key) => (
                      <th key={key}>
                        <div
                          className="column-header filterable"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (activeFilterColumn === `dss:${key}`) {
                              setActiveFilterColumn(null);
                              setFilterPosition(null);
                              return;
                            }
                            const rect = e.currentTarget.getBoundingClientRect();
                            const viewportHeight = window.innerHeight;
                            const spaceBelow = viewportHeight - rect.bottom;
                            const spaceAbove = rect.top;
                            const dropdownHeight = 300;
                            const dropdownWidth = 220;
                            const spaceRight = window.innerWidth - rect.left;
                            const left = spaceRight < dropdownWidth ? rect.right - dropdownWidth : rect.left;
                            const isNumeric = NUMERIC_COLS.includes(key);
                            let pos = { left: Math.max(0, left) };
                            if (spaceBelow < dropdownHeight && spaceAbove > spaceBelow) {
                              pos.bottom = viewportHeight - rect.top;
                              pos.maxHeight = isNumeric ? 280 : Math.min(250, spaceAbove - 20);
                            } else {
                              pos.top = rect.bottom;
                              pos.maxHeight = isNumeric ? 280 : Math.min(250, spaceBelow - 20);
                            }
                            setFilterPosition(pos);
                            setActiveFilterColumn(`dss:${key}`);
                          }}
                        >
                          {formatGenericColumnLabel(key)}
                          <span className={`filter-icon ${dssColumnFilters[key] ? "active" : ""}`}>▼</span>
                        </div>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {dssCurrentRecords.map((row, i) => (
                    <tr
                      key={dssIndexOfFirst + i}
                      onClick={() => handleDssRowClick(row)}
                      className={
                        selectedRoadId != null &&
                        String(selectedRoadId) === String(getRowSelectionId(row))
                          ? "selected-row"
                          : ""
                      }
                      style={{ cursor: "pointer" }}
                    >
                      {dssColumns.map((key) => (
                        <td key={key} title={row[key] === null || row[key] === undefined ? "" : String(row[key])}>
                          {row[key] === null || row[key] === undefined ? "" : String(row[key])}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          {activeFilterColumn && String(activeFilterColumn).startsWith("dss:") && (
            <FilterDropdown
              column={{ key: activeFilterColumn.slice(4), label: formatGenericColumnLabel(activeFilterColumn.slice(4)) }}
              currentFilters={dssColumnFilters[activeFilterColumn.slice(4)]}
              onApply={(vals) => handleDssColumnFilterChange(activeFilterColumn.slice(4), vals)}
              onClose={() => { setActiveFilterColumn(null); setFilterPosition(null); }}
              position={filterPosition}
              city={city}
              baseFilter=""
              columnFilters={dssColumnFilters}
              onRangePreview={null}
              datasetKind="dss"
              dssModule={activeDssModule}
              dssSearch={dssDebouncedSearch}
            />
          )}
        </div>
      )}

      {/* Field-task sessions have no other route back to the road table
          once it's closed — without this, a phone user is stuck looking at
          a bare map with no way to get the road list back. */}
      {isFieldTaskMode && !showRoadTable && !patchTableActive && (
        <button
          type="button"
          className="reopen-road-table-btn"
          onClick={reopenRoadTable}
        >
          <i className="fas fa-list" /> Show Roads
        </button>
      )}

      {/* Excel export scope choice — current filtered view vs. the whole
          city, each with a time estimate, before committing to the fetch.
          See openExcelScopeModal/runExcelExport above. */}
      {excelScopeModal && (
        <div className="submit-confirm-overlay" onClick={() => setExcelScopeModal(null)}>
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              background: "#fff",
              borderRadius: 12,
              padding: "24px 28px",
              width: "min(420px, 92vw)",
              boxShadow: "0 20px 50px rgba(0,0,0,0.35)",
            }}
          >
            <h3 style={{ margin: "0 0 6px", fontSize: 17, color: "#0f172a" }}>
              Export Excel
            </h3>
            <p style={{ margin: "0 0 18px", fontSize: 13, color: "#475569" }}>
              Choose what to include in the download.
            </p>

            <button
              type="button"
              onClick={() => runExcelExport("current")}
              disabled={excelScopeModal.loadingCounts}
              style={{
                width: "100%",
                textAlign: "left",
                background: "#eff6ff",
                border: "1px solid #bfdbfe",
                borderRadius: 8,
                padding: "12px 14px",
                marginBottom: 10,
                cursor: excelScopeModal.loadingCounts ? "wait" : "pointer",
              }}
            >
              <div style={{ fontWeight: 700, fontSize: 14, color: "#1d4ed8" }}>
                Current View
              </div>
              <div style={{ fontSize: 12, color: "#475569", marginTop: 2 }}>
                {excelScopeModal.loadingCounts
                  ? "Checking row count..."
                  : `${formatExportCount(excelScopeModal.currentCount)} roads in your current filtered view (map extent + filters) — ~${estimateExportSeconds(excelScopeModal.currentCount) ?? "a few"}s to prepare`}
              </div>
            </button>

            <button
              type="button"
              onClick={() => runExcelExport("complete")}
              disabled={excelScopeModal.loadingCounts}
              style={{
                width: "100%",
                textAlign: "left",
                background: "#f0fdf4",
                border: "1px solid #bbf7d0",
                borderRadius: 8,
                padding: "12px 14px",
                marginBottom: 16,
                cursor: excelScopeModal.loadingCounts ? "wait" : "pointer",
              }}
            >
              <div style={{ fontWeight: 700, fontSize: 14, color: "#15803d" }}>
                Complete City Data
              </div>
              <div style={{ fontSize: 12, color: "#475569", marginTop: 2 }}>
                {excelScopeModal.loadingCounts
                  ? "Checking row count..."
                  : `${formatExportCount(excelScopeModal.completeCount)} roads total for ${city} — ~${estimateExportSeconds(excelScopeModal.completeCount) ?? "a few"}s to prepare`}
              </div>
            </button>

            <button
              type="button"
              onClick={() => setExcelScopeModal(null)}
              style={{
                width: "100%",
                background: "transparent",
                border: "none",
                color: "#64748b",
                fontSize: 13,
                cursor: "pointer",
                padding: "4px 0",
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* ⭐ FILTER DROPDOWN PORTAL (Fixed Position) */}
      {activeFilterColumn && filterPosition && !String(activeFilterColumn).startsWith("dss:") && (
        <FilterDropdown
          column={tableColumns.find(c => c.key === activeFilterColumn)}
          currentFilters={activeTableColumnFilters[activeFilterColumn]}
          onApply={(vals) => handleColumnFilterChange(activeFilterColumn, vals)}
          onClose={() => {
            setActiveFilterColumn(null);
            setFilterPosition(null);
          }}
          position={filterPosition}
          city={city}
          baseFilter={tableDataset.kind === "roads" ? baseFilter : ""}
          columnFilters={activeTableColumnFilters}
          onRangePreview={tableDataset.kind === "roads" ? requestLiveMetrics : null}
          datasetKind={tableDataset.kind}
          localRows={tableDataset.kind === "specialized" ? specializedAllRows : tableDataset.kind === "analysis" ? analysisFlatRows : null}
          networkId={tableDataset.networkId}
        />
      )}
      {/*
      // ROLLBACK OPTION: Kept old SummaryTable intact per user request. Uncomment to restore legacy view.
      showSummary && (
        <SummaryTable
          city={city}
          onClose={() => {
            setShowSummary(false);
            setBaseFilter("");
            setLayerVisibility({
              amenities: {}, others: {}, roadClassifications: {}, network: {}, analysis: {}
            });
          }}
          onApplyFilter={async (filter, fetchTable = true) => {
            if (!filter || String(filter).trim() === "") {
              lastFilterSourceRef.current = null;
              setBaseFilter("");
              setTableRows([]);
              setCurrentPage(1);
              setSelectedRoad("");
              setSelectedRoadId(null);
              setShouldFetchTable(true);
              return;
            }
            lastFilterSourceRef.current = "summary";
            setShouldFetchTable(fetchTable);
            setBaseFilter(filter);
            if (fetchTable) {
              setIsTableMinimized(false);
              setCurrentPage(1);
            }
          }}
          onClassificationChange={handleClassificationChange}
        />
      )
      */}
      <Footer />
    </div>
  );
};

export default DashboardPage;
