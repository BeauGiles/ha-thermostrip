const test = require("node:test"), assert = require("node:assert/strict");
const { setup, climate, has } = require("./helpers");

const make = (config = {}, state = climate(), more = {}) => {
  const t = setup();
  t.house.states = { "climate.x": state, "switch.d": { state: "on", attributes: { friendly_name: "Downstairs" } }, ...more };
  t.card = t.add("thermostrip-card", { entity: "climate.x", status: { show: true }, zones: { zones: ["switch.d"] }, ...config });
  t.wrap = (name) => t.card.shadowRoot.querySelector(`[data-part=${name}]`);
  t.part = (name) => t.wrap(name).firstElementChild.shadowRoot;
  t.btn = (name, v) => [...t.part(name).querySelectorAll("button")].find((b) => (b.dataset.value || b.dataset.id) === v);
  t.line = () => t.part("status").querySelector(".line span").textContent;
  t.plus = () => t.part("slider").querySelector(".plus").click();
  t.swipe = (last, x) => { for (const type of ["pointerdown", last]) t.part("slider").querySelector(".bar").dispatchEvent(new t.w.MouseEvent(type, { clientX: x, bubbles: true })); };
  return t;
};

test("a mode waits until the unit confirms it", async () => {
  const t = make();
  t.btn("modes", "heat").click();
  assert(has(t.btn("modes", "heat"), "wait") && !has(t.btn("modes", "heat"), "on"));
  assert(has(t.btn("modes", "cool"), "leaving"));
  assert.equal(t.line(), "Switching to Heat…");
  await t.go(400);
  assert(has(t.btn("modes", "heat"), "on") && !has(t.btn("modes", "heat"), "wait"));
  assert.equal(t.line(), "Heating to 23° · Med Auto fan");
});

test("a second card for the same unit agrees", () => {
  const t = make(), two = t.add("thermostrip-card", { entity: "climate.x" });
  t.btn("modes", "heat").click();
  assert(has(two.shadowRoot.querySelector("[data-part=modes]").firstElementChild.shadowRoot.querySelector("[data-value=heat]"), "wait"));
});

test("a refused change is marked, then cleared", async () => {
  const t = make();
  t.house.mode = "fail";
  t.btn("modes", "dry").click();
  await t.go(50);
  assert(has(t.btn("modes", "dry"), "fail"));
  assert.equal(t.line(), "Couldn't set Dry");
  await t.go(4100);
  assert(!has(t.btn("modes", "dry"), "fail"));
});

test("no answer gives up after 30 seconds", async () => {
  const t = make();
  t.house.mode = "never";
  t.btn("modes", "heat").click();
  await t.go(29000);
  assert(has(t.btn("modes", "heat"), "wait"));
  await t.go(1500);
  assert.equal(t.line(), "No response yet to Heat");
  await t.go(4000);
  assert(has(t.btn("modes", "cool"), "on") && !has(t.btn("modes", "heat"), "fail"));
});

test("the status line shows straight away when turning on", async () => {
  const t = make({}, climate("off", { hvac_action: "off" }));
  assert(t.wrap("status").hidden);
  t.btn("modes", "cool").click();
  assert(!t.wrap("status").hidden);
  assert.equal(t.line(), "Switching to Cool…");
});

test("a fan speed uses its Auto version, and a double tap on a zone sends once", async () => {
  const t = make();
  t.btn("fan", "High").click();
  assert.equal(t.line(), "Setting High Auto fan…");
  t.btn("zones", "switch.d").click();
  t.btn("zones", "switch.d").click();
  await t.go(0);
  assert.deepEqual(t.house.calls.map(([s, d]) => [s, d.fan_mode]), [["set_fan_mode", "High/Auto"], ["toggle", undefined]]);
  await t.go(400);
  assert(has(t.btn("fan", "High"), "on") && !has(t.btn("zones", "switch.d"), "on"));
});

test("the slider sends once and holds the new temperature on a slow unit", async () => {
  const t = make({}, climate("cool", { target_temp_step: 0.5 }));
  t.house.delay = 8000;
  t.plus(); t.plus();
  await t.go(7000);
  assert.deepEqual(t.house.calls, [["set_temperature", { entity_id: "climate.x", temperature: 24 }]]);
  assert.equal(t.part("slider").querySelector(".bar").getAttribute("aria-valuenow"), "24");
  assert(has(t.part("slider").querySelector(".wrap"), "wait"));
  await t.go(3000);
  assert(!has(t.part("slider").querySelector(".wrap"), "wait"));
});

test("+ never lowers a target that is above the scale", async () => {
  const t = make({}, climate("cool", { temperature: 30 }));
  t.plus();
  await t.go(1000);
  assert.equal(t.house.calls.length, 0);
});

test("scrolling over the slider sends nothing, a tap does", async () => {
  const t = make();
  t.swipe("pointercancel", 80);
  await t.go(1000);
  assert.equal(t.house.calls.length, 0);
  t.swipe("pointerup", 80);
  await t.go(0);
  assert.equal(t.house.calls[0][1].temperature, 26);
});

test("the slider keeps to the unit's own limits", async () => {
  const t = make({ slider: { min: 10, max: 35 } }, climate("cool", { min_temp: 16, max_temp: 30 }));
  t.swipe("pointerup", 1);
  await t.go(0);
  assert.equal(t.house.calls[0][1].temperature, 16);
});

test("fan and dry modes have no slider", () => {
  assert(make({}, climate("dry", { hvac_action: "drying" })).wrap("slider").hidden);
});

test("the card recovers when its entity comes back", () => {
  const t = make();
  t.card.hass = t.house.hass({});
  assert.match(t.card.shadowRoot.textContent, /climate\.x not found/);
  t.card.hass = t.house.hass();
  assert(t.wrap("slider") && !t.card.shadowRoot.querySelector(".warn"));
});

