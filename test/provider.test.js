const assert = require("node:assert/strict");
const test = require("node:test");
const {
  NAN_USAGE_URL,
  REQUEST_TIMEOUT_MS,
  NanUsageProvider,
  normalizeUsageResult,
} = require("../src/plugin/nan-usage-provider.js");

const RESULT_KEYS = [
  "kind",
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

const UNAVAILABLE = { kind: "unavailable", reason: "usage_unavailable" };
const MALFORMED = { kind: "unavailable", reason: "malformed_response" };
const CREDITS_UNAVAILABLE = { kind: "unavailable", reason: "credits_unavailable" };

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
  return {
    data: [],
    totals: { by_model: [{ model: "deepseek-v4-pro", credits: 2647.2 }] },
    credits: creditsBlock(),
    ...overrides,
  };
}

function jsonResponse(status, payload) {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => payload,
  };
}

function captureFetch(response) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return response;
  };
  return { fetchImpl, calls };
}

// The credits fallback issues a second, differently parameterized request, so the
// stub returns the responses in order and keeps every call for inspection.
function captureFetchSequence(responses) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return responses[Math.min(calls.length - 1, responses.length - 1)];
  };
  return { fetchImpl, calls };
}

test("exports the documented endpoint and the ten second timeout", () => {
  assert.equal(NAN_USAGE_URL, "https://api.nan.builders/v1/usage?limit=1");
  assert.equal(REQUEST_TIMEOUT_MS, 10000);
});

test("treats a blank, whitespace-only or non-string key as not configured", async () => {
  for (const key of ["", "   ", "\t\n", null, undefined, 42, {}, [], true]) {
    const { fetchImpl, calls } = captureFetch(jsonResponse(200, usagePayload()));
    const provider = new NanUsageProvider(key, fetchImpl);

    assert.deepEqual(await provider.getUsage(), { kind: "unavailable", reason: "not_configured" });
    assert.equal(calls.length, 0);
  }
});

test("treats a missing fetch implementation as a network failure", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = undefined;
    const provider = new NanUsageProvider("nan-key");

    assert.deepEqual(await provider.getUsage(), { kind: "unavailable", reason: "network" });
  } finally {
    globalThis.fetch = original;
  }
});

test("treats a non-function fetch implementation as a network failure", async () => {
  for (const fetchImpl of [null, 0, "", "fetch", {}, [], true]) {
    const provider = new NanUsageProvider("nan-key", fetchImpl);

    assert.deepEqual(await provider.getUsage(), { kind: "unavailable", reason: "network" });
  }
});

test("requests the usage endpoint with the trimmed bearer key", async () => {
  const { fetchImpl, calls } = captureFetch(jsonResponse(200, usagePayload()));
  const provider = new NanUsageProvider("  nan-secret  ", fetchImpl);
  const result = await provider.getUsage();

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, NAN_USAGE_URL);
  assert.equal(calls[0].options.method, "GET");
  assert.deepEqual(calls[0].options.headers, {
    Accept: "application/json",
    Authorization: "Bearer nan-secret",
  });
  assert.notEqual(calls[0].options.signal, undefined);
  assert.ok(calls[0].options.signal instanceof AbortSignal);
  assert.equal(result.kind, "usage");
});

test("maps a successful response with model_limits to a usage result", async () => {
  const { fetchImpl, calls } = captureFetch(jsonResponse(200, usagePayload()));
  const provider = new NanUsageProvider("nan-key", fetchImpl);
  const result = await provider.getUsage();

  assert.equal(calls.length, 1, "a usable model_limits block needs no fallback request");
  assert.deepEqual(Object.keys(result), RESULT_KEYS);
  assert.equal(result.periodStart, "2026-11-12");
  assert.equal(result.periodEnd, "2026-12-12");
  assert.equal(result.allowance, 14000);
  assert.equal(result.used, 4192.1);
  assert.equal(result.remaining, 9807.9);
  assert.equal(result.packCredits, 0);
  assert.equal(result.frozen, false);
  assert.deepEqual(
    result.models.map((model) => model.id),
    ["deepseek-v4-pro", "glm5.3-flash", "deepseek-v4-flash", "glm5.3"],
  );
  assert.deepEqual(Object.keys(result.models[0]), MODEL_KEYS);
  assert.equal(result.models[0].credits, 2647.2);
});

