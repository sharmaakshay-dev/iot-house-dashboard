"use strict";
// IoT House dashboard.
// Public API address only. Students are found by username. No secret keys live here.
const API_BASE_URL = "https://iot-house-dashboard.onrender.com";

const STORE_USER = "iotHouse.username";   // the browser remembers who signed in
const POLL_SECONDS = 30;                   // how often the blocks read their feeds
// Face door settings
const FACE_LIB = "https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.12/dist/face-api.js";
const FACE_MODELS = "https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.12/model/";
const FACE_MATCH_DISTANCE = 0.5;           // smaller means a stricter match
const FACE_HITS_NEEDED = 4;                // matches in a row before the door opens
const FACE_COOLDOWN_SECONDS = 10;
const FACE_DOOR_OPEN_SECONDS = 5;

const $ = id => document.getElementById(id);
function h(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

let studentUsername = "", blocks = [], editingId = null, aioConnected = false;
let toastTimer, pollTimer = null, refreshing = false;
let widgets = [];          // one entry for each block on the screen
let controls = {};         // block id -> what voice and face can do to it

const typeHints = {
  toggle: "Publishes the ON value when switched on and the OFF value when switched off.",
  button: "Publishes the ON / press value each time the button is pressed.",
  slider: "Publishes a number between the minimum and maximum.",
  gauge: "Reads the latest number from the feed and shows it on a dial.",
  indicator: "Reads the latest value from the feed and shows if it is active.",
  value: "Shows the latest value from the feed.",
  chart: "Shows the recent numbers from the feed as a line."
};
const typeIcons = { toggle: "⏻", button: "◉", slider: "↔", gauge: "◔", indicator: "●", value: "#", chart: "∿" };

// ---------- small helpers ----------
function toast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 3500);
}
// Disable a button and change its words while a job runs. Stops double clicks.
async function withBusy(btn, label, job) {
  const old = btn.textContent;
  btn.disabled = true;
  btn.textContent = label;
  try { return await job(); }
  finally { btn.disabled = false; btn.textContent = old; }
}
function remember(name) { try { localStorage.setItem(STORE_USER, name); } catch (e) { /* private mode */ } }
function forget() { try { localStorage.removeItem(STORE_USER); } catch (e) { /* private mode */ } }
function remembered() { try { return localStorage.getItem(STORE_USER) || ""; } catch (e) { return ""; } }

// ---------- the three screens ----------
function showBoot(text) { $("bootText").textContent = text; $("bootScreen").hidden = false; $("authScreen").hidden = true; $("appShell").hidden = true; }
function showAuth(message = "") {
  $("bootScreen").hidden = true; $("authScreen").hidden = false; $("appShell").hidden = true;
  $("authMessage").textContent = message;
  if (studentUsername) $("authUsername").value = studentUsername;
}
function showApp() { $("bootScreen").hidden = true; $("authScreen").hidden = true; $("appShell").hidden = false; }

// ---------- talking to the backend ----------
function friendly(detail) {
  if (Array.isArray(detail)) return "Please check what you typed.";
  return String(detail);
}
async function request(url, options = {}) {
  // If the server was asleep, the first answer can take up to a minute.
  const slow = setTimeout(() => toast("The server is waking up. This can take up to a minute."), 6000);
  try {
    let res;
    try { res = await fetch(url, options); }
    catch (e) { throw new Error("Cannot reach the server. Check your internet and try again."); }
    const raw = await res.text();
    let data = {};
    try { data = raw ? JSON.parse(raw) : {}; } catch (e) { /* not JSON */ }
    if (!res.ok) {
      const err = new Error(friendly(data.detail || raw || "HTTP " + res.status));
      err.status = res.status;
      throw err;
    }
    return data;
  } finally { clearTimeout(slow); }
}
function api(path, options = {}) {
  if (!studentUsername) return Promise.reject(new Error("Enter your student username."));
  return request(API_BASE_URL + "/students/" + encodeURIComponent(studentUsername) + path, options);
}
const JSON_HEADERS = { "Content-Type": "application/json" };
function publish(feed, value) {
  return api("/feeds/" + encodeURIComponent(feed) + "/data", { method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ value: String(value) }) });
}
// Adafruit sends the NEWEST value first.
function timeOf(row) { return row.created_epoch != null ? Number(row.created_epoch) : (Date.parse(row.created_at) || 0); }
async function latest(feed) {
  const rows = await api("/feeds/" + encodeURIComponent(feed) + "/data?limit=1");
  if (Array.isArray(rows)) return rows.slice().sort((a, b) => timeOf(b) - timeOf(a))[0] || null;
  return rows || null;
}
async function history(feed, limit = 30) {
  const rows = await api("/feeds/" + encodeURIComponent(feed) + "/data?limit=" + limit);
  return (Array.isArray(rows) ? rows : []).slice().sort((a, b) => timeOf(a) - timeOf(b));   // oldest first
}
function saveBlocks() { return api("/dashboard", { method: "PUT", headers: JSON_HEADERS, body: JSON.stringify({ blocks }) }); }

