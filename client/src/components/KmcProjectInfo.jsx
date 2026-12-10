import React, { useEffect, useState } from "react";
import { projectInfoRows } from "../utils/kmcProjectInfo";
import "./KmcProjectInfo.css";

// Facts about the KMC project an officer was sent to work on (chainage field-task mode only).
export default function KmcProjectInfo({ projectId, title }) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState({ status: "idle" });
  // Bumped by Retry. The effect must not depend on state.status: setting "loading" changed it,
  // which ran the cleanup (abort) of the very request that had just started, so the panel
  // stayed on "Loading..." for ever.
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!open || !projectId) return undefined;
    const controller = new AbortController();
    setState({ status: "loading" });
    fetch(`/api/kmc/project-info/${encodeURIComponent(projectId)}`, {
      credentials: "include",
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
      .then((body) =>
        setState(body.found ? { status: "ready", project: body.project } : { status: "missing" })
      )
      .catch((err) => {
        if (err.name !== "AbortError") setState({ status: "error" });
      });
    return () => controller.abort();
  }, [open, projectId, attempt]);

  if (!open) {
    return (
      <button type="button" className="kmc-info-btn" onClick={() => setOpen(true)}>
        Project Info
      </button>
    );
  }

  const p = state.project;
  return (
    <div className="kmc-info-panel" role="dialog" aria-label="Project Info">
      <div className="kmc-info-head">
        <h3>Project #{projectId}</h3>
        <button type="button" className="kmc-info-close" aria-label="Close" onClick={() => setOpen(false)}>
          &times;
        </button>
      </div>
      {title && <p className="kmc-info-title">{title}</p>}
      {(state.status === "loading" || state.status === "idle") && <p className="kmc-info-msg">Loading project information. The first time can take up to a minute.</p>}
      {state.status === "error" && (
        <p className="kmc-info-msg kmc-info-error">
          Could not load project information. Try again.{" "}
          <button type="button" onClick={() => setAttempt((n) => n + 1)}>Retry</button>
        </p>
      )}
      {state.status === "missing" && <p className="kmc-info-msg">KMC has no details for project {projectId}.</p>}
      {state.status === "ready" && (
        <>
          <dl className="kmc-info-grid">
            {projectInfoRows(p).map(([label, value]) => (
              <React.Fragment key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </React.Fragment>
            ))}
          </dl>
          <details className="kmc-info-patches">
            <summary>Patches already at KMC: {p.patches.length}</summary>
            <ul>
              {p.patches.map((id) => (
                <li key={id}>{id}</li>
              ))}
            </ul>
          </details>
        </>
      )}
    </div>
  );
}
