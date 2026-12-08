// Pure helpers for the class-count legend (rules come from GeoServer; counts from /rule-counts).

// Rows sorted by count desc (ties keep GeoServer order); zero-count classes stay at the end, flagged `empty`.
// Without usable counts (attribute null / no data) the GeoServer order is kept and no counts are shown.
export const buildRuleRows = (rules, data) => {
  const counts = data && data.attribute && data.counts && typeof data.counts === "object" ? data.counts : null;
  if (!counts) return { rows: rules.map((r) => ({ ...r, count: null, empty: false, pct: 0 })), hasCounts: false };
  const withCount = rules.map((r, i) => ({ ...r, i, count: Number(counts[r.label]) || 0 }));
  withCount.sort((a, b) => b.count - a.count || a.i - b.i);
  const max = withCount.reduce((m, r) => Math.max(m, r.count), 0);
  return {
    rows: withCount.map((r) => ({ ...r, empty: r.count === 0, pct: max ? (r.count / max) * 100 : 0 })),
    hasCounts: true,
  };
};

// "12 features have no style class: Vacant Land 8, Waste Land 4 + more" or "" when nothing is unmatched.
export const formatUnmatchedNote = (data, maxShown = 3) => {
  const total = Number(data?.unmatchedTotal) || 0;
  if (!data?.attribute || total <= 0) return "";
  const entries = Object.entries(data.unmatched || {}).sort((a, b) => b[1] - a[1]);
  const shown = entries.slice(0, maxShown).map(([k, n]) => `${k === "(empty)" ? "empty" : k} ${n.toLocaleString("en-IN")}`).join(", ");
  const more = entries.length > maxShown ? " + more" : "";
  return `${total.toLocaleString("en-IN")} feature${total === 1 ? " has" : "s have"} no style class${shown ? `: ${shown}` : ""}${more}`;
};
