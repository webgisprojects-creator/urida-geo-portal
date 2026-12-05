import React from "react";
import { NotReady, Skeleton, StateBox, StatusChip, timeText, useAdminData } from "./adminUi";

const HEALTH_TONE = { ok: "good", warn: "warn", bad: "bad" };
const HEALTH_WORD = { ok: "Good", warn: "Watch", bad: "Problem" };

export default function OverviewSection({ stats, sessionSummary, loading, onGo }) {
  const [overview, reload] = useAdminData("/api/admin/overview");
  const cards = [
    { label: "Users", value: stats.totalUsers, go: ["users", "total"] },
    { label: "Active sessions", value: sessionSummary?.active_sessions || 0, go: ["sessions"] },
    { label: "Locked users", value: stats.lockedUsers, go: ["users", "locked"] },
    { label: "Disabled users", value: stats.inactiveUsers, go: ["users", "inactive"] },
  ];
  return (
    <div className="section-stack">
      <section className="stats-grid" aria-label="Counts">
        {cards.map((c) => (
          <button key={c.label} type="button" className="card stat-card" onClick={() => onGo(...c.go)}>
            <span className="stat-label">{c.label}</span>
            <span className="stat-value">{loading ? "-" : c.value}</span>
          </button>
        ))}
      </section>

      <section className="panel">
        <h2>System health</h2>
        {overview.status === "loading" && !overview.data && <Skeleton rows={2} label="Loading health..." />}
        {overview.status === "missing" && <NotReady what="System health" />}
        {overview.status === "error" && (
          <StateBox tone="error" title="Could not load system health" onRetry={reload}>
            Check your connection and try again.
          </StateBox>
        )}
        {overview.data && (
          <ul className="health-grid">
            {overview.data.health.map((h) => (
              <li key={h.key} className={`health-card health-${h.status}`}>
                <span className="health-name">{h.label}</span>
                <StatusChip tone={HEALTH_TONE[h.status]}>{HEALTH_WORD[h.status]}</StatusChip>
                <span className="health-detail">{h.detail}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel">
        <h2>Recent admin activity</h2>
        {overview.data && (
          <ul className="activity-list">
            {overview.data.recent_activity.map((a) => (
              <li key={a.id}>
                <span className="muted">{timeText(a.at)}</span>
                <span><strong>{a.actor}</strong> {a.summary} <strong>{a.target}</strong></span>
              </li>
            ))}
          </ul>
        )}
        {overview.status === "loading" && !overview.data && <Skeleton rows={3} label="Loading activity..." />}
        <button type="button" className="secondary-btn" onClick={() => onGo("activity")}>
          See all activity
        </button>
      </section>
    </div>
  );
}