// ---------- sign in, sign out, remember ----------
$("authForm").onsubmit = async e => {
  e.preventDefault();
  const username = $("authUsername").value.trim().toLowerCase();
  await withBusy($("authSubmit"), "Opening...", async () => {
    try {
      if (!/^[a-z0-9_-]{3,30}$/.test(username)) throw new Error("Use 3–30 characters: letters, numbers, _ or -.");
      $("authMessage").textContent = "Loading your dashboard...";
      await request(API_BASE_URL + "/students", { method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ username }) });
      studentUsername = username;
      await startApp();
      remember(username);
    } catch (err) { showAuth(err.message || "Could not open dashboard."); }
  });
};
$("signOutBtn").onclick = () => {
  forget();
  stopFace();
  stopPolling();
  studentUsername = ""; blocks = []; widgets = []; controls = {}; aioConnected = false;
  $("authUsername").value = "";
  showAuth("You have signed out.");
};

async function startApp() {
  showApp();
  $("whoName").textContent = studentUsername;
  $("whoInitial").textContent = studentUsername.charAt(0).toUpperCase();
  showSkeleton();
  const data = await api("/dashboard");
  blocks = data.blocks || [];
  updateAioState(data);
  render();
  startPolling();
}
// The first thing that happens: open the remembered student, if there is one.
async function boot() {
  const name = remembered();
  if (!name) { showAuth(); return; }
  studentUsername = name;
  showBoot("Loading your dashboard...");
  try { await startApp(); }
  catch (err) {
    if (err.status === 404) { forget(); studentUsername = ""; }
    showAuth(err.message || "Could not open your dashboard.");
  }
}

// ---------- Adafruit IO connection ----------
function updateAioState(data) {
  aioConnected = Boolean(data.adafruit_connected);
  $("connectCard").hidden = aioConnected;
  $("connectedCard").hidden = !aioConnected;
  $("connectedUsername").textContent = data.adafruit_username || "";
  // The sidebar must say the same thing as the main page.
  $("connectionLabel").textContent = aioConnected ? "Connected" : "Not connected";
  $("connectionDot").classList.toggle("off", !aioConnected);
  widgets.forEach(x => { if (!aioConnected) x.w.status("Connect Adafruit IO below", false); else x.w.status("Ready", true); });
}
$("adafruitForm").onsubmit = async e => {
  e.preventDefault();
  const username = $("aioUsername").value.trim();
  const key = $("aioKey").value.trim();
  await withBusy($("adafruitForm").querySelector('button[type="submit"]'), "Connecting...", async () => {
    $("aioMessage").textContent = "Connecting...";
    try {
      const data = await api("/adafruit/connect", { method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ username, key }) });
      updateAioState({ adafruit_connected: true, adafruit_username: data.username || username });
      $("aioKey").value = ""; $("aioMessage").textContent = "Adafruit IO connected successfully.";
      toast("Adafruit IO connected");
      refreshAll();
    } catch (err) { $("aioMessage").textContent = err.message; toast(err.message); }
  });
};
$("changeAioBtn").onclick = () => withBusy($("changeAioBtn"), "Disconnecting...", async () => {
  try {
    await api("/adafruit/connect", { method: "DELETE" });
    updateAioState({ adafruit_connected: false });
    $("aioMessage").textContent = ""; $("aioUsername").value = ""; $("aioKey").value = "";
    toast("Adafruit IO disconnected");
  } catch (err) { toast(err.message); }
});

