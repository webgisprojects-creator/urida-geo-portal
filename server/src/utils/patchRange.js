// Patch ids look like `${road_id}P${start}T${end}`; older ones carry decimals ("P0.0T130.0").
const RANGE_AT_END = /P([0-9]+(?:\.[0-9]+)?)T([0-9]+(?:\.[0-9]+)?)$/;
const EPSILON = 1e-6;

export function parsePatchRange(patchId) {
    const m = RANGE_AT_END.exec(String(patchId ?? ""));
    return m ? { start: Number(m[1]), end: Number(m[2]) } : null;
}

// Returns the first existing patch id whose numeric range equals start..end, or null.
export function findPatchWithSameRange(existingPatchIds, start, end) {
    for (const id of existingPatchIds) {
        const r = parsePatchRange(id);
        if (r && Math.abs(r.start - start) < EPSILON && Math.abs(r.end - end) < EPSILON) return id;
    }
    return null;
}
