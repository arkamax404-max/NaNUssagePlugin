const assert = require("node:assert/strict");
const test = require("node:test");
const { MODEL_LABELS, formatResetDay, presentUsage } = require("../src/plugin/presentation.js");

const IDLE_VIEW = { state: 0, header: "", rows: [], message: null, footer: "" };

function liveStatus(overrides = {}) {
  return {
    kind: "usage",
    periodStart: "2026-11-12",
    periodEnd: "2026-12-12",
    allowance: 14000,
    used: 4192.1,
    remaining: 9807.9,
    packCredits: 0,
    frozen: false,
    models: [
      { id: "deepseek-v4-pro", credits: 2647.2 },
      { id: "glm5.3-flash", credits: 933.5 },
      { id: "deepseek-v4-flash", credits: 603.7 },
      { id: "glm5.3", credits: 7.8 },
    ],
    ...overrides,
  };
}

// The live account of 2026-12-10: 4192.1 credits consumed against an allowance
// of 14000. Each row's percentage is its credits over the allowance, so the
// three displayed rows add up to the header's used percentage (rounding aside).

test("takes no settings argument", () => {
  assert.equal(presentUsage.length, 1);
});

test("returns the idle view for a missing status", () => {
  assert.deepEqual(presentUsage(), IDLE_VIEW);
  assert.deepEqual(presentUsage(null), IDLE_VIEW);
  assert.deepEqual(presentUsage(0), IDLE_VIEW);
  assert.deepEqual(presentUsage(""), IDLE_VIEW);
});

test("maps every unavailable reason to one centred message and an empty header", () => {
  const expected = {
    not_configured: "ADD API KEY",
    unauthorized: "AUTH ERROR",
    forbidden: "FORBIDDEN",
    rate_limited: "RATE LIMIT",
    timeout: "TIMEOUT",
    network: "NETWORK",
    malformed_response: "BAD DATA",
    usage_unavailable: "NO USAGE",
    credits_unavailable: "NO CREDITS",
    frozen: "FROZEN",
    request_failed: "API ERROR",
  };
  for (const [reason, message] of Object.entries(expected)) {
    assert.deepEqual(presentUsage({ kind: "unavailable", reason }), {
      state: 3,
      header: "",
      rows: [],
      message,
      footer: "",
    });
  }
});

test("falls back to the API error message for an unknown or absent reason", () => {
  for (const status of [
    { kind: "unavailable", reason: "unexpected_reason" },
    { kind: "unavailable" },
    { kind: "unavailable", reason: "toString" },
    {},
    { kind: "idle" },
  ]) {
    assert.deepEqual(presentUsage(status), { state: 3, header: "", rows: [], message: "API ERROR", footer: "" });
  }
});

test("presents the live figures with the frozen shape", () => {
  const view = presentUsage(liveStatus());

  assert.deepEqual(Object.keys(view), ["state", "header", "rows", "message", "footer"]);
  assert.equal(view.state, 1);
  assert.equal(view.header, "NaN - 30%");
  assert.equal(view.message, null);
  assert.equal(view.footer, "RESET DEC 12 - 9808");
  assert.deepEqual(
    view.rows.map((row) => row.modelId),
    ["deepseek-v4-pro", "glm5.3-flash", "deepseek-v4-flash"],
  );
  assert.deepEqual(Object.keys(view.rows[0]), ["modelId", "label", "percent", "credits", "planPercent"]);
  assert.equal(view.rows[0].label, "deepseek pro");
  assert.equal(view.rows[0].credits, 2647.2);
  // The exact plan percentage drives the bar and the colour band.
  assert.ok(Math.abs(view.rows[0].planPercent - 2647.2 / 14000 * 100) < 1e-9);
  assert.ok(Math.abs(view.rows[1].planPercent - 933.5 / 14000 * 100) < 1e-9);
  assert.ok(Math.abs(view.rows[2].planPercent - 603.7 / 14000 * 100) < 1e-9);
  // The pinned rounded plan percentages from the live response.
  assert.equal(Math.round(view.rows[0].planPercent * 100) / 100, 18.91);
  assert.equal(Math.round(view.rows[1].planPercent * 100) / 100, 6.67);
  assert.equal(Math.round(view.rows[2].planPercent * 100) / 100, 4.31);
  // The displayed percentage is the rounded plan percentage, so the rows add up
  // to the header's used percentage.
  assert.deepEqual(
    view.rows.map((row) => row.percent),
    [19, 7, 4],
  );
});