// ---------- add / edit a block ----------
function openModal(block = null) {
  editingId = block ? block.id : null;
  $("modalTitle").textContent = block ? "Edit block" : "Add a block";
  $("blockType").value = block ? block.type : "toggle";
  $("blockTitle").value = block ? block.title : "";
  $("feedKey").value = block ? block.feed : "";
  $("minValue").value = block && block.min != null ? block.min : 0;
  $("maxValue").value = block && block.max != null ? block.max : 100;
  $("onValue").value = block && block.onValue != null ? block.onValue : "ON";
  $("offValue").value = block && block.offValue != null ? block.offValue : "OFF";
  updateFormFields();
  $("modalBackdrop").hidden = false;
  $("blockTitle").focus();
}
function closeModal() { $("modalBackdrop").hidden = true; }
function updateFormFields() {
  const type = $("blockType").value;
  $("typeHint").textContent = typeHints[type];
  $("rangeFields").style.display = ["slider", "gauge", "chart"].includes(type) ? "grid" : "none";
  $("buttonFields").style.display = ["toggle", "button"].includes(type) ? "grid" : "none";
}
$("blockType").onchange = updateFormFields;
$("addBlockBtn").onclick = () => openModal();
$("closeModal").onclick = closeModal;
$("cancelModal").onclick = closeModal;
$("modalBackdrop").onclick = e => { if (e.target === $("modalBackdrop")) closeModal(); };
$("blockForm").onsubmit = async e => {
  e.preventDefault();
  const block = {
    id: editingId || ("b" + Date.now()), type: $("blockType").value,
    title: $("blockTitle").value.trim(), feed: $("feedKey").value.trim(),
    min: Number($("minValue").value), max: Number($("maxValue").value),
    onValue: $("onValue").value, offValue: $("offValue").value
  };
  if (!block.title || !block.feed) return;
  if (block.max <= block.min && ["slider", "gauge", "chart"].includes(block.type)) { toast("Maximum must be greater than minimum."); return; }
  await withBusy($("saveBlockBtn"), "Saving...", async () => {
    const previous = blocks;
    blocks = editingId ? blocks.map(b => b.id === editingId ? block : b) : [...blocks, block];
    try { await saveBlocks(); closeModal(); render(); refreshAll(); toast("Dashboard saved to your account"); }
    catch (err) { blocks = previous; toast("Could not save: " + err.message); }
  });
};
async function removeBlock(b, btn) {
  await withBusy(btn, "…", async () => {
    const old = blocks;
    blocks = blocks.filter(x => x.id !== b.id);
    try { await saveBlocks(); render(); refreshAll(); toast("Block removed"); }
    catch (err) { blocks = old; toast(err.message); }
  });
}

// ---------- what a block means, in words ----------
function guessUnit(b) {
  const t = (b.title + " " + b.feed).toLowerCase();
  if (/temp/.test(t)) return "°C";
  if (/humid|soil|moist/.test(t)) return "%";
  return "";
}
function isDanger(b) { return /flame|fire|gas|smoke|alarm|danger/.test((b.title + " " + b.feed).toLowerCase()); }
function isInactive(v) { return ["0", "off", "false", "", "no", "closed"].includes(String(v).trim().toLowerCase()); }
// Does the feed value mean ON, OFF, or neither?
function stateOf(value, b) {
  const v = String(value).trim().toLowerCase();
  if (v === String(b.onValue).trim().toLowerCase()) return true;
  if (v === String(b.offValue).trim().toLowerCase()) return false;
  if (["1", "on", "true", "open"].includes(v)) return true;
  if (["0", "off", "false", "closed", "close"].includes(v)) return false;
  return null;
}
function nice(n) { return Number.isInteger(n) ? String(n) : (Math.round(n * 10) / 10).toString(); }

// ---------- the blocks ----------
function showSkeleton() {
  const root = $("blocks");
  root.innerHTML = "";
  $("blockCount").textContent = "LOADING";
  for (let i = 0; i < 4; i++) {
    const s = h("div", "widget skeleton");
    s.append(h("div", "sk sk-line"), h("div", "sk sk-big"), h("div", "sk sk-line short"));
    root.append(s);
  }
}
function widgetBase(b) {
  const el = h("article", "widget type-" + b.type);
  const head = h("div", "widget-head");
  const chip = h("span", "chip", typeIcons[b.type] || "•");
  const titles = h("div", "widget-titles");
  titles.append(h("h3", "widget-title", b.title), h("span", "feed-tag", b.feed));
  const actions = h("div", "widget-actions");
  const edit = h("button", "icon-btn", "✎"); edit.title = "Edit block"; edit.setAttribute("aria-label", "Edit " + b.title);
  edit.onclick = () => openModal(b);
  const del = h("button", "icon-btn danger", "×"); del.title = "Remove block"; del.setAttribute("aria-label", "Remove " + b.title);
  del.onclick = () => removeBlock(b, del);
  actions.append(edit, del);
  head.append(chip, titles, actions);
  const body = h("div", "widget-body");
  const foot = h("div", "widget-foot");
  const status = h("span", "status", "Ready");
  const when = h("span", "when", "");
  foot.append(status, when);
  el.append(head, body, foot);
  return {
    el, body,
    status(msg, ok = true) { status.textContent = msg; status.className = ok ? "status ok" : "status bad"; },
    stamp() { when.textContent = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }); }
  };
}

