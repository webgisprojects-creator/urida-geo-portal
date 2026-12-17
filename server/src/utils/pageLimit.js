// Page size: default when missing/invalid, never above max.
// allowZero keeps limit=0 meaning "unlimited" for exports.
export const clampLimit = (raw, def, max, allowZero = false) => {
  if (allowZero && raw === 0) return 0;
  if (!Number.isFinite(raw) || raw < 1) return def;
  return Math.min(raw, max);
};
