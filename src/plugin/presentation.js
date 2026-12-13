const MODEL_LABELS = Object.freeze({
  "deepseek-v4-flash": "deepseek v4",
  "glm5.3-flash": "glm5.3 flash",
  "mimo-v2.6-flash": "mimo 2.6",
  "qwen3.8-flash": "qwen 3.8",
  "glm5.3": "glm5.3",
  "kimi-k3.1-pro": "kimi k3.1",
  "qwen3.8-max": "qwen3.8 max",
  "qwen4-max": "qwen4 max",
  "deepseek-v4-pro": "deepseek pro",
  "hy4": "hy4",
  "hy4-flash": "hy4 flash",
});

const UNAVAILABLE_MESSAGES = Object.freeze({
  not_configured: "ADD API KEY",
  unauthorized: "AUTH ERROR",
  forbidden: "FORBIDDEN",
  rate_limited: "RATE LIMIT",
  timeout: "TIMEOUT",
  network: "NETWORK",
  malformed_response: "BAD DATA",
  credits_unavailable: "NO CREDITS",
  usage_unavailable: "NO USAGE",
  frozen: "FROZEN",
  request_failed: "API ERROR",
});

// The key always shows the top three: the explicitly selectable rows are gone,
// so `presentUsage` takes no settings and picks the three models with the most
// credits of the period.
function presentUsage(status) {
  if (!status) return idleView();
  if (status.kind !== "usage") return unavailableView(status.reason);

  const header = headerText(status.allowance, status.used);
  const models = Array.isArray(status.models)
    ? status.models.filter((model) => Number.isFinite(model?.credits) && model.credits >= 0)
    : [];
  if (models.length === 0) return unavailableView("usage_unavailable");

  // Each row's percentage is the model's share of the plan's allowance, not of
  // the period's total credits, so the three displayed rows add up to the
  // header's used percentage and the colour bands mean "how much of the plan
  // this model used". Zero-credit models are real data on a freshly renewed
  // period: they keep the three-row layout and draw a zero bar in green. The
  // sort is stable, so equal credits keep the source order.
  const allowance = finiteNumber(status.allowance);
  const denominator = allowance !== null && allowance > 0 ? allowance : Number.NaN;
  const rows = [...models]
    .sort((left, right) => right.credits - left.credits)
    .slice(0, 3)
    .map((model) => {
      const planPercent = model.credits / denominator * 100;
      return {
        modelId: model.id,
        label: modelLabel(model.id),
        percent: clampRound(planPercent),
        credits: model.credits,
        planPercent,
      };
    });

  const remaining = finiteNumber(status.remaining);
  const state = allowance !== null && allowance > 0 && remaining !== null && remaining / allowance <= 0.10 ? 2 : 1;
  return { state, header, rows, message: null, footer: formatFooter(status.periodEnd, remaining) };
}

// The header names the metric and shows the consumed share of the billing
// period's allowance, rounded and clamped. It is "" when no figure exists, and
// the renderer then draws no header at all.
function headerText(allowance, used) {
  const cap = finiteNumber(allowance);
  const consumed = finiteNumber(used);
  if (cap === null || cap <= 0 || consumed === null) return "";
  return `NaN - ${clampRound(consumed / cap * 100)}%`;
}

function clampRound(value) {
  return Math.max(0, Math.min(100, Math.round(value)));
}

function modelLabel(id) {
  return Object.hasOwn(MODEL_LABELS, id) ? MODEL_LABELS[id] : id;
}

function finiteNumber(value) {
  return Number.isFinite(value) ? value : null;
}

function formatFooter(periodEnd, remaining) {
  if (remaining === null) return "";
  const credits = Math.round(remaining);
  const resetDay = formatResetDay(periodEnd);
  return resetDay === "" ? `${credits} LEFT` : `${resetDay} - ${credits}`;
}

function formatResetDay(value) {
  if (typeof value !== "string" || value === "") return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const month = date.toLocaleString("en-US", { month: "short", timeZone: "UTC" }).toUpperCase();
  return `RESET ${month} ${date.getUTCDate()}`;
}

function idleView() {
  return { state: 0, header: "", rows: [], message: null, footer: "" };
}

function unavailableView(reason) {
  const message = Object.hasOwn(UNAVAILABLE_MESSAGES, reason)
    ? UNAVAILABLE_MESSAGES[reason]
    : UNAVAILABLE_MESSAGES.request_failed;
  return { state: 3, header: "", rows: [], message, footer: "" };
}

module.exports = { MODEL_LABELS, formatResetDay, presentUsage };