function buildToggle(b, w) {
  const state = h("strong", "state-label", "—");
  const sub = h("div", "subtext", "Tap to switch");
  const left = h("div"); left.append(state, sub);
  const btn = h("button", "switch"); btn.type = "button";
  btn.setAttribute("role", "switch"); btn.setAttribute("aria-checked", "false"); btn.setAttribute("aria-label", b.title);
  btn.append(h("span"));
  let on = false, busy = false, lastLocal = 0;
  function show(v) {
    on = v; btn.classList.toggle("on", v); btn.setAttribute("aria-checked", String(v));
    w.el.classList.toggle("is-on", v); state.textContent = v ? "ON" : "OFF";
    sub.textContent = "Tap to switch";
  }
  async function set(next) {
    if (busy) return false;
    busy = true; btn.disabled = true; w.status("Publishing...");
    try { await publish(b.feed, next ? b.onValue : b.offValue); show(next); lastLocal = Date.now(); w.status("Command sent", true); w.stamp(); return true; }
    catch (e) { w.status(e.message, false); toast(e.message); return false; }
    finally { busy = false; btn.disabled = false; }
  }
  btn.onclick = () => set(!on);
  controls[b.id] = { type: "toggle", set };
  const line = h("div", "toggle-line");
  line.append(left, btn);
  w.body.append(line);
  return async () => {
    if (busy || Date.now() - lastLocal < 4000) return;
    w.status("Fetching...");
    const row = await latest(b.feed);
    if (!row) { w.status("No data yet", true); return; }
    if (String(row.value).trim().toLowerCase() === "auto") {
      // The house says: nobody is overriding. A sensor decides (for example the light sensor).
      show(false); state.textContent = "AUTO"; sub.textContent = "A sensor decides. Tap to force ON.";
    } else {
      const s = stateOf(row.value, b);
      if (s !== null) show(s);
    }
    w.status("Updated", true); w.stamp();
  };
}

function buildButton(b, w) {
  const btn = h("button", "action-btn", "↗  " + b.onValue + "  ·  Press to send");
  btn.type = "button";
  async function press() {
    if (btn.disabled) return false;
    btn.disabled = true; w.status("Publishing...");
    try { await publish(b.feed, b.onValue); w.status("Value published", true); w.stamp(); toast(b.title + ": " + b.onValue); return true; }
    catch (e) { w.status(e.message, false); toast(e.message); return false; }
    finally { btn.disabled = false; }
  }
  btn.onclick = press;
  controls[b.id] = { type: "button", press };
  w.body.append(btn);
  return null;
}

function buildSlider(b, w) {
  const value = h("strong", "state-label big", String(b.min));
  const range = h("input", "range"); range.type = "range";
  range.min = b.min; range.max = b.max; range.value = b.min; range.setAttribute("aria-label", b.title);
  const paint = () => range.style.setProperty("--pct", ((range.value - b.min) / (b.max - b.min) * 100) + "%");
  paint();
  const meta = h("div", "range-meta"); meta.append(h("span", "", String(b.min)), h("span", "", String(b.max)));
  let timer, lastLocal = 0;
  async function send(v) {
    w.status("Publishing...");
    try { await publish(b.feed, v); lastLocal = Date.now(); w.status("Value published", true); w.stamp(); return true; }
    catch (e) { w.status(e.message, false); return false; }
  }
  range.oninput = () => { value.textContent = range.value; paint(); clearTimeout(timer); timer = setTimeout(() => send(range.value), 350); };
  controls[b.id] = {
    type: "slider",
    async setValue(n) {
      n = Math.max(b.min, Math.min(b.max, n));
      range.value = n; value.textContent = String(n); paint();
      return send(n);
    }
  };
  w.body.append(value, range, meta);
  return async () => {
    if (Date.now() - lastLocal < 4000 || document.activeElement === range) return;
    w.status("Fetching...");
    const row = await latest(b.feed);
    const n = row ? Number(row.value) : NaN;
    if (Number.isFinite(n)) { range.value = n; value.textContent = nice(n); paint(); }
    w.status("Updated", true); w.stamp();
  };
}

const ARC = Math.PI * 50;   // length of the half circle on the gauge
function gaugeColours(b) {
  const t = (b.title + " " + b.feed).toLowerCase();
  if (/temp/.test(t)) return ["#4f8bff", "#ff8a3d"];
  if (/humid|soil|moist/.test(t)) return ["#7fd4ff", "#3b6cff"];
  return ["#6d8bff", "#18b181"];
}
function buildGauge(b, w) {
  const NS = "http://www.w3.org/2000/svg";
  const gid = "g" + b.id;
  const [c1, c2] = gaugeColours(b);
  const wrap = h("div", "gauge");
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 120 66"); svg.setAttribute("aria-hidden", "true");
  svg.innerHTML = `<defs><linearGradient id="${gid}" x1="0" x2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient></defs>` +
    `<path class="gauge-bg" d="M10 60 A50 50 0 0 1 110 60"/>` +
    `<path class="gauge-arc" d="M10 60 A50 50 0 0 1 110 60" stroke="url(#${gid})" stroke-dasharray="0 ${ARC}"/>`;
  const arc = svg.querySelector(".gauge-arc");
  const text = h("div", "gauge-text");
  const val = h("span", "gauge-value", "—"), unit = h("span", "gauge-unit", guessUnit(b));
  text.append(val, unit);
  const meta = h("div", "range-meta"); meta.append(h("span", "", String(b.min)), h("span", "", String(b.max)));
  wrap.append(svg, text);
  w.body.append(wrap, meta);
  return async () => {
    w.status("Fetching...");
    const row = await latest(b.feed);
    const n = row ? Number(row.value) : NaN;
    if (Number.isFinite(n)) {
      val.textContent = nice(n);
      const pct = Math.max(0, Math.min(1, (n - b.min) / (b.max - b.min)));
      arc.setAttribute("stroke-dasharray", (pct * ARC) + " " + ARC);
      w.status("Updated", true); w.stamp();
    } else { val.textContent = "—"; w.status(row ? "Not a number" : "No data yet", true); }
  };
}

