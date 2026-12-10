const ACTION_UUID = "com.ulanzi.ulanzistudio.nanusage.usage";
const form = document.querySelector("#settings");
const status = document.querySelector("#status");
const keyStatus = document.querySelector("#key-status");
const clearKey = document.querySelector("#clear-key");
let settings = { nanApiKey: "" };

$UD.on("connected", () => { status.textContent = "Settings are stored with this key."; });
for (const event of ["add", "paramfromapp", "didReceiveSettings"]) {
  $UD.on(event, (message) => {
    const incoming = message.param || message.settings;
    if (!incoming) return;
    settings = { nanApiKey: typeof incoming.nanApiKey === "string" ? incoming.nanApiKey : settings.nanApiKey };
    applySettings();
  });
}
form.addEventListener("change", () => saveSettings());
clearKey.addEventListener("click", () => {
  settings.nanApiKey = "";
  form.elements.nanApiKey.value = "";
  saveSettings(true);
  status.textContent = "Saved key cleared.";
});

function saveSettings(clearing = false) {
  const enteredKey = form.elements.nanApiKey.value.trim();
  settings = {
    ...settings,
    nanApiKey: clearing ? "" : enteredKey || settings.nanApiKey,
  };
  $UD.sendParamFromPlugin(settings);
  form.elements.nanApiKey.value = "";
  renderKeyStatus();
  if (!clearing) status.textContent = "Saved. Press the key to refresh.";
}

function applySettings() {
  form.elements.nanApiKey.value = "";
  renderKeyStatus();
}

function renderKeyStatus() {
  keyStatus.textContent = settings.nanApiKey ? "NaN API key configured (masked)." : "No NaN API key configured.";
}

$UD.connect(ACTION_UUID);
