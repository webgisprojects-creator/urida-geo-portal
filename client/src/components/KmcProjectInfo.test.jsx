import React from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import KmcProjectInfo from "./KmcProjectInfo";

const project = {
  project_id: 3425, file_no: "221/AA-1/21-22", type: "Road", stage: "Execution", state: "Complete",
  fy: "FY 2021-2022", est_amount: 4000000, approved_amount: 3830000, contractor: "ABC", department: "Engineering",
  start_date: "2021-12-28 11:30:00", end_date: "2022-02-15 06:09:20", patches: ["P1", "P2"],
};
// Like a real fetch: answers a little later, and rejects with AbortError if the request is aborted first.
const answer = (body, ok = true, signal) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => resolve({ ok, status: ok ? 200 : 502, json: () => Promise.resolve(body) }), 5);
  signal?.addEventListener("abort", () => {
    clearTimeout(timer);
    reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
  });
});

afterEach(() => { delete global.fetch; });

test("loads the project once the button is opened and shows its facts", async () => {
  global.fetch = jest.fn((url, opts) => answer({ found: true, project }, true, opts?.signal));
  render(<KmcProjectInfo projectId="3425" title="Zone 1 Ward 1" />);
  fireEvent.click(screen.getByText("Project Info"));
  await waitFor(() => expect(screen.getByText("221/AA-1/21-22")).toBeInTheDocument());
  expect(screen.getByText("₹40,00,000")).toBeInTheDocument();
  expect(screen.getByText(/Patches already at KMC: 2/)).toBeInTheDocument();
  expect(global.fetch).toHaveBeenCalledTimes(1);
});

test("says so when KMC has no such project", async () => {
  global.fetch = jest.fn((url, opts) => answer({ found: false, reason: "not-found" }, true, opts?.signal));
  render(<KmcProjectInfo projectId="3417" />);
  fireEvent.click(screen.getByText("Project Info"));
  await waitFor(() => expect(screen.getByText(/KMC has no details for project 3417/)).toBeInTheDocument());
});

test("shows an error and Retry asks again", async () => {
  global.fetch = jest.fn()
    .mockImplementationOnce((url, opts) => answer({}, false, opts?.signal))
    .mockImplementationOnce((url, opts) => answer({ found: true, project }, true, opts?.signal));
  render(<KmcProjectInfo projectId="3425" />);
  fireEvent.click(screen.getByText("Project Info"));
  await waitFor(() => expect(screen.getByText(/Could not load project information/)).toBeInTheDocument());
  fireEvent.click(screen.getByText("Retry"));
  await waitFor(() => expect(screen.getByText("221/AA-1/21-22")).toBeInTheDocument());
  expect(global.fetch).toHaveBeenCalledTimes(2);
});
