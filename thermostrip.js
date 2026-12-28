// Thermostrip: flat climate controls for Home Assistant tile cards.
// https://github.com/BeauGiles/ha-thermostrip
//   custom:thermostrip-header  title and room temperature, with an optional status in the middle
//   custom:thermostrip-slider  target temperature on a flat scale, with − and + buttons
//   custom:thermostrip-status  "Cooling to 24° · Med fan"
//   custom:thermostrip-modes   colour-coded mode buttons
//   custom:thermostrip-fan     fan speed buttons with speed bars, or a dropdown
//   custom:thermostrip-preset  presets such as Eco and Boost
//   custom:thermostrip-swing   swing (vane) positions
//   custom:thermostrip-zones   zone switches as buttons
// Every option can be set in the visual editor.
const VERSION = "1.15.3";

const MODE_COLOR = {
  cool: "#2b9af9",
  heat: "#ff6a1f",
  heat_cool: "#9c6ade",
  auto: "#9c6ade",
  dry: "#e8b10c",
  fan_only: "#1fbfa6",
};

const MODE_META = {
  heat: ["mdi:fire", "Heat"],
  cool: ["mdi:snowflake", "Cool"],
  heat_cool: ["mdi:sun-snowflake-variant", "Auto"],
  auto: ["mdi:thermostat-auto", "Auto"],
  dry: ["mdi:water-percent", "Dry"],
  fan_only: ["mdi:fan", "Fan"],
  off: ["mdi:power", "Off"],
};

// Fan speeds (Daikin names plus HA's generic ones): icon, label, spin seconds, speed bars.
// The fan glyph spins; the speed bars beside it stay still. "A" marks auto.
const FAN_META = {
  auto: ["mdi:fan", "Auto", 1.6, "A"],
  quiet: ["mdi:fan", "Quiet", 3, "M"],
  silence: ["mdi:fan", "Silence", 3, "M"],
  // Daikin split units: Silence plus speeds 1 to 5.
  1: ["mdi:fan", "1", 2.8, 1, 5], 2: ["mdi:fan", "2", 2.2, 2, 5], 3: ["mdi:fan", "3", 1.6, 3, 5],
  4: ["mdi:fan", "4", 1.1, 4, 5], 5: ["mdi:fan", "5", 0.7, 5, 5],
  low: ["mdi:fan", "Low", 2.4, 1],
  mid: ["mdi:fan", "Med", 1.4, 2],
  medium: ["mdi:fan", "Med", 1.4, 2],
  high: ["mdi:fan", "High", 0.7, 3],
  "low/auto": ["mdi:fan", "Low A", 2.4, 1],
  "mid/auto": ["mdi:fan", "Med A", 1.4, 2],
  "high/auto": ["mdi:fan", "High A", 0.7, 3],
};
const levelHtml = (lvl, max = 3) => {
  if (lvl === undefined) return "";
  if (lvl === "A") return `<span class="lvl auto">A</span>`;
  if (lvl === "M") return `<span class="lvl moon"><ha-icon icon="mdi:weather-night"></ha-icon></span>`;
  const n = Array.from({ length: max }, (_, i) => i + 1);
  return `<span class="lvl">${n.map((k) => `<i class="${k <= lvl ? "f" : ""}" style="height:${2 + k * (9 / max)}px"></i>`).join("")}</span>`;
};

const BASE_CSS = `
  :host { display: block; height: var(--feature-height, 42px); }
  @keyframes spin { to { transform: rotate(360deg); } }
  @keyframes flicker { 0%,100% { transform: scale(1) } 30% { transform: scale(1.12,0.94) } 60% { transform: scale(0.95,1.08) } }
  @keyframes drip { 0%,100% { transform: translateY(0) } 50% { transform: translateY(2px) } }
  @keyframes breathe { 0%,100% { opacity: 1 } 50% { opacity: 0.55 } }
  @keyframes pop { 0% { transform: scale(0.92) } 60% { transform: scale(1.04) } 100% { transform: scale(1) } }
  @keyframes sweep { from { background-position: -160% 0; } to { background-position: 260% 0; } }
  @media (prefers-reduced-motion: reduce) { *, *::after { animation: none !important; transition: none !important; } }
`;

const esc = (v) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
// One decimal at most, and none when it would be .0.
const deg = (v, unit = "°") => `${Number(v.toFixed(1))}${unit}`;
// Home Assistant hands over a new hass for every change in the house. True when nothing these ids show has changed.
const sameFor = (a, b, ids) => !!a && ids.every((id) => a.states[id] === b.states[id])
  && ["themes", "entities", "devices", "areas"].every((k) => a[k] === b[k]);
// Editor output without blanks and settings still at their default, so the YAML stays short.
const tidy = (cfg, defaults) => {
  const blank = (v) => v === undefined || v === null || String(v).trim() === "";
  const out = {};
  for (let [k, v] of Object.entries(cfg)) {
    if (["labels", "icons"].includes(k) && v) {
      v = Object.fromEntries(Object.entries(v).filter(([, x]) => !blank(x)));
      if (!Object.keys(v).length) continue;
    }
    if (!Array.isArray(v) && blank(v)) continue;
    if (JSON.stringify(v) !== JSON.stringify(defaults[k])) out[k] = v;
  }
  return out;
};
// Fills an ha-form only when something changed, so typing and open menus are left alone.
const fillForm = (f, hass, schema, data) => {
  f.hass = hass;
  const sk = JSON.stringify(schema), dk = JSON.stringify(data);
  if (f._schemaKey !== sk) { f._schemaKey = sk; f.schema = schema; }
  if (f._dataKey !== dk) { f._dataKey = dk; f.data = data; }
};
const rgbCss = (v, fallback) => Array.isArray(v) ? `rgb(${v.join(",")})` : (v || fallback);
const SIZE_FIELD = { name: "size", selector: { select: { mode: "dropdown", options: [
  { value: "small", label: "Small" }, { value: "medium", label: "Medium" }, { value: "large", label: "Large" }] } } };

// ---------------------------------------------------------------- pending presses
// What has been asked for but not yet reported back, per climate entity and kind (mode, fan, temp,
// zone:<id>). Shared, so every part of the card (and a second card for the same unit) agrees.
const PENDING = new Map();
const PENDING_VIEWS = new Set();
const PENDING_WAIT = 30000; // then give up and show what the unit really reports
const PENDING_FAIL = 4000;  // how long a failed press stays marked
const pendingChanged = () => { for (const v of [...PENDING_VIEWS]) v._render(); };
// The entries still waiting for an entity; ones the unit has caught up with are dropped.
const pendingFor = (id, hass) => {
  const all = PENDING.get(id);
  if (!all) return {};
  for (const [kind, p] of Object.entries(all)) if (hass && p.done(hass.states)) { clearTimeout(p.timer); delete all[kind]; }
  return all;
};
// Runs a service call and marks it as waiting until done(states) is true, it fails, or it times out.
const press = (hass, id, kind, { value, label, done, call }) => {
  if (!PENDING.has(id)) PENDING.set(id, {});
  const all = PENDING.get(id);
  if (all[kind]) clearTimeout(all[kind].timer);
  delete all[kind];
  const p = { value, label, done, at: Date.now(), failed: "" };
  const fail = (why) => {
    if (all[kind] !== p) return;
    clearTimeout(p.timer);
    p.failed = why;
    p.timer = setTimeout(() => { if (all[kind] === p) { delete all[kind]; pendingChanged(); } }, PENDING_FAIL);
    pendingChanged();
  };
  if (!done(hass.states)) {
    all[kind] = p;
    p.timer = setTimeout(() => fail("slow"), PENDING_WAIT);
  }
  Promise.resolve().then(call).catch(() => fail("error"));
  pendingChanged();
};

class FeatureBase extends HTMLElement {
  connectedCallback() { PENDING_VIEWS.add(this); this._render(); }
  disconnectedCallback() { PENDING_VIEWS.delete(this); }
  get _waiting() { const e = this._entity; return e ? pendingFor(e.entity_id, this._hass) : {}; }
  setConfig(config) {
    if (!config) throw new Error("Invalid configuration");
    this._config = { ...this.constructor.defaults, ...config };
    this._key = "";
    this._render();
  }
  set context(ctx) { this._ctx = ctx; this._render(); }
  set stateObj(s) { this._stateObj = s; this._render(); }
  set hass(hass) {
    const old = this._hass;
    this._hass = hass;
    if (!sameFor(old, hass, [this._ctx?.entity_id, ...(this._config?.zones || [])])) this._render();
  }
  get _entity() {
    const id = this._ctx?.entity_id;
    return (id && this._hass?.states[id]) || this._stateObj;
  }
  get _animate() { return this._config.animate !== false; }
  static getConfigElement() { return document.createElement("thermostrip-editor"); }
}

// ---------------------------------------------------------------- slider
const SIZES = {
  small: { bar: 42, big: 22, sub: 11, label: 12, stack: 10, icon: 20, row: 42 },
  medium: { bar: 54, big: 28, sub: 13, label: 14, stack: 12, icon: 22, row: 52 },
  large: { bar: 66, big: 34, sub: 15, label: 16, stack: 14, icon: 26, row: 62 },
};
const ACTION = {
  cooling: ["Cooling", "cool"], heating: ["Heating", "heat"], drying: ["Drying", "dry"],
  fan: ["Fan", "fan_only"], idle: ["Idle", null], off: ["Off", null], preheating: ["Preheating", "heat"],
  defrosting: ["Defrosting", "heat"],
};
const sizeOf = (cfg) => SIZES[cfg.size] || SIZES.medium;
// On in a working mode, but the compressor is resting (idle, or only the fan running).
const isResting = (s) => !!s && !["off", "fan_only", "unavailable"].includes(s.state)
  && ["idle", "fan"].includes(s.attributes.hvac_action);

// Missing readings come through as null, and Number(null) is 0, so turn those into NaN.
const num = (v) => (v === null || v === undefined || v === "" ? NaN : Number(v));
// Fan and dry modes don't aim for a temperature.
const NO_TARGET = ["fan_only", "dry"];
// The target temperature, or NaN when there isn't one.
const targetOf = (s) => (!s || NO_TARGET.includes(s.state) ? NaN : num(s.attributes.temperature));

class Slider extends FeatureBase {
  static defaults = { min: 18, max: 28, size: "medium", show_current: true,
    show_progress: true, flow: true, show_scale: true, show_buttons: true, animate: true, readout: "both", hide_header: false, show_action: true, bar_strength: "auto", show_reached: true, hide_no_target: true };
  static getStubConfig() { return { type: "custom:thermostrip-slider", min: 18, max: 28 }; }
  static schema() {
    return [
      { type: "grid", name: "", schema: [
        { name: "min", selector: { number: { min: 5, max: 35, step: 0.5, mode: "box", unit_of_measurement: "°" } } },
        { name: "max", selector: { number: { min: 5, max: 35, step: 0.5, mode: "box", unit_of_measurement: "°" } } },
      ] },
      SIZE_FIELD,
      { name: "readout", selector: { select: { mode: "dropdown", options: [
        { value: "both", label: "Big target and room temperature" },
        { value: "room", label: "Big room temperature only" },
        { value: "off", label: "None (target on the bar)" }] } } },
      { name: "title", selector: { text: {} } },
      { name: "show_action", selector: { boolean: {} } },
      { name: "hide_header", selector: { boolean: {} } },
      { name: "bar_strength", selector: { select: { mode: "dropdown", options: [
        { value: "auto", label: "Auto (follows light or dark theme)" }, { value: "soft", label: "Soft" },
        { value: "medium", label: "Medium" }, { value: "solid", label: "Solid (same as the buttons)" }] } } },
      { name: "show_current", selector: { boolean: {} } },
      { name: "show_progress", selector: { boolean: {} } },
      { name: "flow", selector: { boolean: {} } },
      { name: "show_buttons", selector: { boolean: {} } },
      { name: "show_scale", selector: { boolean: {} } },
      { name: "show_reached", selector: { boolean: {} } },
      { name: "hide_no_target", selector: { boolean: {} } },
      { name: "animate", selector: { boolean: {} } },
    ];
  }

  _build() {
    this.attachShadow({ mode: "open" });
    this.shadowRoot.innerHTML = `
      <style>${BASE_CSS}
        :host { height: auto; }
        .head { display: flex; align-items: flex-end; justify-content: space-between; padding: 0 4px 6px; }
        .head .side { display: flex; flex-direction: column; line-height: 1.1; }
        .head .now { align-items: flex-end; text-align: right; }
        .head.room { justify-content: flex-start; }
        .head.room .now { align-items: flex-start; text-align: left; flex-direction: column-reverse; }
        .head.room .mid { font-size: var(--big); font-weight: 500; }
        .head.room .sub { margin: 0 0 2px; }
        .ttl { font-size: calc(var(--big) * 0.62); font-weight: 500; color: var(--primary-text-color); align-self: center;
          white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
        .head.titled { justify-content: space-between; align-items: center; gap: 12px; }
        .head.titled.room .now { align-items: flex-end; text-align: right; flex-direction: column; }
        .head.titled.room .sub { margin: 2px 0 0; }
        .head.titled.plain .mid { font-size: calc(var(--big) * 0.62); }
        .head.titled.plain .act { display: none; }
        .big { font-size: var(--big); font-weight: 500; color: var(--primary-text-color);
          font-variant-numeric: tabular-nums; transition: color 0.3s; }
        .mid { font-size: calc(var(--big) * 0.72); font-weight: 400; color: var(--primary-text-color);
          font-variant-numeric: tabular-nums; }
        .sub { font-size: var(--sub); color: var(--secondary-text-color); margin-top: 2px;
          display: flex; align-items: center; gap: 4px; }
        .sub ha-icon { --mdc-icon-size: calc(var(--sub) + 3px); display: flex; }
        .anim .sub ha-icon.going { animation: drip 1.6s ease-in-out infinite; }
        .track { display: flex; gap: 6px; height: var(--bar); }
        .nudge { flex: none; width: clamp(34px, 15%, var(--bar)); border: 0; border-radius: var(--feature-border-radius, 12px);
          background: rgba(var(--rgb-primary-text-color, 255,255,255), 0.06); color: var(--primary-text-color);
          cursor: pointer; display: flex; align-items: center; justify-content: center; padding: 0;
          transition: background 0.2s, transform 0.12s; }
        .nudge:hover { background: rgba(var(--rgb-primary-text-color, 255,255,255), 0.12); }
        .nudge:active { transform: scale(0.9); }
        .nudge ha-icon { --mdc-icon-size: 20px; display: flex; }
        .bar { position: relative; flex: 1; border-radius: var(--feature-border-radius, 12px);
          overflow: hidden; touch-action: pan-y; cursor: pointer; outline: none;
          background: rgba(var(--rgb-primary-text-color, 255,255,255), 0.06); }
        .bar:focus-visible { box-shadow: 0 0 0 2px var(--primary-color) inset; }
        .fill { position: absolute; top: 0; bottom: 0; left: 0; opacity: var(--fill-op, 0.4);
          transition: opacity 0.3s, width 0.35s cubic-bezier(.2,.8,.2,1), background 0.4s; }
        .gap { position: absolute; top: 0; bottom: 0; opacity: 0;
          transition: left 0.6s ease, width 0.6s ease, opacity 0.4s; }
        .gap.show { opacity: 1; }
        @keyframes flow-l { from { background-position: 0 0; } to { background-position: -48px 0; } }
        @keyframes flow-r { from { background-position: 0 0; } to { background-position: 48px 0; } }
        .anim .gap.flowing { background-image: linear-gradient(90deg, transparent 0 25%, rgba(255,255,255,0.16) 50%, transparent 75% 100%);
          background-size: 48px 100%; }
        .anim .gap.flowing.to-l { animation: flow-l 1.4s linear infinite; }
        .anim .gap.flowing.to-r { animation: flow-r 1.4s linear infinite; }
        .done { display: none; color: var(--success-color, #43a047); }
        .done.show { display: inline-flex; }
        .done ha-icon { --mdc-icon-size: calc(var(--sub) + 3px); display: flex; }
        .tlabel .done ha-icon { --mdc-icon-size: 15px; }
        .tick { position: absolute; bottom: 0; width: 1px; height: 5px;
          background: var(--secondary-text-color); opacity: 0.4; }
        .end { position: absolute; top: 50%; transform: translateY(-50%);
          font-size: calc(var(--bar) * 0.24); color: var(--secondary-text-color); pointer-events: none; opacity: 0.8;
          transition: opacity 0.2s; }
        .end.lo { left: 10px; } .end.hi { right: 10px; }
        .target { position: absolute; top: 6px; bottom: 6px; width: 4px; margin-left: -2px;
          border-radius: 2px; background: var(--primary-text-color); pointer-events: none;
          box-shadow: 0 0 0 2px rgba(0,0,0,0.25);
          transition: left 0.35s cubic-bezier(.2,.8,.2,1), transform 0.15s; }
        .dragging .target { transition: transform 0.15s; transform: scaleY(1.15) scaleX(1.4); }
        .dragging .fill { transition: none; }
        .tlabel { position: absolute; top: 50%; transform: translateY(-50%); font-size: calc(var(--bar) * 0.34); font-weight: 500;
          color: var(--primary-text-color); pointer-events: none; white-space: nowrap; }
        .current { position: absolute; top: 0; bottom: 0; width: 0;
          border-left: 2px dotted var(--secondary-text-color); pointer-events: none;
          transition: left 0.6s ease; }
        .cdot { position: absolute; top: 2px; left: -5px; width: 0; height: 0;
          border-left: 4px solid transparent; border-right: 4px solid transparent;
          border-top: 6px solid var(--secondary-text-color); }
        /* Sent, but not confirmed by the unit yet. */
        .wait .target { opacity: 0.55 !important; }
        .anim.wait .target, .anim.wait .tv, .anim.wait .tgt .big { animation: breathe 1.1s ease-in-out infinite; }
        .anim.wait .bar::after { content: ""; position: absolute; inset: 0; pointer-events: none;
          background: linear-gradient(90deg, transparent 30%, rgba(var(--rgb-primary-text-color, 255,255,255), 0.14) 50%, transparent 70%) no-repeat;
          background-size: 60% 100%; animation: sweep 1.3s linear infinite; }
        .fail .bar { box-shadow: 0 0 0 2px var(--error-color, #db4437) inset; }
        .edge { position: absolute; top: 0; bottom: 0; width: 18px; display: flex; align-items: center;
          justify-content: center; pointer-events: none; }
        .edge.hi { right: 0; background: linear-gradient(to left, rgba(255,106,31,0.45), transparent); }
        .edge.lo { left: 0; background: linear-gradient(to right, rgba(43,154,249,0.45), transparent); }
        .anim .edge.live { animation: breathe 2.4s ease-in-out infinite; }
      </style>
      <div class="wrap">
        <div class="head">
          <div class="ttl"></div>
          <div class="side tgt"><span class="big"></span><span class="sub"><span>Target</span><span class="done d1"><ha-icon icon="mdi:check-circle"></ha-icon>reached</span></span></div>
          <div class="side now"><span class="mid"></span><span class="sub act"><ha-icon></ha-icon><span></span></span></div>
        </div>
        <div class="track">
          <button class="nudge minus" aria-label="Lower target"><ha-icon icon="mdi:minus"></ha-icon></button>
          <div class="bar" tabindex="0" role="slider">
            <div class="fill"></div>
            <div class="gap"></div>
            <div class="ticks"></div>
            <span class="end lo"></span><span class="end hi"></span>
            <div class="edge lo"></div><div class="edge hi"></div>
            <div class="current"><div class="cdot"></div></div>
            <div class="target"></div>
            <span class="tlabel"><span class="tv"></span> <span class="done d2"><ha-icon icon="mdi:check-circle"></ha-icon></span></span>
          </div>
          <button class="nudge plus" aria-label="Raise target"><ha-icon icon="mdi:plus"></ha-icon></button>
        </div>
      </div>`;
    const bar = this.shadowRoot.querySelector(".bar");
    bar.addEventListener("pointerdown", (e) => {
      if (e.button) return;
      bar.setPointerCapture(e.pointerId);
      bar.classList.add("dragging");
      this._drag = this._valueAt(e.clientX);
      this._render();
    });
    bar.addEventListener("pointermove", (e) => {
      if (this._drag === undefined) return;
      this._drag = this._valueAt(e.clientX);
      this._render();
    });
    const end = (e) => {
      if (this._drag === undefined) return;
      bar.classList.remove("dragging");
      const v = this._drag;
      this._drag = undefined;
      // The page scrolled instead (a swipe over the bar on a phone): leave the target alone.
      if (e.type === "pointercancel") { this._render(); return; }
      this._pending = v;
      this._send(v);
    };
    bar.addEventListener("pointerup", end);
    bar.addEventListener("pointercancel", end);
    const nudge = (dir) => {
      const from = this._target();
      // No target yet: start from the middle of the scale.
      const v = this._clamp(Number.isFinite(from) ? from + dir * this._step()
        : Math.round((this._config.min + this._config.max) / 2));
      // At the end of the scale, or past it: + must never lower the target, nor − raise it.
      if (Number.isFinite(from) && (v - from) * dir <= 0) return;
      this._pending = v;
      this._render();
      clearTimeout(this._kbTimer);
      this._kbTimer = setTimeout(() => this._send(v), 700);
    };
    this.shadowRoot.querySelector(".minus").addEventListener("click", () => nudge(-1));
    this.shadowRoot.querySelector(".plus").addEventListener("click", () => nudge(1));
    bar.addEventListener("keydown", (e) => {
      const dir = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
      if (!dir) return;
      e.preventDefault();
      nudge(dir);
    });
  }