function buildValue(b, w) {
  const val = h("div", "big-value", "—"), unit = h("span", "unit", guessUnit(b));
  const line = h("div", "value-line"); line.append(val, unit);
  w.body.append(line);
  return async () => {
    w.status("Fetching...");
    const row = await latest(b.feed);
    if (!row) { val.textContent = "—"; w.status("No data yet", true); return; }
    const n = Number(row.value);
    const text = (row.value !== "" && Number.isFinite(n)) ? nice(n) : String(row.value);
    val.textContent = text;
    val.classList.toggle("long", text.length > 8);
    unit.hidden = !(Number.isFinite(n));
    w.status("Updated", true); w.stamp();
  };
}

function buildIndicator(b, w) {
  const dot = h("i", "indicator-dot"), label = h("strong", "state-label", "Waiting for data"), sub = h("div", "subtext", "");
  const line = h("div", "indicator"); const txt = h("div"); txt.append(label, sub); line.append(dot, txt);
  w.body.append(line);
  return async () => {
    w.status("Fetching...");
    const row = await latest(b.feed);
    if (!row) { w.status("No data yet", true); return; }
    const active = !isInactive(row.value);
    label.textContent = String(row.value);
    sub.textContent = active ? "Active" : "Inactive";
    dot.className = "indicator-dot" + (active ? (isDanger(b) ? " danger" : " active") : "");
    w.el.classList.toggle("alert", active && isDanger(b));
    w.status("Updated", true); w.stamp();
  };
}

function buildChart(b, w) {
  const canvas = h("canvas", "chart");
  const meta = h("div", "range-meta"); const lo = h("span", "", ""), hi = h("span", "", ""); meta.append(lo, hi);
  w.body.append(canvas, meta);
  return async () => {
    w.status("Fetching...");
    const rows = await history(b.feed, 30);
    const nums = rows.map(x => Number(x.value)).filter(Number.isFinite);
    const dpr = window.devicePixelRatio || 1;
    const cw = canvas.clientWidth || 300, ch = canvas.clientHeight || 100;
    canvas.width = cw * dpr; canvas.height = ch * dpr;
    const ctx = canvas.getContext("2d");
    ctx.scale(dpr, dpr); ctx.clearRect(0, 0, cw, ch);
    if (nums.length < 2) {
      ctx.fillStyle = "#98a3b2"; ctx.font = "12px system-ui, sans-serif";
      ctx.fillText("Waiting for numbers in this feed", 10, ch / 2);
      lo.textContent = ""; hi.textContent = "";
      w.status("Not enough data yet", true); return;
    }
    const min = Math.min(...nums), max = Math.max(...nums), span = (max - min) || 1, pad = 8;
    const pts = nums.map((n, i) => [pad + i * (cw - 2 * pad) / (nums.length - 1), ch - pad - ((n - min) / span) * (ch - 2 * pad)]);
    const grad = ctx.createLinearGradient(0, 0, 0, ch);
    grad.addColorStop(0, "rgba(91,108,255,.28)"); grad.addColorStop(1, "rgba(91,108,255,0)");
    ctx.beginPath(); pts.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]));
    ctx.lineTo(pts[pts.length - 1][0], ch); ctx.lineTo(pts[0][0], ch); ctx.closePath(); ctx.fillStyle = grad; ctx.fill();
    ctx.beginPath(); pts.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]));
    ctx.strokeStyle = "#5b6cff"; ctx.lineWidth = 2.5; ctx.lineJoin = "round"; ctx.stroke();
    const last = pts[pts.length - 1]; ctx.beginPath(); ctx.arc(last[0], last[1], 4, 0, 7); ctx.fillStyle = "#5b6cff"; ctx.fill();
    lo.textContent = "low " + nice(min); hi.textContent = "high " + nice(max);
    w.status("Updated", true); w.stamp();
  };
}

const builders = { toggle: buildToggle, button: buildButton, slider: buildSlider, gauge: buildGauge, value: buildValue, indicator: buildIndicator, chart: buildChart };

