function normalizeUsageReport(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const credits = payload.credits;
  if (!credits || typeof credits !== "object" || Array.isArray(credits)) return null;

  const allowance = positiveNumber(credits.allowance);
  const used = nonNegativeNumber(credits.used);
  const remaining = nonNegativeNumber(credits.remaining);
  if (allowance === null || used === null || remaining === null) return null;

  return {
    periodStart: nonEmptyString(credits.period_start),
    periodEnd: nonEmptyString(credits.period_end),
    allowance,
    used,
    remaining,
    packCredits: finiteNumber(credits.pack_credits),
    frozen: credits.frozen === true,
    models: normalizeModelLimits(credits.model_limits),
  };
}

// credits.model_limits[] is an undocumented extension of the documented usage
// endpoint, so it is read defensively: a missing or unusable block yields an
// empty list and the provider falls back to the response totals. Zero-credit
// models are real data and are kept.
function normalizeModelLimits(modelLimits) {
  const entries = Array.isArray(modelLimits) ? modelLimits : [];
  const models = [];
  const seen = new Set();
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const model = nonEmptyString(entry.model);
    if (model === null) continue;
    const id = model.trim();
    if (id === "" || seen.has(id)) continue;
    const credits = finiteNumber(entry.used_credits);
    if (credits === null) continue;
    seen.add(id);
    models.push({ id, credits });
  }
  return models;
}

function nonEmptyString(value) {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function finiteNumber(value) {
  return Number.isFinite(value) ? value : null;
}

function nonNegativeNumber(value) {
  return Number.isFinite(value) && value >= 0 ? value : null;
}

function positiveNumber(value) {
  return Number.isFinite(value) && value > 0 ? value : null;
}

module.exports = { normalizeUsageReport };
