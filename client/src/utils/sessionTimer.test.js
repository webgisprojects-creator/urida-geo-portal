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

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(0);
    window.localStorage.clear();
    global.fetch = jest.fn(() => Promise.resolve({ status: 200, headers: { get: () => null } }));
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
    global.fetch.mockClear();
    window.dispatchEvent(new Event("mousemove"));
    expect(warning).toBeNull();
    expect(global.fetch).toHaveBeenCalledTimes(1);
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
    global.fetch.mockClear();
    window.dispatchEvent(new Event("mousemove"));
    expect(global.fetch).not.toHaveBeenCalled();
    jest.advanceTimersByTime(50 * 1000);
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });
});
