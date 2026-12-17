import { renderHook, act } from "@testing-library/react";
import {
  fetchChainageStatus, chainageUnavailableMessage, useChainageStatus, _resetChainageStatusCache,
} from "./chainageAvailability";
import { getChainageCityConfig, chainageFeatureBlocked } from "./chainageConfig";

const ready = {
  available: true, state: "ready", reason: null,
  features: { view: true, patches: true, projects: true },
  layers: { roadLayer: "Road_Network:pune_seg", chainageLayer: "Road_Network:pune_pts", style: "Kanpur_Chainage" },
};
const waiting = { available: false, state: "in-progress", reason: "empty", features: { view: false, patches: false, projects: false }, layers: null };
const mock = (body, ok = true) => (global.fetch = jest.fn(() => Promise.resolve({ ok, json: () => Promise.resolve(body) })));

beforeEach(() => { _resetChainageStatusCache(); jest.useRealTimers(); });

test("messages per reason", () => {
  expect(chainageUnavailableMessage("X", "no-tables")).toBe("Chainage is in progress for X. You can continue using other map features.");
  expect(chainageUnavailableMessage("X", "empty")).toBe("Chainage data for X is being loaded.");
  expect(chainageUnavailableMessage("X", "layers-missing")).toBe("The chainage map layers for X are being published.");
  expect(chainageUnavailableMessage("X", "check-failed")).toMatch(/could not be checked/);
});

test("config builder: static wins, discovered built, else null", () => {
  expect(getChainageCityConfig("kanpur", ready).roadLayer).toBe("Chainage:Kanpur_Chainage_Segments");
  const c = getChainageCityConfig("pune", ready);
  expect(c).toMatchObject({ workspace: "Road_Network", roadLayer: "Road_Network:pune_seg", chainageStyle: "Kanpur_Chainage", roadIdField: "road_id", chainageField: "distance", chainageApi: "/api/chainage" });
  expect(getChainageCityConfig("pune", waiting)).toBeNull();
  expect(getChainageCityConfig("pune", null)).toBeNull();
});

test("feature gating only for discovered cities with explicit false", () => {
  const st = { ...ready, features: { view: true, patches: false, projects: true } };
  expect(chainageFeatureBlocked("pune", st, "patches")).toBe(true);
  expect(chainageFeatureBlocked("pune", st, "projects")).toBe(false);
  expect(chainageFeatureBlocked("kanpur", st, "patches")).toBe(false);
  expect(chainageFeatureBlocked("ghaziabad", st, "patches")).toBe(true); // static city, measured as missing
  expect(chainageFeatureBlocked("ghaziabad", { ...st, available: false }, "patches")).toBe(false); // failed check never blocks
  expect(chainageFeatureBlocked("pune", null, "patches")).toBe(false);
});

test("ready cached 5 min, in-progress ~15 s, single in-flight", async () => {
  const now = jest.spyOn(Date, "now");
  let t = 1000; now.mockImplementation(() => t);
  mock(ready);
  await Promise.all([fetchChainageStatus("pune"), fetchChainageStatus("pune")]);
  expect(fetch).toHaveBeenCalledTimes(1);
  t += 4 * 60 * 1000; await fetchChainageStatus("pune");
  expect(fetch).toHaveBeenCalledTimes(1);
  t += 2 * 60 * 1000; await fetchChainageStatus("pune");
  expect(fetch).toHaveBeenCalledTimes(2);
  _resetChainageStatusCache(); mock(waiting);
  await fetchChainageStatus("nagpur");
  t += 10000; await fetchChainageStatus("nagpur");
  expect(fetch).toHaveBeenCalledTimes(1);
  t += 6000; await fetchChainageStatus("nagpur");
  expect(fetch).toHaveBeenCalledTimes(2);
  now.mockRestore();
});

test("failure falls back to static config and never rejects", async () => {
  global.fetch = jest.fn(() => Promise.reject(new Error("net")));
  for (const c of ["kanpur", "agra", "ghaziabad"]) {
    const s = await fetchChainageStatus(c);
    expect(s).toMatchObject({ available: true, state: "ready", reason: "check-failed" });
  }
  const s = await fetchChainageStatus("pune");
  expect(s).toMatchObject({ available: false, state: "in-progress", reason: "check-failed", layers: null });
  mock({}, false);
  _resetChainageStatusCache();
  expect((await fetchChainageStatus("agra")).available).toBe(true);
});

test("fresh fetch notifies subscribers via hook-style listener (no polling)", async () => {
  jest.useFakeTimers();
  mock(waiting);
  const { result } = renderHook(() => useChainageStatus("pune"));
  await act(async () => {});
  expect(result.current.status.available).toBe(false);
  act(() => { jest.advanceTimersByTime(60000); });
  expect(fetch).toHaveBeenCalledTimes(1);
  mock(ready); jest.setSystemTime(Date.now() + 20000);
  await act(async () => { await fetchChainageStatus("pune"); });
  expect(result.current.status.available).toBe(true);
});