test("always shows the top three models by credits and ignores a stored selection", () => {
  const status = liveStatus({
    models: [
      { id: "glm5.3", credits: 7.8 },
      { id: "qwen4-max", credits: 50 },
      { id: "glm5.3-flash", credits: 10 },
      { id: "deepseek-v4-flash", credits: 40 },
    ],
  });

  for (const settings of [
    undefined,
    {},
    { nanApiKey: "configured-value" },
    { nanApiKey: "configured-value", selectedModels: ["glm5.3-flash", "glm5.3"] },
  ]) {
    const view = presentUsage(status, settings);
    assert.deepEqual(
      view.rows.map((row) => row.modelId),
      ["qwen4-max", "deepseek-v4-flash", "glm5.3-flash"],
      `settings = ${JSON.stringify(settings)}`,
    );
    assert.deepEqual(
      view.rows.map((row) => row.label),
      ["qwen4 max", "deepseek v4", "glm5.3 flash"],
    );
  }
});

test("sorts by descending credits and keeps source order on ties", () => {
  const ordered = presentUsage(liveStatus({
    models: [
      { id: "small", credits: 1 },
      { id: "large", credits: 100 },
      { id: "middle", credits: 50 },
    ],
  }));
  assert.deepEqual(
    ordered.rows.map((row) => row.modelId),
    ["large", "middle", "small"],
  );

  const tied = presentUsage(liveStatus({
    models: [
      { id: "a", credits: 10 },
      { id: "b", credits: 10 },
      { id: "c", credits: 10 },
      { id: "d", credits: 10 },
    ],
  }));
  assert.deepEqual(
    tied.rows.map((row) => row.modelId),
    ["a", "b", "c"],
  );
});

test("rounds the header percentage and clamps it to the display range", () => {
  const over = presentUsage(liveStatus({ used: 20000, models: [{ id: "glm5.3", credits: 7.8 }] }));
  assert.equal(over.header, "NaN - 100%");

  const none = presentUsage(liveStatus({ used: 0 }));
  assert.equal(none.header, "NaN - 0%");

  const rounding = presentUsage(liveStatus({ used: 5, allowance: 1000, models: [{ id: "glm5.3", credits: 7.8 }] }));
  assert.equal(rounding.header, "NaN - 1%");
});

test("renders a freshly renewed period as three green rows that add up to the header", () => {
  const view = presentUsage(liveStatus({
    allowance: 14000,
    used: 2,
    remaining: 13998,
    models: [
      { id: "deepseek-v4-pro", credits: 2 },
      { id: "glm5.3-flash", credits: 0 },
      { id: "deepseek-v4-flash", credits: 0 },
      { id: "glm5.3", credits: 0 },
    ],
  }));

  assert.equal(view.state, 1);
  assert.equal(view.header, "NaN - 0%");
  assert.equal(view.footer, "RESET DEC 12 - 13998");
  assert.deepEqual(
    view.rows.map((row) => row.modelId),
    ["deepseek-v4-pro", "glm5.3-flash", "deepseek-v4-flash"],
  );
  // The zero-credit models keep the three-row layout on a fresh period.
  assert.deepEqual(view.rows.map((row) => row.credits), [2, 0, 0]);
  assert.deepEqual(view.rows.map((row) => row.percent), [0, 0, 0]);
  assert.ok(Math.abs(view.rows[0].planPercent - 2 / 14000 * 100) < 1e-9);
  assert.equal(view.rows[1].planPercent, 0);
  assert.equal(view.rows[2].planPercent, 0);
});