test("keeps zero-credit models from model_limits", async () => {
  const payload = usagePayload({
    credits: creditsBlock({
      model_limits: [
        { model: "glm5.3-flash", used_credits: 933.5 },
        { model: "qwen3.8-flash", used_credits: 0 },
      ],
    }),
  });
  const { fetchImpl } = captureFetch(jsonResponse(200, payload));
  const provider = new NanUsageProvider("nan-key", fetchImpl);
  const result = await provider.getUsage();

  assert.deepEqual(
    result.models.map((model) => model.id),
    ["glm5.3-flash", "qwen3.8-flash"],
  );
  assert.equal(result.models[1].credits, 0);
});

test("maps the authentication and throttling statuses to their reasons", async () => {
  const cases = [
    [401, "unauthorized"],
    [403, "forbidden"],
    [429, "rate_limited"],
  ];

  for (const [status, reason] of cases) {
    const { fetchImpl, calls } = captureFetch(jsonResponse(status, {}));
    const provider = new NanUsageProvider("nan-key", fetchImpl);

    assert.deepEqual(await provider.getUsage(), { kind: "unavailable", reason });
    assert.equal(calls.length, 1);
  }
});

test("maps every other non-ok status to request_failed", async () => {
  for (const status of [400, 404, 405, 422, 500, 502, 503]) {
    const { fetchImpl } = captureFetch(jsonResponse(status, usagePayload()));
    const provider = new NanUsageProvider("nan-key", fetchImpl);

    assert.deepEqual(await provider.getUsage(), { kind: "unavailable", reason: "request_failed" });
  }
});

test("maps an unparseable body to malformed_response", async () => {
  const response = {
    status: 200,
    ok: true,
    json: async () => {
      throw new SyntaxError("Unexpected token < in JSON");
    },
  };
  const provider = new NanUsageProvider("nan-key", captureFetch(response).fetchImpl);

  assert.deepEqual(await provider.getUsage(), MALFORMED);
});

test("maps a non-object payload to malformed_response", async () => {
  for (const payload of [null, undefined, 42, "usage", true, []]) {
    const { fetchImpl } = captureFetch(jsonResponse(200, payload));
    const provider = new NanUsageProvider("nan-key", fetchImpl);

    assert.deepEqual(await provider.getUsage(), MALFORMED);
  }
});

test("maps a payload without a usable credits block to credits_unavailable", async () => {
  const cases = [
    {},
    { credits: null },
    { credits: 42 },
    { credits: "credits" },
    { credits: [] },
    usagePayload({ credits: creditsBlock({ allowance: 0 }) }),
    usagePayload({ credits: creditsBlock({ used: -1 }) }),
    usagePayload({ credits: creditsBlock({ remaining: "10" }) }),
  ];

  for (const payload of cases) {
    const { fetchImpl, calls } = captureFetch(jsonResponse(200, payload));
    const provider = new NanUsageProvider("nan-key", fetchImpl);

    assert.deepEqual(await provider.getUsage(), CREDITS_UNAVAILABLE);
    assert.equal(calls.length, 1);
  }
});

test("maps a frozen subscription to unavailable without a fallback request", async () => {
  const { fetchImpl, calls } = captureFetch(
    jsonResponse(200, usagePayload({ credits: creditsBlock({ frozen: true, model_limits: [] }) })),
  );
  const provider = new NanUsageProvider("nan-key", fetchImpl);

  assert.deepEqual(await provider.getUsage(), { kind: "unavailable", reason: "frozen" });
  assert.equal(calls.length, 1);
});

test("falls back to a dated totals request when model_limits is missing", async () => {
  const first = usagePayload({ credits: creditsBlock({ model_limits: undefined }) });
  const second = jsonResponse(200, { totals: { by_model: [{ model: "glm5.3-flash", credits: 933.5 }] } });
  const { fetchImpl, calls } = captureFetchSequence([jsonResponse(200, first), second]);
  const provider = new NanUsageProvider("nan-key", fetchImpl);
  const result = await provider.getUsage();

  assert.equal(calls.length, 2);
  assert.equal(calls[1].options.method, "GET");
  assert.deepEqual(calls[1].options.headers, {
    Accept: "application/json",
    Authorization: "Bearer nan-key",
  });
  assert.ok(calls[1].options.signal instanceof AbortSignal);
  assert.match(calls[1].url, /^https:\/\/api\.nan\.builders\/v1\/usage\?/);
  assert.match(calls[1].url, /start_date=2026-11-12/);
  assert.match(calls[1].url, /end_date=\d{4}-\d{2}-\d{2}/);
  assert.match(calls[1].url, /limit=1/);

  assert.equal(result.kind, "usage");
  assert.equal(result.periodStart, "2026-11-12");
  assert.equal(result.allowance, 14000);
  assert.deepEqual(result.models, [{ id: "glm5.3-flash", credits: 933.5 }]);
});

