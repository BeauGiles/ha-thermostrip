const test = require("node:test"), assert = require("node:assert/strict");
const { setup, settle, climate, sensor, has, NOW } = require("./helpers");

const levels = () => [
  { name: "Down", rooms: [
    { name: "Living", rect: [0, 0, 150, 150], entity: "sensor.a", humidity: "sensor.h", climate: "climate.x", windows: ["binary_sensor.w"] },
    { name: "Entry", rect: [150, 20, 100, 130] },
    { name: "Kitchen", rect: [0, 150, 150, 100], entity: "sensor.b" }] },
  { name: "Up", rooms: [{ name: "Bed", rect: [0, 0, 150, 150], entity: ["sensor.gone", "sensor.c"] }] }];

const make = (config = {}, more = {}) => {
  const t = setup();
  t.house.states = { "sensor.a": sensor(23.2), "sensor.b": sensor(20.04), "sensor.c": sensor(21), "sensor.h": sensor(50), "sensor.o": sensor(15),
    "climate.x": climate(), "binary_sensor.w": { state: "off", attributes: {} }, ...more };
  if (config.answer) t.house.answer = config.answer;
  delete config.answer;
  t.plan = t.add("thermostrip-floorplan", { title: "House", outside: "sensor.o", levels: levels(), ...config });
  t.all = (q) => [...t.plan.shadowRoot.querySelectorAll(q)];
  t.text = (q) => t.all(q)[0].textContent;
  t.marks = () => t.all("svg > .hot").filter((m) => !m.hasAttribute("hidden"));
  t.at = (minutes) => { const i = t.all(".time input")[0]; i.value = String(minutes); i.dispatchEvent(new t.w.Event("input")); };
  return t;
};

test("one outline, drawn over its neighbours, that moves and can be turned off", () => {
  const t = make();
  assert.equal(t.marks().length, 1);
  assert.equal(t.marks()[0], t.marks()[0].parentNode.lastElementChild);
  t.house.set({ "sensor.c": sensor(26) });
  assert.equal(t.marks()[0].parentNode, t.all("svg")[1]);
  assert.match(t.text(".sum"), /Hottest Bed 26°/);
  t.plan.setConfig({ levels: levels(), mark_hottest: false });
  assert.equal(t.marks().length, 0);
  assert.match(t.text(".sum"), /Hottest/);
});

test("readings: whole numbers without .0, first sensor with a reading, old ones fade", () => {
  const t = make({}, { "sensor.b": sensor(20.04), "sensor.a": sensor(30, 3) });
  assert.deepEqual(t.all(".tv").map((x) => x.textContent), ["30°", "", "20°", "21°"]);
  assert(has(t.all(".room")[0], "stale"));
  assert.match(t.text(".sum"), /Hottest Bed/);
});

test("AC marker, also for a unit that doesn't say what it is doing", () => {
  assert.equal(make().all(".ac")[0].textContent !== "", true);
  assert.equal(make({}, { "climate.x": climate("cool", { hvac_action: undefined }) }).all(".ac")[0].textContent !== "", true);
  assert.equal(make({}, { "climate.x": climate("off", { hvac_action: "off" }) }).all(".ac")[0].textContent, "");
});

test("an open window is marked, and warned about only while the AC runs", () => {
  const t = make(), win = () => t.all(".win")[0];
  assert(win().hasAttribute("hidden"));
  t.house.set({ "binary_sensor.w": { state: "on", attributes: {} } });
  assert(!win().hasAttribute("hidden") && has(win(), "waste"));
  assert.equal(t.text(".warning"), "Open with the AC on: Living");
  assert(!t.all(".warning")[0].hidden);
  assert.doesNotMatch(t.text(".sum"), /Open/);
  t.house.set({ "climate.x": climate("off", { hvac_action: "off" }) });
  assert(!win().hasAttribute("hidden") && !has(win(), "waste"));
  assert(t.all(".warning")[0].hidden);
  t.house.set({ "binary_sensor.w": { state: "unavailable", attributes: {} } });
  assert(win().hasAttribute("hidden"));
});

test("arrows: humidity needs a bigger change than temperature", async () => {
  const answer = async (q) => (q.type.startsWith("history") ? { "sensor.a": [{ s: "22.5" }], "sensor.h": [{ s: "49" }] } : {});
  const t = make({ answer });
  await settle();
  assert.equal(t.text(".tv"), "23.2° ↑");
  t.all(".seg button")[1].click();
  assert.equal(t.text(".tv"), "50%");
  t.house.set({ "sensor.h": sensor(52) });
  assert.equal(t.text(".tv"), "52% ↑");
});

