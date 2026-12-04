// Theme picker: Light, Match my device, Dark. The inline script in index.html
// sets the first paint; this wires the three buttons. No pick stored means device.
const KEY = "openrouter-agent-demo-theme";
const root = document.documentElement;
const dark = matchMedia("(prefers-color-scheme: dark)");
const buttons = {
  light: document.querySelector('[aria-label="Color theme"] [aria-label="Light"]'),
  device: document.querySelector('[aria-label="Color theme"] [aria-label="Match my device"]'),
  dark: document.querySelector('[aria-label="Color theme"] [aria-label="Dark"]'),
};

function apply() {
  const stored = localStorage.getItem(KEY);
  const pick = stored === "light" || stored === "dark" ? stored : "device";
  root.dataset.theme = pick === "device" ? (dark.matches ? "dark" : "light") : pick;
  for (const [name, button] of Object.entries(buttons)) {
    button.setAttribute("aria-pressed", String(name === pick));
  }
}

for (const [name, button] of Object.entries(buttons)) {
  button.addEventListener("click", () => {
    if (name === "device") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, name);
    apply();
  });
}
dark.addEventListener("change", apply);
apply();
