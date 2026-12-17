import { ACTIVITY_KEY, sessionState, startSessionTimer } from "./sessionTimer";
import { signOutMessage } from "../components/SessionWarning";

const MIN = 60 * 1000;
const base = { now: 100 * MIN, idleMs: 15 * MIN, endsAt: null };

test("which warning applies", () => {
  expect(sessionState({ ...base, lastActivity: 99 * MIN }).warning).toBeNull();
  expect(sessionState({ ...base, lastActivity: 86 * MIN }).warning).toBe("idle");
  expect(sessionState({ ...base, lastActivity: 85 * MIN }).expired).toBe(true);
  expect(sessionState({ ...base, lastActivity: 100 * MIN, endsAt: 101 * MIN }).warning).toBe("ending");
});

test("sign-out reasons are explained, unknown ones are not invented", () => {
  expect(signOutMessage("inactivated")).toMatch(/no activity/i);
  expect(signOutMessage("session_limit_evicted")).toMatch(/another device/i);
  expect(signOutMessage("revoked_by_admin")).toMatch(/administrator/i);
  expect(signOutMessage(undefined)).toBeNull();
});

describe("running timer", () => {
  let stop;
  let warning;
  let signOut;
  let fetchMock;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(0);
    window.localStorage.clear();
    fetchMock = global.fetch = jest.fn(() => Promise.resolve({ status: 200, headers: { get: () => null } }));
    signOut = jest.fn();
  });
  afterEach(() => {
    stop();
    jest.useRealTimers();
  });
  const start = (endsAt) => {
    stop = startSessionTimer({
      idleMs: 15 * MIN,
      endsAt,
      onWarning: (next) => { warning = next; },
      onSignOut: signOut,
    });
  };

  test("a working user is never signed out, however long", () => {
    start();
    for (let i = 0; i < 600; i++) {
      jest.advanceTimersByTime(MIN);
      window.dispatchEvent(new Event("mousemove"));
    }
    expect(signOut).not.toHaveBeenCalled();
    expect(warning).toBeNull();
  });

  test("warns before the idle limit and signs out at it", () => {
    start();
    jest.advanceTimersByTime(13 * MIN + 1000);
    expect(warning.type).toBe("idle");
    expect(signOut).not.toHaveBeenCalled();
    jest.advanceTimersByTime(2 * MIN);
    expect(signOut).toHaveBeenCalledWith("inactivated");
  });

  test("activity during the warning clears it, restarts the timer and tells the server", () => {
    start();
    jest.advanceTimersByTime(14 * MIN);
    fetchMock.mockClear();
    window.dispatchEvent(new Event("mousemove"));
    expect(warning).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(12 * MIN);
    expect(signOut).not.toHaveBeenCalled();
  });

  test("activity in another tab keeps this one signed in", () => {
    start();
    for (let i = 0; i < 4; i++) {
      jest.advanceTimersByTime(10 * MIN);
      window.localStorage.setItem(ACTIVITY_KEY, String(Date.now()));
    }
    expect(signOut).not.toHaveBeenCalled();
    expect(warning).toBeNull();
  });

  test("a firm limit, if the server has one, is announced", () => {
    start(30 * MIN);
    for (let i = 0; i < 26; i++) {
      jest.advanceTimersByTime(MIN);
      window.dispatchEvent(new Event("mousemove"));
    }
    jest.advanceTimersByTime(1000);
    expect(warning.type).toBe("ending");
  });

  test("a movement soon after a ping is reported when the minute ends", () => {
    start();
    jest.advanceTimersByTime(10 * 1000);
    fetchMock.mockClear();
    window.dispatchEvent(new Event("mousemove"));
    expect(fetchMock).not.toHaveBeenCalled();
    jest.advanceTimersByTime(50 * 1000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("a 401 from our own /api asks the server at once, but not more often than every 5 s", async () => {
    start();
    jest.advanceTimersByTime(6000);
    fetchMock.mockClear();
    fetchMock.mockResolvedValue({ status: 401, headers: { get: () => null }, json: () => Promise.resolve({ reason: "session_limit_evicted" }) });
    await window.fetch("/api/maps/layers");
    await window.fetch("/api/maps/layers");
    await Promise.resolve();
    expect(fetchMock.mock.calls.filter(([u]) => u === "/api/auth/profile")).toHaveLength(1);
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    expect(signOut).toHaveBeenCalledWith("session_limit_evicted");
  });

  test("a 401 from the auth call itself or from another site does not trigger a check", async () => {
    start();
    jest.advanceTimersByTime(6000);
    fetchMock.mockClear();
    fetchMock.mockResolvedValue({ status: 401, headers: { get: () => null } });
    await window.fetch("/api/auth/login");
    await window.fetch("https://example.com/api/x");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test("a failed /api image asks the server (at most every 30 s); a network error alone signs nobody out; fetch is restored", async () => {
    const original = window.fetch;
    start();
    jest.advanceTimersByTime(31000);
    fetchMock.mockClear();
    fetchMock.mockRejectedValue(new TypeError("offline"));
    const img = document.createElement("img");
    document.body.appendChild(img);
    img.src = "/api/tiles/1/2/3.png";
    img.dispatchEvent(new Event("error"));
    await Promise.resolve(); await Promise.resolve();
    expect(fetchMock).toHaveBeenCalledWith("/api/auth/profile", expect.anything());
    expect(signOut).not.toHaveBeenCalled();
    img.remove();
    stop();
    expect(window.fetch).toBe(original);
  });
});
