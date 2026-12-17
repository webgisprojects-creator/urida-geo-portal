/* Browser side of the session limits. The server enforces them; this keeps the
   screen in step and warns before a sign-out.

   - A user who is working is never signed out for time: every activity restarts
     the idle timer.
   - Activity in ANY tab counts (shared through localStorage), so a forgotten tab
     cannot sign out a user who is working in another one.
   - endsAt is only given if the server has a firm limit configured. */

export const ACTIVITY_KEY = "urida:lastActivity";
export const IDLE_WARNING_MS = 2 * 60 * 1000;
export const ENDING_WARNING_MS = 5 * 60 * 1000;
const PING_EVERY_MS = 60 * 1000;
const EVENTS = ["mousemove", "mousedown", "keydown", "touchstart", "scroll", "wheel"];

/* What to do now. */
export function sessionState({ now, lastActivity, idleMs, endsAt }) {
  const idleLeft = lastActivity + idleMs - now;
  if (idleLeft <= 0) return { expired: true };
  const lead = Math.min(IDLE_WARNING_MS, idleMs / 3);
  const endLeft = endsAt ? endsAt - now : Infinity;
  if (endLeft <= ENDING_WARNING_MS && endLeft <= idleLeft) return { warning: "ending", left: endLeft };
  if (idleLeft <= lead) return { warning: "idle", left: idleLeft };
  return { warning: null };
}

const readShared = () => {
  try {
    return Number(window.localStorage.getItem(ACTIVITY_KEY)) || 0;
  } catch {
    return 0;
  }
};
const writeShared = (value) => {
  try {
    window.localStorage.setItem(ACTIVITY_KEY, String(value));
  } catch {
    /* storage blocked: each tab then keeps its own timer */
  }
};

export function startSessionTimer({ idleMs, endsAt = null, onWarning, onSignOut }) {
  let ownActivity = Date.now();
  let lastPingAt = 0;
  let lastWriteAt = 0;
  let trailingPing = null;
  let warning = null;
  let over = false;
  // Server clock minus browser clock, so a wrong computer clock does not move
  // the warning for a firm limit.
  let clockSkew = 0;
  writeShared(ownActivity);

  const signOut = (reason) => {
    if (over) return;
    over = true;
    onSignOut(reason);
  };

  // Tells the server the user is active; this also renews the session's token.
  const ping = () => {
    clearTimeout(trailingPing);
    trailingPing = null;
    lastPingAt = Date.now();
    fetch("/api/auth/profile", { credentials: "include" })
      .then(async (res) => {
        const serverTime = Date.parse(res.headers?.get?.("date") || "");
        if (serverTime) clockSkew = serverTime - Date.now();
        if (res.status === 401 || res.status === 403) {
          const body = await res.json?.().catch(() => null);
          signOut(body?.reason);
        }
      })
      .catch(() => {});
  };

  const check = () => {
    if (over) return;
    const now = Date.now();
    const state = sessionState({
      now,
      lastActivity: Math.max(ownActivity, readShared()),
      idleMs,
      endsAt: endsAt ? endsAt - clockSkew : null,
    });
    if (state.expired) {
      signOut("inactivated");
      return;
    }
    // Past a firm limit: ask the server, which decides.
    if (state.warning === "ending" && state.left <= 0 && now - lastPingAt > 5000) ping();
    warning = state.warning;
    onWarning(state.warning ? { type: state.warning, left: Math.max(0, state.left) } : null);
  };

  const onActivity = () => {
    // A tab that slept past the limit must not revive the session.
    if (Date.now() - Math.max(ownActivity, readShared()) >= idleMs) {
      signOut("inactivated");
      return;
    }
    ownActivity = Date.now();
    if (ownActivity - lastWriteAt >= 1000) {
      lastWriteAt = ownActivity;
      writeShared(ownActivity);
    }
    if (warning === "idle") {
      writeShared(ownActivity);
      ping();
      check();
    } else if (ownActivity - lastPingAt >= PING_EVERY_MS) {
      ping();
    } else if (!trailingPing) {
      // Report the latest activity once the minute is over, so the server's
      // idle clock never runs more than a minute behind the browser's.
      trailingPing = setTimeout(ping, lastPingAt + PING_EVERY_MS - ownActivity);
    }
  };

  const onVisible = () => {
    if (document.visibilityState === "visible") check();
  };

  // A 401 from any of our own /api calls: ask the server now instead of at the next ping.
  // Only a real 401/403 answer to the ping signs out; network errors are ignored, so a flaky network never signs anyone out.
  // A failed image is often just a missing tile, so those checks are spaced further apart.
  const sessionCheck = (e) => {
    if (!over && Date.now() - lastPingAt > (e?.detail?.gap ?? 5000)) ping();
  };
  const ownApi = (src, skipAuth) => {
    try {
      const u = new URL(src, window.location.href);
      return u.origin === window.location.origin && u.pathname.startsWith("/api/") && !(skipAuth && u.pathname.startsWith("/api/auth/"));
    } catch {
      return false;
    }
  };
  const realFetch = window.fetch;
  const wrappedFetch = (input, init) =>
    realFetch(input, init).then((res) => {
      if (res.status === 401 && ownApi(input?.url || String(input), true)) window.dispatchEvent(new Event("urida:session-check"));
      return res;
    });
  window.fetch = wrappedFetch;
  const onImgError = (e) => {
    if (e.target?.tagName === "IMG" && ownApi(e.target.src, false)) {
      window.dispatchEvent(new CustomEvent("urida:session-check", { detail: { gap: 30000 } }));
    }
  };
  window.addEventListener("urida:session-check", sessionCheck);
  window.addEventListener("error", onImgError, true); // image load errors do not bubble

  ping();
  const ticker = setInterval(check, 1000);
  // capture: also hears scrolling inside panels, which does not bubble
  EVENTS.forEach((name) => window.addEventListener(name, onActivity, { passive: true, capture: true }));
  document.addEventListener("visibilitychange", onVisible);

  return () => {
    over = true;
    clearInterval(ticker);
    clearTimeout(trailingPing);
    EVENTS.forEach((name) => window.removeEventListener(name, onActivity, { capture: true }));
    document.removeEventListener("visibilitychange", onVisible);
    window.removeEventListener("urida:session-check", sessionCheck);
    window.removeEventListener("error", onImgError, true);
    if (window.fetch === wrappedFetch) window.fetch = realFetch;
  };
}