  _step() { return Number(this._entity?.attributes.target_temp_step) || 0.5; }
  // Within the scale, and within what the unit accepts.
  _clamp(v) {
    const { min, max } = this._config, a = this._entity?.attributes || {};
    const lo = Math.max(min, num(a.min_temp) || min), hi = Math.min(max, num(a.max_temp) || max);
    return lo > hi ? v : Math.min(hi, Math.max(lo, v));
  }
  _valueAt(x) {
    const r = this.shadowRoot.querySelector(".bar").getBoundingClientRect();
    const { min, max } = this._config;
    const raw = min + ((x - r.left) / r.width) * (max - min);
    const step = this._step();
    return this._clamp(Number((Math.round(raw / step) * step).toFixed(2)));
  }
  _target() {
    if (this._drag !== undefined) return this._drag;
    if (this._pending !== undefined) return this._pending;
    const sent = this._waiting.temp;
    if (sent && !sent.failed) return sent.value;
    return this._config.hide_no_target === false ? num(this._entity?.attributes.temperature) : targetOf(this._entity);
  }
  _send(v) {
    const id = this._entity?.entity_id;
    if (!id || !this._hass) return;
    clearTimeout(this._kbTimer);
    this._pending = undefined;
    const near = this._step() / 2;
    press(this._hass, id, "temp", { value: v, label: deg(v),
      done: (states) => Math.abs(num(states[id]?.attributes.temperature) - v) < near,
      call: () => this._hass.callService("climate", "set_temperature", { entity_id: id, temperature: v }) });
  }
  _pct(v) {
    const { min, max } = this._config;
    return ((Math.min(max, Math.max(min, v)) - min) / (max - min)) * 100;
  }

  // Hides the tile's own icon, name and state line. The tile card has no setting for
  // this, so a style goes into the tile's shadow root; it is removed when switched off.
  _tileHeader(hide) {
    let n = this;
    for (let i = 0; i < 8 && n; i++) {
      n = n.getRootNode()?.host;
      if (n?.tagName === "HUI-TILE-CARD") break;
    }
    const root = n?.tagName === "HUI-TILE-CARD" && n.shadowRoot;
    if (!root) { if (hide && !this._retry) this._retry = setTimeout(() => { this._retry = 0; this._tileHeader(!!this._config?.hide_header); }, 300); return; }
    let st = root.getElementById("thermostrip-hide-header");
    if (hide && !st) {
      st = document.createElement("style");
      st.id = "thermostrip-hide-header";
      st.textContent = `ha-tile-container > [slot=icon], ha-tile-container > [slot=info], .content { display: none !important; }
        ha-tile-container { --tile-container-padding: 0; } .container > hui-card-features, ha-tile-container > [slot=features] { padding-top: 12px; }`;
      root.appendChild(st);
    } else if (!hide && st) st.remove();
    const inner = root.querySelector("ha-tile-container")?.shadowRoot;
    // The tile may not have drawn its inside yet.
    if (hide && !inner && (this._tries = (this._tries || 0) + 1) < 20) setTimeout(() => this._tileHeader(!!this._config?.hide_header), 300);
    if (inner) {
      let st2 = inner.getElementById("thermostrip-hide-header");
      if (hide && !st2) {
        st2 = document.createElement("style");
        st2.id = "thermostrip-hide-header";
        st2.textContent = `.content { display: none !important; } .container { padding-top: 0 !important; gap: 0 !important; }`;
        inner.appendChild(st2);
      } else if (!hide && st2) st2.remove();
    }
  }
  _render() {
    if (!this._config || !this._entity) return;
    if (!this.shadowRoot) this._build();
    if (!this._lp) {
      // Long-press the title or temperatures for HA's full climate dialog (history, presets, swing).
      this._lp = true;
      const head = this.shadowRoot.querySelector(".head");
      let timer;
      const cancel = () => clearTimeout(timer);
      head.addEventListener("pointerdown", () => {
        cancel();
        timer = setTimeout(() => {
          navigator.vibrate?.(15);
          this.dispatchEvent(new CustomEvent("hass-more-info", { detail: { entityId: this._entity?.entity_id }, bubbles: true, composed: true }));
        }, 500);
      });
      for (const ev of ["pointerup", "pointerleave", "pointercancel", "pointermove"]) head.addEventListener(ev, ev === "pointermove" ? (e) => { if (Math.abs(e.movementX) + Math.abs(e.movementY) > 6) cancel(); } : cancel);
      head.addEventListener("contextmenu", (e) => e.preventDefault());
      head.style.cursor = "pointer";
      head.style.userSelect = "none";
      head.style.webkitUserSelect = "none";
    }
    const s = this._entity;
    const c = this._config;
    const { min, max } = c;
    const z = sizeOf(c);
    this._tileHeader(!!c.hide_header);
    const $ = (q) => this.shadowRoot.querySelector(q);
    const fmt = (v) => deg(v);
    this.style.setProperty("--bar", `${z.bar}px`);
    this.style.setProperty("--big", `${z.big}px`);
    this.style.setProperty("--sub", `${z.sub}px`);
    const wrap = $(".wrap");
    wrap.classList.toggle("anim", this._animate);
    const readout = c.readout || "both"; // both | room | off
    const roomOnly = readout === "room";
    $(".head").style.display = readout === "off" ? "none" : "";
    // Fan and dry modes have no target, so the bar and the big target go; the room temperature readout stays.
    const noTarget = c.hide_no_target !== false && NO_TARGET.includes(s.state);
    $(".track").style.display = noTarget ? "none" : "";
    this.style.display = noTarget && readout === "off" ? "none" : "";
    $(".tgt").style.display = roomOnly || noTarget ? "none" : "";
    $(".head").classList.toggle("room", roomOnly);
    const title = (c.title || "").trim();
    $(".ttl").textContent = title;
    $(".ttl").style.display = title ? "" : "none";
    $(".head").classList.toggle("titled", !!title);
    // Title with the action switched off: one line, title and room temperature at the same size.
    $(".head").classList.toggle("plain", !!title && roomOnly && c.show_action === false);
    for (const b of this.shadowRoot.querySelectorAll(".nudge")) b.style.display = c.show_buttons ? "" : "none";

    const ticks = $(".ticks");
    const tickKey = `${min}-${max}-${c.show_scale}`;
    if (ticks.dataset.key !== tickKey) {
      ticks.dataset.key = tickKey;
      ticks.innerHTML = "";
      if (c.show_scale) {
        for (let t = Math.ceil(min) + 1; t < max; t++) {
          const d = document.createElement("div");
          d.className = "tick";
          d.style.left = `${this._pct(t)}%`;
          ticks.appendChild(d);
        }
      }
    }

    const off = s.state === "off" || s.state === "unavailable";
    const color = MODE_COLOR[s.state] || "var(--primary-color)";
    const target = this._target();
    const hasTarget = Number.isFinite(target);
    const sent = this._waiting.temp;
    wrap.classList.toggle("wait", this._drag === undefined && (this._pending !== undefined || !!(sent && !sent.failed)));
    wrap.classList.toggle("fail", !!sent?.failed);
    const tp = hasTarget ? this._pct(target) : 0;
    const fill = $(".fill");
    fill.style.width = off || !hasTarget ? "0" : `${tp}%`;
    fill.style.background = color;
    // Bar strength: auto follows the theme (stronger on dark cards, lighter on white so the number stays readable).
    const dark = this._hass?.themes?.darkMode ?? matchMedia("(prefers-color-scheme: dark)").matches;
    const strength = { soft: 0.35, medium: 0.6, solid: 1 }[c.bar_strength] ?? (dark ? 0.55 : 0.32);
    this.style.setProperty("--fill-op", strength);
    const action = s.attributes.hvac_action;
    const running = !off && action && !["idle", "off"].includes(action);
    const idle = !off && action === "idle";
    $(".target").style.display = hasTarget ? "" : "none";
    $(".target").style.left = `${tp}%`;
    $(".target").style.opacity = off ? 0.4 : 1;
    // Light theme: the line takes the mode colour instead of heavy black.
    $(".target").style.background = !dark && !off ? color : "";

    // In-bar label only when the readout is hidden.
    const tl = $(".tlabel");
    tl.style.display = readout !== "both" && hasTarget ? "" : "none";
    tl.querySelector(".tv").textContent = hasTarget ? fmt(target) : "";
    // Reached: the unit has gone idle at its target, so everything rests and a tick shows.
    // Only when the unit is idle and the room really is near the target; units report idle between cycles too.
    const curNow = num(s.attributes.current_temperature);
    const nearTarget = !Number.isFinite(curNow) || !hasTarget || Math.abs(curNow - target) <= 1;
    const reached = c.show_reached !== false && idle && nearTarget;
    for (const d of this.shadowRoot.querySelectorAll(".done")) d.classList.toggle("show", reached);
    tl.style.left = tp < 60 ? `calc(${tp}% + 10px)` : "auto";
    tl.style.right = tp < 60 ? "auto" : `calc(${100 - tp}% + 10px)`;

    // Readout: big target on the left, room temperature and what the unit is doing on the right.
    const big = $(".big");
    big.textContent = hasTarget ? fmt(target) : "–";
    big.style.color = off ? "var(--secondary-text-color)" : "";
    const cur = num(s.attributes.current_temperature);
    const hasCur = Number.isFinite(cur);
    $(".mid").textContent = hasCur ? fmt(cur) : "";
    const [actText, actMode] = s.state === "unavailable" ? ["Unavailable", null] : ACTION[action] || [off ? "Off" : "", null];
    const act = $(".act");
    const place = roomOnly && !c.title ? "Current temperature" : "Inside";
    const showAct = c.show_action !== false && actText;
    act.querySelector("span").textContent = hasCur ? `${place}${showAct ? ` · ${actText}` : ""}` : actText;
    const arrow = c.show_action !== false && running && hasCur && hasTarget
      ? (cur > target + 0.4 ? "mdi:arrow-down" : cur < target - 0.4 ? "mdi:arrow-up" : "") : "";
    const icon = act.querySelector("ha-icon");
    icon.style.display = arrow ? "" : "none";
    if (arrow) icon.setAttribute("icon", arrow);
    icon.className = arrow ? "going" : "";
    act.style.color = c.show_action !== false && running && actMode ? MODE_COLOR[actMode] : "";

    // Progress: the stretch still to go between the room and the target, flowing towards the target.
    const gap = $(".gap");
    const showGap = c.show_progress && hasCur && hasTarget && !off && Math.abs(cur - target) >= 0.5;
    gap.classList.toggle("show", showGap);
    if (showGap) {
      const a = this._pct(Math.min(cur, target)), b = this._pct(Math.max(cur, target));
      gap.style.left = `${a}%`;
      gap.style.width = `${b - a}%`;
      gap.style.background = `color-mix(in srgb, ${color} ${running ? 45 : 22}%, transparent)`;
      gap.classList.toggle("flowing", running && c.flow);
      gap.classList.toggle("to-l", cur > target);
      gap.classList.toggle("to-r", cur < target);
    }

    // Room temperature on the bar: a marker inside the range, a glowing edge outside it.
    const show = c.show_current && hasCur;
    const inside = show && cur >= min && cur <= max;
    $(".current").style.display = inside ? "" : "none";
    if (inside) $(".current").style.left = `clamp(4px, ${this._pct(cur)}%, calc(100% - 6px))`;
    $(".edge.hi").style.display = show && cur > max ? "" : "none";
    $(".edge.lo").style.display = show && cur < min ? "" : "none";
    for (const e of this.shadowRoot.querySelectorAll(".edge")) e.classList.toggle("live", running);
    const near = (p) => inside && Math.abs(this._pct(cur) - p) < 7;
    $(".end.lo").textContent = c.show_scale ? min : "";
    $(".end.hi").textContent = c.show_scale ? max : "";
    $(".end.lo").style.opacity = near(0) || (show && cur < min) ? 0 : "";
    $(".end.hi").style.opacity = near(100) || (show && cur > max) ? 0 : "";

    const bar = $(".bar");
    bar.setAttribute("aria-valuemin", min);
    bar.setAttribute("aria-valuemax", max);
    if (hasTarget) bar.setAttribute("aria-valuenow", target);
    bar.setAttribute("aria-label", `${s.attributes.friendly_name || "Climate"} target temperature`);
  }
}

// ---------------------------------------------------------------- button rows
const ROW_CSS = `${BASE_CSS}
  .row button.rest { animation: rest 2.6s ease-in-out infinite; }
  @keyframes rest { 50% { opacity: 0.55; } }
  .row { display: flex; gap: 6px; height: 100%; container-type: inline-size; }
  /* Narrow cards: speed buttons drop their text and keep the fan, bars, moon or A. */
  @container (max-width: 460px) { .stack button.lv > span:not(.lvl) { display: none; } .stack button.lv { gap: 3px; } }
  button { position: relative; flex: 1 1 0; min-width: 0; border: 0; margin: 0; padding: 0; cursor: pointer;
    border-radius: var(--feature-border-radius, 12px);
    background: rgba(var(--rgb-primary-text-color, 255,255,255), 0.06);
    color: var(--secondary-text-color); display: flex; align-items: center; justify-content: center;
    gap: 6px; font: inherit; overflow: hidden;
    transition: background 0.25s ease, color 0.25s ease, transform 0.12s ease; }
  button:hover { background: rgba(var(--rgb-primary-text-color, 255,255,255), 0.1); }
  button:active { transform: scale(0.94); }
  button:focus-visible { outline: 2px solid var(--primary-color); outline-offset: -2px; }
  button ha-icon { --mdc-icon-size: var(--icon, 22px); display: flex; flex: none; }
  .ico { display: flex; align-items: flex-end; gap: 2px; flex: none; }
  .lvl { flex: none; display: flex; align-items: flex-end; gap: 1.5px; height: 11px; margin-bottom: 1px; }
  .lvl i { width: 3px; border-radius: 1px; background: currentColor; opacity: 0.3; }
  .lvl i.f { opacity: 1; }
  .lvl.auto { font-size: 10px; font-weight: 700; line-height: 11px; }
  .lvl.moon { height: auto; margin-bottom: 0; }
  .lvl.moon ha-icon { --mdc-icon-size: 14px; }
  button span { font-size: var(--label, 14px); font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .stack button { flex-direction: column; gap: 0; }
  .stack button span { font-size: var(--stack, 12px); line-height: 1.2; }
  button.on { color: #fff; }
  .anim button.on { animation: pop 0.3s ease; }
  /* Pressed, but not confirmed by the unit yet: outlined with a light passing over, while the
     setting it replaces fades back. It fills in once the unit reports the change. */
  button.wait { color: var(--primary-text-color); outline: 2px dashed var(--wait); outline-offset: -2px;
    box-shadow: none !important;
    background: color-mix(in srgb, var(--wait) 18%, transparent) !important; }
  button.wait ha-icon { color: var(--wait); }
  .anim button.wait { outline-style: solid; animation: none; }
  .anim button.wait::after { content: ""; position: absolute; inset: 0; pointer-events: none;
    background: linear-gradient(90deg, transparent 20%, color-mix(in srgb, var(--wait) 45%, transparent) 50%, transparent 80%) no-repeat;
    background-size: 60% 100%; animation: sweep 1.3s linear infinite; }
  button.leaving { opacity: 0.45; }
  button.fail { outline: 2px solid var(--error-color, #db4437); outline-offset: -2px; }
  .anim button.fail { animation: shake 0.35s ease; }
  @keyframes shake { 25% { transform: translateX(-4px); } 50% { transform: translateX(4px); } 75% { transform: translateX(-2px); } }
  select.wait { opacity: 0.6; }
  button.on.off { color: var(--primary-text-color); background: rgba(var(--rgb-primary-text-color, 255,255,255), 0.22); }
  .anim button.on ha-icon.spin { animation: spin var(--spin, 1.5s) linear infinite; }
  .anim button.on ha-icon.flicker { animation: flicker 1.4s ease-in-out infinite; transform-origin: 50% 90%; }
  .anim button.on ha-icon.drip { animation: drip 1.6s ease-in-out infinite; }
  .anim button.on ha-icon.breathe { animation: breathe 2.4s ease-in-out infinite; }
  select { width: 100%; height: 100%; border: 0; border-radius: var(--feature-border-radius, 12px);
    padding: 0 14px; font: inherit; font-size: var(--label, 14px); color: var(--primary-text-color);
    background: rgba(var(--rgb-primary-text-color, 255,255,255), 0.06); cursor: pointer;
    transition: background 0.25s; }
`;

// When the buttons get too narrow for icon and label side by side, the label goes underneath,
// with a fan speed's bars staying beside the fan. The width it takes comes from the longest button.
// buttons: [label, has speed bars, can show the small A]
const narrowCss = (buttons, z) => {
  const need = Math.max(...buttons.map(([label, bars, badge]) =>
    z.icon + 6 + [...String(label)].length * z.label * 0.56 + (bars ? 18 : 0) + (badge ? 14 : 0) + 8));
  return `@container (max-width: ${Math.ceil(buttons.length * need + (buttons.length - 1) * 6)}px) {
    button { display: grid; grid-template-columns: auto auto; place-content: center; align-items: center; gap: 0 3px; }
    button > ha-icon, button > span:not(.lvl) { grid-column: 1 / -1; justify-self: center; }
    button > span:not(.lvl) { grid-row: 2; max-width: 100%; box-sizing: border-box; padding: 0 2px; font-size: var(--stack, 12px); line-height: 1.2; }
    button:has(> .lvl:not(.auto)) > ha-icon { grid-column: 1; justify-self: end; }
    button > .lvl { grid-column: 2; grid-row: 1; justify-self: start; }
    button > .lvl.auto { display: none; }
    button > .pa { position: absolute; top: 3px; right: 5px; line-height: 1; }
  }`;
};