test("areas open with the keyboard, and empty ones aren't in the way", () => {
  const t = make();
  let opened;
  t.plan.addEventListener("hass-more-info", (e) => { opened = e.detail.entityId; });
  assert.deepEqual(t.all(".room").map((r) => r.hasAttribute("tabindex")), [true, false, true, true]);
  t.all(".room")[0].dispatchEvent(new t.w.KeyboardEvent("keydown", { key: " " }));
  assert.equal(opened, "sensor.a");
});

test("editing doesn't ask for history again", () => {
  const t = make(), before = t.house.asked.length;
  for (let i = 0; i < 20; i++) { t.plan.setConfig({ levels: levels(), title: `T${i}` }); t.plan.hass = t.house.hass(); }
  assert.equal(t.house.asked.length, before);
});

test("bars use statistics, with every change only for recent hours or sensors without any", async () => {
  const answer = async (q) => (q.type.startsWith("recorder")
    ? { "sensor.a": [{ start: NOW - 5 * 36e5, min: 18, max: 25 }] }
    : q.entity_ids.includes("sensor.a") ? { "sensor.a": [{ s: "26.5" }, { s: "unavailable" }] } : { "sensor.b": [{ s: "17" }, { s: "22" }] });
  const t = make({ view: "both", show_trend: false, answer });
  await settle();
  const row = (name) => t.all(".rb").find((r) => r.querySelector(".n").textContent === name);
  assert.deepEqual([row("Living"), row("Kitchen")].map((r) => [r.querySelector(".l24").textContent, r.querySelector(".h24").textContent]), [["18°", "26.5°"], ["17°", "22°"]]);
  const [stats, recent, full] = t.house.asked;
  assert.equal(stats.period, "hour");
  assert.deepEqual([...recent.entity_ids], ["sensor.a"]);
  assert(NOW - new Date(recent.start_time) < 2 * 36e5);
  assert(!full.entity_ids.includes("sensor.a") && NOW - new Date(full.start_time) === 24 * 36e5);
});

test("bars still work when statistics are refused", async () => {
  const answer = async (q) => { if (q.type.startsWith("recorder")) throw new Error("unknown command"); return { "sensor.a": [{ s: "19" }] }; };
  const t = make({ view: "bars", show_trend: false, answer });
  await settle();
  assert.equal(t.all(".rb").find((r) => /Living/.test(r.textContent)).querySelector(".l24").textContent, "19°");
});

const past = async (q) => (q.type.startsWith("recorder") && q.period === "5minute"
  ? { "sensor.a": [{ start: NOW - 120 * 6e4, mean: 19 }, { start: NOW - 60 * 6e4, mean: 28 }], "sensor.o": [{ start: NOW - 60 * 6e4, mean: 9 }] }
  : q.type.startsWith("history") && q.entity_ids.includes("sensor.c") ? { "sensor.c": [{ s: "24", lu: (NOW - 20 * 36e5) / 1000 }] } : {});

test("no timeline unless asked for", () => assert.equal(make().all(".time").length, 0));

test("the timeline shows the past, plainly labelled, and comes back to now", async () => {
  const t = make({ show_timeline: true, show_trend: false, answer: past }, { "binary_sensor.w": { state: "on", attributes: {} } });
  assert.equal(t.text(".when"), "Now");
  assert.equal(t.house.asked.length, 0);
  t.at(-60);
  assert.equal(t.text(".when"), "Loading…");
  await settle();
  assert.equal(t.text(".when"), "Today 14:02");
  assert.deepEqual(t.all(".tv").map((x) => x.textContent), ["28°", "", "–", "24°"]);
  assert.match(t.text(".sum"), /Hottest Living 28°.*Outside 9°$/);
  assert.equal(t.all(".ac")[0].textContent, "");
  assert(t.all(".win")[0].hasAttribute("hidden"));
  t.at(-90); // 30 minutes after an average: the sensor was away
  assert.equal(t.text(".tv"), "–");
  t.at(-16 * 60);
  assert.equal(t.text(".when"), "Yesterday 23:02");
  t.all(".time button")[0].click();
  assert.equal(t.text(".when"), "Now");
  assert.equal(t.text(".tv"), "23.2°");
});

test("left alone, the timeline goes back to now after two minutes", async () => {
  const t = make({ show_timeline: true, answer: past });
  t.at(-60);
  await t.go(110000);
  assert.notEqual(t.text(".when"), "Now");
  await t.go(15000);
  assert.equal(t.text(".when"), "Now");
  assert.equal(t.all(".time input")[0].value, "0");
});

