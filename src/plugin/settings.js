const DEFAULT_SETTINGS = Object.freeze({ nanApiKey: "" });

// The api key is the only setting. The top three models are chosen from the
// period's consumption, so an incoming `selectedModels` from an old install is
// accepted and dropped by building a fresh object with the key alone.
function normalizeSettings(value = {}) {
  return {
    nanApiKey: typeof value?.nanApiKey === "string" ? value.nanApiKey.trim() : "",
  };
}

module.exports = { DEFAULT_SETTINGS, normalizeSettings };
