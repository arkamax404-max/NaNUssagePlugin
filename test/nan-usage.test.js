const assert = require("node:assert/strict");
const test = require("node:test");
const { normalizeUsageReport } = require("../src/plugin/nan-usage.js");

const REPORT_KEYS = [
  "periodStart",
  "periodEnd",
  "allowance",
  "used",
  "remaining",
  "packCredits",
  "frozen",
  "models",
];
const MODEL_KEYS = ["id", "credits"];

function creditsBlock(overrides = {}) {
  return {
    period_start: "2026-11-12",
    period_end: "2026-12-12",
    allowance: 14000,
    used: 4192.1,
    remaining: 9807.9,
    pack_credits: 0,
    pack_expires_at: "2026-12-12",
    frozen: false,
    model_limits: [
      { model: "deepseek-v4-pro", used_credits: 2647.2, limit_credits: 10000, limit_reached: false },
      { model: "glm5.3-flash", used_credits: 933.5, limit_credits: 10000, limit_reached: false },
      { model: "deepseek-v4-flash", used_credits: 603.7, limit_credits: 10000, limit_reached: false },
      { model: "glm5.3", used_credits: 7.8, limit_credits: 10000, limit_reached: false },
    ],
    ...overrides,
  };
}

function usagePayload(overrides = {}) {
  return { data: [], totals: { by_model: [] }, credits: creditsBlock(), ...overrides };
}

test("normalizes the documented credits block into the frozen report shape", () => {
  const report = normalizeUsageReport(usagePayload());

  assert.deepEqual(Object.keys(report), REPORT_KEYS);
  assert.equal(report.periodStart, "2026-11-12");
  assert.equal(report.periodEnd, "2026-12-12");
  assert.equal(report.allowance, 14000);
  assert.equal(report.used, 4192.1);
  assert.equal(report.remaining, 9807.9);
  assert.equal(report.packCredits, 0);
  assert.equal(report.frozen, false);
  assert.deepEqual(
    report.models.map((model) => model.id),
    ["deepseek-v4-pro", "glm5.3-flash", "deepseek-v4-flash", "glm5.3"],
  );
  assert.deepEqual(Object.keys(report.models[0]), MODEL_KEYS);
  assert.equal(report.models[0].credits, 2647.2);
  assert.equal(report.models[1].credits, 933.5);
  assert.equal(report.models[2].credits, 603.7);
  assert.equal(report.models[3].credits, 7.8);
});

test("returns null for an absent or non-object payload", () => {
  for (const payload of [undefined, null, 42, "usage", true, []]) {
    assert.equal(normalizeUsageReport(payload), null);
  }
});

test("returns null when the credits block is missing or unusable", () => {
  for (const credits of [undefined, null, 42, "credits", true, []]) {
    assert.equal(normalizeUsageReport(usagePayload({ credits })), null);
  }
});

test("returns null when the allowance is not a positive finite number", () => {
  for (const allowance of [undefined, null, 0, -1, "14000", Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(normalizeUsageReport(usagePayload({ credits: creditsBlock({ allowance }) })), null);
  }
});

test("returns null when used or remaining is not a finite non-negative number", () => {
  for (const field of ["used", "remaining"]) {
    for (const value of [undefined, null, -1, "10", Number.NaN, Number.POSITIVE_INFINITY]) {
      const credits = creditsBlock({ [field]: value });
      assert.equal(normalizeUsageReport(usagePayload({ credits })), null, `${field} = ${value}`);
    }
  }
});

test("accepts zero used and zero remaining as real figures", () => {
  const report = normalizeUsageReport(usagePayload({ credits: creditsBlock({ used: 0, remaining: 0 }) }));

  assert.equal(report.used, 0);
  assert.equal(report.remaining, 0);
});

test("keeps a zero-credit model from model_limits", () => {
  const report = normalizeUsageReport(
    usagePayload({
      credits: creditsBlock({
        model_limits: [
          { model: "glm5.3-flash", used_credits: 933.5 },
          { model: "qwen3.8-flash", used_credits: 0, limit_credits: 10000, limit_reached: false },
        ],
      }),
    }),
  );

  assert.deepEqual(
    report.models.map((model) => model.id),
    ["glm5.3-flash", "qwen3.8-flash"],
  );
  assert.equal(report.models[1].credits, 0);
});

test("trims the model id, ignores repeats and skips unusable model_limits entries", () => {
  const report = normalizeUsageReport(
    usagePayload({
      credits: creditsBlock({
        model_limits: [
          null,
          42,
          {},
          [],
          { model: "" },
          { model: "   " },
          { model: 42 },
          { model: "  glm5.3  ", used_credits: 5 },
          { model: "glm5.3", used_credits: 9 },
          { model: "kimi-k3.1-pro" },
          { model: "mimo-v2.6-flash", used_credits: "9" },
          { model: "hy4", used_credits: Number.NaN },
        ],
      }),
    }),
  );

  assert.deepEqual(
    report.models.map((model) => model.id),
    ["glm5.3"],
  );
  assert.equal(report.models[0].credits, 5);
});

test("returns an empty model list when model_limits is missing or not an array", () => {
  for (const model_limits of [undefined, null, "limits", 42, {}]) {
    const report = normalizeUsageReport(usagePayload({ credits: creditsBlock({ model_limits }) }));

    assert.equal(report !== null, true);
    assert.deepEqual(report.models, []);
  }
});

test("passes pack_credits through as a number or null", () => {
  assert.equal(normalizeUsageReport(usagePayload({ credits: creditsBlock({ pack_credits: 500.5 }) })).packCredits, 500.5);
  for (const pack_credits of [undefined, null, "5", Number.NaN, Number.POSITIVE_INFINITY]) {
    const report = normalizeUsageReport(usagePayload({ credits: creditsBlock({ pack_credits }) }));

    assert.equal(report.packCredits, null, `pack_credits = ${pack_credits}`);
  }
});

test("reads frozen strictly as the boolean true", () => {
  assert.equal(normalizeUsageReport(usagePayload({ credits: creditsBlock({ frozen: true }) })).frozen, true);
  for (const frozen of [false, undefined, null, 0, 1, "true"]) {
    assert.equal(
      normalizeUsageReport(usagePayload({ credits: creditsBlock({ frozen }) })).frozen,
      false,
      `frozen = ${frozen}`,
    );
  }
});

test("reads the period bounds only when they are non-empty strings", () => {
  const report = normalizeUsageReport(usagePayload({ credits: creditsBlock({ period_start: "", period_end: 20261212 }) }));

  assert.equal(report.periodStart, null);
  assert.equal(report.periodEnd, null);
});

test("never throws for an arbitrary payload", () => {
  for (const payload of [undefined, null, 0, "", [], () => {}, Symbol("usage")]) {
    assert.doesNotThrow(() => normalizeUsageReport(payload));
  }
  assert.doesNotThrow(() => normalizeUsageReport({ credits: [Symbol("credits")] }));
  assert.doesNotThrow(() => normalizeUsageReport(usagePayload({ credits: creditsBlock({ model_limits: [Symbol("entry")] }) })));
});
