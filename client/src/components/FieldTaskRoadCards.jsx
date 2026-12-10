import React, { useEffect, useState } from "react";
import "./FieldTaskRoadCards.css";

const PHONE_QUERY = "(max-width: 600px)";

// True on phone-width screens. Safe where matchMedia is missing (old browsers, jsdom).
export function useIsPhone() {
  const get = () =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia(PHONE_QUERY).matches
      : false;
  const [isPhone, setIsPhone] = useState(get);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return undefined;
    const mq = window.matchMedia(PHONE_QUERY);
    const onChange = () => setIsPhone(mq.matches);
    onChange();
    mq.addEventListener ? mq.addEventListener("change", onChange) : mq.addListener(onChange);
    return () => (mq.removeEventListener ? mq.removeEventListener("change", onChange) : mq.removeListener(onChange));
  }, []);
  return isPhone;
}

const show = (v) => (v === null || v === undefined || v === "" ? "-" : v);

// Phone list of road cards for field-task mode. Same rows and same click handler as the table.
export default function FieldTaskRoadCards({ rows, onSelect, isSelected, getRowClass }) {
  if (!rows.length) return <div className="ftrc-empty">No results found</div>;
  return (
    <ul className="ftrc-list">
      {rows.map((row, i) => {
        const len = Number(row.length_km);
        const cls = ["ftrc-card", isSelected(row) ? "selected-row" : "", getRowClass ? getRowClass(row) : ""]
          .filter(Boolean)
          .join(" ");
        return (
          <li key={row.road_id ?? i}>
            <button type="button" className={cls} onClick={() => onSelect(row)}>
              <span className="ftrc-name">{show(row.road_name)}</span>
              <span className="ftrc-id">ID {show(row.road_id)}</span>
              <span className="ftrc-meta">
                Ward {show(row.ward_no)} {row.ward_name || ""}
              </span>
              <span className="ftrc-meta">
                {show(row.category)} | {show(row.condition)} |{" "}
                {Number.isFinite(len) && row.length_km !== null && row.length_km !== "" ? len.toFixed(2) : "-"} km
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
