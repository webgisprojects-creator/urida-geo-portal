// Formatting and field mapping for the KMC "Project Info" panel.

export function formatRupees(value) {
  if (value === null || value === undefined || value === "") return "-";
  const n = Number(String(value).replace(/,/g, ""));
  if (!Number.isFinite(n)) return String(value);
  return `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// Accepts yyyy-mm-dd (optionally followed by a time); anything else is shown as given.
export function formatDate(value) {
  if (!value) return "-";
  const m = String(value).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m || m[1] === "0000" || +m[2] < 1 || +m[2] > 12) return String(value);
  return `${m[3]} ${MONTHS[+m[2] - 1]} ${m[1]}`;
}

const show = (v) => (v === null || v === undefined || v === "" ? "-" : String(v));

// Turns the server's project object into label/value rows for display.
export function projectInfoRows(p) {
  return [
    ["File no", show(p.file_no)],
    ["Type", show(p.type)], // subtype is a numeric code in KMC data, not shown
    ["Stage / State", [p.stage, p.state].filter(Boolean).join(" / ") || "-"],
    ["Financial year", show(p.fy)],
    ["Estimated amount", formatRupees(p.est_amount)],
    ["Approved amount", formatRupees(p.approved_amount)],
    ["Contractor", show(p.contractor)],
    ["Department", show(p.department)],
    ["Start date", formatDate(p.start_date)],
    ["End date", formatDate(p.end_date)],
    ["Actual start", formatDate(p.actual_start_date)],
    ["Actual completion", formatDate(p.actual_complete_date)],
  ];
}
