import { fieldTaskUsernames } from "../utils/cityAccess.js";

const DEFAULT_KMC_FULLDATA_URL = "https://kmc.igilesolutions.com/api/v1/fulldata";

// Only these KMC fields are ever sent to the browser. Incharge name/email,
// images and tender internals are deliberately not listed.
const FIELD_MAP = {
  project_id: "project_id",
  file_no: "project_file_no",
  type: "project_type_id",
  subtype: "project_subtype",
  stage: "Stage",
  state: "State",
  fy: "fy",
  funded_by: "funded_by",
  department: "department",
  description: "description",
  est_amount: "est_amt",
  approved_amount: "approved_amount",
  contractor: "contractor",
  contractor_bid_amount: "contractor_bid_amt",
  est_duration: "est_project_duration",
  start_date: "start_date",
  end_date: "end_date",
  actual_start_date: "actual_work_start_date",
  actual_complete_date: "actual_work_complete_date",
  zone: "zone",
  ward: "ward",
};

export function toProjectInfo(record) {
  const out = {};
  for (const [name, src] of Object.entries(FIELD_MAP)) out[name] = record[src] ?? null;
  out.patches = Array.isArray(record.patches) ? record.patches.map(String) : [];
  return out;
}

export class KmcNotConfiguredError extends Error {}

export function createKmcProjects({
  fetchImpl = fetch,
  getKey = () => process.env.KMC_API_KEY,
  getUrl = () => process.env.KMC_FULLDATA_URL || DEFAULT_KMC_FULLDATA_URL,
  now = Date.now,
  ttlMs = 15 * 60 * 1000,
  // KMC's server needs about 25 to 30 s to send the whole list (7.7 MB), so 20 s always failed.
  timeoutMs = 120000,
} = {}) {
  let map = null; // Map(project_id string -> record)
  let loadedAt = 0;
  let inflight = null;

  async function load() {
    const res = await fetchImpl(getUrl(), {
      method: "POST",
      headers: { "X-API-KEY": getKey(), "Content-Type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`KMC fulldata returned ${res.status}`);
    const body = await res.json();
    if (!body || !Array.isArray(body.data)) throw new Error("KMC fulldata: unexpected response");
    const next = new Map();
    for (const rec of body.data) {
      if (rec && rec.project_id != null) next.set(String(rec.project_id), toProjectInfo(rec));
    }
    map = next;
    loadedAt = now();
  }

  function startLoad() {
    inflight ||= load().finally(() => { inflight = null; });
    return inflight;
  }

  // Called at server start and on a timer so officers do not wait for KMC's slow API.
  function warm() {
    if (!getKey()) return Promise.resolve();
    if (map && now() - loadedAt < ttlMs) return Promise.resolve();
    return startLoad().catch((err) => console.error("[kmc] fulldata warm-up failed:", err.message));
  }

  async function getProject(projectId) {
    if (!getKey()) throw new KmcNotConfiguredError("KMC integration is not configured");
    if (!map) {
      // Nothing cached yet: this caller has to wait for the (slow) first load.
      startLoad();
      await inflight;
    } else if (now() - loadedAt >= ttlMs) {
      // Stale-while-revalidate: answer from the old copy now, refresh in the background.
      startLoad().catch((err) => console.error("[kmc] fulldata refresh failed, serving stale cache:", err.message));
    }
    return map.get(String(projectId)) || null;
  }

  return { getProject, warm };
}

export const kmcProjects = createKmcProjects();

// Read-only facts about the project an officer was sent to work on (chainage
// page only). Admins and field-task accounts; KMC data is Kanpur only. Response
// is 200 {found:false, reason:"not-found"} when KMC has no such project.
export async function projectInfoHandler(req, res, service = kmcProjects) {
  const isAdmin = String(req.user?.role || "").toLowerCase() === "admin";
  const isFieldTask = fieldTaskUsernames().has(String(req.user?.username || "").toLowerCase().trim());
  if (!isAdmin && !isFieldTask) return res.status(403).json({ error: "Forbidden" });
  const projectId = String(req.params.projectId || "");
  if (!/^[0-9]{1,12}$/.test(projectId)) return res.status(400).json({ error: "Invalid project id" });
  try {
    const project = await service.getProject(projectId);
    if (!project) return res.json({ found: false, reason: "not-found" });
    return res.json({ found: true, project });
  } catch (err) {
    if (err instanceof KmcNotConfiguredError) {
      return res.status(503).json({ error: "KMC integration is not configured" });
    }
    console.error("[kmc] project-info failed:", err.message);
    return res.status(502).json({ error: "KMC project data is unavailable" });
  }
}