class ButtonRowFeature extends FeatureBase {
  // Settings that mean "nothing on" stay grey when chosen.
  _neutral(o) { return o === "off"; }
  // More buttons than this and the labels go under the icons.
  get _stackAfter() { return 5; }
  // A name from the editor's "Rename labels" wins over the built-in one.
  _text(o) { return (this._config.labels || {})[o] || this._meta(o)[1]; }
  static renameField(modes, meta) {
    return { type: "expandable", name: "labels", title: "Rename labels", icon: "mdi:rename-outline", schema: modes.map((m) =>
      ({ name: m, hint: `${meta(m)} (default)`, selector: { text: {} } })) };
  }
  _render() {
    const s = this._entity;
    if (!this._config || !s) return;
    if (!this.shadowRoot) this.attachShadow({ mode: "open" });
    const z = sizeOf(this._config);
    this.style.height = `${z.row}px`;
    this.style.setProperty("--icon", `${z.icon}px`);
    this.style.setProperty("--label", `${z.label}px`);
    this.style.setProperty("--stack", `${z.stack}px`);
    const options = this._options(s);
    // Nothing to choose from, such as a heater without fan speeds: no empty row.
    this.style.display = options.length ? "" : "none";
    const current = this._current(s);
    const sent = this._waiting[this._kind];
    const wanted = sent && !sent.failed ? sent.value : undefined;
    const key = JSON.stringify([options, current, s.state, s.attributes.hvac_action, this._config, sent?.value, sent?.failed]);
    if (key === this._key) return;
    const changedOnly = this._key && this._lastOptions === JSON.stringify(options) && this._lastCfg === JSON.stringify(this._config);
    this._key = key;
    this._lastOptions = JSON.stringify(options);
    this._lastCfg = JSON.stringify(this._config);

    if (this._config.style === "dropdown") {
      this.shadowRoot.innerHTML = `<style>${ROW_CSS}</style><select aria-label="${this._label}"></select>`;
      const sel = this.shadowRoot.querySelector("select");
      for (const o of options) {
        const opt = document.createElement("option");
        opt.value = o;
        opt.textContent = this._text(o);
        opt.selected = o === (wanted ?? current);
        sel.appendChild(opt);
      }
      sel.classList.toggle("wait", wanted !== undefined);
      sel.addEventListener("change", () => this._set(sel.value));
      return;
    }

    // Labels sit beside the icon when there is room, under it when the row is busy.
    const labels = this._config.show_labels !== false;
    const stack = labels && options.length > this._stackAfter;
    if (!changedOnly) {
      const narrow = labels && !stack && options.length
        ? narrowCss(options.map((o) => [this._text(o), this._meta(o)[3] !== undefined, !!this._badge]), z) : "";
      this.shadowRoot.innerHTML = `<style>${ROW_CSS}${narrow}</style><div class="row" role="group" aria-label="${this._label}"></div>`;
      const row = this.shadowRoot.querySelector(".row");
      for (const o of options) {
        const icon = this._meta(o)[0], label = this._text(o);
        const b = document.createElement("button");
        b.dataset.value = o;
        if (this._meta(o)[3] !== undefined) b.classList.add("lv");
        b.title = label;
        b.innerHTML = `<ha-icon icon="${icon}"></ha-icon>${labels ? `<span>${esc(label)}</span>` : ""}${levelHtml(this._meta(o)[3], this._meta(o)[4])}<sup class="pa" hidden style="font-size:0.7em;font-weight:700;margin-left:1px;align-self:flex-start">A</sup>`;
        // A button can also have a hold action (fan Auto: hold for full Auto).
        let timer, held = false;
        if (this._hold) {
          b.addEventListener("pointerdown", () => { held = false; timer = setTimeout(() => { held = true; this._hold(o); }, 500); });
          for (const ev of ["pointerup", "pointerleave", "pointercancel"]) b.addEventListener(ev, () => clearTimeout(timer));
          b.addEventListener("contextmenu", (e) => e.preventDefault());
        }
        b.addEventListener("click", () => { if (held) { held = false; return; } this._set(o); });
        row.appendChild(b);
      }
    }
    const row = this.shadowRoot.querySelector(".row");
    row.classList.toggle("stack", stack);
    row.classList.toggle("anim", this._animate);
    for (const b of row.querySelectorAll("button")) {
      const o = b.dataset.value;
      const on = this._isOn ? this._isOn(o, current) : o === current;
      const isSent = !!sent && (this._isOn ? this._isOn(o, sent.value) : o === sent.value);
      const wait = isSent && !sent.failed;
      const badge = b.querySelector(".pa");
      if (badge) badge.hidden = !(this._badge && this._badge(o, wait ? sent.value : current));
      b.classList.toggle("wait", wait);
      b.classList.toggle("fail", isSent && !!sent.failed);
      b.classList.toggle("leaving", on && wanted !== undefined && !wait);
      b.setAttribute("aria-busy", wait);
      b.style.setProperty("--wait", (!this._neutral(o) && this._color(o, s)) || "var(--secondary-text-color)");
      const wasOn = b.classList.contains("on");
      b.classList.toggle("on", on);
      b.classList.toggle("off", this._neutral(o));
      b.classList.toggle("rest", on && this._label === "Mode" && o === s.state && isResting(s));
      b.setAttribute("aria-pressed", on);
      b.style.background = on && !this._neutral(o) ? this._color(o, s) : "";
      const icon = b.querySelector("ha-icon");
      icon.className = on ? this._motion(o, s) : "";
      icon.style.setProperty("--spin", `${this._meta(o)[2] || 1.5}s`);
      if (on && !wasOn && this._animate) { b.style.animation = "none"; void b.offsetWidth; b.style.animation = ""; }
    }
  }
}

class Modes extends ButtonRowFeature {
  static defaults = { show_labels: true, style: "icons", size: "medium", animate: true };
  static getStubConfig() { return { type: "custom:thermostrip-modes" }; }
  static schema(entity) {
    const modes = entity?.attributes.hvac_modes || Object.keys(MODE_META);
    return [
      { name: "hvac_modes", selector: { select: { multiple: true, reorder: true, mode: "list",
        options: modes.map((m) => ({ value: m, label: (MODE_META[m] || [0, m])[1] })) } } },
      { name: "style", selector: { select: { mode: "dropdown", options: [
        { value: "icons", label: "Buttons" }, { value: "dropdown", label: "Dropdown" }] } } },
      SIZE_FIELD,
      { name: "show_labels", selector: { boolean: {} } },
      { name: "animate", selector: { boolean: {} } },
      ButtonRowFeature.renameField(modes, (m) => (MODE_META[m] || [0, m])[1]),
    ];
  }
  get _label() { return "Mode"; }
  get _kind() { return "mode"; }
  // Some units have both heat_cool and auto; two buttons called Auto can't be told apart.
  _text(m) {
    const both = m === "heat_cool" && !(this._config.labels || {})[m] && (this._entity?.attributes.hvac_modes || []).includes("auto");
    return both ? "Heat/Cool" : super._text(m);
  }
  _options(s) {
    const all = s.attributes.hvac_modes || [];
    const pick = this._config.hvac_modes;
    return pick && pick.length ? pick.filter((m) => all.includes(m)) : all;
  }
  _current(s) { return s.state; }
  _meta(m) { return MODE_META[m] || ["mdi:thermostat", m]; }
  _color(m) { return MODE_COLOR[m]; }
  _motion(m, s) {
    const running = s.attributes.hvac_action && !["idle", "off"].includes(s.attributes.hvac_action);
    const motion = { cool: "breathe", heat: "flicker", dry: "drip", fan_only: "spin", heat_cool: "breathe", auto: "breathe" };
    return running ? motion[m] || "" : "";
  }
  _set(m) {
    const id = this._entity.entity_id;
    press(this._hass, id, "mode", { value: m, label: this._text(m), done: (states) => states[id]?.state === m,
      call: () => this._hass.callService("climate", "set_hvac_mode", { entity_id: id, hvac_mode: m }) });
  }
}

class FanSpeeds extends ButtonRowFeature {
  static defaults = { show_labels: true, style: "icons", size: "medium", animate: true };
  static getStubConfig() { return { type: "custom:thermostrip-fan" }; }
  static schema(entity) {
    const modes = entity?.attributes.fan_modes || ["Auto", "Low", "Mid", "High"];
    return [
      { name: "fan_modes", selector: { select: { multiple: true, reorder: true, mode: "list",
        options: modes.map((m) => ({ value: m, label: (FAN_META[String(m).toLowerCase()] || [0, m])[1] })) } } },
      { name: "style", selector: { select: { mode: "dropdown", options: [
        { value: "icons", label: "Buttons" }, { value: "dropdown", label: "Dropdown" }] } } },
      SIZE_FIELD,
      { name: "show_labels", selector: { boolean: {} } },
      { name: "animate", selector: { boolean: {} } },
      { name: "pair_auto", selector: { boolean: {} } },
      { name: "speed_default", selector: { select: { mode: "dropdown", options: [
        { value: "auto", label: "Speeds use their Auto version (hold for fixed)" },
        { value: "fixed", label: "Fixed speeds (hold for the Auto version)" }] } } },
      ButtonRowFeature.renameField(modes, (m) => (FAN_META[String(m).toLowerCase()] || [0, m])[1]),
    ];
  }
  get _label() { return "Fan speed"; }
  get _kind() { return "fan"; }
  // Units with "Low/Auto"-style modes (Daikin ducted) get speed buttons plus an Auto switch.
  // Units with a plain Auto only (most splits) keep one button per mode.
  _pairs(s) {
    if (this._config.pair_auto === false || this._config.style === "dropdown") return null;
    const all = s.attributes.fan_modes || [];
    const pairs = {};
    for (const m of all) {
      const hit = /^(.+?)\s*\/\s*auto$/i.exec(String(m));
      const base = hit && all.find((x) => String(x).toLowerCase() === hit[1].toLowerCase());
      if (base) pairs[base] = m;
    }
    return Object.keys(pairs).length ? { pairs, plain: all.find((x) => String(x).toLowerCase() === "auto"),
      paired: new Set(Object.values(pairs)) } : null;
  }
  _options(s) {
    const all = s.attributes.fan_modes || [];
    const pick = this._config.fan_modes;
    const list = pick && pick.length ? pick.filter((m) => all.includes(m)) : all;
    const p = this._pairs(s);
    return p ? list.filter((m) => !p.paired.has(m)) : list;
  }
  // Which button a mode belongs to: "High/Auto" lights High (with a small A).
  _base(m, p) { return Object.keys(p.pairs).find((k) => p.pairs[k] === m) || m; }
  _isOn(o, current) {
    const p = this._entity && this._pairs(this._entity);
    return p ? o === this._base(current, p) : o === current;
  }
  _badge(o, current) {
    const p = this._entity && this._pairs(this._entity);
    return !!p && p.paired.has(current) && o === this._base(current, p);
  }
  // Speeds use their Auto variant by default (speed_default: fixed swaps that); hold for the other one.
  _variant(o, hold) {
    const p = this._pairs(this._entity);
    if (!p || !p.pairs[o]) return o;
    const auto = (this._config.speed_default || "auto") === "auto";
    return auto !== !!hold ? p.pairs[o] : o;
  }
  _hold(o) {
    if (navigator.vibrate) navigator.vibrate(15);
    this._send(this._variant(o, true));
  }
  _current(s) { return s.attributes.fan_mode; }
  _meta(m) { return FAN_META[String(m).toLowerCase()] || ["mdi:fan", m, 1.5, undefined]; }
  // Fan buttons follow the running mode's colour, so the card reads as one.
  _color(_m, s) { return MODE_COLOR[s.state] || "var(--primary-color)"; }
  // The selected fan spins at its speed while the unit is working; it rests once idle.
  _motion(_m, s) {
    const a = s.attributes.hvac_action;
    return s.state !== "off" && (s.state === "fan_only" || (a && !["idle", "off"].includes(a))) ? "spin" : "";
  }
  _set(o) { this._send(this._variant(o, false)); }
  _send(m) {
    // Already there, unless a different speed is still on its way.
    if (!m || (m === this._entity.attributes.fan_mode && !this._waiting.fan)) return;
    const id = this._entity.entity_id;
    press(this._hass, id, "fan", { value: m, label: this._text(m), done: (states) => states[id]?.attributes.fan_mode === m,
      call: () => this._hass.callService("climate", "set_fan_mode", { entity_id: id, fan_mode: m }) });
  }
}

// ---------------------------------------------------------------- presets and swing
const PRESET_META = {
  none: ["mdi:circle-off-outline", "None"], away: ["mdi:home-export-outline", "Away"], eco: ["mdi:leaf", "Eco"],
  boost: ["mdi:rocket-launch", "Boost"], comfort: ["mdi:sofa", "Comfort"], home: ["mdi:home", "Home"],
  sleep: ["mdi:bed", "Sleep"], activity: ["mdi:motion-sensor", "Activity"],
};
const SWING_META = {
  off: ["mdi:arrow-oscillating-off", "Off"], on: ["mdi:arrow-oscillating", "On"],
  vertical: ["mdi:arrow-up-down", "Vertical"], horizontal: ["mdi:arrow-left-right", "Horizontal"],
  both: ["mdi:arrow-all", "Both"], "3d": ["mdi:arrow-all", "3D"],
};
// A row for a setting that is a plain list on the climate entity: `${what}_modes`, `${what}_mode` and set_${what}_mode.
const listRow = (what, label, meta, icon) => class extends ButtonRowFeature {
  static defaults = { show_labels: true, style: "icons", size: "medium", animate: true };
  static getStubConfig() { return { type: `custom:thermostrip-${what}` }; }
  static schema(entity) {
    const modes = entity?.attributes[`${what}_modes`] || [];
    const name = (m) => (meta[String(m).toLowerCase()] || [0, m])[1];
    return [
      ...(modes.length ? [{ name: `${what}_modes`, selector: { select: { multiple: true, reorder: true, mode: "list",
        options: modes.map((m) => ({ value: m, label: name(m) })) } } }] : []),
      { name: "style", selector: { select: { mode: "dropdown", options: [
        { value: "icons", label: "Buttons" }, { value: "dropdown", label: "Dropdown" }] } } },
      SIZE_FIELD,
      { name: "show_labels", selector: { boolean: {} } },
      { name: "animate", selector: { boolean: {} } },
      ButtonRowFeature.renameField(modes, name),
    ];
  }
  get _label() { return label; }
  get _kind() { return what; }
  get _stackAfter() { return 3; }
  _neutral(o) { return ["off", "none"].includes(String(o).toLowerCase()); }
  _options(s) {
    const all = s.attributes[`${what}_modes`] || [], pick = this._config[`${what}_modes`];
    return pick && pick.length ? pick.filter((m) => all.includes(m)) : all;
  }
  _current(s) { return s.attributes[`${what}_mode`]; }
  _meta(m) { return meta[String(m).toLowerCase()] || [icon, m]; }
  _color(_m, s) { return MODE_COLOR[s.state] || "var(--primary-color)"; }
  _motion() { return ""; }
  _set(m) {
    const id = this._entity.entity_id, key = `${what}_mode`;
    press(this._hass, id, what, { value: m, label: this._text(m), done: (states) => states[id]?.attributes[key] === m,
      call: () => this._hass.callService("climate", `set_${key}`, { entity_id: id, [key]: m }) });
  }
};
class Presets extends listRow("preset", "Preset", PRESET_META, "mdi:tune-variant") {}
class Swing extends listRow("swing", "Swing", SWING_META, "mdi:arrow-oscillating") {}

// ---------------------------------------------------------------- zones
// Zone switches (or any on/off entity) as buttons inside the climate tile.
// A zone that is on takes the running mode's colour.
const zoneOn = (st) => !!st && !["off", "closed", "unavailable", "unknown"].includes(st.state);
class Zones extends FeatureBase {
  static defaults = { size: "medium", show_labels: true, animate: true, style: "outline" };
  static getStubConfig() { return { type: "custom:thermostrip-zones", zones: [] }; }
  static schema(_entity, cfg) {
    const ids = cfg?.zones || [];
    return [
      { name: "zones", selector: { entity: { multiple: true, domain: ["switch", "input_boolean", "fan", "climate", "cover"] } } },
      { name: "style", selector: { select: { mode: "dropdown", options: [
        { value: "outline", label: "Coloured outline" }, { value: "filled", label: "Filled" }] } } },
      SIZE_FIELD,
      { name: "show_labels", selector: { boolean: {} } },
      { name: "animate", selector: { boolean: {} } },
      { type: "expandable", name: "labels", title: "Rename labels", icon: "mdi:rename-outline", schema: ids.map((id) =>
        ({ name: id, hint: `${id} (default: its name)`, selector: { text: {} } })) },
      { type: "expandable", name: "icons", title: "Icons", icon: "mdi:shape-outline", schema: ids.map((id) =>
        ({ name: id, hint: id, selector: { icon: {} } })) },
    ];
  }
  _render() {
    const s = this._entity, h = this._hass;
    if (!this._config || !s || !h) return;
    if (!this.shadowRoot) this.attachShadow({ mode: "open" });
    const z = sizeOf(this._config);
    this.style.height = `${z.row}px`;
    this.style.setProperty("--icon", `${z.icon}px`);
    this.style.setProperty("--label", `${z.label}px`);
    this.style.setProperty("--stack", `${z.stack}px`);
    const ids = (this._config.zones || []).filter((id) => h.states[id]);
    const waiting = this._waiting;
    const key = JSON.stringify([ids.map((id) => [h.states[id].state, !!waiting[`zone:${id}`], waiting[`zone:${id}`]?.failed]), s.state, this._config]);
    if (key === this._key) return;
    this._key = key;
    const color = s.state === "off" ? "var(--secondary-text-color)" : MODE_COLOR[s.state] || "var(--primary-color)";
    const labels = this._config.show_labels !== false;
    // Outline: a zone that is on gets a coloured border, tint and icon, so it reads apart from the mode buttons.
    // The unit is running but every zone is shut: nothing is being conditioned, so the row pulses amber.
    const allOff = s.state !== "off" && s.state !== "unavailable" && ids.length > 0 &&
      ids.every((id) => !zoneOn(h.states[id]));
    const look = (on) => allOff ? "color:#e8b10c;box-shadow:inset 0 0 0 2px #e8b10c;background:color-mix(in srgb, #e8b10c 12%, transparent)"
      : !on ? "" : this._config.style === "filled"
      ? (s.state !== "off" ? `background:${color}` : "background:rgba(var(--rgb-primary-text-color,255,255,255),0.22)")
      : `color:${color};box-shadow:inset 0 0 0 2px ${color};background:color-mix(in srgb, ${color} 14%, transparent)`;
    const nameOf = (id) => (this._config.labels || {})[id] || h.states[id].attributes.friendly_name || id;
    const row = `<div class="row ${this._animate ? "anim" : ""}" role="group" aria-label="Zones">${ids.map((id) => {
      const st = h.states[id], on = zoneOn(st);
      const name = esc(nameOf(id));
      const icon = esc((this._config.icons || {})[id] || st.attributes.icon || (on ? "mdi:home" : "mdi:home-outline"));
      const sent = waiting[`zone:${id}`];
      return `<button data-id="${id}" class="${on ? "on" : ""}${allOff ? " warn" : ""}${sent ? (sent.failed ? " fail" : " wait") : ""}" aria-pressed="${on}" aria-busy="${!!sent && !sent.failed}" title="${allOff ? `${name}: all zones are off` : name}"
        style="--wait:${color};${look(on)}">
        <ha-icon icon="${icon}"></ha-icon>${labels ? `<span>${name}</span>` : ""}</button>`;
    }).join("")}</div>`;
    this.shadowRoot.innerHTML = `<style>${ROW_CSS}${labels && ids.length ? narrowCss(ids.map((id) => [nameOf(id)]), z) : ""}
      .anim button.warn { animation: breathe 1.8s ease-in-out infinite; }</style>${ids.length ? row : ""}`;
    for (const b of this.shadowRoot.querySelectorAll("button"))
      b.addEventListener("click", () => this._toggle(b.dataset.id));
  }
  _toggle(id) {
    const kind = `zone:${id}`, was = this._hass.states[id]?.state, now = this._waiting[kind];
    // A second tap while waiting would toggle it straight back, or twice.
    if (now && !now.failed) return;
    const name = (this._config.labels || {})[id] || this._hass.states[id]?.attributes.friendly_name || id;
    press(this._hass, this._entity.entity_id, kind, { value: id, label: `${name} ${zoneOn(this._hass.states[id]) ? "off" : "on"}`,
      done: (states) => ![was, "unavailable", "unknown"].includes(states[id]?.state),
      call: () => this._hass.callService("homeassistant", "toggle", { entity_id: id }) });
  }
}

