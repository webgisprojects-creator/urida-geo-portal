import React from "react";
import { render, screen } from "@testing-library/react";
import PatchProjects from "./PatchProjects";

const id = "093400917924P10.0T152.72";

test("shows the range and 'Not submitted' for a patch with no project", () => {
  render(<PatchProjects patchId={id} projects={[]} />);
  expect(screen.getByText("10 – 152.72 m")).toBeInTheDocument();
  expect(screen.getByText("Not submitted")).toBeInTheDocument();
});

test("marks the officer's own project and counts the others", () => {
  const projects = [{ project_id: 34087, user_id: "69" }, { project_id: 34090, user_id: "12" }];
  render(<PatchProjects patchId={id} projects={projects} myProjectId="34087" />);
  expect(screen.getByText("Your project ✓ +1")).toBeInTheDocument();
});

test("names a single other project and does not repeat project details", () => {
  render(<PatchProjects patchId={id} projects={[{ project_id: 34088, user_id: "69" }]} myProjectId="34087" />);
  expect(screen.getByText("Project 34088")).toBeInTheDocument();
  expect(screen.queryByText(/Proposal/)).toBeNull();
});

test("says how many projects when there are several and none is the officer's", () => {
  const projects = [{ project_id: 1, user_id: "1" }, { project_id: 2, user_id: "2" }];
  render(<PatchProjects patchId={id} projects={projects} />);
  expect(screen.getByText("2 projects")).toBeInTheDocument();
});