test("wording when resting and when unavailable", () => {
  const t = make({ status: { show: true, show_when: "always" } }, climate("cool", { hvac_action: "idle" }));
  assert.equal(t.line(), "Idle · set to 23° · Med Auto fan");
  t.house.set({ "climate.x": climate("unavailable", { hvac_action: undefined }) });
  assert.equal(t.line(), "Unavailable");
});

test("a unit with no fan speeds gets no empty row", () => {
  assert(make({}, climate("heat", { fan_modes: undefined })).wrap("fan").hidden);
});

test("two Auto modes get different names", () => {
  const t = make({}, climate("cool", { hvac_modes: ["off", "heat_cool", "auto"] }));
  assert.equal(t.btn("modes", "heat_cool").textContent.replace(/A$/, ""), "Heat/Cool");
  assert.equal(t.btn("modes", "auto").querySelector("span").textContent, "Auto");
});

test("a climate zone counts as on, and names are shown as text", () => {
  const t = make({ zones: { zones: ["climate.z"] } }, climate(), { "climate.z": { state: "cool", attributes: { friendly_name: "A <b>x</b>" } } });
  assert(has(t.btn("zones", "climate.z"), "on") && !has(t.btn("zones", "climate.z"), "warn"));
  assert.equal(t.btn("zones", "climate.z").querySelector("span").textContent, "A <b>x</b>");
});

const split = (more = {}) => climate("cool", { preset_modes: ["none", "eco", "boost"], preset_mode: "none",
  swing_modes: ["Off", "Vertical", "3D"], swing_mode: "Off", ...more });

test("presets and swing are off until asked for", () => {
  const t = make({}, split());
  assert(!t.wrap("preset") && !t.wrap("swing"));
});

test("a preset is sent, waits and settles", async () => {
  const t = make({ preset: { show: true } }, split());
  assert(has(t.btn("preset", "none"), "off") && has(t.btn("preset", "none"), "on"));
  t.btn("preset", "eco").click();
  assert(has(t.btn("preset", "eco"), "wait"));
  assert.equal(t.line(), "Setting Eco…");
  await t.go(400);
  assert.deepEqual(t.house.calls, [["set_preset_mode", { entity_id: "climate.x", preset_mode: "eco" }]]);
  assert(has(t.btn("preset", "eco"), "on") && !has(t.btn("preset", "eco"), "off"));
});

test("swing is sent, and its Off stays grey", async () => {
  const t = make({ swing: { show: true, swing_modes: ["Vertical", "Off"] } }, split());
  assert.deepEqual([...t.part("swing").querySelectorAll("button")].map((b) => b.dataset.value), ["Vertical", "Off"]);
  assert(has(t.btn("swing", "Off"), "off"));
  t.btn("swing", "Vertical").click();
  assert.equal(t.line(), "Setting Vertical swing…");
  await t.go(400);
  assert.deepEqual(t.house.calls, [["set_swing_mode", { entity_id: "climate.x", swing_mode: "Vertical" }]]);
});

test("presets asked for on a unit without them take no space", () => {
  assert(make({ preset: { show: true } }).wrap("preset").hidden);
});

test("changes elsewhere in the house redraw nothing", () => {
  const t = make();
  let draws = 0;
  const draw = t.card._render.bind(t.card);
  t.card._render = () => { draws++; draw(); };
  for (let i = 0; i < 50; i++) t.house.set({ "light.z": { state: String(i), attributes: {} } });
  assert.equal(draws, 0);
  t.house.set({ "climate.x": climate("heat", { hvac_action: "heating" }) });
  assert.equal(draws, 1);
  assert(has(t.btn("modes", "heat"), "on"));
});

test("the editor saves only what differs from the defaults", () => {
  const t = make({}, split()), ed = t.w.document.createElement("thermostrip-card-editor");
  let saved;
  ed.addEventListener("config-changed", (e) => { saved = e.detail.config; });
  ed.setConfig({ type: "custom:thermostrip-card", entity: "climate.x", grid_options: { columns: 6 }, slider: { min: 16 } });
  ed.hass = t.house.hass();
  const form = ed.querySelector("ha-form"), value = structuredClone(form.data);
  assert(form.schema.some((s) => s.name === "swing"));
  assert(form.schema.filter((s) => s.type === "expandable").every((s) => /^mdi:/.test(s.icon)));
  value.header.title = "Hi";
  value.preset.show = true;
  value.fan.labels = { Low: "L", High: "" };
  form.dispatchEvent(new t.w.CustomEvent("value-changed", { detail: { value } }));
  assert.deepEqual(JSON.parse(JSON.stringify(saved)), { type: "custom:thermostrip-card", entity: "climate.x", grid_options: { columns: 6 },
    slider: { min: 16 }, header: { title: "Hi" }, fan: { labels: { Low: "L" } }, preset: { show: true } });
  ed.setConfig(saved);
  assert.equal(form.data.slider.max, 28);
});

test("labels move under the icons when a row is narrow", () => {
  const t = make();
  const at = (name) => Number(/max-width: (\d+)px\) \{\s+button \{ display: grid/.exec(t.part(name).querySelector("style").textContent)?.[1]);
  assert(at("fan") > 340 && at("fan") < 460);
  assert(at("zones") < 130);
  const long = make({ fan: { labels: { Mid: "Medium speed" } } });
  assert(Number(/max-width: (\d+)px\) \{\s+button \{ display: grid/.exec(long.part("fan").querySelector("style").textContent)[1]) > at("fan"));
  const bare = make({ fan: { show_labels: false } });
  assert(!bare.part("fan").querySelector("style").textContent.includes("display: grid"));
});