// ---------------------------------------------------------------- title row
// Title on the left, room temperature on the right, same size. Its own feature so other
// rows (like the status line) can sit between it and the slider. Long-press opens HA's dialog.
class Header extends FeatureBase {
  static defaults = { size: "medium", show_temp: true, hide_header: true, show_icon: false,
    alert: false, alert_threshold: 3, alert_above_colour: [255, 106, 31], alert_below_colour: [43, 154, 249] };
  static getStubConfig() { return { type: "custom:thermostrip-header" }; }
  static schema() {
    return [
      { name: "title", hint: "Title (leave empty for the device name)", selector: { text: {} } },
      { type: "grid", name: "", schema: [
        { name: "show_icon", selector: { boolean: {} } },
        { name: "icon", hint: "Icon (leave empty to use the room's icon)", selector: { icon: {} } },
      ] },
      { name: "show_temp", selector: { boolean: {} } },
      { name: "alert", selector: { boolean: {} } },
      { type: "grid", name: "", schema: [
        { name: "alert_threshold", selector: { number: { min: 0.5, max: 20, step: 0.5, mode: "box", unit_of_measurement: "°" } } },
        { name: "alert_above_colour", selector: { color_rgb: {} } },
        { name: "alert_below_colour", selector: { color_rgb: {} } },
      ] },
      { name: "status", selector: { select: { mode: "dropdown", options: [
        { value: "none", label: "None" }, { value: "center", label: "In the middle of the title row" }] } } },
      SIZE_FIELD,
      { name: "hide_header", selector: { boolean: {} } },
    ];
  }
  _render() {
    const s = this._entity, c = this._config;
    if (!c || !s) return;
    if (!this.shadowRoot) {
      this.attachShadow({ mode: "open" });
      this.shadowRoot.innerHTML = `<style>
        :host { display: block; }
        .row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 0 4px;
          font-size: var(--t); font-weight: 500; color: var(--primary-text-color); line-height: 1.2;
          cursor: pointer; user-select: none; -webkit-user-select: none; }
        .name { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
        .temp { flex: none; transition: color 0.4s; }
        .ico { display: none; flex: none; --mdc-icon-size: calc(var(--t) * 1.05); color: var(--secondary-text-color); transition: color 0.4s; }
        .ico.on { display: flex; }
        .lead { display: flex; align-items: center; gap: 10px; min-width: 0; }
        .row.mid { display: grid; grid-template-columns: 1fr auto 1fr; }
        .row.mid .lead { grid-column: 1; }
        .row.mid .st { grid-column: 2; }
        .row.mid .temp { grid-column: 3; justify-self: end; }
        .st { display: none; min-width: 0; }
        .row.mid .st { display: block; }
      </style><div class="row"><span class="lead"><ha-icon class="ico"></ha-icon><span class="name"></span></span><thermostrip-status class="st"></thermostrip-status><span class="temp"></span></div>`;
      const row = this.shadowRoot.querySelector(".row");
      let timer;
      const cancel = () => clearTimeout(timer);
      row.addEventListener("pointerdown", () => {
        cancel();
        timer = setTimeout(() => {
          navigator.vibrate?.(15);
          this.dispatchEvent(new CustomEvent("hass-more-info", { detail: { entityId: this._entity?.entity_id }, bubbles: true, composed: true }));
        }, 500);
      });
      for (const ev of ["pointerup", "pointerleave", "pointercancel"]) row.addEventListener(ev, cancel);
      row.addEventListener("pointermove", (e) => { if (Math.abs(e.movementX) + Math.abs(e.movementY) > 6) cancel(); });
      row.addEventListener("contextmenu", (e) => e.preventDefault());
    }
    this._tileHeader(c.hide_header !== false);
    // Status in the middle reuses the status-line feature, centred, a step smaller than the title.
    const mid = c.status === "center";
    this.shadowRoot.querySelector(".row").classList.toggle("mid", mid);
    if (mid) {
      const st = this.shadowRoot.querySelector(".st");
      const cfg = JSON.stringify({ size: c.size });
      // The status element may not be defined yet on first load; render again once it is.
      if (!st.setConfig) { customElements.whenDefined("thermostrip-status").then(() => { this._key = ""; this._render(); }); return; }
      if (st._cfgKey !== cfg) { st._cfgKey = cfg; st.setConfig({ type: "custom:thermostrip-status", align: "center", show_when: "on", size: c.size === "large" ? "medium" : "small" }); }
      st.context = this._ctx;
      if (this._hass) st.hass = this._hass;
      else st.stateObj = s;
    }
    this.style.setProperty("--t", `${Math.round(sizeOf(c).big * 0.62)}px`);
    this.shadowRoot.querySelector(".name").textContent = (c.title || "").trim() || s.attributes.friendly_name || "";
    const cur = num(s.attributes.current_temperature);
    const t = this.shadowRoot.querySelector(".temp");
    t.textContent = c.show_temp !== false && Number.isFinite(cur) ? deg(cur) : "";
    // Temperature alert: the room temperature takes a colour once it is this far from the target.
    const target = targetOf(s);
    const off = s.state === "off" || s.state === "unavailable";
    let alert = "";
    if (c.alert && !off && Number.isFinite(cur) && Number.isFinite(target)) {
      const th = Number(c.alert_threshold) || 3;
      if (cur >= target + th) alert = rgbCss(c.alert_above_colour, "#ff6a1f");
      else if (cur <= target - th) alert = rgbCss(c.alert_below_colour, "#2b9af9");
    }
    t.style.color = alert;
    // Icon: chosen, or the room's own icon from its area, or a thermostat.
    const ico = this.shadowRoot.querySelector(".ico");
    ico.classList.toggle("on", !!c.show_icon);
    if (c.show_icon) {
      const h = this._hass, ent = h?.entities?.[s.entity_id];
      const area = ent?.area_id || h?.devices?.[ent?.device_id]?.area_id;
      ico.setAttribute("icon", c.icon || h?.areas?.[area]?.icon || "mdi:thermostat");
      const action = s.attributes.hvac_action;
      const running = !off && action && !["idle", "off"].includes(action);
      ico.style.color = running ? MODE_COLOR[(ACTION[action] || [])[1] || s.state] || "" : "";
    }
  }
}

// ---------------------------------------------------------------- status line
// "Cooling to 24° · Med fan" as its own feature, so it can sit anywhere in the tile.
class Status extends FeatureBase {
  static defaults = { size: "medium", show_when: "running", show_target: true, show_fan: true, align: "left", colour: true };
  static getStubConfig() { return { type: "custom:thermostrip-status" }; }
  static schema() {
    return [
      { name: "show_when", selector: { select: { mode: "dropdown", options: [
        { value: "running", label: "Only while heating, cooling or drying" },
        { value: "on", label: "Whenever the unit is on" }, { value: "always", label: "Always (shows Off too)" }] } } },
      { name: "align", selector: { select: { mode: "dropdown", options: [
        { value: "left", label: "Left" }, { value: "center", label: "Centre" }, { value: "right", label: "Right" }] } } },
      SIZE_FIELD,
      { name: "show_target", selector: { boolean: {} } },
      { name: "show_fan", selector: { boolean: {} } },
      { name: "colour", selector: { boolean: {} } },
    ];
  }
  _render() {
    const s = this._entity, c = this._config;
    if (!c || !s) return;
    if (!this.shadowRoot) {
      this.attachShadow({ mode: "open" });
      this.shadowRoot.innerHTML = `<style>
        :host { display: block; }
        .line { display: flex; align-items: center; gap: 6px; padding: 0 4px; font-size: var(--sub); font-weight: 500;
          color: var(--secondary-text-color); white-space: nowrap; overflow: hidden; transition: color 0.3s; }
        .line.fail { color: var(--error-color, #db4437) !important; }
        .line span { overflow: hidden; text-overflow: ellipsis; }
        .line ha-icon { --mdc-icon-size: calc(var(--sub) + 4px); display: flex; flex: none; }
      </style><div class="line"><ha-icon></ha-icon><span></span></div>`;
    }
    const z = sizeOf(c);
    this.style.setProperty("--sub", `${Math.round(z.sub * 1.1)}px`);
    const off = s.state === "off" || s.state === "unavailable";
    const action = s.attributes.hvac_action;
    const running = !off && action && !["idle", "off"].includes(action);
    // The newest press still waiting (or just failed). It only brings a hidden line up when the unit is being
    // switched to a mode, as the line is about to appear anyway.
    const [kind, sent] = Object.entries(this._waiting).sort((a, b) => b[1].at - a[1].at)[0] || [];
    const show = c.show_when === "always" || (c.show_when === "on" ? !off : running) || (kind === "mode" && sent.value !== "off");
    this.style.display = show ? "" : "none";
    if (!show) return;
    const [actText, actMode] = s.state === "unavailable" ? ["Unavailable", null] : ACTION[action] || [off ? "Off" : (MODE_META[s.state] || [0, s.state])[1], null];
    const t = targetOf(s);
    const parts = [];
    let head = actText || "";
    if (c.show_target !== false && !off && Number.isFinite(t)) {
      // "Cooling to 23°", but "Idle · set to 23°" while it isn't heading there.
      if (["idle", "fan"].includes(action)) { parts.push(head); head = `set to ${deg(t)}`; }
      else head += `${head ? " to " : ""}${deg(t)}`;
    }
    if (head) parts.push(head);
    const fan = s.attributes.fan_mode;
    if (c.show_fan !== false && !off && fan) parts.push(`${(FAN_META[String(fan).toLowerCase()] || [0, fan])[1].replace(/ A$/, " Auto")} fan`);
    if (sent) {
      const what = kind === "fan" ? `${sent.label.replace(/ A$/, " Auto")} fan` : kind === "swing" ? `${sent.label} swing` : sent.label;
      parts.length = 0;
      parts.push(sent.failed === "error" ? `Couldn't set ${what}` : sent.failed ? `No response yet to ${what}`
        : kind !== "mode" ? `Setting ${what}…` : sent.value === "off" ? "Turning off…" : `Switching to ${what}…`);
    }
    const line = this.shadowRoot.querySelector(".line");
    line.classList.toggle("fail", !!sent?.failed);
    line.style.justifyContent = { center: "center", right: "flex-end" }[c.align] || "flex-start";
    line.querySelector("span").textContent = parts.join(" · ");
    const mode = kind === "mode" && !sent.failed ? sent.value : actMode || (running ? s.state : null);
    line.style.color = c.colour !== false && mode && MODE_COLOR[mode] ? MODE_COLOR[mode] : "";
    const icon = line.querySelector("ha-icon");
    const ic = (MODE_META[mode] || [])[0];
    icon.style.display = ic ? "" : "none";
    if (ic) icon.setAttribute("icon", ic);
  }
}

Header.prototype._tileHeader = Slider.prototype._tileHeader;

// ---------------------------------------------------------------- visual editor
const LABELS = {
  min: "Scale start", max: "Scale end", 
  show_scale: "Show scale and ticks", size: "Text size", readout: "Readout above the bar", show_buttons: "Show − and + buttons", hide_header: "Hide the tile's icon and name", title: "Title beside the readout", bar_strength: "Bar colour strength", show_action: "Show what the unit is doing (Cooling, Idle…)", show_current: "Mark room temperature on the bar", show_progress: "Shade the gap between room and target", flow: "Flow towards the target while running", animate: "Animate", hvac_modes: "Modes (tick and drag to order; none ticked shows all)",
  fan_modes: "Fan speeds (tick and drag to order; none ticked shows all)", preset_modes: "Presets (tick and drag to order; none ticked shows all)", swing_modes: "Swing (tick and drag to order; none ticked shows all)", style: "Style", show_labels: "Show labels", zones: "Zone switches", icons: "Icons", show_when: "Show", show_reached: "Show the target reached tick", hide_no_target: "Hide the slider in fan and dry modes", pair_auto: "Combine Low/Auto-style modes with their speed",  speed_default: "Tapping a speed", show_icon: "Show an icon", alert: "Colour the room temperature when it is far from the target", alert_threshold: "How far (degrees)", alert_above_colour: "Colour when warmer", alert_below_colour: "Colour when cooler", show: "Show this part", collapse_when_off: "Show only the title and modes while off", accent: "Mode colour on the card", entity: "Climate entity", show_temp: "Show the room temperature", status: "Status (Cooling to 24° · Med fan)", align: "Alignment", show_target: "Include the target temperature", show_fan: "Include the fan speed", colour: "Colour it by mode",
};
const FEATURES = {
  "custom:thermostrip-slider": Slider,
  "custom:thermostrip-modes": Modes,
  "custom:thermostrip-fan": FanSpeeds,
  "custom:thermostrip-preset": Presets,
  "custom:thermostrip-swing": Swing,
  "custom:thermostrip-zones": Zones,
  "custom:thermostrip-status": Status,
  "custom:thermostrip-header": Header,
};

class Editor extends HTMLElement {
  setConfig(config) { this._config = config; this._render(); }
  set hass(hass) { this._hass = hass; this._render(); }
  set context(ctx) { this._ctx = ctx; this._render(); }
  _render() {
    if (!this._config || !this._hass) return;
    const cls = FEATURES[this._config.type];
    if (!cls) return;
    if (!this._form) {
      this._form = document.createElement("ha-form");
      this._form.computeLabel = (s) => s.hint || LABELS[s.name] || s.name;
      this._form.addEventListener("value-changed", (e) => {
        const config = { type: this._config.type, ...tidy({ ...e.detail.value, type: undefined }, FEATURES[this._config.type].defaults) };
        this.dispatchEvent(new CustomEvent("config-changed", { detail: { config }, bubbles: true, composed: true }));
      });
      this.appendChild(this._form);
    }
    const entity = this._hass.states[this._ctx?.entity_id];
    fillForm(this._form, this._hass, cls.schema(entity, this._config), { ...cls.defaults, ...this._config });
  }
}

// ---------------------------------------------------------------- full card
// One card with every part, set up in one editor. Each part is the matching tile feature,
// so the look is the same; the card adds collapse-when-off and the mode colour edge.
const PARTS = [
  ["header", "thermostrip-header", () => Header, "Title row", "mdi:format-title"],
  ["status", "thermostrip-status", () => Status, "Status line", "mdi:information-outline"],
  ["slider", "thermostrip-slider", () => Slider, "Slider", "mdi:thermometer"],
  ["modes", "thermostrip-modes", () => Modes, "Modes", "mdi:sun-snowflake-variant"],
  ["fan", "thermostrip-fan", () => FanSpeeds, "Fan speeds", "mdi:fan"],
  ["preset", "thermostrip-preset", () => Presets, "Presets", "mdi:tune-variant"],
  ["swing", "thermostrip-swing", () => Swing, "Swing", "mdi:arrow-oscillating"],
  ["zones", "thermostrip-zones", () => Zones, "Zones", "mdi:home-outline"],
];
// What the card starts each part with, before your own settings.
const CARD_PARTS = {
  header: { show: true, size: "large", hide_header: false, show_icon: true },
  status: { show: false },
  slider: { show: true, size: "large", readout: "off", show_scale: false, show_current: false, show_progress: false, hide_header: false },
  modes: { show: true },
  fan: { show: true },
  preset: { show: false },
  swing: { show: false },
  zones: { show: true },
};
const CARD_DEFAULTS = { accent: "edge", collapse_when_off: false };
const COLLAPSIBLE = ["status", "slider", "fan", "preset", "swing", "zones"];

class ThermostripCard extends HTMLElement {
  static getConfigElement() { return document.createElement("thermostrip-card-editor"); }
  static getStubConfig(hass) {
    return { entity: Object.keys(hass?.states || {}).find((e) => e.startsWith("climate.")) || "" };
  }
  setConfig(config) {
    if (!config?.entity) throw new Error("Choose a climate entity");
    this._config = config;
    this._built = "";
    this._render();
  }
  set hass(h) {
    const old = this._hass;
    this._hass = h;
    if (!sameFor(old, h, [this._config?.entity, ...(this._config?.zones?.zones || [])])) this._render();
    else for (const el of this._els || []) el.hass = h;
  }
  // A press can show or hide the status line, so the card redraws too.
  connectedCallback() { PENDING_VIEWS.add(this); this._render(); }
  disconnectedCallback() { PENDING_VIEWS.delete(this); }
  getCardSize() { return 4; }
  getGridOptions() { return { columns: 12, rows: "auto", min_columns: 6 }; }
  _part(name) { return { ...CARD_PARTS[name], ...(this._config[name] || {}) }; }
  _render() {
    const c = this._config, h = this._hass;
    if (!c || !h) return;
    const s = h.states[c.entity];
    if (!this.shadowRoot) this.attachShadow({ mode: "open" });
    const key = JSON.stringify(c);
    if (this._built !== key) {
      this._built = key;
      this.shadowRoot.innerHTML = `<style>
        ha-card { position: relative; overflow: hidden; padding: 14px 12px 12px; transition: background 0.4s; }
        .wide { container: strip / inline-size; }
        .body { display: flex; flex-direction: column; gap: 10px; }
        /* Double width: modes and fan speeds share a row. */
        @container strip (min-width: 820px) {
          .body.pair { display: grid; grid-template-columns: 5fr 7fr; }
          .body.pair > :not([data-part=modes], [data-part=fan]) { grid-column: 1 / -1; }
        }
        .edge.rest { animation: rest 2.6s ease-in-out infinite; }
        @keyframes rest { 50% { opacity: 0.35; } }
        .edge { position: absolute; left: 0; top: 0; bottom: 0; width: 5px; background: transparent; transition: background 0.4s; }
        .part[hidden] { display: none; }
        .warn { padding: 8px; color: var(--error-color); }
      </style><ha-card><div class="edge"></div><div class="wide"><div class="body"></div></div></ha-card>`;
      const body = this.shadowRoot.querySelector(".body");
      this._els = [];
      for (const [name, tag] of PARTS) {
        const pc = this._part(name);
        if (pc.show === false) continue;
        if (name === "zones" && !(pc.zones || []).length) continue;
        const wrap = document.createElement("div");
        wrap.className = "part";
        wrap.dataset.part = name;
        const el = document.createElement(tag);
        const { show, ...rest } = pc;
        el.setConfig({ type: `custom:${tag}`, ...rest });
        el.context = { entity_id: c.entity };
        wrap.appendChild(el);
        body.appendChild(wrap);
        this._els.push(el);
      }
    }
    if (!s) {
      this.shadowRoot.querySelector(".body").innerHTML = `<div class="warn">${esc(c.entity)} not found</div>`;
      // Start again when it comes back, such as after Home Assistant restarts.
      this._built = "";
      return;
    }
    // Drawn here rather than left to their own hass check: what they show or hide decides the layout below.
    for (const el of this._els) { el._hass = h; el._render(); }
    const off = s.state === "off" || s.state === "unavailable";
    // A part that has hidden itself (the slider in fan and dry modes) takes its row gap with it.
    for (const w of this.shadowRoot.querySelectorAll(".part"))
      w.hidden = !!(c.collapse_when_off && off && COLLAPSIBLE.includes(w.dataset.part)) || w.firstElementChild.style.display === "none";
    const shown = (n) => this.shadowRoot.querySelector(`.part[data-part=${n}]:not([hidden])`);
    this.shadowRoot.querySelector(".body").classList.toggle("pair", !!(shown("modes") && shown("fan")));
    // Mode colour: an edge or a faint tint while running, fainter while idle, none when off.
    const action = s.attributes.hvac_action;
    const running = !off && action && !["idle", "off"].includes(action);
    const resting = isResting(s);
    const colour = off ? "" : MODE_COLOR[resting ? s.state : (ACTION[action] || [])[1] || s.state] || "";
    const accent = c.accent || "edge";
    const strength = resting ? 70 : running ? 100 : 40;
    this.shadowRoot.querySelector(".edge").classList.toggle("rest", resting);
    const card = this.shadowRoot.querySelector("ha-card");
    this.shadowRoot.querySelector(".edge").style.background =
      accent === "edge" && colour ? `color-mix(in srgb, ${colour} ${strength}%, transparent)` : "transparent";
    card.style.background = accent === "tint" && colour
      ? `color-mix(in srgb, ${colour} ${running ? 9 : 4}%, var(--ha-card-background, var(--card-background-color)))` : "";
  }
}