function render() {
  const root = $("blocks");
  root.innerHTML = "";
  widgets = []; controls = {};
  $("blockCount").textContent = blocks.length + " BLOCK" + (blocks.length === 1 ? "" : "S");
  if (!blocks.length) {
    const empty = h("div", "empty");
    empty.innerHTML = '<div class="empty-icon">▦</div><h3>Your dashboard is empty</h3><p>Add a toggle, button, slider, gauge, indicator, value or chart.</p><button class="primary" id="emptyAdd">＋ Add your first block</button>';
    root.append(empty);
    $("emptyAdd").onclick = () => openModal();
    return;
  }
  blocks.forEach(b => {
    const w = widgetBase(b);
    const refresh = builders[b.type](b, w);
    root.append(w.el);
    if (!aioConnected) w.status("Connect Adafruit IO below", false);
    widgets.push({ b, w, refresh });
  });
}

// Read every feed, one after the other (not all at once).
async function refreshAll() {
  if (refreshing || !aioConnected) return;
  refreshing = true; $("refreshBtn").disabled = true;
  try {
    for (const x of widgets) {
      if (!x.refresh) continue;
      try { await x.refresh(); }
      catch (e) { x.w.status(e.message || "Could not read feed", false); }
    }
  } finally { refreshing = false; $("refreshBtn").disabled = false; }
}
function startPolling() {
  stopPolling();
  refreshAll();
  pollTimer = setInterval(() => { if (!document.hidden) refreshAll(); }, POLL_SECONDS * 1000);
}
function stopPolling() { clearInterval(pollTimer); pollTimer = null; }
$("refreshBtn").onclick = () => refreshAll();

// =====================================================================
//  VOICE CONTROL
//  The browser turns speech into text. We match the text to your blocks.
// =====================================================================
const ON_WORDS = ["on", "open", "start", "enable"];
const OFF_WORDS = ["off", "close", "stop", "disable", "shut"];
const FILLER = ["the", "a", "my", "to", "set", "turn", "switch", "please", "press", "push", "make"];
// "lights" and "light" should match. We cut a final "s" off every word.
function wordsOf(text) {
  return String(text).toLowerCase().replace(/[^a-z0-9. ]/g, " ").split(/\s+/).filter(Boolean)
    .map(w => w.length > 3 ? w.replace(/s$/, "") : w);
}
function titleWords(b) { return wordsOf(b.title).filter(w => !FILLER.includes(w)); }

// Pure function: text in, a plan out. (It does not touch the page, so it is easy to test.)
function parseVoice(text, list) {
  const spoken = wordsOf(text);
  const usable = list.filter(b => ["toggle", "button", "slider"].includes(b.type));
  if (!spoken.length) return { ok: false, message: "I did not hear anything." };
  if (!usable.length) return { ok: false, message: "Add a toggle, button or slider block first." };
  // How well does each block's title match what was said?
  const scored = usable.map(b => {
    const tw = titleWords(b);
    const hit = tw.filter(w => spoken.includes(w)).length;
    return { b, score: tw.length ? hit / tw.length : 0, hit };
  }).filter(x => x.hit > 0 && x.score >= 0.5);
  if (!scored.length) return { ok: false, message: "I could not find a block for that. Try saying the block's title." };
  scored.sort((x, y) => y.score - x.score || y.hit - x.hit);
  const best = scored.filter(x => x.score === scored[0].score && x.hit === scored[0].hit);
  if (best.length > 1) return { ok: false, message: "Which one? " + best.map(x => x.b.title).join(" or ") + "?" };
  const b = best[0].b;
  const wantsOn = spoken.some(w => ON_WORDS.includes(w)), wantsOff = spoken.some(w => OFF_WORDS.includes(w));
  if (b.type === "toggle") {
    if (wantsOn === wantsOff) return { ok: false, message: 'Say "on" or "off" for ' + b.title + "." };
    return { ok: true, block: b, action: "toggle", on: wantsOn, message: b.title + (wantsOn ? " ON" : " OFF") };
  }
  if (b.type === "button") return { ok: true, block: b, action: "press", message: b.title + " pressed" };
  const m = String(text).match(/-?\d+(\.\d+)?/);
  if (!m) return { ok: false, message: "Say a number for " + b.title + ", for example: set " + b.title + " to " + Math.round((b.min + b.max) / 2) + "." };
  const n = Math.max(b.min, Math.min(b.max, Number(m[0])));
  return { ok: true, block: b, action: "value", value: n, message: b.title + " set to " + n };
}

async function runVoicePlan(plan) {
  const c = controls[plan.block.id];
  if (!c) return false;
  if (!aioConnected) { $("voiceStatus").textContent = "Connect Adafruit IO first (below the blocks)."; return false; }
  if (plan.action === "toggle") return c.set(plan.on);
  if (plan.action === "press") return c.press();
  return c.setValue(plan.value);
}