test("bars keep their order while the timeline moves", async () => {
  const t = make({ view: "both", show_timeline: true, show_trend: false, answer: past });
  await settle();
  const order = () => t.all(".rb").map((r) => r.style.order).join();
  const before = order();
  t.at(-60);
  await settle();
  assert.equal(order(), before);
});

test("the editor offers and saves the new settings", () => {
  const t = make(), ed = t.w.document.createElement("thermostrip-floorplan-editor");
  let saved;
  ed.addEventListener("config-changed", (e) => { saved = e.detail.config; });
  t.w.document.body.append(ed);
  ed.setConfig({ type: "custom:thermostrip-floorplan", levels: levels() });
  ed.hass = t.house.hass();
  const form = ed.shadowRoot.querySelector("ha-form"), schema = JSON.stringify(form.schema);
  for (const name of ["mark_hottest", "show_timeline", "humidity_trend_threshold"]) assert(schema.includes(`"${name}"`), name);
  form.dispatchEvent(new t.w.CustomEvent("value-changed", { detail: { value: { ...form.data, show_timeline: true } } }));
  assert.equal(saved.show_timeline, true);
  assert(!("mark_hottest" in saved));
  const area = ed.shadowRoot.querySelector("details");
  area.open = true;
  area.dispatchEvent(new t.w.Event("toggle"));
  const room = area.querySelector("ha-form");
  assert.deepEqual([...room.data.windows], ["binary_sensor.w"]);
  room.dispatchEvent(new t.w.CustomEvent("value-changed", { detail: { value: { ...room.data, windows: ["binary_sensor.w", "binary_sensor.v"] } } }));
  assert.deepEqual([...saved.levels[0].rooms[0].windows], ["binary_sensor.w", "binary_sensor.v"]);
  assert.equal(saved.levels[0].rooms[0].climate[0], "climate.x");
});

const listed = (t) => t.all(".li").filter((r) => !r.hidden).sort((a, b) => a.style.order - b.style.order);
const cells = (row) => ["n", "does", "also", "cur"].map((c) => row.querySelector(`.${c}`).textContent).join("|");

test("list: both readings, AC and windows, hottest first, outside last, and no 24-hour history", async () => {
  const t = make({ view: "list", outside_humidity: "sensor.oh", show_trend: false }, { "binary_sensor.w": { state: "on", attributes: {} }, "sensor.oh": sensor(61.4) });
  await settle();
  assert.deepEqual(listed(t).map(cells), ["Living|Open · Cool|50%|23.2°", "Bed|||21.0°", "Kitchen|||20.0°", "Outside||61%|15.0°"]);
  assert(has(listed(t)[0].querySelector(".does span"), "warn"));
  assert(t.all(".pbox")[0].hidden);
  assert.equal(t.all(".seg, .ax, .bh").length, 0);
  assert.equal(t.house.asked.length, 0);
  assert.match(listed(t)[0].getAttribute("aria-label"), /^Living: 23.2°, humidity 50%, open while the AC is on, AC: Cool$/);
  t.house.set({ "sensor.c": sensor(26) });
  assert.equal(cells(listed(t)[0]), "Bed|||26.0°");
});

test("list: old or missing readings go last, and a room with only humidity still shows", () => {
  const ls = levels();
  ls[1].rooms.push({ name: "Bath", humidity: "sensor.bh" });
  const t = make({ view: "list", outside: undefined, levels: ls }, { "sensor.a": sensor(30, 3), "sensor.b": sensor("unavailable"), "sensor.bh": sensor(70) });
  assert.deepEqual(listed(t).map(cells), ["Bed|||21.0°", "Living|Cool|50%|30.0°", "Kitchen|||Offline", "Bath||70%|–"]);
  assert.deepEqual(listed(t).map((r) => has(r, "stale")), [false, true, true, true]);
});

test("list: order, floor headings and leaving areas out work as they do for the bars", () => {
  const ls = levels();
  ls[0].rooms[2].bars = false;
  const t = make({ view: "list", levels: ls, bars_sort: "coolest", bars_outside: false });
  assert.deepEqual(listed(t).map((r) => cells(r).split("|")[0]), ["Bed", "Living"]);
  t.plan.setConfig({ view: "list", levels: levels(), bars_group: true, bars_sort: "manual" });
  assert.deepEqual(t.all(".bg").map((g) => g.textContent), ["Down", "Up"]);
  assert.deepEqual(listed(t).map((r) => cells(r).split("|")[0]), ["Living", "Kitchen", "Bed"]);
});

