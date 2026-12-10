const assert = require("node:assert/strict");
const test = require("node:test");
const {
  DEFAULT_SETTINGS,
  normalizeSettings,
} = require("../src/plugin/settings.js");

const EMPTY = { nanApiKey: "" };

test("defaults an undefined, null, non-object or empty value", () => {
  assert.deepEqual(normalizeSettings(), EMPTY);
  assert.deepEqual(normalizeSettings(undefined), EMPTY);
  assert.deepEqual(normalizeSettings(null), EMPTY);
  assert.deepEqual(normalizeSettings({}), EMPTY);
  assert.deepEqual(normalizeSettings(42), EMPTY);
  assert.deepEqual(normalizeSettings("settings"), EMPTY);
  assert.deepEqual(normalizeSettings(true), EMPTY);
  assert.deepEqual(normalizeSettings([]), EMPTY);
});

test("matches the exported default settings", () => {
  assert.deepEqual(normalizeSettings(), DEFAULT_SETTINGS);
  assert.equal(DEFAULT_SETTINGS.nanApiKey, "");
  // selectedModels no longer exists: the top three are chosen automatically.
  assert.equal("selectedModels" in DEFAULT_SETTINGS, false);
});

test("carries exactly the api key and drops selectedModels from an old install", () => {
  assert.deepEqual(normalizeSettings({ nanApiKey: " key " }), { nanApiKey: "key" });

  const oldInstall = { nanApiKey: " key ", selectedModels: ["glm5.3", "deepseek-v4-pro"] };
  const normalized = normalizeSettings(oldInstall);
  assert.deepEqual(normalized, { nanApiKey: "key" });
  assert.deepEqual(Object.keys(normalized), ["nanApiKey"]);
  assert.equal("selectedModels" in normalized, false);
});

test("keeps a selectedModels-only payload from an old install as the empty settings", () => {
  assert.deepEqual(normalizeSettings({ selectedModels: ["glm5.3"] }), EMPTY);
  for (const selectedModels of [null, 42, "glm5.3", {}, ["glm5.3"]]) {
    assert.deepEqual(normalizeSettings({ selectedModels }), EMPTY, `selectedModels = ${JSON.stringify(selectedModels)}`);
  }
});

test("trims the api key and rejects a non-string one", () => {
  assert.equal(normalizeSettings({ nanApiKey: "  nan-secret  " }).nanApiKey, "nan-secret");
  assert.equal(normalizeSettings({ nanApiKey: "\t nan-secret\n" }).nanApiKey, "nan-secret");
  assert.equal(normalizeSettings({ nanApiKey: "   " }).nanApiKey, "");
  assert.equal(normalizeSettings({ nanApiKey: "" }).nanApiKey, "");

  for (const nanApiKey of [null, undefined, 42, {}, [], true, () => {}]) {
    assert.equal(normalizeSettings({ nanApiKey }).nanApiKey, "");
  }
});

test("does not mutate the caller value or the shared default", () => {
  const input = { nanApiKey: " key ", selectedModels: ["glm5.3", "glm5.3"] };
  const result = normalizeSettings(input);

  assert.deepEqual(input, { nanApiKey: " key ", selectedModels: ["glm5.3", "glm5.3"] });
  assert.deepEqual(DEFAULT_SETTINGS, { nanApiKey: "" });
  assert.notEqual(result.nanApiKey, input.nanApiKey);
});

test("freezes the default settings against mutation", () => {
  assert.equal(Object.isFrozen(DEFAULT_SETTINGS), true);

  DEFAULT_SETTINGS.nanApiKey = "leaked";
  assert.equal(DEFAULT_SETTINGS.nanApiKey, "");
  assert.deepEqual(DEFAULT_SETTINGS, { nanApiKey: "" });
});

test("returns a fresh object on every call", () => {
  const first = normalizeSettings({ nanApiKey: "key" });
  const second = normalizeSettings({ nanApiKey: "key" });

  assert.notEqual(first, second);
  assert.deepEqual(first, second);

  first.nanApiKey = "mutated";
  assert.equal(second.nanApiKey, "key");
});
