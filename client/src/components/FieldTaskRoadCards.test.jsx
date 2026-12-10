import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import FieldTaskRoadCards, { useIsPhone } from "./FieldTaskRoadCards";

const rows = [
  { road_id: "R1", road_name: "MG Road", ward_no: 12, ward_name: "Civil Lines", category: "Arterial", condition: "Good", length_km: "1.5" },
  { road_id: "R2", road_name: "Mall Road", ward_no: 13, ward_name: "Cantt", category: "Sub-arterial", condition: "Poor", length_km: 0.256 },
];

test("renders every field of a road", () => {
  render(<FieldTaskRoadCards rows={rows} onSelect={() => {}} isSelected={() => false} />);
  expect(screen.getByText("MG Road")).toBeInTheDocument();
  expect(screen.getByText("ID R1")).toBeInTheDocument();
  expect(screen.getByText("Ward 12 Civil Lines")).toBeInTheDocument();
  expect(screen.getByText("Arterial | Good | 1.50 km")).toBeInTheDocument();
  expect(screen.getByText("Sub-arterial | Poor | 0.26 km")).toBeInTheDocument();
});

test("tapping a card calls the handler with that row and marks the selected one", () => {
  const onSelect = jest.fn();
  render(<FieldTaskRoadCards rows={rows} onSelect={onSelect} isSelected={(r) => r.road_id === "R2"} />);
  fireEvent.click(screen.getByText("MG Road"));
  expect(onSelect).toHaveBeenCalledWith(rows[0]);
  expect(screen.getByText("Mall Road").closest("button")).toHaveClass("selected-row");
  expect(screen.getByText("MG Road").closest("button")).not.toHaveClass("selected-row");
});

test("shows a message when there are no rows", () => {
  render(<FieldTaskRoadCards rows={[]} onSelect={() => {}} isSelected={() => false} />);
  expect(screen.getByText("No results found")).toBeInTheDocument();
});

function Probe() {
  return <span>{useIsPhone() ? "phone" : "desktop"}</span>;
}

test("useIsPhone follows the 600px media query and is desktop without matchMedia", () => {
  const orig = window.matchMedia;
  window.matchMedia = undefined;
  const { unmount } = render(<Probe />);
  expect(screen.getByText("desktop")).toBeInTheDocument();
  unmount();
  window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
  render(<Probe />);
  expect(screen.getByText("phone")).toBeInTheDocument();
  window.matchMedia = orig;
});