// A model's plan percentage can only reach the display range when its credits
// approach the whole allowance, and the denominator no longer depends on the
// period total.
test("clamps the displayed plan percentage to the display range", () => {
  // 999.9 of a 1000-credit allowance rounds to 100.
  const dominant = presentUsage(liveStatus({
    allowance: 1000,
    models: [{ id: "m", credits: 999.9 }, { id: "n", credits: 0.05 }],
  }));
  assert.equal(dominant.rows[0].percent, 100);
  assert.equal(dominant.rows[1].percent, 0);

  const boundary = presentUsage(liveStatus({
    allowance: 1000,
    models: [{ id: "m", credits: 999.95 }, { id: "n", credits: 0.05 }],
  }));
  assert.equal(boundary.rows[0].percent, 100);
});

test("shows only the models the payload carries when there are fewer than three", () => {
  const view = presentUsage(liveStatus({ models: [{ id: "a", credits: 5 }, { id: "b", credits: 3 }] }));
  assert.deepEqual(
    view.rows.map((row) => row.modelId),
    ["a", "b"],
  );
});

test("leaves the header empty when the allowance or used figure is unusable", () => {
  const noUsed = presentUsage(liveStatus({ used: "10" }));
  assert.equal(noUsed.header, "");

  const noAllowance = presentUsage(liveStatus({ allowance: 0 }));
  assert.equal(noAllowance.header, "");

  const noStatusFields = presentUsage({ kind: "usage", models: [{ id: "glm5.3", credits: 7.8 }] });
  assert.equal(noStatusFields.header, "");
});

test("warns at exactly ten percent remaining of the allowance", () => {
  const boundary = presentUsage(liveStatus({ allowance: 1000, remaining: 100 }));
  assert.equal(boundary.state, 2);

  const justAbove = presentUsage(liveStatus({ allowance: 1000, remaining: 100.001 }));
  assert.equal(justAbove.state, 1);

  const below = presentUsage(liveStatus({ allowance: 1000, remaining: 95 }));
  assert.equal(below.state, 2);

  const exhausted = presentUsage(liveStatus({ allowance: 1000, remaining: 0 }));
  assert.equal(exhausted.state, 2);
});

test("does not warn when the remaining figure is unknown", () => {
  const view = presentUsage(liveStatus({ remaining: null }));
  assert.equal(view.state, 1);
  assert.equal(view.footer, "");
});

test("derives the footer from the period end and the remaining credits", () => {
  assert.equal(presentUsage(liveStatus()).footer, "RESET DEC 12 - 9808");
  assert.equal(presentUsage(liveStatus({ remaining: 9807.5 })).footer, "RESET DEC 12 - 9808");
  assert.equal(presentUsage(liveStatus({ remaining: 9807.4 })).footer, "RESET DEC 12 - 9807");
  assert.equal(presentUsage(liveStatus({ periodEnd: "2026-10-15" })).footer, "RESET OCT 15 - 9808");
});

test("falls back to the remaining figure alone when the period end is unparsable", () => {
  for (const periodEnd of [null, undefined, "", "not-a-date", "2026-13-01", "31/12/2026", 20261212]) {
    const view = presentUsage(liveStatus({ periodEnd }));
    assert.equal(view.footer, "9808 LEFT", `periodEnd = ${periodEnd}`);
    assert.equal(view.state, 1);
  }
});

test("leaves the footer empty when no figure is available", () => {
  const unparsable = presentUsage(liveStatus({ remaining: null, periodEnd: "not-a-date" }));
  assert.equal(unparsable.footer, "");

  const parsable = presentUsage(liveStatus({ remaining: null }));
  assert.equal(parsable.footer, "");

  const noFields = presentUsage({ kind: "usage", models: [{ id: "glm5.3", credits: 7.8 }] });
  assert.equal(noFields.footer, "");
});

