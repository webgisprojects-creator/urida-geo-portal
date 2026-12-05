import React, { useState } from "react";
import { NotReady, Skeleton, StateBox, timeText, useAdminData } from "./adminUi";

export default function ActivitySection() {
  const [q, setQ] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [page, setPage] = useState(1);
  const params = new URLSearchParams({ q, from, to, page });
  const [state, reload] = useAdminData(`/api/admin/activity?${params}`);
  const change = (setter) => (e) => {
    setter(e.target.value);
    setPage(1);
  };
  const items = state.data?.items || [];
  const pages = state.data?.total_pages || 1;
  return (
    <section className="panel">
      <h2>Activity log</h2>
      <p className="muted">A read-only list of what admins did. It cannot be changed here.</p>
      <div className="toolbar">
        <label className="field grow">
          Search
          <input type="search" value={q} onChange={change(setQ)} placeholder="Who, what or which user" />
        </label>
        <label className="field">
          From
          <input type="date" value={from} onChange={change(setFrom)} />
        </label>
        <label className="field">
          To
          <input type="date" value={to} onChange={change(setTo)} />
        </label>
      </div>
      {state.status === "loading" && !state.data && <Skeleton rows={6} label="Loading activity..." />}
      {state.status === "missing" && <NotReady what="The activity log" />}
      {state.status === "error" && (
        <StateBox tone="error" title="Could not load the activity log" onRetry={reload}>
          Check your connection and try again.
        </StateBox>
      )}
      {state.data && items.length === 0 && (
        <StateBox title="Nothing found">Try a different word or a wider date range.</StateBox>
      )}
      {items.length > 0 && (
        <div className="table-scroll">
          <table className="stack-table">
            <thead>
              <tr><th>When</th><th>Who</th><th>What</th></tr>
            </thead>
            <tbody>
              {items.map((a) => (
                <tr key={a.id}>
                  <td data-label="When">{timeText(a.at)}</td>
                  <td data-label="Who">{a.actor}</td>
                  <td data-label="What">{a.summary} <strong>{a.target}</strong></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {pages > 1 && (
        <div className="pager">
          <button type="button" className="secondary-btn" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
          <span>Page {page} of {pages}</span>
          <button type="button" className="secondary-btn" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button>
        </div>
      )}
    </section>
  );
}
