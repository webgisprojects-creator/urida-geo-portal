import React from "react";

// "093400917924P10.0T152.72" -> "10 – 152.72 m"
const rangeOf = (patchId) => {
  const m = /P([\d.]+)T([\d.]+)$/.exec(String(patchId || ""));
  return m ? `${Number(m[1])} – ${Number(m[2])} m` : null;
};
const num = (id) => Math.round(Number(id));

// One short line per patch: its chainage range and who it belongs to. Project facts (stage, description, file no)
// stay in the Project Info panel, so they are not repeated here.
// projects: [{ project_id, user_id }] from /api/patches. Empty = created but never submitted.
// myProjectId: the project in the KMC link (field-task mode only).
export default function PatchProjects({ patchId, projects, myProjectId }) {
  const list = projects || [];
  const isMine = (p) => myProjectId != null && num(p.project_id) === Number(myProjectId);
  const mine = list.some(isMine);
  const others = list.filter((p) => !isMine(p));

  let kind = "other";
  let label;
  if (!list.length) {
    kind = "none";
    label = "Not submitted";
  } else if (mine) {
    kind = "mine";
    label = others.length ? `Your project ✓ +${others.length}` : "Your project ✓";
  } else {
    label = list.length === 1 ? `Project ${num(list[0].project_id)}` : `${list.length} projects`;
  }
  const hover = list.map((p) => `Project ${num(p.project_id)} · KMC user ${p.user_id}`).join("\n");
  const range = rangeOf(patchId);

  return (
    <span className="patch-meta">
      {range && <span className="patch-range">{range}</span>}
      <span className={`patch-pill patch-pill-${kind}`} title={hover || undefined}>
        {label}
      </span>
    </span>
  );
}
