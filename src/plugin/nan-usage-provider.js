const { normalizeUsageReport } = require("./nan-usage.js");
const { UsageProvider } = require("./usage-provider.js");

const NAN_USAGE_URL = "https://api.nan.builders/v1/usage?limit=1";
const REQUEST_TIMEOUT_MS = 10_000;

class NanUsageProvider extends UsageProvider {
  constructor(apiKey, fetchImpl = globalThis.fetch) {
    super();
    this.apiKey = typeof apiKey === "string" ? apiKey.trim() : "";
    this.fetchImpl = fetchImpl;
  }

  async getUsage() {
    if (!this.apiKey) return unavailable("not_configured");
    if (typeof this.fetchImpl !== "function") return unavailable("network");

    let response;
    try {
      response = await this.fetchImpl(NAN_USAGE_URL, {
        method: "GET",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${this.apiKey}`,
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      return unavailable(error?.name === "TimeoutError" ? "timeout" : "network");
    }

    if (response.status === 401) return unavailable("unauthorized");
    if (response.status === 403) return unavailable("forbidden");
    if (response.status === 429) return unavailable("rate_limited");
    if (!response.ok) return unavailable("request_failed");

    let payload;
    try {
      payload = await response.json();
    } catch {
      return unavailable("malformed_response");
    }

    const direct = normalizeUsageResult(payload);
    if (direct.reason !== "usage_unavailable") return direct;

    // credits.model_limits[] is an undocumented extension; when it is missing or
    // yields no usable model, read the per-model consumption from the dated
    // totals request, then from the first response's totals. The balance is
    // never derived from data[]: those rows can fall outside the billing period
    // and omit days without usage.
    const report = normalizeUsageReport(payload);
    let models = await this.fetchPeriodModels(report?.periodStart);
    if (models.length === 0) models = totalsModels(payload?.totals);
    return normalizeUsageResult(payload, models);
  }

  async fetchPeriodModels(periodStart) {
    try {
      const response = await this.fetchImpl(periodUsageUrl(periodStart), {
        method: "GET",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${this.apiKey}`,
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) return [];
      return totalsModels((await response.json())?.totals);
    } catch {
      return [];
    }
  }
}

function normalizeUsageResult(payload, modelsOverride) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload))
    return unavailable("malformed_response");

  const report = normalizeUsageReport(payload);
  if (!report) return unavailable("credits_unavailable");
  if (report.frozen) return unavailable("frozen");

  const models = Array.isArray(modelsOverride) ? modelsOverride : report.models;
  if (models.length === 0) return unavailable("usage_unavailable");
  return { kind: "usage", ...report, models };
}

// One more request for the billing period's per-model consumption, as decision
// 21 pins it: the documented endpoint with start_date, end_date and limit=1.
// A failing fallback is no data, not an error.
function periodUsageUrl(periodStart) {
  // The endpoint takes YYYY-MM-DD dates, but period_start is a full ISO
  // timestamp, so the day is sliced out instead of sent as a malformed date.
  const startDate = isoDay(periodStart);
  const params = startDate === null ? [] : [`start_date=${startDate}`];
  params.push(`end_date=${todayUtc()}`);
  return `${NAN_USAGE_URL}&${params.join("&")}`;
}

function isoDay(value) {
  if (typeof value !== "string" || value === "") return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().slice(0, 10);
}

function todayUtc() {
  return new Date().toISOString().slice(0, 10);
}

function totalsModels(totals) {
  const entries = totals && typeof totals === "object" && !Array.isArray(totals) ? totals.by_model : null;
  const list = Array.isArray(entries) ? entries : [];
  const models = [];
  const seen = new Set();
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const model = typeof entry.model === "string" ? entry.model.trim() : "";
    if (model === "" || seen.has(model)) continue;
    if (!Number.isFinite(entry.credits)) continue;
    seen.add(model);
    models.push({ id: model, credits: entry.credits });
  }
  return models;
}

function unavailable(reason) {
  return { kind: "unavailable", reason };
}

module.exports = { NAN_USAGE_URL, REQUEST_TIMEOUT_MS, NanUsageProvider, normalizeUsageResult };