test("falls back when model_limits yields no usable model", async () => {
  const first = usagePayload({
    credits: creditsBlock({ model_limits: [null, 42, {}, { model: "" }, { model: "hy4" }, { model: "kimi-k3.1-pro", used_credits: "9" }] }),
  });
  const second = jsonResponse(200, { totals: { by_model: [{ model: "deepseek-v4-pro", credits: 2647.2 }] } });
  const { fetchImpl, calls } = captureFetchSequence([jsonResponse(200, first), second]);
  const provider = new NanUsageProvider("nan-key", fetchImpl);
  const result = await provider.getUsage();

  assert.equal(calls.length, 2);
  assert.deepEqual(result.models, [{ id: "deepseek-v4-pro", credits: 2647.2 }]);
});

test("uses the first response's totals.by_model when the fallback yields nothing", async () => {
  const first = usagePayload({ credits: creditsBlock({ model_limits: undefined }) });
  const second = jsonResponse(200, { totals: { by_model: [] } });
  const { fetchImpl, calls } = captureFetchSequence([jsonResponse(200, first), second]);
  const provider = new NanUsageProvider("nan-key", fetchImpl);
  const result = await provider.getUsage();

  assert.equal(calls.length, 2);
  assert.equal(result.kind, "usage");
  assert.deepEqual(result.models, [{ id: "deepseek-v4-pro", credits: 2647.2 }]);
});

test("skips unusable totals entries, trims ids and ignores repeats", async () => {
  const first = usagePayload({
    credits: creditsBlock({ model_limits: undefined }),
    totals: {
      by_model: [
        null,
        42,
        {},
        { model: "" },
        { model: "  deepseek-v4-pro  ", credits: 2647.2 },
        { model: "deepseek-v4-pro", credits: 9 },
        { model: "glm5.3-flash" },
        { model: "glm5.3", credits: Number.NaN },
      ],
    },
  });
  const second = jsonResponse(200, { totals: { by_model: [] } });
  const { fetchImpl } = captureFetchSequence([jsonResponse(200, first), second]);
  const provider = new NanUsageProvider("nan-key", fetchImpl);
  const result = await provider.getUsage();

  assert.deepEqual(result.models, [{ id: "deepseek-v4-pro", credits: 2647.2 }]);
});

test("reports usage_unavailable when neither model_limits nor the totals routes yield models", async () => {
  const payload = usagePayload({
    credits: creditsBlock({ model_limits: [] }),
    totals: { by_model: [] },
  });
  const { fetchImpl, calls } = captureFetchSequence([
    jsonResponse(200, payload),
    jsonResponse(200, { totals: { by_model: [] } }),
  ]);
  const provider = new NanUsageProvider("nan-key", fetchImpl);

  assert.deepEqual(await provider.getUsage(), UNAVAILABLE);
  assert.equal(calls.length, 2);
});

test("a usable credits block without model_limits falls back before reporting usage_unavailable", async () => {
  const payload = { credits: creditsBlock({ model_limits: undefined }) };
  const { fetchImpl, calls } = captureFetchSequence([
    jsonResponse(200, payload),
    jsonResponse(200, { totals: { by_model: [] } }),
  ]);
  const provider = new NanUsageProvider("nan-key", fetchImpl);

  assert.deepEqual(await provider.getUsage(), UNAVAILABLE);
  assert.equal(calls.length, 2);
});

test("treats a failing fallback request as no data, not an error", async () => {
  const payload = usagePayload({ credits: creditsBlock({ model_limits: undefined }), totals: { by_model: [] } });
  const seconds = [
    jsonResponse(500, {}),
    { status: 200, ok: true, json: async () => { throw new SyntaxError("bad"); } },
    null,
  ];

  for (const second of seconds) {
    const { fetchImpl } = captureFetchSequence([jsonResponse(200, payload), second]);
    const provider = new NanUsageProvider("nan-key", fetchImpl);

    assert.deepEqual(await provider.getUsage(), UNAVAILABLE);
  }
});

