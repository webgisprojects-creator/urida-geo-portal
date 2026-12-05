import React, { useState } from "react";
import { Skeleton, StateBox, StatusChip, fuzzyMatch, timeText } from "./adminUi";

export default function SessionsSection({
  summary, rows, loading, loadFailed, onRetry, formatDeviceLabel,
  page, totalPages, setPage, busy, onRevoke, onClearInactive,
}) {
  const [q, setQ] = useState("");
  const shown = rows.filter((r) => fuzzyMatch(q, `${r.username} ${r.status} ${r.ip_address} ${formatDeviceLabel(r.user_agent)}`));
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>Sessions</h2>
        <button
          type="button"
          className="danger"
          disabled={!!busy.__clearAll}
          onClick={onClearInactive}
          title="Permanently deletes every non-active session record (logged out, expired, revoked). Active sessions are never touched."
        >
          {busy.__clearAll ? "Clearing..." : "Clear Inactive History"}
        </button>
      </div>
      <p className="session-counts">
        <span><strong>{summary?.total_sessions || 0}</strong> total</span>
        <span><strong>{summary?.active_sessions || 0}</strong> active</span>
        <span><strong>{summary?.inactive_sessions || 0}</strong> inactive</span>
      </p>
      <div className="toolbar">
        <label className="field grow">
          Search this page
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="User, status, device or IP" />
        </label>
      </div>
      {loading && rows.length === 0 && <Skeleton rows={5} label="Loading sessions..." />}
      {!loading && loadFailed && rows.length === 0 && (
        <StateBox tone="error" title="Could not load sessions" onRetry={onRetry}>Check your connection and try again.</StateBox>
      )}
      {!loading && !loadFailed && rows.length === 0 && <StateBox title="No recent sessions found" />}
      {rows.length > 0 && shown.length === 0 && <StateBox title="No match on this page">Try another word, or use Next to see more pages.</StateBox>}
      {shown.length > 0 && (
        <div className="table-scroll">
          <table className="stack-table">
            <thead>
              <tr><th>User</th><th>Status</th><th>Last Active</th><th>Device</th><th>IP</th><th>Actions</th></tr>
            </thead>
            <tbody>
              {shown.map((row) => (
                <tr key={row.token_hash}>
                  <td data-label="User"><strong>{row.username || "Unknown user"}</strong></td>
                  <td data-label="Status">
                    <StatusChip tone={row.status === "active" ? "good" : "muted"}>{row.status || "-"}</StatusChip>
                  </td>
                  <td data-label="Last active">{timeText(row.last_activity_time)}</td>
                  <td data-label="Device" className="muted">{formatDeviceLabel(row.user_agent)}</td>
                  <td data-label="IP" className="muted">{row.ip_address || "-"}</td>
                  <td data-label="Actions" className="actions">
                    {row.status === "active" && (
                      <button
                        type="button"
                        className="danger"
                        disabled={!!busy[row.token_hash]}
                        onClick={() => onRevoke(row.token_hash)}
                        title="Sign this specific session out"
                      >
                        {busy[row.token_hash] ? "..." : "Sign Out"}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {totalPages > 1 && (
        <div className="pager">
          <button type="button" className="secondary-btn" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>Prev</button>
          <span>Page {page} of {totalPages}</span>
          <button type="button" className="secondary-btn" disabled={page >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))}>Next</button>
        </div>
      )}
    </section>
  );
}
