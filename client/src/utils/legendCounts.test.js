import { buildRuleRows, formatUnmatchedNote } from "./legendCounts";

const rules = [{ label: "A" }, { label: "B" }, { label: "C" }, { label: "D" }];

test("sorts by count desc, ties keep order, zero last and flagged, bars relative to max", () => {
  const { rows, hasCounts } = buildRuleRows(rules, { attribute: "x", counts: { A: 5, B: 0, C: 10, D: 5 } });
  expect(hasCounts).toBe(true);
  expect(rows.map((r) => r.label)).toEqual(["C", "A", "D", "B"]);
  expect(rows.map((r) => r.pct)).toEqual([100, 50, 50, 0]);
  expect(rows[3].empty).toBe(true);
});
test("missing key counts as 0", () => {
  expect(buildRuleRows(rules, { attribute: "x", counts: { A: 1 } }).rows[3].count).toBe(0);
});
test("attribute null or no data keeps GeoServer order without counts", () => {
  [null, { attribute: null, counts: { A: 3 } }].forEach((d) => {
    const { rows, hasCounts } = buildRuleRows(rules, d);
    expect(hasCounts).toBe(false);
    expect(rows.map((r) => r.label)).toEqual(["A", "B", "C", "D"]);
    expect(rows[0].count).toBeNull();
  });
});
test("all zero gives zero-width bars", () => {
  expect(buildRuleRows(rules, { attribute: "x", counts: {} }).rows.every((r) => r.pct === 0)).toBe(true);
});
test("unmatched note", () => {
  expect(formatUnmatchedNote({ attribute: "x", unmatchedTotal: 0 })).toBe("");
  expect(formatUnmatchedNote({ attribute: null, unmatchedTotal: 5 })).toBe("");
  expect(formatUnmatchedNote({ attribute: "x", unmatchedTotal: 131, unmatched: { "Vacant Land": 111, "Waste Land": 20 } }))
    .toBe("131 features have no style class: Vacant Land 111, Waste Land 20");
  expect(formatUnmatchedNote({ attribute: "x", unmatchedTotal: 10, unmatched: { a: 1, b: 2, c: 3, d: 4 } }))
    .toBe("10 features have no style class: d 4, c 3, b 2 + more");
  expect(formatUnmatchedNote({ attribute: "x", unmatchedTotal: 1, unmatched: { a: 1 } })).toBe("1 feature has no style class: a 1");
});
test("(empty) shown as empty", () => {
  expect(formatUnmatchedNote({ attribute: "x", unmatchedTotal: 4, unmatched: { "(empty)": 4 } })).toBe("4 features have no style class: empty 4");
});