test("uses the first response's totals when the fallback fetch throws", async () => {
  const payload = usagePayload({ credits: creditsBlock({ model_limits: undefined }) });
  let call = 0;
  const fetchImpl = async () => {
    call += 1;
    if (call === 1) return jsonResponse(200, payload);
    throw new Error("socket hang up");
  };
  const provider = new NanUsageProvider("nan-key", fetchImpl);
  const result = await provider.getUsage();

  assert.equal(call, 2);
  assert.equal(result.kind, "usage");
  assert.deepEqual(result.models, [{ id: "deepseek-v4-pro", credits: 2647.2 }]);
});

test("omits start_date from the fallback when the period start is unknown", async () => {
  const first = usagePayload({ credits: creditsBlock({ model_limits: undefined, period_start: "" }) });
  const second = jsonResponse(200, { totals: { by_model: [{ model: "glm5.3", credits: 7.8 }] } });
  const { fetchImpl, calls } = captureFetchSequence([jsonResponse(200, first), second]);
  const provider = new NanUsageProvider("nan-key", fetchImpl);
  const result = await provider.getUsage();

  assert.equal(calls.length, 2);
  assert.match(calls[1].url, /end_date=\d{4}-\d{2}-\d{2}/);
  assert.equal(calls[1].url.includes("start_date"), false);
  assert.deepEqual(result.models, [{ id: "glm5.3", credits: 7.8 }]);
});

test("maps a timed out fetch to timeout", async () => {
  const fetchImpl = async () => {
    const error = new Error("The operation was aborted due to timeout");
    error.name = "TimeoutError";
    throw error;
  };
  const provider = new NanUsageProvider("nan-key", fetchImpl);

  assert.deepEqual(await provider.getUsage(), { kind: "unavailable", reason: "timeout" });
});

test("maps any other thrown fetch to network", async () => {
  const throws = [
    () => {
      throw new Error("socket hang up");
    },
    () => {
      throw new TypeError("fetch failed");
    },
    () => {
      const error = new Error("aborted");
      error.name = "AbortError";
      throw error;
    },
    () => {
      throw "plain string";
    },
    () => {
      throw undefined;
    },
  ];

  for (const throwing of throws) {
    const provider = new NanUsageProvider("nan-key", async () => throwing());

    assert.deepEqual(await provider.getUsage(), { kind: "unavailable", reason: "network" });
  }
});

test("never rejects for an arbitrary fetch outcome", async () => {
  const outcomes = [
    jsonResponse(200, usagePayload()),
    jsonResponse(401, {}),
    {
      status: 200,
      ok: true,
      json: async () => {
        throw new Error("bad body");
      },
    },
  ];

  for (const response of outcomes) {
    const provider = new NanUsageProvider("nan-key", captureFetch(response).fetchImpl);
    await assert.doesNotReject(() => provider.getUsage());
  }

  const throwing = new NanUsageProvider("nan-key", async () => {
    throw new Error("boom");
  });
  await assert.doesNotReject(() => throwing.getUsage());
});

test("maps payloads on the exported mapper directly", () => {
  assert.deepEqual(normalizeUsageResult(usagePayload()).kind, "usage");
  assert.deepEqual(normalizeUsageResult([]), MALFORMED);
  assert.deepEqual(normalizeUsageResult(null), MALFORMED);
  assert.deepEqual(normalizeUsageResult(42), MALFORMED);
  assert.deepEqual(normalizeUsageResult({}), CREDITS_UNAVAILABLE);
  assert.deepEqual(normalizeUsageResult(usagePayload({ credits: null })), CREDITS_UNAVAILABLE);
  assert.deepEqual(
    normalizeUsageResult(usagePayload({ credits: creditsBlock({ frozen: true }) })),
    { kind: "unavailable", reason: "frozen" },
  );
  assert.deepEqual(normalizeUsageResult(usagePayload({ credits: creditsBlock({ model_limits: [] }) })), UNAVAILABLE);
  assert.deepEqual(
    normalizeUsageResult(usagePayload({ credits: creditsBlock({ model_limits: [] }) }), [
      { id: "glm5.3", credits: 7.8 },
    ]),
    { ...normalizeUsageResult(usagePayload()), models: [{ id: "glm5.3", credits: 7.8 }] },
  );
});
