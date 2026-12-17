import { formatRupees, formatDate, projectInfoRows } from "./kmcProjectInfo";

test("rupees use Indian grouping", () => {
  expect(formatRupees(1234567)).toBe("₹12,34,567");
  expect(formatRupees("1,00,000")).toBe("₹1,00,000");
  expect(formatRupees(null)).toBe("-");
  expect(formatRupees("abc")).toBe("abc");
});

test("dates are dd MMM yyyy, bad values pass through", () => {
  expect(formatDate("2025-03-07")).toBe("07 Mar 2025");
  expect(formatDate("2025-12-31 10:00:00")).toBe("31 Dec 2025");
  expect(formatDate("")).toBe("-");
  expect(formatDate("0000-00-00")).toBe("0000-00-00");
  expect(formatDate("soon")).toBe("soon");
});

test("rows map fields and fill blanks", () => {
  const rows = Object.fromEntries(projectInfoRows({ file_no: "F1", type: "Road", stage: "Tender", est_amount: 5000, start_date: "2025-01-02" }));
  expect(rows["File no"]).toBe("F1");
  expect(rows["Stage / State"]).toBe("Tender");
  expect(rows["Estimated amount"]).toBe("₹5,000");
  expect(rows["Start date"]).toBe("02 Jan 2025");
  expect(rows["Contractor"]).toBe("-");
});
