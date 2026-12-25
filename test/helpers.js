// Runs thermostrip.js in a pretend browser with a pretend Home Assistant and a clock the tests move by hand.
const fs = require("node:fs"), path = require("node:path");
const { JSDOM } = require("jsdom");
const source = fs.readFileSync(process.env.THERMOSTRIP || path.join(__dirname, "../thermostrip.js"), "utf8");
const NOW = new Date(2026, 11, 25, 15, 2).getTime();

const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

const setup = () => {
  const { window: w } = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only", pretendToBeVisual: false });
  const clock = { now: NOW, jobs: new Map(), id: 0 };
  const add = (fn, ms = 0, every) => { clock.jobs.set(++clock.id, { fn, at: clock.now + ms, every }); return clock.id; };
  w.setTimeout = (fn, ms) => add(fn, ms);
  w.setInterval = (fn, ms) => add(fn, ms, ms);
  w.clearTimeout = w.clearInterval = (id) => { clock.jobs.delete(id); };
  w.eval("window.__Date = Date");
  w.__now = () => clock.now;
  w.eval("Date = class extends __Date { constructor(...a) { if (a.length) super(...a); else super(__now()); } static now() { return __now(); } }");
  w.matchMedia = () => ({ matches: true });
  w.ResizeObserver = class { observe() {} disconnect() {} };
  w.console.info = () => {};
  w.eval('for (const t of ["ha-card", "ha-form", "ha-icon"]) customElements.define(t, class extends HTMLElement {})');
  // The bar is 100px wide, so a position is a percentage of the scale.
  w.Element.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 50 });
  w.Element.prototype.setPointerCapture = () => {};
  w.eval(source);
  const go = async (ms) => {
    await settle();
    const end = clock.now + ms;
    for (;;) {
      const next = [...clock.jobs].filter(([, j]) => j.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      const [id, j] = next;
      clock.now = Math.max(clock.now, j.at);
      if (j.every) j.at += j.every; else clock.jobs.delete(id);
      j.fn();
      await settle();
    }
    clock.now = end;
  };

  // A pretend house. mode: "ok" changes after delay, "fail" refuses, "never" says nothing.
  const reg = { themes: {}, entities: {}, devices: {}, areas: {}, locale: { language: "en-AU", time_format: "24" } };
  const house = { states: {}, mode: "ok", delay: 300, calls: [], asked: [], views: [], answer: async () => ({}) };
  house.hass = (states = house.states) => ({ ...reg, states,
    callWS: (q) => { house.asked.push(q); return house.answer(q); },
    callService: (domain, service, data) => {
      house.calls.push([service, { ...data }]);
      if (house.mode === "fail") return Promise.reject(new Error("refused"));
      if (house.mode === "ok") w.setTimeout(() => house.apply(service, data), house.delay);
      return Promise.resolve();
    } });
  house.apply = (service, d) => {
    const id = d.entity_id, was = house.states[id], a = { ...was.attributes };
    let { state } = was;
    if (service === "toggle") state = state === "on" ? "off" : "on";
    else if (service === "set_hvac_mode") {
      state = d.hvac_mode;
      a.hvac_action = { cool: "cooling", heat: "heating", dry: "drying", fan_only: "fan", off: "off" }[state];
    } else Object.assign(a, Object.fromEntries(Object.entries(d).filter(([k]) => k !== "entity_id")));
    house.set({ [id]: { ...was, state, attributes: a } });
  };
  house.push = () => house.views.forEach((v) => { v.hass = house.hass(); });
  house.set = (change) => { house.states = { ...house.states, ...change }; house.push(); };
  const add2 = (tag, config) => {
    const el = w.document.createElement(tag);
    el.setConfig(config);
    el.hass = house.hass();
    w.document.body.append(el);
    house.views.push(el);
    return el;
  };
  return { w, clock, go, house, add: add2 };
};

const climate = (state = "cool", attributes = {}) => ({ entity_id: "climate.x", state, last_updated: new Date(NOW).toISOString(), attributes: {
  temperature: 23, current_temperature: 24, hvac_action: "cooling", fan_mode: "Mid/Auto",
  hvac_modes: ["off", "cool", "heat", "dry", "fan_only"], fan_modes: ["Auto", "Low", "Low/Auto", "Mid", "Mid/Auto", "High", "High/Auto"],
  friendly_name: "Lounge", ...attributes } });
const sensor = (v, hoursAgo = 0) => ({ state: String(v), last_updated: new Date(NOW - hoursAgo * 3600000).toISOString(), attributes: {} });
const has = (el, cls) => el.classList.contains(cls);

module.exports = { setup, settle, climate, sensor, has, NOW };