const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
let recognizer = null;
function voiceHelp() {
  const ul = $("voiceHelp");
  ul.innerHTML = "";
  const lines = [];
  blocks.forEach(b => {
    if (b.type === "toggle") lines.push('"' + b.title + ' on"  or  "' + b.title + ' off"');
    else if (b.type === "button") lines.push('"press ' + b.title + '"');
    else if (b.type === "slider") lines.push('"set ' + b.title + " to " + Math.round((b.min + b.max) / 2) + '"');
  });
  if (!lines.length) lines.push("Add a toggle, button or slider block first.");
  lines.slice(0, 8).forEach(t => ul.append(h("li", "", t)));
}
function openVoice() {
  voiceHelp();
  $("voiceHeard").textContent = "";
  $("voiceStatus").textContent = SpeechRec ? "Press the microphone, then say a command." : "This browser cannot listen. Please use Chrome or Edge.";
  $("voiceMic").disabled = !SpeechRec;
  $("voiceBackdrop").hidden = false;
}
function closeVoice() { stopListening(); $("voiceBackdrop").hidden = true; }
function stopListening() { if (recognizer) { try { recognizer.abort(); } catch (e) { /* already stopped */ } recognizer = null; } $("voiceMic").classList.remove("listening"); }
function startListening() {
  if (!SpeechRec || recognizer) return;
  const rec = new SpeechRec();
  recognizer = rec;
  rec.lang = "en-IN"; rec.interimResults = false; rec.maxAlternatives = 3;
  $("voiceMic").classList.add("listening");
  $("voiceStatus").textContent = "Listening... say a command.";
  $("voiceHeard").textContent = "";
  rec.onresult = async e => {
    const alts = Array.from(e.results[0]).map(a => a.transcript);
    $("voiceHeard").textContent = 'I heard: "' + alts[0] + '"';
    let plan = null;
    for (const t of alts) { const p = parseVoice(t, blocks); if (p.ok) { plan = p; break; } if (!plan) plan = p; }
    if (!plan.ok) { $("voiceStatus").textContent = plan.message; return; }
    $("voiceStatus").textContent = "Sending: " + plan.message + "...";
    const done = await runVoicePlan(plan);
    $("voiceStatus").textContent = done ? "Done: " + plan.message : "That did not work. See the message on the block.";
  };
  rec.onerror = e => {
    const why = { "not-allowed": "The microphone is blocked. Allow the microphone for this page.", "no-speech": "I did not hear anything. Try again.", "network": "Voice needs the internet.", "audio-capture": "I cannot find a microphone." };
    $("voiceStatus").textContent = why[e.error] || "Voice problem: " + e.error;
  };
  rec.onend = () => { if (recognizer === rec) recognizer = null; $("voiceMic").classList.remove("listening"); };
  try { rec.start(); } catch (e) { recognizer = null; $("voiceMic").classList.remove("listening"); }
}
$("voiceBtn").onclick = openVoice;
$("closeVoice").onclick = closeVoice;
$("voiceBackdrop").onclick = e => { if (e.target === $("voiceBackdrop")) closeVoice(); };
$("voiceMic").onclick = () => recognizer ? stopListening() : startListening();

// =====================================================================
//  FACE DOOR (a demo)
//  Everything happens in this browser. The face numbers stay in this browser.
// =====================================================================
const face = { stream: null, ready: false, watching: false, busy: false, hits: 0, cooldownUntil: 0, descriptor: null };
const faceKey = () => "iotHouse.face." + studentUsername;
const faceBlockKey = () => "iotHouse.faceBlock." + studentUsername;
function faceStatus(t) { $("faceStatus").textContent = t; }
function faceLoadSaved() {
  try { const raw = localStorage.getItem(faceKey()); face.descriptor = raw ? Float32Array.from(JSON.parse(raw)) : null; }
  catch (e) { face.descriptor = null; }
  $("faceForget").hidden = !face.descriptor;
}
function loadScript(src) {
  return new Promise((ok, fail) => { const s = document.createElement("script"); s.src = src; s.onload = ok; s.onerror = () => fail(new Error("Could not load the face model. Check your internet.")); document.head.append(s); });
}
async function faceReady() {
  if (face.ready) return;
  faceStatus("Loading the face model (about 2 MB)...");
  if (!window.faceapi) await loadScript(FACE_LIB);
  await faceapi.nets.tinyFaceDetector.loadFromUri(FACE_MODELS);
  await faceapi.nets.faceLandmark68TinyNet.loadFromUri(FACE_MODELS);
  await faceapi.nets.faceRecognitionNet.loadFromUri(FACE_MODELS);
  face.ready = true;
}
async function startCamera() {
  if (face.stream) return;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error("This browser cannot use the camera.");
  try { face.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user" }, audio: false }); }
  catch (e) { throw new Error("I cannot use the camera. Allow the camera for this page."); }
  const v = $("faceVideo"); v.srcObject = face.stream; await v.play();
  $("faceOverlay").textContent = "";
}
function stopCamera() {
  if (face.stream) face.stream.getTracks().forEach(t => t.stop());
  face.stream = null; $("faceVideo").srcObject = null; $("faceOverlay").textContent = "Camera is off";
}
function stopFace() {
  face.watching = false; face.hits = 0;
  stopCamera();
  $("faceWatch").textContent = "2. Start watching";
}
function detectFace() {
  return faceapi.detectSingleFace($("faceVideo"), new faceapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.5 })).withFaceLandmarks(true).withFaceDescriptor();
}
function faceTargets() { return blocks.filter(b => b.type === "toggle" || b.type === "button"); }
function openFace() {
  const sel = $("faceBlock"); sel.innerHTML = "";
  faceTargets().forEach(b => sel.append(Object.assign(h("option", "", b.title + " (" + b.feed + ")"), { value: b.id })));
  let saved = ""; try { saved = localStorage.getItem(faceBlockKey()) || ""; } catch (e) { /* private mode */ }
  if (saved && faceTargets().some(b => b.id === saved)) sel.value = saved;
  const none = !faceTargets().length;
  $("faceTeach").disabled = none; $("faceWatch").disabled = none;
  faceLoadSaved();
  faceStatus(none ? "Add a toggle or button block for your door first." : (face.descriptor ? "Your face is saved. Press Start watching." : "Step 1: Teach the computer your face."));
  $("faceBackdrop").hidden = false;
}
function closeFace() { stopFace(); $("faceBackdrop").hidden = true; }
$("faceBlock").onchange = () => { try { localStorage.setItem(faceBlockKey(), $("faceBlock").value); } catch (e) { /* private mode */ } };