test("list beside the plan follows its Temperature or Humidity switch, and rows open their sensor", () => {
  const t = make({ view: "plan_list" });
  assert(!t.all(".pbox")[0].hidden && has(t.all(".main")[0], "both"));
  t.all(".seg button")[1].click();
  assert.equal(cells(listed(t)[0]), "Living|Cool|23.2°|50%");
  let opened;
  t.plan.addEventListener("hass-more-info", (e) => { opened = e.detail.entityId; });
  listed(t)[0].click();
  assert.equal(opened, "sensor.h");
});

test("the editor offers the list, and words its settings for it", () => {
  const t = make(), ed = t.w.document.createElement("thermostrip-floorplan-editor");
  t.w.document.body.append(ed);
  const schema = (view) => { ed.setConfig({ type: "custom:thermostrip-floorplan", view, levels: levels() }); ed.hass = t.house.hass(); return JSON.stringify(ed.shadowRoot.querySelector("ha-form").schema); };
  assert.match(schema("plan"), /"plan_list".*"list"/);
  assert.doesNotMatch(schema("plan"), /bars_sort/);
  assert.match(schema("list"), /Order of the list/);
  assert.doesNotMatch(schema("list"), /show_timeline/);
  assert.equal(ed.shadowRoot.querySelectorAll(".plan").length, 0);
  assert.match(schema("plan_list"), /show_timeline.*Order of the list/);
  assert(ed.shadowRoot.querySelectorAll(".plan").length > 0);
  assert.match(schema("both"), /Order of the bars/);
  const area = ed.shadowRoot.querySelector("details");
  area.open = true;
  area.dispatchEvent(new t.w.Event("toggle"));
  for (const f of [ed.shadowRoot.querySelector("ha-form"), area.querySelector("ha-form")]) {
    const sections = f.schema.filter((x) => x.type === "expandable");
    assert(sections.length && sections.every((x) => /^mdi:/.test(x.icon) && Array.isArray(x.schema)));
  }
});

test("list: arrows sit apart from the numbers, which always have one decimal", async () => {
  const t = make({ view: "list", answer: async (q) => (q.type.startsWith("history") ? { "sensor.a": [{ s: "22.5" }] } : {}) });
  await settle();
  const cur = listed(t).map((r) => r.querySelector(".cur"));
  assert.deepEqual(cur.map((c) => [c.firstChild.textContent, c.querySelector(".tr").textContent]), [["23.2°", "↑"], ["21.0°", ""], ["20.0°", ""], ["15.0°", ""]]);
});

test("list: offline and missing sensors say so", () => {
  const t = make({ view: "list", outside: undefined }, { "sensor.a": sensor("unavailable"), "sensor.b": sensor("unknown"), "sensor.c": undefined });
  const says = Object.fromEntries(listed(t).map((r) => [r.querySelector(".n").textContent, r.querySelector(".cur").textContent]));
  assert.deepEqual(says, { Living: "Offline", Kitchen: "–", Bed: "Not found" });
});

test("list: last updated is off, for offline or old rooms only, or always", async () => {
  const gone = sensor("unavailable", 1), asks = [];
  const answer = async (q) => { asks.push(q); return q.type.startsWith("recorder") ? { "sensor.a": [{ start: NOW - 50 * 36e5, mean: 22 }, { start: NOW - 49 * 36e5, mean: 22 }] } : {}; };
  const t = make({ view: "list", show_trend: false, answer }, { "sensor.a": gone, "sensor.b": sensor(20, 0.2), "sensor.c": sensor(21, 5) });
  const up = () => Object.fromEntries(listed(t).map((r) => [r.querySelector(".n").textContent, r.querySelector(".up").textContent]));
  await settle();
  assert.equal(asks.length, 0);
  assert.deepEqual(Object.values(up()), ["", "", "", ""]);
  const show = async (show_updated) => { t.plan.setConfig({ view: "list", outside: "sensor.o", levels: levels(), show_trend: false, show_updated }); t.plan.hass = t.house.hass(); await settle(); return up(); };
  // Offline since a restart an hour ago, but its readings stopped two days ago.
  assert.deepEqual(await show("offline"), { Living: "Last seen 2d ago", Bed: "Updated 5h ago", Kitchen: "", Outside: "" });
  assert.deepEqual(await show("always"), { Living: "Last seen 2d ago", Bed: "Updated 5h ago", Kitchen: "Updated 12m ago", Outside: "Updated now" });
  assert.equal(asks.length, 1);
});
