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

function ProjectLine({ project }) {
  const [info, setInfo] = useState(null);
  useEffect(() => {
    let live = true;
    loadProject(Math.round(Number(project.project_id))).then((p) => live && setInfo(p));
    return () => {
      live = false;
    };
  }, [project.project_id]);

  const parts = [projectLabel(project.project_id)];
  if (info?.stage) parts.push(info.stage);
  if (info?.description) parts.push(info.description);
  const hover = [info?.file_no, info?.fy, info?.state, `KMC user ${project.user_id}`].filter(Boolean).join(" · ");
  return (
    <small style={{ display: "block", opacity: 0.75 }} title={hover}>
      {parts.join(" · ")}
    </small>
  );
}

// projects: [{ project_id, user_id }] from /api/patches. Empty = created but never submitted.
export default function PatchProjects({ projects }) {
  if (!projects?.length) {
    return <small style={{ display: "block", opacity: 0.75 }}>Not submitted to any project</small>;
  }
  return projects.map((p) => <ProjectLine key={`${p.project_id}-${p.user_id}`} project={p} />);
}