async function teachFace() {
  await withBusy($("faceTeach"), "Learning...", async () => {
    try {
      face.watching = false; $("faceWatch").textContent = "2. Start watching";
      await faceReady(); await startCamera();
      const samples = [];
      for (let tries = 0; tries < 40 && samples.length < 6; tries++) {
        faceStatus("Look at the camera and hold still... " + samples.length + " of 6");
        const d = await detectFace();
        if (d) samples.push(d.descriptor);
        await sleep(350);
      }
      if (samples.length < 6) { faceStatus("I could not see your face well. Make the room brighter and try again."); return; }
      const avg = new Float32Array(128);
      samples.forEach(s => { for (let i = 0; i < 128; i++) avg[i] += s[i] / samples.length; });
      face.descriptor = avg;
      try { localStorage.setItem(faceKey(), JSON.stringify(Array.from(avg))); } catch (e) { /* stays in memory only */ }
      $("faceForget").hidden = false;
      faceStatus("I know your face now. Press Start watching.");
    } catch (e) { faceStatus(e.message); }
  });
}
async function openDoorWithFace() {
  const id = $("faceBlock").value, c = controls[id];
  if (!c) { faceStatus("That block is not on the dashboard any more."); return; }
  if (!aioConnected) { faceStatus("Connect Adafruit IO first (below the blocks)."); return; }
  faceStatus("I see you! Opening the door.");
  if (c.type === "toggle") {
    if (await c.set(true)) setTimeout(() => c.set(false), FACE_DOOR_OPEN_SECONDS * 1000);   // close it again
  } else await c.press();
}
async function watchLoop() {
  while (face.watching) {
    try {
      if (Date.now() < face.cooldownUntil) { await sleep(500); continue; }
      const d = await detectFace();
      if (!face.watching) break;
      if (!d) { face.hits = 0; faceStatus("Watching... I do not see a face."); }
      else if (faceapi.euclideanDistance(d.descriptor, face.descriptor) <= FACE_MATCH_DISTANCE) {
        face.hits++;
        faceStatus("I think it is you... " + face.hits + " of " + FACE_HITS_NEEDED);
        if (face.hits >= FACE_HITS_NEEDED) { face.hits = 0; face.cooldownUntil = Date.now() + FACE_COOLDOWN_SECONDS * 1000; await openDoorWithFace(); }
      } else { face.hits = 0; faceStatus("I do not know this face. The door stays shut."); }
    } catch (e) { faceStatus(e.message); face.watching = false; }
    await sleep(400);
  }
  $("faceWatch").textContent = "2. Start watching";
}
async function toggleWatch() {
  if (face.watching) { stopFace(); faceStatus("Stopped. The camera is off."); return; }
  if (!face.descriptor) { faceStatus("Teach the computer your face first (step 1)."); return; }
  try {
    await faceReady(); await startCamera();
    face.watching = true; face.hits = 0;
    $("faceWatch").textContent = "Stop watching";
    faceStatus("Watching...");
    watchLoop();
  } catch (e) { faceStatus(e.message); }
}
$("faceBtn").onclick = openFace;
$("closeFace").onclick = closeFace;
$("faceBackdrop").onclick = e => { if (e.target === $("faceBackdrop")) closeFace(); };
$("faceTeach").onclick = teachFace;
$("faceWatch").onclick = toggleWatch;
$("faceForget").onclick = () => {
  try { localStorage.removeItem(faceKey()); } catch (e) { /* private mode */ }
  face.descriptor = null; $("faceForget").hidden = true; stopFace();
  faceStatus("I forgot your face. Step 1: Teach the computer your face.");
};

boot();
