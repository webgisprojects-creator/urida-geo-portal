import React, { useCallback, useEffect, useState } from "react";

// Small shared pieces for the admin panel.

export const CHIP_ICON = { good: "✓", bad: "✕", warn: "!", info: "i", muted: "–" };

// A status chip always has text and a symbol, so colour is never the only clue.
export function StatusChip({ tone = "muted", children }) {
  return (
    <span className={`chip chip-${tone}`}>
      <span className="chip-icon" aria-hidden="true">{CHIP_ICON[tone]}</span>
      {children}
    </span>
  );
}

export function Skeleton({ rows = 5, label = "Loading..." }) {
  return (
    <div className="skeleton" role="status" aria-live="polite">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="skeleton-row" aria-hidden="true" />
      ))}
    </div>
  );
}

// Friendly empty / error box. Pass onRetry to get a "Try again" button.
export function StateBox({ title, children, onRetry, tone = "empty" }) {
  return (
    <div className={`state-box state-${tone}`} role={tone === "error" ? "alert" : "status"}>
      <strong>{title}</strong>
      {children && <p>{children}</p>}
      {onRetry && (
        <button type="button" className="primary-btn" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}

// Loads JSON from an admin endpoint. state: loading | ok | error | missing
// "missing" means the server does not have this part yet (404).
export function useAdminData(url) {
  const [state, setState] = useState({ status: "loading", data: null });
  const load = useCallback(async () => {
    setState((s) => ({ status: "loading", data: s.data }));
    try {
      const res = await fetch(url, { credentials: "include" });
      if (res.status === 401 || res.status === 403) {
        window.location.replace("/");
        return;
      }
      if (res.status === 404) return setState({ status: "missing", data: null });
      if (!res.ok) throw new Error("bad");
      setState({ status: "ok", data: await res.json() });
    } catch {
      setState((s) => ({ status: "error", data: s.data }));
    }
  }, [url]);
  useEffect(() => {
    load();
  }, [load]);
  return [state, load, setState];
}

export function NotReady({ what }) {
  return (
    <StateBox title={`${what} is not switched on yet`}>
      This preview shows how it will look. The server part has not been built yet.
    </StateBox>
  );
}

const lev = (a, b) => {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j += 1) d[0][j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return d[a.length][b.length];
};

// Simple typo-tolerant match: every word you type must be found in the text,
// either exactly inside it or within 1 (short words) or 2 (long words) typos
// of the start of one word. shortcut: fine for a few thousand rows, not more.
export function fuzzyMatch(query, text) {
  const words = String(text || "").toLowerCase().split(/[^a-z0-9@]+/).filter(Boolean);
  const hay = String(text || "").toLowerCase();
  return String(query || "").toLowerCase().split(/\s+/).filter(Boolean).every((t) => {
    if (hay.includes(t)) return true;
    if (t.length < 3) return false;
    const allowed = t.length > 5 ? 2 : 1;
    return words.some((w) => lev(t, w.slice(0, t.length)) <= allowed || lev(t, w) <= allowed);
  });
}

export const timeText = (value) => {
  if (!value) return "Never";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "-" : d.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
};

export const isLocked = (u) =>
  !u?.deleted_at && !!u?.lock_until && new Date(u.lock_until).getTime() > Date.now();