test("filters models without a drawable credit figure before sorting and keeps zero", () => {
  const status = liveStatus({
    models: [
      { id: "zero", credits: 0 },
      { id: "negative", credits: -1 },
      { id: "not-a-number", credits: Number.NaN },
      { id: "absent", credits: null },
      { id: "glm5.3", credits: 30 },
      { id: "kimi-k3.1-pro", credits: 10 },
      { id: "qwen4-max", credits: 20 },
    ],
  });

  const view = presentUsage(status);
  assert.deepEqual(
    view.rows.map((row) => row.modelId),
    ["glm5.3", "qwen4-max", "kimi-k3.1-pro"],
  );
  assert.equal(view.state, 1);
  assert.equal(view.rows.map((row) => row.credits).includes(0), false);
});

test("returns the usage unavailable view when no model is drawable", () => {
  for (const models of [
    [],
    undefined,
    null,
    "models",
    [{ id: "negative", credits: -1 }],
    [{ id: "absent", credits: null }],
    [{ id: "not-a-number", credits: Number.NaN }],
  ]) {
    const view = presentUsage(liveStatus({ models }));
    assert.deepEqual(view, { state: 3, header: "", rows: [], message: "NO USAGE", footer: "" });
  }

  const emptyStatus = presentUsage({ kind: "usage", periodEnd: "2026-12-12", remaining: 9807.9 });
  assert.deepEqual(emptyStatus, { state: 3, header: "", rows: [], message: "NO USAGE", footer: "" });
});

test("leaves the footer empty in the usage unavailable view even when a period end exists", () => {
  assert.deepEqual(presentUsage(liveStatus({ models: [] })), {
    state: 3,
    header: "",
    rows: [],
    message: "NO USAGE",
    footer: "",
  });
});

test("labels the known models and falls back to the raw id", () => {
  assert.deepEqual(MODEL_LABELS, {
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

  const status = liveStatus({
    models: [
      { id: "glm5.3-flash", credits: 30 },
      { id: "mimo-v2.6-flash", credits: 20 },
      { id: "qwen3.8-flash", credits: 10 },
      { id: "glm5.4-experimental", credits: 5 },
    ],
  });
  assert.deepEqual(
    presentUsage(status).rows.map((row) => row.label),
    ["glm5.3 flash", "mimo 2.6", "qwen 3.8"],
  );

  const unknown = presentUsage(liveStatus({ models: [{ id: "glm5.4-experimental", credits: 5 }] }));
  assert.equal(unknown.rows[0].label, "glm5.4-experimental");
  assert.equal(unknown.rows[0].modelId, "glm5.4-experimental");
});

test("never throws for an arbitrary status", () => {
  for (const status of [
    undefined,
    null,
    0,
    "",
    [],
    { kind: "usage" },
    { kind: "usage", models: "glm5.3" },
    { kind: "usage", models: [null, 42, {}, { id: "no-credits" }, { id: "glm5.3", credits: 10 }] },
    { kind: "usage", allowance: 0, used: -5, remaining: "none", models: [] },
  ]) {
    assert.doesNotThrow(() => presentUsage(status));
  }
});

test("formats the reset day in en-US and UTC without local zone drift", () => {
  assert.equal(formatResetDay("2026-09-30"), "RESET SEP 30");
  assert.equal(formatResetDay("2026-09-30T00:00:00Z"), "RESET SEP 30");
  assert.equal(formatResetDay("2026-10-01T00:00:00Z"), "RESET OCT 1");
  // 22:30Z is already the next calendar day in every zone east of UTC+1:30 and
  // 01:30Z is still the previous day west of UTC-1:30, so together they pin the
  // UTC calendar whatever TZ the machine runs in.
  assert.equal(formatResetDay("2026-09-30T22:30:00Z"), "RESET SEP 30");
  assert.equal(formatResetDay("2026-10-01T01:30:00Z"), "RESET OCT 1");

  for (const value of [null, undefined, "", "not-a-date", "2026-13-01", "31/12/2026"]) {
    assert.equal(formatResetDay(value), "");
  }
});