class ThermostripCardEditor extends HTMLElement {
  setConfig(config) { this._config = config; this._render(); }
  set hass(h) { this._hass = h; this._render(); }
  _render() {
    if (!this._config || !this._hass) return;
    if (!this._form) {
      this._form = document.createElement("ha-form");
      this._form.computeLabel = (sch) => sch.hint || LABELS[sch.name] || sch.name;
      this._form.addEventListener("value-changed", (e) => {
        const { type, ...rest } = e.detail.value;
        const config = { type: "custom:thermostrip-card", ...tidy(rest, CARD_DEFAULTS) };
        for (const [name, , cls] of PARTS) {
          if (!config[name]) continue;
          const { hide_header, ...pc } = config[name];
          config[name] = tidy(pc, { ...cls().defaults, ...CARD_PARTS[name] });
          if (!Object.keys(config[name]).length) delete config[name];
        }
        this.dispatchEvent(new CustomEvent("config-changed", { detail: { config }, bubbles: true, composed: true }));
      });
      this.appendChild(this._form);
    }
    const c = this._config;
    const entity = this._hass.states[c.entity];
    // The tile-only options make no sense inside the card.
    const strip = (list) => list.filter((f) => f.name !== "hide_header");
    const schema = [
      { name: "entity", selector: { entity: { domain: "climate" } } },
      { name: "collapse_when_off", selector: { boolean: {} } },
      { name: "accent", selector: { select: { mode: "dropdown", options: [
        { value: "edge", label: "Coloured edge" }, { value: "tint", label: "Faint tint" }, { value: "none", label: "None" }] } } },
      ...PARTS.map(([name, , cls, title, icon]) => ({
        type: "expandable", name, title, icon,
        schema: [{ name: "show", selector: { boolean: {} } }, ...strip(cls().schema(entity, { ...CARD_PARTS[name], ...(c[name] || {}) }))],
      })),
    ];
    const data = { ...CARD_DEFAULTS, ...c };
    for (const [name, , cls] of PARTS) data[name] = { ...cls().defaults, ...CARD_PARTS[name], ...(c[name] || {}) };
    fillForm(this._form, this._hass, schema, data);
  }
}

// ---------------------------------------------------------------- registration
if (!customElements.get("thermostrip-editor")) customElements.define("thermostrip-editor", Editor);
window.customCardFeatures = window.customCardFeatures || [];
const TYPES = [
  ["thermostrip-header", Header, "Thermostrip title row", "Name and room temperature, with an optional status in the middle"],
  ["thermostrip-slider", Slider, "Thermostrip slider", "Flat target temperature slider with − and + buttons"],
  ["thermostrip-status", Status, "Thermostrip status line", "Cooling to 24° · Med fan"],
  ["thermostrip-modes", Modes, "Thermostrip modes", "Colour-coded mode buttons"],
  ["thermostrip-fan", FanSpeeds, "Thermostrip fan speeds", "Fan speed buttons with speed bars"],
  ["thermostrip-preset", Presets, "Thermostrip presets", "Preset buttons such as Eco and Boost"],
  ["thermostrip-swing", Swing, "Thermostrip swing", "Swing (vane) buttons"],
  ["thermostrip-zones", Zones, "Thermostrip zones", "Zone switches as buttons"],
];
for (const [tag, cls, name, description] of TYPES) {
  if (!customElements.get(tag)) customElements.define(tag, cls);
  if (!window.customCardFeatures.some((f) => f.type === tag)) {
    window.customCardFeatures.push({
      type: tag, name, description, configurable: true,
      supported: (stateObj) => !!stateObj?.entity_id?.startsWith("climate."),
      isSupported: (_hass, context) => !!context?.entity_id?.startsWith("climate."),
    });
  }
}
console.info(`%c THERMOSTRIP %c ${VERSION} `, "color:#fff;background:#2b9af9;font-weight:600", "color:#2b9af9");

