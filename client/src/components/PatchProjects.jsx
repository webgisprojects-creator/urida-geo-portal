import React, { useEffect, useState } from "react";

// KMC project facts by project id. Shared by every patch row, so each project is fetched once.
// A failed lookup is dropped from the cache so the next render can try again.
const cache = new Map();

function loadProject(id) {
  if (!cache.has(id)) {
    const p = fetch(`/api/kmc/project-info/${encodeURIComponent(id)}`, { credentials: "include" })
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => (body && body.found ? body.project : null))
      .catch(() => null)
      .then((project) => {
        if (!project) cache.delete(id);
        return project;
      });
    cache.set(id, p);
  }
  return cache.get(id);
}

const projectLabel = (id) => `Project ${Math.round(Number(id))}`;

function ProjectLine({ project, mine }) {
  const [info, setInfo] = useState(null);
  useEffect(() => {
    let live = true;
    loadProject(Math.round(Number(project.project_id))).then((p) => live && setInfo(p));
    return () => {
      live = false;
    };
  }, [project.project_id]);

  const hover = [info?.file_no, info?.fy, info?.state, `KMC user ${project.user_id}`].filter(Boolean).join(" · ");
  return (
    <span className={`patch-project${mine ? " patch-project-mine" : ""}`} title={hover}>
      <span className="patch-project-head">
        <b>{projectLabel(project.project_id)}</b>
        {mine && <em className="patch-mine">Your project ✓</em>}
        {info?.stage && <span className="patch-stage">{info.stage}</span>}
      </span>
      {info?.description && <span className="patch-desc">{info.description}</span>}
    </span>
  );
}

// projects: [{ project_id, user_id }] from /api/patches. Empty = created but never submitted.
// myProjectId: the project in the KMC link (field-task mode only); its patches get "Your project ✓".
export default function PatchProjects({ projects, myProjectId }) {
  if (!projects?.length) {
    return <span className="patch-project patch-project-none">Not submitted to any project</span>;
  }
  return projects.map((p) => (
    <ProjectLine
      key={`${p.project_id}-${p.user_id}`}
      project={p}
      mine={myProjectId != null && Math.round(Number(p.project_id)) === Number(myProjectId)}
    />
  ));
}
