import { setCapped, cachedFetchJson } from "./cappedCache";

test("setCapped evicts oldest and refreshes recency", () => {
  const m = new Map();
  setCapped(m, "a", 1, 2);
  setCapped(m, "b", 2, 2);
  setCapped(m, "a", 3, 2);
  setCapped(m, "c", 4, 2);
  expect([...m.keys()]).toEqual(["a", "c"]);
  expect(m.get("a")).toBe(3);
});

test("cachedFetchJson shares success, drops failure", async () => {
  const m = new Map();
  const f = jest.fn().mockResolvedValue({ x: 1 });
  expect(await cachedFetchJson(m, "u", f)).toEqual({ x: 1 });
  await cachedFetchJson(m, "u", f);
  expect(f).toHaveBeenCalledTimes(1);
  const bad = jest.fn().mockRejectedValueOnce(new Error("n")).mockResolvedValue({ ok: 1 });
  expect(await cachedFetchJson(m, "v", bad)).toBeNull();
  expect(await cachedFetchJson(m, "v", bad)).toEqual({ ok: 1 });
});