// ---------------------------------------------------------------- floor plan heat map
// Rooms drawn as rectangles (in any units, e.g. traced off a floor plan), each tinted by its temperature.
const HEAT_STOPS = [[0, [43, 154, 249]], [0.3, [31, 191, 166]], [0.55, [232, 177, 12]], [0.78, [255, 106, 31]], [1, [229, 57, 53]]];
const HUM_STOPS = [[0, [232, 177, 12]], [0.35, [31, 191, 166]], [0.65, [31, 191, 166]], [1, [43, 154, 249]]];
const stopColour = (stops, t) => {
  t = Math.max(0, Math.min(1, t));
  for (let i = 1; i < stops.length; i++) {
    const [p1, c1] = stops[i], [p0, c0] = stops[i - 1];
    if (t <= p1) {
      const f = p1 === p0 ? 0 : (t - p0) / (p1 - p0);
      return `rgb(${c0.map((v, k) => Math.round(v + (c1[k] - v) * f)).join(",")})`;
    }
  }
};
// What each view shows: the plan, and beside or instead of it the rooms as 24-hour bars or as a plain list.
const hasPlan = (view) => view !== "bars" && view !== "list";
const hasBars = (view) => view === "both" || view === "bars";
const hasList = (view) => view === "plan_list" || view === "list";
const AC_WORD = { cool: "Cool", heat: "Heat", dry: "Dry", fan_only: "Fan" };
const AC_GLYPH = { cool: "❄︎", heat: "♨︎", dry: "\u{1F4A7}︎", fan_only: "✸︎" };
const ago = (ms) => {
  const m = Math.round(ms / 60000);
  return m < 60 ? `${m}m ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
};

// Floor plan text: how much bigger than the standard size each text_size is.
const PLAN_TEXT = { medium: 1, large: 1.6, extra_large: 2.2 };
// Text sizes and positions for one room. Bigger text grows only as far as the room allows,
// and a name with several words can take two lines when that lets it be larger.
// An open window: its frame with the sash swung out.
const windowMark = (x, y, size) => `<g class="win" hidden transform="translate(${x} ${y}) scale(${size / 20})"><path d="M3 1h14v18H3z M3 1l9 4v18l-9-4z"/></g>`;
const planText = (r, scale) => {
  const [x, y, w, h] = r.rect;
  const cx = x + w / 2, cy = y + h / 2, name = String(r.name || "");
  const small = Math.min(w, h) < 90;
  const nm0 = small ? 13 : 16, tv0 = small ? 17 : 24;
  const line = (cls, at, size, text = "") => `<text class="${cls}" x="${cx}" y="${at}" style="font-size:${size}px">${esc(text)}</text>`;
  if (scale === 1)
    return windowMark(x + 7, y + 7, 18) + line("nm", cy - (small ? 8 : 12), nm0, name) + line("tv", cy + (small ? 12 : 18), tv0)
      + line("age", cy + (small ? 30 : 42), 12)
      + `<text class="ac" x="${x + w - 16}" y="${y + 18}" style="font-size:22px"></text>`;
  const fit = (lines) => Math.min(nm0 * scale, (w * 0.9) / (Math.max(1, ...lines.map((l) => l.length)) * 0.56));
  let lines = [name];
  const words = name.split(" ");
  for (let i = 1; i < words.length; i++) {
    const two = [words.slice(0, i).join(" "), words.slice(i).join(" ")];
    if (fit(two) > fit(lines) * 1.1) lines = two;
  }
  const reads = r.entity || r.humidity;
  // Room for "26.5° ↑", so the size doesn't jump when an arrow appears.
  let nm = fit(lines), tv = reads ? Math.min(tv0 * scale, (w * 0.9) / 4) : 0;
  const tall = nm * 1.15 * lines.length + tv * 1.2;
  const k = Math.min(1, (h * 0.75) / tall);
  nm *= k; tv *= k;
  const age = Math.max(12, nm * 0.7), ac = Math.min(22 * Math.min(scale, 1.3), Math.min(w, h) * 0.24);
  // Centred, but clear of the AC marker in the corner when there is one.
  const top = Math.max(cy - (tall * k) / 2, r.climate || r.windows ? Math.min(y + ac * 1.3, y + h - tall * k - 4) : y);
  return windowMark(x + ac * 0.3, y + ac * 0.3, ac * 0.85) + lines.map((l, i) => line("nm", top + nm * 1.15 * (i + 0.5), nm, l)).join("")
    + line("tv", top + nm * 1.15 * lines.length + tv * 0.6, tv)
    + line("age", Math.min(top + tall * k + age * 0.6, y + h - age * 0.6), age)
    + `<text class="ac" x="${x + w - ac * 0.7}" y="${y + ac * 0.8}" style="font-size:${ac}px"></text>`;
};

class ThermostripFloorplan extends HTMLElement {
  static getConfigElement() { return document.createElement("thermostrip-floorplan-editor"); }
  static getStubConfig() {
    return { title: "House temperatures", levels: [{ name: "Downstairs", rooms: [
      { name: "Living", rect: [0, 0, 200, 150] }, { name: "Kitchen", rect: [200, 0, 150, 150] }] }] };
  }
  setConfig(config) {
    if (!Array.isArray(config?.levels)) throw new Error("Add floors under levels, each with rooms");
    this._config = { ...PLAN_DEFAULTS, ...config };
    // Rooms used only for the bars or list need no position.
    this._config.levels = config.levels.map((l) => ({ ...l, rooms: (l.rooms || []).map((r) => (r.rect ? r : { ...r, rect: [0, 0, 150, 150] })) }));
    this._mode = this._mode || "temp";
    this._built = false;
    this._trend = this._trend || {};
    this._ids = [this._config.outside, this._config.outside_humidity, ...this._rooms().flatMap((r) => [r.entity, r.humidity, r.windows,
      [].concat(r.climate || []).flatMap((x) => (typeof x === "string" ? x : [x.entity, x.zone]))])].flat(2).filter(Boolean);
    this._render();
  }
  set hass(h) {
    const old = this._hass;
    this._hass = h;
    if (!sameFor(old, h, this._ids || [])) this._render();
    this._history();
    this._dayRange();
    this._lastSeen();
  }
  connectedCallback() { this._tick = setInterval(() => this._render(), 60000); }
  disconnectedCallback() { clearInterval(this._tick); clearTimeout(this._back); if (this._at) this._goTo(0); }
  getCardSize() { return 6; }
  getGridOptions() { return { columns: 12, rows: "auto", min_columns: 6 }; }
  _rooms() { return this._config.levels.flatMap((l) => l.rooms || []); }
  // The first of its sensors with a reading: now, or at the time the timeline is on.
  _read(entity, live) {
    if (this._at && !live) {
      for (const id of [].concat(entity || [])) {
        const v = this._then(id);
        if (Number.isFinite(v)) return { id, v, st: { last_updated: new Date() } };
      }
      return { id: [].concat(entity || [])[0], v: NaN };
    }
    for (const id of [].concat(entity || [])) {
      const st = this._hass.states[id];
      const v = num(st?.state);
      if (st && Number.isFinite(v)) return { id, v, st };
    }
    return { id: [].concat(entity || [])[0], v: NaN };
  }
  // Change over the last trend_minutes, from the recorder, refreshed every 5 minutes.
  async _history() {
    const c = this._config, h = this._hass;
    if (!c || !h?.callWS || c.show_trend === false) return;
    const ids = [...new Set([...this._rooms().flatMap((r) => [].concat(r.entity || [], r.humidity || [])),
      ...(c.view === "plan" ? [] : [].concat(c.outside || [], c.outside_humidity || []))])];
    // Editing sets the config on every change; only new sensors or a new period need asking again.
    const key = `${c.trend_minutes}:${ids.join()}`;
    if (!ids.length || (key === this._histKey && Date.now() - this._histAt < 300000)) return;
    this._histKey = key;
    this._histAt = Date.now();
    try {
      const res = await h.callWS({ type: "history/history_during_period", entity_ids: ids, minimal_response: true,
        no_attributes: true, start_time: new Date(Date.now() - c.trend_minutes * 60000).toISOString() });
      const t = {};
      for (const [id, list] of Object.entries(res || {})) {
        const first = (list || []).map((x) => Number(x.s)).find(Number.isFinite);
        if (first !== undefined) t[id] = first;
      }
      if (key !== this._histKey) return;
      this._trend = t;
      this._render();
    } catch (e) { /* history unavailable: no arrows */ }
  }
  // The sensors on show, for the temperature or humidity view.
  _sensors(hum) {
    const c = this._config;
    return [...new Set([...this._rooms().flatMap((r) => [].concat((hum ? r.humidity : r.entity) || [])),
      ...[].concat((hum ? c.outside_humidity : c.outside) || [])])];
  }
  _raw(ids, start) {
    return !ids.length ? {} : this._hass.callWS({ type: "history/history_during_period", entity_ids: ids, minimal_response: true,
      no_attributes: true, start_time: new Date(start).toISOString() });
  }
  // Saved statistics are far smaller than every recorded change. Empty where a sensor has none, or on older versions.
  async _stats(ids, start, period, types) {
    try {
      return await this._hass.callWS({ type: "recorder/statistics_during_period", statistic_ids: ids, period, types,
        start_time: new Date(start).toISOString() }) || {};
    } catch (e) { return {}; }
  }
  // Each sensor's low and high over the last 24 hours, for the bars. Refreshed every 10 minutes;
  // the current reading stretches the bar in between.
  async _dayRange() {
    const c = this._config, h = this._hass;
    if (!c || !h?.callWS || !hasBars(c.view)) return;
    const ids = this._sensors(this._mode === "hum");
    const key = ids.join();
    this._dayAt = this._dayAt || {};
    if (!ids.length || Date.now() - (this._dayAt[key] || 0) < 600000) return;
    this._dayAt[key] = Date.now();
    try {
      // Whole hours from statistics, then every change since the hour before this one, as the newest hour isn't saved yet.
      const now = Date.now(), hour = 3600000, from = now - 24 * hour, recent = Math.floor(now / hour) * hour - hour;
      const stats = await this._stats(ids, from, "hour", ["min", "max"]);
      const has = ids.filter((id) => stats[id]?.length), rest = ids.filter((id) => !stats[id]?.length);
      const [late, full] = await Promise.all([this._raw(has, recent), this._raw(rest, from)]);
      const day = { ...this._day };
      for (const id of ids) {
        const seen = [...(stats[id] || []).flatMap((x) => [num(x.min), num(x.max)]),
          ...((late || {})[id] || (full || {})[id] || []).map((x) => num(x.s))].filter(Number.isFinite);
        if (seen.length) day[id] = { lo: seen.reduce((a, b) => Math.min(a, b)), hi: seen.reduce((a, b) => Math.max(a, b)) };
      }
      this._day = day;
      this._render();
    } catch (e) { /* history unavailable: dots only */ }
  }
  // When sensors that are offline last had a reading. A restart gives them a new time in Home Assistant,
  // so this comes from the saved hourly averages, which stop when a sensor does.
  async _lastSeen() {
    const c = this._config, h = this._hass;
    if (!c || !h?.callWS || !hasList(c.view) || c.show_updated === "never") return;
    const ids = this._sensors(this._mode === "hum").filter((id) => h.states[id] && !Number.isFinite(num(h.states[id].state)));
    const key = ids.join();
    if (!ids.length || (key === this._seenKey && Date.now() - this._seenAt < 3600000)) return;
    this._seenKey = key;
    this._seenAt = Date.now();
    const stats = await this._stats(ids, Date.now() - 30 * 86400000, "hour", ["mean"]);
    const seen = { ...this._seen };
    for (const id of ids) {
      const last = stats[id]?.[stats[id].length - 1];
      if (last) seen[id] = new Date(last.start).getTime() + 3600000;
    }
    this._seen = seen;
    this._render();
  }
  // The last reading of an offline room, from whichever of its sensors was there last.
  _seenTime(src) {
    const times = [].concat(src || []).map((id) => {
      const saved = this._seen?.[id], went = new Date(this._hass.states[id]?.last_updated).getTime();
      // It went offline in the hour after its last average: that time is the exact one.
      return saved && went >= saved && went - saved < 3600000 ? went : saved;
    }).filter(Boolean);
    return times.length ? Math.max(...times) : null;
  }
  // Timeline: minutes is 0 for now, or negative for that long ago.
  _goTo(minutes) {
    // The heading gets shorter in the past; holding its height keeps the slider still.
    const top = this.shadowRoot.querySelector(".top");
    if (!this._at) top.style.minHeight = `${top.offsetHeight}px`;
    if (!minutes) top.style.minHeight = "";
    this._at = minutes ? Date.now() + minutes * 60000 : null;
    const input = this.shadowRoot.querySelector(".time input");
    if (Number(input.value) !== minutes) input.value = minutes;
    // Back to now by itself, so a wall tablet is never left showing old readings.
    clearTimeout(this._back);
    if (this._at) { this._back = setTimeout(() => this._goTo(0), 120000); this._loadPast(); }
    this._render();
  }
  // Five-minute averages for the last day, fetched the first time the timeline is used.
  async _loadPast() {
    const ids = this._sensors(this._mode === "hum"), key = ids.join();
    this._pastAt = this._pastAt || {};
    if (!ids.length || Date.now() - (this._pastAt[key] || 0) < 600000) return;
    this._pastAt[key] = Date.now();
    this._loading = true;
    this._timeLabel();
    const from = Date.now() - 25 * 3600000;
    try {
      const stats = await this._stats(ids, from, "5minute", ["mean"]);
      const raw = await this._raw(ids.filter((id) => !stats[id]?.length), from);
      const past = { ...this._past };
      for (const id of ids) past[id] = stats[id]?.length
        // A gap in the averages means the sensor was away, so each one only counts for a while.
        ? { keep: 1200000, list: stats[id].map((x) => [new Date(x.start).getTime(), num(x.mean)]) }
        : { keep: Infinity, list: ((raw || {})[id] || []).map((x) => [(x.lu ?? x.lc) * 1000, num(x.s)]) };
      this._past = past;
    } catch (e) { this._pastAt[key] = 0; }
    this._loading = false;
    this._render();
  }
  _then(id) {
    const p = this._past?.[id];
    for (let i = (p?.list.length || 0) - 1; i >= 0; i--) {
      const [t, v] = p.list[i];
      if (t <= this._at) return this._at - t <= p.keep ? v : NaN;
    }
    return NaN;
  }
  _timeLabel() {
    const el = this.shadowRoot?.querySelector(".time");
    if (!el) return;
    this.shadowRoot.querySelector("ha-card").classList.toggle("past", !!this._at);
    el.querySelector("button").disabled = !this._at;
    let text = "Now";
    if (this._at) {
      const l = this._hass.locale || {}, at = new Date(this._at);
      const time = at.toLocaleTimeString(l.language, { hour: "numeric", minute: "2-digit",
        ...(l.time_format === "12" || l.time_format === "24" ? { hour12: l.time_format === "12" } : {}) });
      text = this._loading ? "Loading…" : `${at.toDateString() === new Date().toDateString() ? "Today" : "Yesterday"} ${time}`;
    }
    el.querySelector(".when").textContent = text;
    el.querySelector("input").setAttribute("aria-valuetext", text);
  }
  // Ends of the colour scale: fixed, or a margin either side of the coldest and hottest rooms.
  _scale(hum) {
    const c = this._config, fixed = hum ? [c.humidity_min, c.humidity_max] : [c.min, c.max];
    if (c.scale !== "auto") return fixed;
    const now = this._rooms().map((r) => this._read(hum ? r.humidity : r.entity, true))
      .filter(({ v, st }) => Number.isFinite(v) && !(c.stale_minutes && Date.now() - new Date(st.last_updated).getTime() > c.stale_minutes * 60000))
      .map(({ v }) => v);
    if (!now.length) return fixed;
    const by = Math.max(1, num(c.scale_margin) || 5);
    // Whole degrees, so the ends don't flicker with every small change.
    const lo = Math.floor(Math.min(...now) - by), hi = Math.ceil(Math.max(...now) + by);
    return hum ? [Math.max(0, lo), Math.min(100, hi)] : [lo, hi];
  }
  _barRows() {
    const c = this._config;
    const row = (name, attrs, cls = "") => hasList(c.view) ? `<div class="rb li${cls}" ${attrs} role="button" tabindex="0"><span class="sw"></span><span class="rn"><span class="n">${esc(name)}</span><span class="up"></span></span>
      <span class="does"></span><span class="also"></span><span class="cur"></span></div>` : `<div class="rb${cls}" ${attrs} role="button" tabindex="0"><span class="rn"><span class="n">${esc(name)}</span><span class="rac"></span></span>
      <span class="l24"><span></span></span><span class="t"><span class="rng"></span><span class="dot"></span></span><span class="h24"><span></span></span><span class="cur"></span></div>`;
    return c.levels.map((l, li) => (l.bars === false ? "" : (c.bars_group && l.name ? `<div class="bg" data-g="${li}">${esc(l.name)}</div>` : "")
      + l.rooms.map((r, ri) => ((r.entity || r.humidity) && r.bars !== false ? row(r.name, `data-l="${li}" data-r="${ri}"`) : "")).join(""))).join("")
      + (c.bars_outside !== false && (c.outside || c.outside_humidity) ? row("Outside", "data-out", " outside") : "");
  }
  _bars(hum, lo, hi, stops, unit) {
    const c = this._config;
    const rows = [];
    for (const el of this.shadowRoot.querySelectorAll(".rb")) {
      const out = el.dataset.out !== undefined;
      const r = out ? { name: "Outside" } : c.levels[el.dataset.l].rooms[el.dataset.r];
      const src = out ? (hum ? c.outside_humidity : c.outside) : hum ? r.humidity : r.entity;
      const { id, v, st } = this._read(src);
      const live = Number.isFinite(v), day = this._day?.[id];
      const stale = !!(live && c.stale_minutes && Date.now() - new Date(st.last_updated).getTime() > c.stale_minutes * 60000);
      const a = Math.min(day?.lo ?? Infinity, live ? v : Infinity), b = Math.max(day?.hi ?? -Infinity, live ? v : -Infinity);
      // The list shows temperature and humidity together, so a room with either one belongs in it.
      const other = !hasList(c.view) ? null : out ? (hum ? c.outside : c.outside_humidity) : hum ? r.entity : r.humidity;
      el.hidden = !src && !other;
      if (src || other) rows.push({ el, r, out, src, other, id, v, st, live, stale, day, a, b, level: out ? Infinity : Number(el.dataset.l), room: Number(el.dataset.r) });
    }
    // The plan's colour scale, stretched when a reading falls outside it.
    const x0 = Math.min(lo, ...rows.map((x) => Math.floor(x.a))), x1 = Math.max(hi, ...rows.map((x) => Math.ceil(x.b)));
    const pct = (v) => ((v - x0) / (x1 - x0 || 1)) * 100;
    const colour = (v) => stopColour(stops, (v - lo) / (hi - lo || 1));
    // Hottest or coolest first, then rooms with old or no readings; or the order they're listed in. Outside is always last.
    const rank = (x) => (!x.live ? 2 : x.stale ? 1 : 0);
    // Rows keep their places while the timeline moves.
    if (this._at) for (const x of rows) x.keep = Number(x.el.style.order) || 0;
    const manual = c.bars_sort === "manual", up = c.bars_sort === "coolest" ? -1 : 1;
    const heads = [...this.shadowRoot.querySelectorAll(".bg")];
    const sorted = rows.sort((p, q) => this._at ? p.keep - q.keep : p.out - q.out || (c.bars_group || manual ? p.level - q.level || 0 : 0)
      || (manual ? p.room - q.room : rank(p) - rank(q) || (q.v - p.v) * up) || 0);
    for (const g of heads) {
      const first = sorted.findIndex((x) => x.level === Number(g.dataset.g));
      g.hidden = first < 0;
      // The same place as the level's first row; headings come before rows in the page, so they stay above it.
      g.style.order = first;
    }
    sorted.forEach((x, i) => {
      const { el, r, a, b, v, live, day } = x;
      el.style.order = i;
      el.classList.toggle("stale", x.stale || !live);
      if (hasList(c.view)) { this._listRow(x, hum, unit, live && !x.stale ? colour(v) : ""); return; }
      const bar = el.querySelector(".rng"), dot = el.querySelector(".dot");
      bar.style.display = day ? "" : "none";
      if (day) {
        bar.style.left = `${pct(a)}%`;
        bar.style.width = `${pct(b) - pct(a)}%`;
        bar.style.background = `linear-gradient(90deg, ${[0, 0.25, 0.5, 0.75, 1].map((f) => colour(a + (b - a) * f)).join(",")})`;
      }
      dot.style.display = live ? "" : "none";
      if (live) dot.style.left = `${pct(v)}%`;
      const f = (n) => deg(n, unit);
      el.querySelector(".l24 span").textContent = day ? f(a) : "";
      el.querySelector(".h24 span").textContent = day ? f(b) : "";
      el.querySelector(".cur").textContent = live ? f(v) + this._arrow(x.id, v, hum) : "–";
      const ac = x.out || c.show_ac === false ? null : this._ac(r);
      const g = el.querySelector(".rac");
      g.textContent = ac ? AC_GLYPH[ac] || "" : "";
      g.style.color = ac ? MODE_COLOR[ac] || "" : "";
      el.setAttribute("aria-label", `${r.name}: ${live ? f(v) : "no reading"}${day ? `, ${f(a)} to ${f(b)} in the last 24 hours` : ""}`);
    });
    if (hasBars(c.view)) this.shadowRoot.querySelector(".ax .t").innerHTML = [x0, (x0 + x1) / 2, x1].map((v) => `<span>${deg(v, unit)}</span>`).join("");
  }
  // One row of the list: a colour dot, what the room's AC and windows are doing, and both readings.
  _listRow({ el, r, out, src, other, id, v, st, live, stale }, hum, unit, colour) {
    // Always one decimal for temperatures and none for humidity, so the numbers line up down the list.
    const f = (n, h) => (h ? `${Math.round(n)}%` : `${n.toFixed(1)}°`);
    const o = this._read(other), also = Number.isFinite(o.v) ? f(o.v, !hum) : "";
    // No reading now: every sensor it has is missing, or none can be reached.
    const states = this._at ? [] : [].concat(src || []).map((id) => this._hass.states[id]?.state);
    const why = live || !states.length ? "" : states.every((s) => s === undefined) ? "Not found" : states.some((s) => s === "unavailable") ? "Offline" : "";
    const show = this._config.show_updated, at = live ? new Date(st.last_updated).getTime() : why ? this._seenTime(src) : null;
    const updated = at && !this._at && (show === "always" || (show === "offline" && (!live || stale)))
      ? `${live ? "Updated" : "Last seen"} ${Date.now() - at < 60000 ? "now" : ago(Date.now() - at)}` : "";
    el.classList.toggle("gone", !!why);
    el.querySelector(".up").textContent = updated;
    const running = out ? null : this._ac(r), open = !out && this._open(r).length > 0;
    const ac = this._config.show_ac === false ? "" : AC_WORD[running] || "";
    el.querySelector(".sw").style.background = colour;
    const does = el.querySelector(".does");
    does.innerHTML = [open && `<span class="${running ? "warn" : ""}">Open</span>`, ac && `<span style="color:${MODE_COLOR[running] || ""}">${ac}</span>`].filter(Boolean).join(" · ");
    el.querySelector(".also").textContent = also;
    // The arrow has its own space, kept even when there is none, so it never pushes a number out of line.
    el.querySelector(".cur").innerHTML = (live ? f(v, hum) : why || "–")
      + (this._config.show_trend === false ? "" : `<span class="tr">${live ? this._arrow(id, v, hum).trim() : ""}</span>`);
    el.setAttribute("aria-label", [`${r.name || "Area"}: ${live ? f(v, hum) : why.toLowerCase() || "no reading"}`, updated.toLowerCase(), also && `${hum ? "temperature" : "humidity"} ${also}`,
      open && (running ? "open while the AC is on" : "open"), ac && `AC: ${ac}`].filter(Boolean).join(", "));
  }
  _arrow(id, v, hum) {
    const from = this._trend[id];
    if (this._at || this._config.show_trend === false || from === undefined || !Number.isFinite(v)) return "";
    const d = v - from;
    return Math.abs(d) < (hum ? this._config.humidity_trend_threshold : this._config.trend_threshold) ? "" : d > 0 ? " ↑" : " ↓";
  }
  _open(room) { return this._at ? [] : [].concat(room.windows || []).filter((id) => this._hass.states[id]?.state === "on"); }
  _ac(room) {
    if (this._at) return null;
    for (const item of [].concat(room.climate || [])) {
      const e = typeof item === "string" ? { entity: item } : item;
      const st = this._hass.states[e.entity];
      if (!st || st.state === "off") continue;
      if (e.zone && this._hass.states[e.zone]?.state !== "on") continue;
      // Units that don't report what they're doing count as running in the mode they're set to.
      const action = st.attributes.hvac_action;
      const mode = action ? (ACTION[action] || [])[1] : AC_GLYPH[st.state] && st.state;
      if (mode) return mode;
    }
    return null;
  }
  _render() {
    const c = this._config, h = this._hass;
    if (!c || !h) return;
    if (!this.shadowRoot) this.attachShadow({ mode: "open" });
    // The list on its own shows humidity beside each temperature, so it needs no switch.
    const hasHum = c.view !== "list" && this._rooms().some((r) => r.humidity);
    if (!this._built) {
      this._built = true;
      const levels = c.levels.map((lv, li) => {
        const rs = lv.rooms || [];
        if (!rs.length) return "";
        const x0 = Math.min(...rs.map((r) => r.rect[0])), y0 = Math.min(...rs.map((r) => r.rect[1]));
        const x1 = Math.max(...rs.map((r) => r.rect[0] + r.rect[2])), y1 = Math.max(...rs.map((r) => r.rect[1] + r.rect[3]));
        const pad = 4;
        const rooms = rs.map((r, ri) => {
          const [x, y, w, hh] = r.rect;
          const opens = r.entity || r.humidity || [].concat(r.windows || []).length || [].concat(r.climate || []).length;
          return `<g class="room${opens ? "" : " blank"}" data-l="${li}" data-r="${ri}"${opens ? ' role="button" tabindex="0"' : ""}>
            <rect x="${x}" y="${y}" width="${w}" height="${hh}" rx="6"/>
            ${planText(r, PLAN_TEXT[c.text_size] || 1)}</g>`;
        }).join("");
        return `<div class="lvl" style="flex:${x1 - x0} 1 0"><div class="ln">${esc(lv.name)}</div>
          <svg viewBox="${x0 - pad} ${y0 - pad} ${x1 - x0 + pad * 2} ${y1 - y0 + pad * 2}">${rooms}<rect class="hot" rx="6" hidden/></svg></div>`;
      }).join("");
      this.shadowRoot.innerHTML = `<style>
        ha-card { padding: 14px 14px 12px; }
        .pwide { container: plan / inline-size; }
        .top { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; margin: 0 2px 10px; }
        .title { font-size: 20px; font-weight: 500; }
        .right { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
        /* Each part stays whole. The dot sits in the gap, so it is cut off when a part starts a new line. */
        .sum { display: flex; flex-wrap: wrap; gap: 2px 18px; overflow: hidden; color: var(--secondary-text-color); font-size: 14px; }
        .sum > span { position: relative; white-space: nowrap; }
        .sum > span + span::before { content: "·"; position: absolute; left: -11px; }
        .sum b { color: var(--primary-text-color); font-weight: 600; }
        .seg { display: flex; border-radius: 8px; overflow: hidden; background: rgba(var(--rgb-primary-text-color, 128,128,128), 0.07); }
        .seg button { border: 0; background: none; font: inherit; font-size: 13px; padding: 5px 10px; color: var(--secondary-text-color); cursor: pointer; }
        .seg button.on { background: var(--primary-color); color: var(--text-primary-color, #fff); }
        .plans { display: flex; gap: 14px; flex-wrap: wrap; align-items: flex-start; }
        .lvl { min-width: 0; }
        .ln { font-size: 13px; color: var(--secondary-text-color); margin: 0 0 4px 2px; }
        svg { width: 100%; height: auto; display: block; overflow: visible; }
        .room { cursor: pointer; }
        .room rect { fill: rgba(var(--rgb-primary-text-color, 128,128,128), 0.06); stroke: var(--card-background-color, #fff); stroke-width: 3; transition: fill 0.6s; }
        .room.blank { cursor: default; }
        .room:focus { outline: none; }
        .room:focus-visible rect { stroke: var(--primary-color); }
        /* Marks the hottest area. Drawn after every area, so a neighbour never covers an edge. */
        .hot { fill: none; stroke: var(--primary-text-color); stroke-width: 3.5; pointer-events: none; }
        .room.stale .tv { opacity: 0.4; }
        text { text-anchor: middle; dominant-baseline: middle; fill: var(--primary-text-color); pointer-events: none; }
        .nm { opacity: 0.75; }
        .tv { font-weight: 600; }
        .age { fill: var(--secondary-text-color); }
        .ac { font-weight: 700; }
        .room.none .nm { opacity: 0.4; }
        .win path { fill: none; stroke: var(--secondary-text-color); stroke-width: 2; stroke-linejoin: round; }
        /* Open while that area's AC is running. */
        .win.waste path { stroke: #e8b10c; stroke-width: 2.6; }
        .win.waste { animation: waste 1.8s ease-in-out infinite; }
        @keyframes waste { 50% { opacity: 0.45; } }
        @media (prefers-reduced-motion: reduce) { .win.waste { animation: none; } }
        .warning { flex: 0 0 100%; margin-top: -6px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 14px; font-weight: 500; color: var(--warning-color, #e8b10c); }
        .time { display: flex; align-items: center; gap: 10px; margin-top: 10px; font-size: 13px; color: var(--secondary-text-color); }
        .time input { flex: 1; min-width: 0; height: 28px; margin: 0; accent-color: var(--primary-color); cursor: pointer; }
        .time .when { min-width: 9.5em; text-align: right; font-variant-numeric: tabular-nums; }
        .time button { border: 0; border-radius: 8px; padding: 6px 12px; font: inherit; cursor: pointer; color: var(--primary-text-color);
          background: rgba(var(--rgb-primary-text-color, 128,128,128), 0.08); }
        /* Keeps its place while hidden, so the slider doesn't change width under a finger. */
        .time button:disabled { visibility: hidden; }
        .past .time .when { color: var(--primary-color); font-weight: 600; }
        [hidden] { display: none !important; }
        .bars { display: flex; flex-direction: column; container-type: inline-size; font-size: var(--bt, 14px); }
        .pbox:not([hidden]) ~ .bars { margin-top: 18px; }
        /* Phones: levels one under the other, so rooms stay big enough to read and tap. */
        @container plan (max-width: 420px) { .plans { flex-direction: column; } .lvl { flex: none !important; width: 100%; }
          .time { flex-wrap: wrap; gap: 2px 10px; } .time input { flex: 1 0 100%; } .time .when { flex: 1; text-align: left; } }
        /* Double width: the bars sit beside the plan. */
        @container plan (min-width: 690px) {
          .main.both { display: grid; grid-template-columns: 3fr 2fr; gap: 28px; align-items: center; }
          .main.both .bars { margin-top: 0; font-size: min(var(--bt, 14px), 16px); }
        }
        .bh { order: -1; font-size: 13px; color: var(--secondary-text-color); margin: 0 0 4px 2px; }
        .rb, .ax { display: grid; grid-template-columns: minmax(24%, 7.6em) 2.6em 1fr 2.6em 3.9em; gap: 4px 10px; align-items: center; }
        .rb { padding: 0.4em 2px; border-radius: 8px; cursor: pointer; user-select: none; -webkit-user-select: none; }
        .rb:focus-visible { outline: 2px solid var(--primary-color); }
        .rn { display: flex; gap: 5px; min-width: 0; color: var(--primary-text-color); }
        .rn .n { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .t { position: relative; height: 0.75em; border-radius: 1em; background: rgba(var(--rgb-primary-text-color, 128,128,128), 0.07); }
        .rng { position: absolute; top: 0; bottom: 0; min-width: 0.75em; border-radius: 1em; opacity: 0.85; transition: left 0.6s, width 0.6s; }
        .dot { position: absolute; top: 50%; width: 0.6em; height: 1.2em; border-radius: 0.3em; transform: translate(-50%, -50%); box-sizing: border-box;
          background: var(--primary-text-color); border: 2px solid var(--card-background-color, #fff); transition: left 0.6s; }
        .l24, .h24 { color: var(--secondary-text-color); white-space: nowrap; }
        .l24 span, .h24 span { font-size: 0.85em; }
        .l24 { text-align: right; }
        .cur { font-weight: 600; text-align: right; white-space: nowrap; }
        .rb.stale .t, .rb.stale .cur { opacity: 0.4; }
        .rb.li { grid-template: auto / 0.7em minmax(0, 1fr) auto 2.6em auto; gap: 10px; padding: 0.5em 2px; line-height: 1.4; }
        .li .rn, .li .cur { grid-area: auto; }
        .sw { width: 0.7em; height: 0.7em; border-radius: 50%; background: var(--divider-color, rgba(128,128,128,0.4)); transition: background 0.6s; }
        .does, .also { font-size: 0.85em; color: var(--secondary-text-color); text-align: right; white-space: nowrap; }
        .does .warn { color: var(--warning-color, #e8b10c); }
        .li .cur { min-width: 3.9em; font-variant-numeric: tabular-nums; }
        .li .rn { display: block; }
        .li .n, .up { display: block; }
        .up { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 0.8em; line-height: 1.25; color: var(--secondary-text-color); }
        .tr { display: inline-block; width: 0.95em; text-align: right; }
        .li.gone .n, .li.gone .cur { color: var(--secondary-text-color); opacity: 1; font-weight: 400; }
        @media (hover: hover) { .li:hover { background: rgba(var(--rgb-primary-text-color, 128,128,128), 0.05); } }
        .bg { font-size: 13px; font-weight: 600; color: var(--secondary-text-color); padding: 0 2px; margin: 10px 0 2px; }
        .rb.outside { margin-top: 4px; border-top: 1px solid var(--divider-color, rgba(128,128,128,0.25)); border-radius: 0; }
        .ax { order: 999; padding: 0 2px; }
        .ax .t { grid-column: 3; background: none; height: auto; display: flex; justify-content: space-between; font-size: 11px; color: var(--secondary-text-color); }
        /* Narrow: name and reading on top, the bar with its low and high underneath. */
        @container (max-width: 520px) {
          .rb, .ax { grid-template-columns: 2.4em 1fr 1.5em 2.4em; }
          .rb { grid-template-areas: "n n c c" "l t t h"; row-gap: 1px; padding: 0.3em 2px; line-height: 1.15; }
          .rn { grid-area: n; } .cur { grid-area: c; } .l24 { grid-area: l; text-align: left; } .h24 { grid-area: h; text-align: right; }
          .rb .t { grid-area: t; } .ax .t { grid-column: 2 / 4; }
        }
        .scale { display: flex; align-items: center; gap: 8px; margin-top: 10px; font-size: 12px; color: var(--secondary-text-color); }
        .bar { flex: 1; height: 6px; border-radius: 3px; opacity: 0.8; }
      </style><ha-card><div class="top"><div class="title">${esc(c.title)}</div>
        <div class="right"><div class="sum"></div>${hasHum ? `<div class="seg"><button data-m="temp">Temperature</button><button data-m="hum">Humidity</button></div>` : ""}</div><div class="warning" hidden></div></div>
        <div class="pwide"><div class="main${hasPlan(c.view) && c.view !== "plan" ? " both" : ""}"><div class="pbox"><div class="plans">${levels}</div>
        <div class="scale"><span class="lo"></span><div class="bar"></div><span class="hi"></span></div>
        ${c.show_timeline ? `<div class="time"><input type="range" min="-1440" max="0" step="5" value="0" aria-label="Time, over the last 24 hours"><span class="when"></span><button type="button">Now</button></div>` : ""}</div>
        ${c.view === "plan" ? "" : `<div class="bars">${hasBars(c.view) ? `<div class="bh">Last 24 hours</div>` : ""}${this._barRows()}
          ${hasBars(c.view) ? `<div class="ax"><div class="t"></div></div>` : ""}</div>`}</div></div></ha-card>`;
      if (!hasPlan(c.view)) this.shadowRoot.querySelector(".pbox").hidden = true;
      this.style.setProperty("--bt", { large: "16px", extra_large: "19px" }[c.text_size] || "14px");
      this.shadowRoot.querySelectorAll(".seg button").forEach((b) => b.addEventListener("click", () => { this._mode = b.dataset.m; this._render(); this._dayRange(); this._lastSeen(); if (this._at) this._loadPast(); }));
      const time = this.shadowRoot.querySelector(".time input");
      this._at = null;
      if (time) {
        time.addEventListener("input", () => this._goTo(Number(time.value)));
        this.shadowRoot.querySelector(".time button").addEventListener("click", () => this._goTo(0));
      }
      // Tap: where the reading comes from. That is the sensor's history, or the AC's controls when the AC
      // itself is taking the reading. Rooms with no sensor open their AC. Hold opens the other one.
      const open = (id) => id && this.dispatchEvent(new CustomEvent("hass-more-info", { detail: { entityId: id }, bubbles: true, composed: true }));
      const sensor = (r) => this._read(this._mode === "hum" ? r.humidity : r.entity).id;
      const ac = (r) => {
        const list = [].concat(r.climate || []).map((x) => (typeof x === "string" ? { entity: x } : x));
        return (list.find((x) => !x.zone) || list[0] || {}).entity;
      };
      // The room's AC that this sensor belongs to, if any.
      const sourceAc = (r) => {
        const dev = (id) => this._hass.entities?.[id]?.device_id;
        const from = dev(sensor(r));
        return from && [].concat(r.climate || []).map((x) => (typeof x === "string" ? x : x.entity)).find((id) => dev(id) === from);
      };
      const targets = (r) => {
        const s = sensor(r), src = sourceAc(r), a = src || ac(r);
        const acFirst = c.tap === "climate" || (c.tap !== "sensor" && !!src);
        const [tap, hold] = acFirst ? [a, s] : [s, a];
        const window = [].concat(r.windows || [])[0];
        return { tap: tap || hold || window, hold: hold || tap || window };
      };
      this.shadowRoot.querySelectorAll(".room, .rb").forEach((g) => {
        const r = g.dataset.out !== undefined ? { entity: c.outside, humidity: c.outside_humidity } : c.levels[g.dataset.l].rooms[g.dataset.r];
        g.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(targets(r).tap); } });
        g.addEventListener("contextmenu", (e) => e.preventDefault());
        let timer, held = false;
        g.addEventListener("pointerdown", (e) => { held = false; if (!e.button) timer = setTimeout(() => { held = true; open(targets(r).hold); }, 500); });
        for (const ev of ["pointerup", "pointerleave", "pointercancel"]) g.addEventListener(ev, () => clearTimeout(timer));
        g.addEventListener("click", () => {
          if (held) return;
          open(targets(r).tap);
        });
      });
    }
    const hum = this._mode === "hum" && hasHum;
    const [lo, hi] = this._scale(hum), stops = hum ? HUM_STOPS : HEAT_STOPS;
    const unit = hum ? "%" : "°";
    this.shadowRoot.querySelectorAll(".seg button").forEach((b) => b.classList.toggle("on", b.dataset.m === (hum ? "hum" : "temp")));
    this.shadowRoot.querySelector(".lo").textContent = `${lo}${unit}`;
    this.shadowRoot.querySelector(".hi").textContent = `${hi}${unit}`;
    this.shadowRoot.querySelector(".bar").style.background =
      `linear-gradient(90deg, ${stops.map(([p, col]) => `rgb(${col.join(",")}) ${p * 100}%`).join(",")})`;
    this._timeLabel();
    let top = null;
    const waste = [];
    for (const g of this.shadowRoot.querySelectorAll(".room")) {
      const r = c.levels[g.dataset.l].rooms[g.dataset.r];
      const src = hum ? r.humidity : r.entity;
      const { id, v, st } = this._read(src);
      const age = st ? Date.now() - new Date(st.last_updated).getTime() : 0;
      const stale = Number.isFinite(v) && c.stale_minutes && age > c.stale_minutes * 60000;
      g.classList.toggle("none", !src);
      g.classList.toggle("stale", !!stale);
      g.querySelector(".tv").textContent = !src ? "" : Number.isFinite(v) ? deg(v, unit) + this._arrow(id, v, hum) : "–";
      g.querySelector(".age").textContent = stale ? ago(age) : "";
      const running = this._ac(r), open = this._open(r).length > 0;
      const win = g.querySelector(".win");
      win.toggleAttribute("hidden", !open);
      win.classList.toggle("waste", open && !!running);
      if (open && running) waste.push(r.name || "An area");
      const ac = c.show_ac === false ? null : running;
      const acEl = g.querySelector(".ac");
      acEl.textContent = ac ? AC_GLYPH[ac] || "" : "";
      acEl.style.fill = ac ? MODE_COLOR[ac] || "" : "";
      const rect = g.querySelector("rect");
      if (Number.isFinite(v) && !stale) {
        rect.style.fill = `color-mix(in srgb, ${stopColour(stops, (v - lo) / (hi - lo || 1))} ${c.strength ?? 55}%, transparent)`;
        if (r.hottest !== false && (!top || v > top.v)) top = { v, name: r.name, g };
      } else rect.style.fill = "";
      g.setAttribute("aria-label", `${r.name || "Area"}${src ? `: ${Number.isFinite(v) ? deg(v, unit) : "no reading"}` : ""}${open ? `, open${running ? " while the AC is on" : ""}` : ""}`);
    }
    if (c.view !== "plan") this._bars(hum, lo, hi, stops, unit);
    this.shadowRoot.querySelectorAll(".hot").forEach((m) => m.toggleAttribute("hidden", true));
    if (top && c.mark_hottest !== false) {
      const mark = top.g.parentNode.querySelector(".hot");
      c.levels[top.g.dataset.l].rooms[top.g.dataset.r].rect.forEach((n, i) => mark.setAttribute(["x", "y", "width", "height"][i], n));
      mark.toggleAttribute("hidden", false);
    }
    const parts = [];
    if (top) parts.push(`${hum ? "Most humid" : "Hottest"} <b>${esc(top.name)} ${deg(top.v, unit)}</b>`);
    const out = hum ? c.outside_humidity : c.outside;
    if (out) {
      const o = this._read(out);
      if (Number.isFinite(o.v)) parts.push(`Outside <b>${deg(o.v, unit)}</b>`);
    }
    this.shadowRoot.querySelector(".sum").innerHTML = parts.map((x) => `<span>${x}</span>`).join("");
    const warning = this.shadowRoot.querySelector(".warning");
    warning.hidden = !waste.length;
    warning.textContent = warning.title = waste.length ? `Open with the AC on: ${waste.join(", ")}` : "";
  }
}
// ---------------------------------------------------------------- floor plan editor
const PLAN_DEFAULTS = { view: "plan", bars_sort: "hottest", bars_group: false, bars_outside: true, text_size: "medium", scale: "fixed", scale_margin: 5, min: 18, max: 34, humidity_min: 20, humidity_max: 70, stale_minutes: 120, show_updated: "never",
  trend_minutes: 30, trend_threshold: 0.3, humidity_trend_threshold: 2, show_timeline: false, show_trend: true, show_ac: true, tap: "auto", strength: 55, mark_hottest: true };
const PLAN_LABELS = {
  title: "Title", view: "Show", text_size: "Text size", scale: "Colour scale", scale_margin: "Margin past the coldest and hottest areas", min: "Scale starts at", max: "Scale ends at",
  outside: "Outside temperature", outside_humidity: "Outside humidity",
  humidity_min: "Humidity scale starts at", humidity_max: "Humidity scale ends at", strength: "Colour strength",
  show_ac: "Show where the AC is running", show_trend: "Show rising and falling arrows",
  trend_minutes: "Arrow compares with this long ago", trend_threshold: "Smallest temperature change for an arrow", humidity_trend_threshold: "Smallest humidity change for an arrow",
  show_timeline: "Timeline under the plan, to look back over 24 hours", windows: "Windows and doors (marked while open)",
  show_updated: "Show when each area last updated", stale_minutes: "Fade a reading that hasn't changed for this long (0 never)", tap: "Tapping an area opens",
  name: "Name", entity: "Temperature (the first one with a reading is used)", humidity: "Humidity",
  mark_hottest: "Outline the hottest or most humid area", hottest: "Can count as the hottest area", x: "Left", y: "Top", w: "Width", h: "Height",
};
const box = (extra) => ({ number: { mode: "box", step: 1, ...extra } });
const sensorPick = (device_class, multiple) => ({ entity: { multiple, filter: [{ domain: "sensor", device_class }] } });
const section = (title, icon, schema) => ({ type: "expandable", name: "", flatten: true, title, icon, schema });
// rows is what the areas are shown as besides the plan: "bars", "list" or nothing.
const planSchema = (rows, auto, timeline) => [
  { type: "grid", name: "", schema: [
    { name: "title", selector: { text: {} } },
    { name: "view", selector: { select: { mode: "dropdown", options: [
      { value: "plan", label: "Floor plan" }, { value: "both", label: "Floor plan with 24-hour bars" }, { value: "bars", label: "24-hour bars only" },
      { value: "plan_list", label: "Floor plan with a list" }, { value: "list", label: "List only" }] } } },
  ] },
  ...(timeline ? [{ name: "show_timeline", selector: { boolean: {} } }] : []),
  section("Text and colours", "mdi:palette-outline", [
    { name: "text_size", selector: { select: { mode: "dropdown", options: [
      { value: "medium", label: "Standard" }, { value: "large", label: "Large" }, { value: "extra_large", label: "Extra large" }] } } },
    { name: "scale", selector: { select: { mode: "dropdown", options: [
      { value: "fixed", label: "Fixed" }, { value: "auto", label: "Follows the coldest and hottest areas" }] } } },
    ...(auto ? [{ name: "scale_margin", selector: box({ min: 1, max: 30, unit_of_measurement: "°" }) }] : [
      { type: "grid", name: "", schema: [
        { name: "min", selector: box({ unit_of_measurement: "°" }) }, { name: "max", selector: box({ unit_of_measurement: "°" }) },
        { name: "humidity_min", selector: box({ min: 0, max: 100, unit_of_measurement: "%" }) },
        { name: "humidity_max", selector: box({ min: 0, max: 100, unit_of_measurement: "%" }) },
      ] },
    ]),
    { name: "strength", selector: { number: { mode: "slider", min: 10, max: 100, step: 5, unit_of_measurement: "%" } } },
    { name: "mark_hottest", selector: { boolean: {} } },
  ]),
  section("Outside sensors", "mdi:weather-partly-cloudy", [
    { name: "outside", selector: sensorPick("temperature", false) },
    { name: "outside_humidity", selector: sensorPick("humidity", false) },
  ]),
  section("Arrows, AC and tapping", "mdi:trending-up", [
    { name: "show_ac", selector: { boolean: {} } },
    { name: "show_trend", selector: { boolean: {} } },
    { type: "grid", name: "", schema: [
      { name: "trend_minutes", selector: box({ min: 5, unit_of_measurement: "min" }) },
      { name: "trend_threshold", selector: box({ min: 0.1, step: 0.1, unit_of_measurement: "°" }) },
      { name: "humidity_trend_threshold", selector: box({ min: 0.5, step: 0.5, unit_of_measurement: "%" }) },
    ] },
    { name: "stale_minutes", selector: box({ min: 0, unit_of_measurement: "min" }) },
    { name: "tap", selector: { select: { mode: "dropdown", options: [
      { value: "auto", label: "Where its reading comes from (sensor or AC)" },
      { value: "sensor", label: "Always its sensor" }, { value: "climate", label: "Always its AC" }] } } },
  ]),
  ...(rows ? [section(...(rows === "list" ? ["List", "mdi:format-list-bulleted"] : ["24-hour bars", "mdi:chart-gantt"]), [
    { name: "bars_sort", hint: `Order of the ${rows}`, selector: { select: { mode: "dropdown", options: [
      { value: "hottest", label: "Hottest or most humid first" }, { value: "coolest", label: "Coolest or driest first" },
      { value: "manual", label: "My order (set in the area list)" }] } } },
    { name: "bars_group", hint: `Group the ${rows} by floor, with headings`, selector: { boolean: {} } },
    { name: "bars_outside", hint: `Include outside in the ${rows}`, selector: { boolean: {} } },
    ...(rows === "list" ? [{ name: "show_updated", selector: { select: { mode: "dropdown", options: [
      { value: "never", label: "Never" }, { value: "offline", label: "Only if offline or old" }, { value: "always", label: "Always" }] } } }] : []),
  ])] : []),
];
const roomSchema = (acs, rows) => [
  { name: "name", selector: { text: {} } },
  { name: "entity", selector: sensorPick("temperature", true) },
  { name: "humidity", selector: sensorPick("humidity", true) },
  { name: "windows", selector: { entity: { multiple: true, filter: [{ domain: "binary_sensor", device_class: ["window", "door", "garage_door", "opening"] }] } } },
  // One row per AC, and an empty one for adding another.
  section(acs > 1 ? `AC (${acs})` : "AC", "mdi:air-conditioner", Array.from({ length: acs + 1 }, (_, i) => ({ type: "grid", name: "", schema: [
    { name: `ac_${i}`, hint: i ? "Another AC" : "AC", selector: { entity: { filter: [{ domain: "climate" }] } } },
    { name: `zone_${i}`, hint: "Only while this zone is on", selector: { entity: { filter: [{ domain: ["switch", "input_boolean", "binary_sensor"] }] } } },
  ] }))),
  section("Exact position and size", "mdi:move-resize", [{ type: "grid", name: "", schema: [
    { name: "x", selector: box() }, { name: "y", selector: box() },
    { name: "w", selector: box({ min: 1 }) }, { name: "h", selector: box({ min: 1 }) },
  ] }]),
  { name: "hottest", selector: { boolean: {} } },
  ...(rows ? [{ name: "bars", hint: `Include in the ${rows}`, selector: { boolean: {} } }] : []),
];
const roomToForm = (r) => {
  const d = { name: r.name || "", entity: [].concat(r.entity || []), humidity: [].concat(r.humidity || []), windows: [].concat(r.windows || []), hottest: r.hottest !== false, bars: r.bars !== false };
  [d.x, d.y, d.w, d.h] = r.rect || [0, 0, 150, 150];
  [].concat(r.climate || []).forEach((e, i) => {
    d[`ac_${i}`] = typeof e === "string" ? e : e.entity;
    if (e.zone) d[`zone_${i}`] = e.zone;
  });
  return d;
};
// Back to the card's config. Anything the form doesn't know about is kept.
const formToRoom = (d, old) => {
  const r = { ...old, name: d.name || "" };
  for (const k of ["entity", "humidity", "windows"]) {
    const list = [].concat(d[k] || []).filter(Boolean);
    if (list.length) r[k] = list.length === 1 ? list[0] : list; else delete r[k];
  }
  const was = [].concat(old.climate || []), acs = [];
  for (let i = 0; i <= was.length; i++) {
    const entity = d[`ac_${i}`], zone = d[`zone_${i}`];
    if (!entity) continue;
    const { zone: _z, ...rest } = typeof was[i] === "object" ? was[i] : {};
    acs.push(zone ? { ...rest, entity, zone } : Object.keys(rest).length ? { ...rest, entity } : entity);
  }
  if (acs.length) r.climate = acs; else delete r.climate;
  // A cleared or half-typed number keeps the old one, so the plan never breaks while typing.
  const rect = old.rect || [0, 0, 150, 150];
  r.rect = ["x", "y", "w", "h"].map((k, i) => {
    const v = num(d[k]);
    return Number.isFinite(v) && (i < 2 || v >= 1) ? v : rect[i];
  });
  for (const k of ["hottest", "bars"]) if (d[k] === false) r[k] = false; else delete r[k];
  return r;
};

// A room filled in from a Home Assistant area: its name, sensors and any AC in it.
const roomFromArea = (h, id) => {
  const area = h.areas?.[id] || {};
  const areaOf = (e) => e.area_id || h.devices?.[e.device_id]?.area_id;
  const here = Object.values(h.entities || {}).filter((e) => areaOf(e) === id && !e.hidden && !e.entity_category && h.states[e.entity_id]);
  const acs = here.filter((e) => e.entity_id.startsWith("climate."));
  const acDevices = acs.map((e) => e.device_id).filter(Boolean);
  // The sensor chosen in the area's own settings wins, then one with a reading, then one that isn't the AC's.
  const pick = (kind) => {
    const chosen = area[`${kind}_entity_id`];
    if (chosen && h.states[chosen]) return chosen;
    const rank = (e) => (Number.isFinite(num(h.states[e.entity_id].state)) ? 0 : 2) + (acDevices.includes(e.device_id) ? 1 : 0);
    return here.filter((e) => e.entity_id.startsWith("sensor.") && h.states[e.entity_id].attributes?.device_class === kind)
      .sort((a, b) => rank(a) - rank(b))[0]?.entity_id;
  };
  const room = { name: area.name || "New area" }, entity = pick("temperature"), humidity = pick("humidity");
  if (entity) room.entity = entity;
  if (humidity) room.humidity = humidity;
  if (acs.length) room.climate = acs.map((e) => e.entity_id);
  return room;
};
// Moves one edge or side to the nearest wall within reach, or to the nearest 5.
const snapTo = (edges, walls, reach) => {
  let best = null;
  for (const e of edges) for (const w of walls) if (Math.abs(w - e) <= reach && (best === null || Math.abs(w - e) < Math.abs(best))) best = w - e;
  return best === null ? Math.round(edges[0] / 5) * 5 - edges[0] : best;
};
const rectOf = (r) => r.rect || [0, 0, 150, 150];
const CANVAS_MAX = 420, MIN_ROOM = 20;

class ThermostripFloorplanEditor extends HTMLElement {
  setConfig(config) {
    // Changed somewhere else, such as the YAML view: the undo steps no longer fit.
    if (this._config && JSON.stringify(config) !== JSON.stringify(this._config)) this._undo = [];
    this._config = config;
    this._render();
  }
  set hass(h) { this._hass = h; this._render(); }
  connectedCallback() {
    this._size = new ResizeObserver(() => this._drawAll());
    this._size.observe(this);
    this._drawAll();
  }
  disconnectedCallback() { this._size?.disconnect(); }
  _save(config, undoing) {
    if (!undoing) {
      // Typing counts as one step.
      const now = Date.now(), quick = this._typing && now - (this._savedAt || 0) < 1500;
      this._undo = this._undo || [];
      if (!quick) this._undo = [...this._undo.slice(-49), this._config];
      this._savedAt = this._typing ? now : 0;
    }
    this._config = config;
    this._render();
    this.dispatchEvent(new CustomEvent("config-changed", { detail: { config }, bubbles: true, composed: true }));
  }
  // Changes a copy of the levels and saves it.
  _edit(fn) {
    const levels = (this._config.levels || []).map((l) => ({ ...l, rooms: [...(l.rooms || [])] }));
    fn(levels);
    this._save({ ...this._config, levels });
  }
  _undoLast() {
    const last = this._undo?.pop();
    if (!last) return;
    this._savedAt = 0;
    this._stale = true;
    this._drag = null;
    // Go to the floor that changes, so the step is visible.
    const now = this._config.levels || [], then = last.levels || [];
    const at = then.findIndex((l, i) => JSON.stringify(l) !== JSON.stringify(now[i]));
    if (at >= 0) this._floor = at;
    this._save(last, true);
  }
  _add(li, room) {
    const at = this._config.levels[li].rooms?.length || 0;
    this._open = this._sel = this._top = `${li}.${at}`;
    this._edit((ls) => {
      // New rooms start under the others on this level.
      const rs = ls[li].rooms.map(rectOf);
      const x = rs.length ? Math.min(...rs.map((r) => r[0])) : 0;
      const y = rs.length ? Math.max(...rs.map((r) => r[1] + r[3])) : 0;
      ls[li].rooms.push({ ...room, rect: [x, y, 150, 150] });
    });
  }
  // Marks a room on the plan, and opens its settings when asked.
  _select(li, ri, open) {
    this._sel = `${li}.${ri}`;
    if (open) {
      // Its settings show right under the plan, so nothing has to scroll.
      this._open = this._top = this._sel;
      for (const e of this._roomEls) if (e.li === li) e.d.open = e.ri === ri;
    }
    this._render();
  }
  // Shows one floor at a time.
  _show(li) {
    this._floor = li;
    this._render();
  }
  _drawAll() { (this._plans || []).forEach((_, li) => this._draw(li)); }
  _draw(li) {
    const svg = this._plans[li], rooms = this._config.levels[li]?.rooms || [];
    if (!svg || this._drag) return;
    svg.style.display = rooms.length ? "" : "none";
    if (!rooms.length) return;
    const rs = rooms.map(rectOf), width = svg.clientWidth;
    // Not on screen: drawn when its floor is shown.
    if (!width) return;
    const key = JSON.stringify([rooms.map((r) => [r.name, r.rect]), this._sel, width]);
    if (svg._key === key) return;
    svg._key = key;
    const x0 = Math.min(...rs.map((r) => r[0])), y0 = Math.min(...rs.map((r) => r[1]));
    const w = Math.max(...rs.map((r) => r[0] + r[2])) - x0, h = Math.max(...rs.map((r) => r[1] + r[3])) - y0;
    const pad = Math.max(w, h) * 0.08;
    svg.setAttribute("viewBox", `${x0 - pad} ${y0 - pad} ${w + pad * 2} ${h + pad * 2}`);
    // Plan units per screen pixel, so handles and names stay the same size on any plan.
    const px = svg._px = 1 / Math.min(width / (w + pad * 2), CANVAS_MAX / (h + pad * 2));
    // The selected room is drawn last, so its handles are never covered.
    const order = rooms.map((_, i) => i).sort((a, b) => (this._sel === `${li}.${a}`) - (this._sel === `${li}.${b}`));
    svg.innerHTML = order.map((ri) => {
      const [x, y, rw, rh] = rs[ri], on = this._sel === `${li}.${ri}`, name = rooms[ri].name || "Unnamed area";
      const fs = Math.min(15 * px, rh * 0.6, (rw * 0.9) / (name.length * 0.56));
      const corners = on ? [[0, 0], [1, 0], [0, 1], [1, 1]].map(([cx, cy]) =>
        `<g class="hd" data-c="${cx}${cy}" style="cursor:${cx === cy ? "nwse" : "nesw"}-resize"><circle class="hit" r="${16 * px}"/><circle class="knob" r="${6 * px}"/></g>`).join("") : "";
      return `<g class="rm${on ? " on" : ""}" data-r="${ri}" tabindex="0" role="button" aria-label="${esc(name)}">
        <rect rx="${4 * px}"/><text font-size="${fs}">${esc(name)}</text>${corners}</g>`;
    }).join("");
    order.forEach((ri) => this._place(svg.querySelector(`[data-r="${ri}"]`), rs[ri]));
  }
  _place(g, [x, y, w, h]) {
    const rect = g.querySelector("rect"), text = g.querySelector("text");
    for (const [k, v] of Object.entries({ x, y, width: w, height: h })) rect.setAttribute(k, v);
    text.setAttribute("x", x + w / 2);
    text.setAttribute("y", y + h / 2);
    g.querySelectorAll(".hd").forEach((c) => c.setAttribute("transform", `translate(${x + w * c.dataset.c[0]} ${y + h * c.dataset.c[1]})`));
  }
  _plan(li) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "plan");
    const at = (e) => new DOMPoint(e.clientX, e.clientY).matrixTransform(svg.getScreenCTM().inverse());
    const setRect = (ri, rect) => this._edit((ls) => { ls[li].rooms[ri] = { ...ls[li].rooms[ri], rect }; });
    svg.addEventListener("pointerdown", (e) => {
      const g = e.target.closest(".rm");
      if (!g || e.button || this._drag) return;
      const p = at(e), ri = Number(g.dataset.r);
      const rooms = this._config.levels[li].rooms, others = rooms.filter((_, i) => i !== ri).map(rectOf);
      const rect = [...rectOf(rooms[ri])];
      this._drag = { id: e.pointerId, g, ri, p, cx: e.clientX, cy: e.clientY, from: rect, rect, corner: e.target.closest(".hd")?.dataset.c, moved: false,
        xs: others.flatMap((r) => [r[0], r[0] + r[2]]), ys: others.flatMap((r) => [r[1], r[1] + r[3]]) };
      svg.setPointerCapture?.(e.pointerId);
    });
    svg.addEventListener("pointermove", (e) => {
      const d = this._drag;
      if (!d || e.pointerId !== d.id) return;
      if (!d.moved && Math.hypot(e.clientX - d.cx, e.clientY - d.cy) < 4) return;
      d.moved = true;
      const p = at(e), dx = p.x - d.p.x, dy = p.y - d.p.y, reach = 8 * svg._px;
      const axis = (start, size, by, walls, side) => {
        if (side === undefined) {
          const s = start + by;
          return [Math.round(s + snapTo([s, s + size], walls, reach)), size];
        }
        const fixed = side === "1" ? start : start + size;
        let edge = (side === "1" ? start + size : start) + by;
        edge = Math.round(edge + snapTo([edge], walls, reach));
        return side === "1" ? [start, Math.max(MIN_ROOM, edge - fixed)] : [Math.min(edge, fixed - MIN_ROOM), Math.max(MIN_ROOM, fixed - edge)];
      };
      const [x, w] = axis(d.from[0], d.from[2], dx, d.xs, d.corner?.[0]);
      const [y, h] = axis(d.from[1], d.from[3], dy, d.ys, d.corner?.[1]);
      d.rect = [x, y, w, h];
      this._place(d.g, d.rect);
    });
    const end = (e, keep) => {
      const d = this._drag;
      if (!d || e.pointerId !== d.id) return;
      this._drag = null;
      if (!d.moved) { if (keep) this._select(li, d.ri, true); return; }
      svg._key = null;
      if (keep) {
        this._sel = `${li}.${d.ri}`;
        if (d.rect.some((v, i) => v !== d.from[i])) { setRect(d.ri, d.rect); return; }
      }
      this._draw(li);
    };
    svg.addEventListener("pointerup", (e) => end(e, true));
    // On a phone, the page started scrolling instead: put the room back.
    svg.addEventListener("pointercancel", (e) => end(e, false));
    svg.addEventListener("keydown", (e) => {
      const g = e.target.closest?.(".rm");
      if (!g) return;
      const ri = Number(g.dataset.r);
      const by = { ArrowLeft: [-5, 0], ArrowRight: [5, 0], ArrowUp: [0, -5], ArrowDown: [0, 5] }[e.key];
      if (!by && e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      e.stopPropagation();
      if (!by) this._select(li, ri, true);
      else {
        const [x, y, w, h] = rectOf(this._config.levels[li].rooms[ri]);
        this._sel = `${li}.${ri}`;
        setRect(ri, e.shiftKey ? [x, y, Math.max(MIN_ROOM, w + by[0]), Math.max(MIN_ROOM, h + by[1])] : [x + by[0], y + by[1], w, h]);
      }
      svg.querySelector(`[data-r="${ri}"]`)?.focus({ preventScroll: true });
    });
    return svg;
  }
  _form(onChange) {
    const f = document.createElement("ha-form");
    f.computeLabel = (s) => s.hint || PLAN_LABELS[s.name] || s.name;
    f.addEventListener("value-changed", (e) => { e.stopPropagation(); this._typing = true; try { onChange(e.detail.value); } finally { this._typing = false; } });
    return f;
  }
  _button(text, label, onClick, disabled) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = text;
    b.title = label;
    b.setAttribute("aria-label", label);
    b.disabled = !!disabled;
    b.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); onClick(); });
    return b;
  }
  _build() {
    if (!this.shadowRoot) this.attachShadow({ mode: "open" });
    this.shadowRoot.innerHTML = `<style>
      [hidden] { display: none !important; }
      .lv { display: flex; flex-direction: column; }
      /* A room tapped on the plan opens straight under it. The others are in the room list. */
      .hint, .plan { order: -2; }
      details.top { order: -1; border-color: var(--primary-color); }
      .lv:not(.list) details:not(.top) { display: none; }
      .lh { display: flex; align-items: flex-end; gap: 8px; margin-top: 8px; }
      .lh ha-form { flex: 1; }
      details { border: 1px solid var(--divider-color, rgba(128,128,128,0.3)); border-radius: 10px; margin-bottom: 8px; }
      summary { display: flex; align-items: center; gap: 6px; padding: 8px 8px 8px 14px; cursor: pointer; list-style: none; }
      summary::-webkit-details-marker { display: none; }
      summary .nm { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
      details ha-form { display: block; padding: 4px 14px 14px; }
      button { border: 0; border-radius: 8px; padding: 8px 12px; font: inherit; font-size: 14px; cursor: pointer;
        color: var(--primary-text-color); background: rgba(var(--rgb-primary-text-color, 128,128,128), 0.08); }
      button:disabled { opacity: 0.35; cursor: default; }
      .tools { display: flex; align-items: flex-start; gap: 12px; margin: 20px 0 8px; }
      .tabs { flex: 1; display: flex; flex-wrap: wrap; gap: 6px; }
      button[aria-pressed="true"] { background: var(--primary-color); color: var(--text-primary-color, #fff); }
      .hint { font-size: 13px; color: var(--secondary-text-color); margin: 0 2px 8px; }
      .more { display: flex; gap: 8px; margin: 8px 0; }
      .plan { display: block; width: 100%; height: auto; max-height: ${CANVAS_MAX}px; margin-bottom: 8px; border-radius: 10px;
        background: rgba(var(--rgb-primary-text-color, 128,128,128), 0.04); user-select: none; -webkit-user-select: none; }
      .rm { cursor: move; outline: none; }
      .rm rect { fill: rgba(var(--rgb-primary-text-color, 128,128,128), 0.12); stroke: var(--card-background-color, #fff); stroke-width: 2; vector-effect: non-scaling-stroke; }
      .rm:hover rect, .rm:focus-visible rect { fill: rgba(var(--rgb-primary-text-color, 128,128,128), 0.2); }
      .rm.on rect, .rm:focus-visible rect { stroke: var(--primary-color); }
      /* Phones: tap a room first, then drag it, so swiping over the plan still scrolls. */
      .rm.on, .hd { touch-action: none; }
      .rm text { text-anchor: middle; dominant-baseline: middle; fill: var(--primary-text-color); pointer-events: none; }
      .hit { fill: transparent; }
      .knob { fill: var(--primary-color); stroke: var(--card-background-color, #fff); stroke-width: 2; vector-effect: non-scaling-stroke; }
      .adds { display: flex; align-items: flex-end; gap: 8px; }
      .adds ha-form { flex: 1; }
    </style><div class="body"></div>`;
    const body = this.shadowRoot.querySelector(".body");
    const levels = this._config.levels || [];
    this._general = this._form((v) => {
      const config = { ...this._config };
      for (const [k, val] of Object.entries(v)) {
        if (k === "levels" || k === "type") continue;
        if (val === undefined || val === null || val === "") delete config[k];
        // Leave settings that are still at their default out of the YAML.
        else if (k in config || val !== PLAN_DEFAULTS[k]) config[k] = val;
      }
      for (const k of ["title", "outside", "outside_humidity"]) if (!(k in v)) delete config[k];
      this._save(config);
    });
    body.appendChild(this._general);
    this._levelForms = [];
    this._areaForms = [];
    this._roomEls = [];
    this._plans = [];
    this._drag = null;
    const tools = document.createElement("div");
    tools.className = "tools";
    const tabs = document.createElement("div");
    tabs.className = "tabs";
    this._undoButton = this._button("Undo", "Undo the last change", () => this._undoLast());
    tools.append(tabs, this._undoButton);
    body.appendChild(tools);
    const plan = hasPlan(this._config.view);
    this._floors = [];
    levels.forEach((lv, li) => {
      const wrap = document.createElement("div");
      wrap.className = "lv";
      const head = document.createElement("div");
      head.className = "lh";
      const lf = this._form((v) => this._edit((ls) => { ls[li].name = v.name || ""; if (v.bars === false) ls[li].bars = false; else delete ls[li].bars; }));
      this._levelForms.push(lf);
      head.append(lf, this._button("Remove floor", `Remove ${lv.name || "floor"} and its areas`, () => {
        if ((lv.rooms || []).length && !confirm(`Remove ${lv.name || "this floor"} and its areas?`)) return;
        this._open = this._sel = this._top = null;
        this._stale = true;
        this._edit((ls) => ls.splice(li, 1));
      }, levels.length < 2));
      const tab = this._button("", "Show this floor", () => this._show(li));
      tabs.appendChild(tab);
      const listButton = this._button("", "Show or hide the area list", () => { this._list = !this._list; this._render(); });
      const setButton = this._button("Floor settings", "Show or hide the floor's name and other settings", () => { this._setup = !this._setup; this._render(); });
      this._floors.push({ wrap, tab, head, listButton, setButton });
      if (plan) {
        const hint = document.createElement("div");
        hint.className = "hint";
        hint.textContent = "Drag an area to move it, or its corners to resize it. Tap it for its settings.";
        wrap.append(hint, this._plans[li] = this._plan(li));
      }
      const adds = document.createElement("div");
      adds.className = "adds";
      const area = this._form((v) => { this._typing = false; if (v.area) this._add(li, roomFromArea(this._hass, v.area)); });
      this._areaForms.push(area);
      adds.append(area, this._button("Add empty area", "Add an empty area", () => this._add(li, { name: "New area" })));
      const more = document.createElement("div");
      more.className = "more";
      more.append(listButton, setButton);
      wrap.append(adds, more, head);
      const rooms = lv.rooms || [];
      rooms.forEach((room, ri) => {
        const d = document.createElement("details");
        d.open = this._open === `${li}.${ri}`;
        const sum = document.createElement("summary");
        const nm = document.createElement("span");
        nm.className = "nm";
        const move = (to) => { this._open = this._sel = this._top = null; this._stale = true; this._edit((ls) => ls[li].rooms.splice(to, 0, ls[li].rooms.splice(ri, 1)[0])); };
        sum.append(nm, this._button("↑", "Move up", () => move(ri - 1), !ri),
          this._button("↓", "Move down", () => move(ri + 1), ri === rooms.length - 1),
          this._button("Remove", "Remove area", () => { this._open = this._sel = this._top = null; this._edit((ls) => ls[li].rooms.splice(ri, 1)); }));
        const form = this._form((v) => this._edit((ls) => { ls[li].rooms[ri] = formToRoom(v, ls[li].rooms[ri]); }));
        // Rooms are filled in when first opened; a big house has a lot of pickers.
        d.addEventListener("toggle", () => {
          if (d.open) this._open = this._sel = `${li}.${ri}`;
          else if (this._open === `${li}.${ri}`) this._open = null;
          this._render();
        });
        d.append(sum, form);
        wrap.appendChild(d);
        this._roomEls.push({ li, ri, d, nm, form });
      });
      body.appendChild(wrap);
    });
    tabs.appendChild(this._button("+ Floor", "Add a floor", () => {
      this._open = this._sel = this._top = null;
      this._floor = levels.length;
      this._setup = true;
      this._edit((ls) => ls.push({ name: "New floor", rooms: [{ name: "New area", rect: [0, 0, 150, 150] }] }));
    }));
  }
  _render() {
    const c = this._config, h = this._hass;
    if (!c || !h) return;
    // Rebuild only when levels or rooms are added, removed or moved, so typing never loses focus.
    const levels = c.levels || [];
    const shape = JSON.stringify([hasPlan(c.view), levels.map((l) => (l.rooms || []).length)]);
    if (this._shape !== shape || this._stale) {
      this._shape = shape;
      this._stale = false;
      this._build();
    }
    const fill = (f, schema, data) => fillForm(f, h, schema, data);
    const { levels: _l, type: _t, ...general } = c;
    const rows = hasBars(c.view) ? "bars" : hasList(c.view) ? "list" : "";
    fill(this._general, planSchema(rows, c.scale === "auto", hasPlan(c.view)), { ...PLAN_DEFAULTS, ...general });
    this._levelForms.forEach((f, i) => fill(f, [{ name: "name", hint: "Floor", selector: { text: {} } },
      ...(rows ? [{ name: "bars", hint: `Include this floor in the ${rows}`, selector: { boolean: {} } }] : [])],
      { name: levels[i].name || "", bars: levels[i].bars !== false }));
    this._areaForms.forEach((f) => fill(f, [{ name: "area", hint: "Add an area", selector: { area: {} } }], {}));
    this._undoButton.disabled = !this._undo?.length;
    this._floor = Math.max(0, Math.min(this._floor || 0, levels.length - 1));
    this._floors.forEach((f, i) => {
      const rooms = (levels[i].rooms || []).length, noPlan = !hasPlan(c.view), list = noPlan || !!this._list;
      f.wrap.hidden = i !== this._floor;
      f.wrap.classList.toggle("list", list);
      f.tab.textContent = levels[i].name || "Unnamed floor";
      f.tab.setAttribute("aria-label", f.tab.textContent);
      f.tab.setAttribute("aria-pressed", i === this._floor);
      f.listButton.hidden = noPlan;
      f.listButton.textContent = `Area list (${rooms})`;
      f.listButton.setAttribute("aria-label", `Area list, ${rooms} areas`);
      f.listButton.setAttribute("aria-pressed", list);
      f.setButton.setAttribute("aria-pressed", !!this._setup);
      f.head.hidden = !this._setup;
    });
    this._drawAll();
    for (const { li, ri, d, nm, form } of this._roomEls) {
      const room = levels[li].rooms[ri];
      nm.textContent = room.name || "Unnamed area";
      d.classList.toggle("top", d.open && this._top === `${li}.${ri}`);
      if (d.open) fill(form, roomSchema([].concat(room.climate || []).length, rows), roomToForm(room));
    }
  }
}
customElements.get("thermostrip-floorplan-editor") || customElements.define("thermostrip-floorplan-editor", ThermostripFloorplanEditor);

if (!customElements.get("thermostrip-floorplan")) customElements.define("thermostrip-floorplan", ThermostripFloorplan);
window.customCards = window.customCards || [];
if (!window.customCards.some((x) => x.type === "thermostrip-floorplan"))
  window.customCards.push({ type: "thermostrip-floorplan", name: "Thermostrip floor plan", description: "Rooms on a floor plan, tinted by temperature, with the hottest room marked" });

if (!customElements.get("thermostrip-card")) customElements.define("thermostrip-card", ThermostripCard);
if (!customElements.get("thermostrip-card-editor")) customElements.define("thermostrip-card-editor", ThermostripCardEditor);
window.customCards = window.customCards || [];
if (!window.customCards.some((x) => x.type === "thermostrip-card"))
  window.customCards.push({ type: "thermostrip-card", name: "Thermostrip", description: "Flat climate controls: title, slider, modes, fan and zones in one card", preview: true });
