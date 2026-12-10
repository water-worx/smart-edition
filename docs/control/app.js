/**
 * S.M.A.R.T web control — renderer + transport
 *
 * Reads the session token from the URL fragment (never the query
 * string, so it stays out of Referer headers and server logs), renders
 * the manifest in commands.js, and posts commands through the relay.
 */

import { SECTIONS } from "./commands.js";
import { ctx } from "./state.js";
import { getPinnedSections, isSectionPinned, toggleSectionPin, reorderPinnedSections } from "./pins.js";

// Relay chosen by the link's "r" fragment key, from this fixed list only, so
// a crafted link can't send a session to another server. Bridges with
// per-Panel secrets add r=1 (main relay); older bridges send no r and keep
// the pinned revision they registered with.
const RELAYS = {
  "": "https://waterworx-relay-75wh2jv80gw6.app-wx.deno.net",
  "1": "https://waterworx-relay.app-wx.deno.net",
};
const RELAY = RELAYS[new URLSearchParams(location.hash.slice(1)).get("r") ?? ""] ?? RELAYS[""];

const $ = (sel) => document.querySelector(sel);

// ---------------------------------------------------------------
// Session
// ---------------------------------------------------------------

function readToken() {
  const frag = new URLSearchParams(location.hash.slice(1));
  return frag.get("s") ?? "";
}

const token = readToken();

// State tracking (reflects last sent commands, not guaranteed in-world state)
let state = {
  isOn: false,
  mode: "SEQUENCE",    // SEQUENCE, ANIMATE, HYBRID
  pattern: "P01",
  show: "stopped",
  powerSent: false,
};

// Last /api/state reply (plus fetchedAt) and the parsed fountain list, for Home.
let stats = null;
let targetChosen = false;
let fountainList = [];

/**
 * Resolve a base command to what actually gets sent, based on the
 * control's fountain-scoping rule and the session's fountainId. This
 * must match the Panel's own routing exactly (fc() / fl() / bare
 * communicate() in MASTER.lsl) — see the scope docs in commands.js.
 */
function resolveCommand(cmd, scope = "fountain") {
  const fid = ctx.fountainId;
  if (fid === -1 || scope === "global") return cmd;

  if (scope === "power") return `POWER::${fid}::TOGGLE`;
  // Commands with no ID slot (patterns): CONSOLE unwraps "@<10-digit id>" once
  // at the top of listen(), so the handlers see the plain command.
  if (scope === "envelope") return `@${String(fid).padStart(10, "0")}${cmd}`;
  if (scope === "light") return `LIGHT::${fid}::${cmd}`;

  // "fountain" (default): insert the ID right after the first "::",
  // or append one if the command has none at all.
  const idx = cmd.indexOf("::");
  if (idx === -1) return `${cmd}::${fid}`;
  return cmd.slice(0, idx + 2) + fid + "::" + cmd.slice(idx + 2);
}

// Parse commands to update local state display
function updateStateFromCommand(cmd) {
  if (cmd.includes("POWER::")) { state.isOn = !state.isOn; state.powerSent = true; }
  else if (cmd.includes("⛲ ON")) { state.isOn = true; state.powerSent = true; }
  else if (cmd.includes("⛲ OFF")) { state.isOn = false; state.powerSent = true; }
  else if (cmd.includes("🧩 STATIC")) state.mode = "STATIC";
  else if (cmd.includes("🧩 AUTO")) state.mode = "AUTO";
  else if (cmd.includes("🧩 RANDOM")) state.mode = "RANDOM";
  else if (cmd.includes("ANIMATE::ON")) state.mode = "ANIMATE";
  else if (cmd.includes("HYBRID::ON")) state.mode = "HYBRID";
  else if (cmd.startsWith("P") && cmd.length <= 4) state.pattern = cmd;
  else if (cmd.includes("DANCE::SHOW")) {
    const show = cmd.split("::").pop();
    state.show = show !== "stop" ? show : "stopped";
  }
  updateStatusDisplay();
}

function updateStatusDisplay() {
  const statusBar = $("#status-bar");
  if (!statusBar) return;

  const modeEl = $("#fountain-mode");
  const patternEl = $("#fountain-pattern");

  // The button shows this session's last power command (a guess, like the rest).
  const pb = $("#power-btn");
  if (pb) {
    pb.classList.toggle("on", state.powerSent && state.isOn);
    pb.classList.toggle("off", state.powerSent && !state.isOn);
    $("#power-label").textContent = !state.powerSent ? "Power" : state.isOn ? "On" : "Off";
  }

  if (modeEl) {
    modeEl.textContent = state.mode;
    const modeClass = state.mode === "ANIMATE" || state.mode === "HYBRID" ? "on" : "";
    modeEl.className = `badge ${modeClass}`;
  }

  if (patternEl) {
    const display = state.show !== "stopped" ? state.show : state.pattern;
    patternEl.textContent = display;
  }

  statusBar.hidden = false;
}

// ---------------------------------------------------------------
// Transport
// ---------------------------------------------------------------

let busy = false;

// No background poll: state is fetched on page load, then again only when
// the user clicks and the last fetch is older than STATE_TTL_MS. Saves relay
// and in-world requests while the page sits idle.
const STATE_TTL_MS = 30_000;
let lastState = 0;
let stateReq = null;

/** Refetch state if stale; concurrent callers share one request. */
function freshState() {
  if (Date.now() - lastState < STATE_TTL_MS) return Promise.resolve();
  return (stateReq ??= refreshState().finally(() => (stateReq = null)));
}

async function send(cmd, el, scope, guard) {
  if (!token) return setStatus("No session — touch the panel in-world.", "err");
  if (guard === "no-show" && state.show !== "stopped") {
    // Mirrors CONSOLE.lsl's show_running check on PIPE_STYLE:: — refuse
    // client-side instead of sending a command the fountain will just
    // reject anyway. Based on this session's own guess of show state;
    // see the "guard" docs in commands.js for the caveat on that.
    return setStatus("⚠ Stop the show first — Pipe Style can't change while one is running.", "err");
  }
  if (busy) return;
  busy = true;
  el?.classList.add("pending");

  try {
    await freshState(); // stale state first, then the button's action
    const finalCmd = resolveCommand(cmd, scope);
    const r = await fetch(`${RELAY}/api/cmd`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token, cmd: finalCmd }),
    });
    const data = await r.json().catch(() => ({}));

    if (r.ok && data.ok) {
      updateStateFromCommand(finalCmd);
      setStatus(`Sent ${el?.dataset.label ?? cmd}`, "ok");
      el?.classList.add("flash");
      setTimeout(() => el?.classList.remove("flash"), 300);
    } else if (r.status === 401) {
      setStatus("Session expired — touch the panel in-world for a new link.", "err");
    } else if (r.status === 403) {
      setStatus("Not permitted for this session.", "err");
    } else if (r.status === 504) {
      // Region restart is the overwhelmingly common cause: the panel's
      // HTTP-in URL died and it has not re-registered yet.
      setStatus("Panel unreachable — region may have restarted. Try again shortly.", "err");
    } else {
      setStatus(`Error: ${data.error ?? r.status}`, "err");
    }
  } catch {
    setStatus("Network error.", "err");
  } finally {
    busy = false;
    el?.classList.remove("pending");
  }
}

async function refreshState() {
  if (!token) return;
  lastState = Date.now(); // set up front so a failing relay isn't hammered
  try {
    const r = await fetch(`${RELAY}/api/state?token=${encodeURIComponent(token)}`);
    const data = await r.json();
    if (!data.ok) {
      $("#region").textContent = "—";
      $("#conn").className = "dot off";
      return;
    }
    $("#conn").className = "dot on";
    $("#region").textContent = data.region || "—";

    // The session's own fountain is only the starting target; after that the
    // dropdown decides, so a refresh must not undo the user's choice.
    if (data.fountainId !== undefined && !targetChosen) {
      ctx.fountainId = data.fountainId;
      targetChosen = true;
    }

    renderFountains(data.fountains || "");
    syncTarget();
    stats = { ...data, fetchedAt: Date.now() };
    renderStats();
    requestAnimationFrame(() => fitAll($("#panel"))); // the top strip may have changed height
    if (data.owner) document.body.classList.add("is-owner");
  } catch {
    $("#conn").className = "dot off";
  }
}

/**
 * COMM replies with `::id::name::modules::id::name::modules::…`
 * (the MC::::FOUNTAIN_LIST prefix is stripped by the bridge).
 * Label: "<object name> · F-1234", plus Ⓐ when it has the Animate module
 */
function renderFountains(raw) {
  // Only the leading "::" is dropped: an empty module field (no Animate)
  // is meaningful and must keep its slot, or every later fountain shifts.
  const parts = raw.split("::");
  if (parts[0] === "") parts.shift();
  const box = $("#fountains");
  if (parts.length < 2) {
    box.textContent = "No fountains detected.";
    return;
  }
  fountainList = [];
  for (let i = 0; i + 1 < parts.length; i += 3) {
    const id = parseInt(parts[i], 10);
    const animate = (parts[i + 2] ?? "") !== "";
    const code = `F-${(id % 10000).toString().padStart(4, "0")}`;
    // The name is the fountain's own object name, so copies often share one:
    // the F-number always follows it, and is the label when the name is empty.
    const name = parts[i + 1] || "";
    fountainList.push({ id, name: name || code, code, animate, label: `${name ? `${name} · ` : ""}${code}${animate ? " Ⓐ" : ""}` });
  }
  box.textContent = `${fountainList.length} fountain${fountainList.length === 1 ? "" : "s"} online`;
}

/** Fill the "Control" dropdown from the fountain list and apply the choice. */
function syncTarget() {
  const sel = $("#target");
  const want = String(ctx.fountainId);
  sel.replaceChildren(new Option("All fountains", "-1"));
  for (const f of fountainList) sel.append(new Option(f.label, String(f.id)));
  // A session id that isn't in the list (fountain offline) stays selectable.
  if (![...sel.options].some((o) => o.value === want)) sel.append(new Option(`Fountain ${ctx.fountainId % 10000}`, want));
  sel.value = want;
  const ctxEl = document.querySelector("h1 small");
  if (ctxEl) ctxEl.textContent = ctx.fountainId === -1 ? "All" : (fountainList.find((f) => f.id === ctx.fountainId)?.name ?? sel.selectedOptions[0].textContent);
}

// #status is a toast: shown on each message, hidden again after a few seconds.
let statusTimer = 0;
function setStatus(msg, kind) {
  const el = $("#status");
  el.textContent = msg;
  el.className = `${kind ?? ""} show`;
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => el.classList.remove("show"), kind === "err" ? 6000 : 2500);
}

// ---------------------------------------------------------------
// Rendering — generic over the manifest
// ---------------------------------------------------------------
//
// No-scroll layout: each section is a stack of collapsible cards (one open
// at a time). Grids page themselves to the space left (‹ 1/2 ›) instead of
// overflowing, so the page never scrolls on any phone.

const resolve = (v, arg) => (typeof v === "function" ? v(arg) : v);

// Labels are shown without their leading emoji; the command sent is unchanged.
const plain = (s) =>
  String(s).replace(/^[\p{Extended_Pictographic}️‍⃣\s]+/u, "").trim() || String(s);

function h(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

// Swatch colour for a palette entry. Most Panel colour names are CSS colour
// names once the DK-/LT-/GR-/FT- prefixes are spelled out; the rest are
// listed here, and anything unknown falls back to its emoji square's hue.
const EMOJI_HUE = {
  "🟥": "#e5484d", "🟧": "#f76b15", "🟨": "#f5d90a", "🟩": "#30a46c", "🟦": "#0091ff",
  "🟪": "#8e4ec6", "⬜": "#d4d8e0", "🔴": "#e5484d", "🟠": "#f76b15", "🟡": "#f5d90a",
  "🟢": "#30a46c", "🔵": "#0091ff", "🟣": "#8e4ec6", "💖": "#e93d82",
};
const NAMED = {
  peach: "#ffcba4", amber: "#ffbf00", lemon: "#fff44f", emerald: "#50c878",
  rose: "#ff4f8b", "dk-pink": "#c2185b", azure: "#007fff",
};
const PREFIX = [[/^dk-/, "dark"], [/^lt-/, "light"], [/^gr-/, "green"], [/^ft-/, "forest"]];

function colourOf(label) {
  const key = plain(label).toLowerCase();
  let css = key;
  for (const [re, word] of PREFIX) css = css.replace(re, word);
  css = css.replace(/-/g, "");
  const fill = NAMED[key] ?? (CSS.supports("color", css) ? css : EMOJI_HUE[[...String(label)][0]] ?? "#8b96ad");
  let name = key;
  for (const [re, word] of PREFIX) name = name.replace(re, `${word} `);
  name = name.replace(/-/g, " ");
  return { fill, name: name[0].toUpperCase() + name.slice(1) };
}

function buildButton(c) {
  const label = plain(c.label);
  const b = h("button", `btn ${c.tone ?? ""}`, label);
  b.dataset.label = label;
  b.onclick = () => send(resolve(c.cmd), b, c.scope, c.guard);
  return b;
}

/** A grid of chips that pages itself to fit its card (fit() runs after layout). */
function buildPagedGrid(c) {
  const wrap = h("div", "paged");
  const grid = h("div", "chips");
  const pager = h("div", "pager");
  const prev = h("button", "pg", "‹");
  const next = h("button", "pg", "›");
  const info = h("span", "pg-info");
  prev.setAttribute("aria-label", "Previous page");
  next.setAttribute("aria-label", "Next page");
  pager.append(prev, info, next);
  wrap.append(grid, pager);

  const items = [];
  for (let i = 0; i < c.count; i++) {
    const label = plain(resolve(c.caption, i));
    const b = h("button", "chip", label);
    b.dataset.label = label;
    b.onclick = () => send(resolve(c.cmd, i), b, c.scope, c.guard);
    items.push(b);
  }

  let page = 0;
  let per = items.length;
  const show = () => {
    const pages = Math.max(1, Math.ceil(items.length / per));
    page = Math.max(0, Math.min(page, pages - 1));
    grid.replaceChildren(...items.slice(page * per, page * per + per));
    pager.hidden = pages < 2;
    info.textContent = `${page + 1} / ${pages}`;
    prev.disabled = page === 0;
    next.disabled = page === pages - 1;
  };
  prev.onclick = () => { page--; show(); };
  next.onclick = () => { page++; show(); };

  wrap.fit = () => {
    per = items.length;
    show();
    if (grid.scrollHeight <= grid.clientHeight + 1) return;
    pager.hidden = false; // reserve the pager's row before measuring
    const cs = getComputedStyle(grid);
    const cols = cs.gridTemplateColumns.split(" ").length;
    const gap = parseFloat(cs.rowGap) || 0;
    const rowH = grid.firstElementChild.offsetHeight + gap;
    const rows = Math.max(1, Math.floor((grid.clientHeight + gap) / rowH));
    per = Math.max(cols, rows * cols);
    show();
  };
  show();
  return wrap;
}

function buildSlider(c) {
  const wrap = h("div", "slider");
  const head = h("div", "slider-head");
  const val = h("output", null, resolve(c.format, c.value) ?? c.value);
  head.append(h("span", null, c.label), val);

  const input = document.createElement("input");
  Object.assign(input, { type: "range", min: c.min, max: c.max, step: c.step, value: c.value });
  input.setAttribute("aria-label", c.label);
  // Track fill percentage, published to CSS as --fill.
  const syncFill = () => {
    const span = Number(c.max) - Number(c.min);
    const pct = span > 0 ? ((Number(input.value) - Number(c.min)) / span) * 100 : 0;
    input.style.setProperty("--fill", `${pct}%`);
  };
  input.oninput = () => {
    val.textContent = resolve(c.format, Number(input.value)) ?? input.value;
    syncFill();
  };
  // Fire on release only. Each command is an in-world message, and
  // per-object llHTTPRequest throttling is 25 requests / 20 seconds —
  // streaming every drag frame would trip it instantly.
  input.onchange = () => {
    wrap.dataset.label = `${c.label} ${val.textContent}`;
    send(resolve(c.cmd, Number(input.value)), wrap, c.scope, c.guard);
  };
  syncFill();
  wrap.append(head, input);
  return wrap;
}

function buildSelect(c) {
  const wrap = h("div", "slider");
  const sel = document.createElement("select");
  sel.setAttribute("aria-label", c.label);
  for (const o of c.options) {
    const opt = h("option", null, plain(o.label));
    opt.value = o.value;
    sel.append(opt);
  }
  sel.onchange = () => {
    wrap.dataset.label = sel.selectedOptions[0]?.textContent ?? sel.value;
    send(resolve(c.cmd, sel.value), wrap, c.scope, c.guard);
  };
  wrap.append(h("span", null, c.label), sel);
  return wrap;
}

/** Colour picker: a row of category dots, then that category's swatches.
 * The command is the colour's own label text (with emoji), matching the
 * Panel's raw fl(msg) send exactly. */
function buildPalette(c) {
  const wrap = h("div", "palette");
  const cats = h("div", "cats");
  const swatches = h("div", "swatches");

  const showCat = (idx) => {
    [...cats.children].forEach((b, i) => {
      b.classList.toggle("active", i === idx);
      b.setAttribute("aria-pressed", i === idx);
    });
    swatches.replaceChildren(...c.categories[idx].colors.map((color) => {
      const { fill, name } = colourOf(color);
      const b = h("button", "swatch");
      b.style.setProperty("--sw", fill);
      b.dataset.label = name;
      b.setAttribute("aria-label", name);
      b.append(h("span", "sw-dot"), h("span", "sw-name", name));
      b.onclick = () => send(color, b, c.scope);
      return b;
    }));
  };

  c.categories.forEach((cat, idx) => {
    const name = plain(cat.name);
    const b = h("button", "cat");
    b.style.setProperty("--sw", EMOJI_HUE[[...cat.name][0]] ?? "#8b96ad");
    b.setAttribute("aria-label", name);
    b.append(h("span", "sw-dot"), h("span", "cat-name", name));
    b.onclick = () => showCat(idx);
    cats.append(b);
  });

  wrap.append(cats, swatches);
  showCat(0);
  return wrap;
}

function buildControl(c) {
  if (c.type === "button") return buildButton(c);
  if (c.type === "grid") return buildPagedGrid(c);
  if (c.type === "slider") return buildSlider(c);
  if (c.type === "select") return buildSelect(c);
  if (c.type === "palette") return buildPalette(c);
  return document.createTextNode("");
}

/** Consecutive controls with the same `group` share one card. */
function groupsOf(section) {
  const groups = [];
  for (const c of section.controls) {
    const title = c.group ?? (c.type === "button" ? section.title : c.label);
    let g = groups[groups.length - 1];
    if (!g || g.title !== title) groups.push((g = { title, controls: [] }));
    g.controls.push(c);
  }
  return groups;
}

function buildCardBody(controls) {
  const body = h("div", "card-body");
  let btns = null;
  for (const c of controls) {
    if (c.type === "button") {
      if (!btns) body.append((btns = h("div", "btns")));
      btns.append(buildButton(c));
    } else {
      btns = null;
      body.append(buildControl(c));
    }
  }
  return body;
}

function fitAll(root) {
  for (const p of root.querySelectorAll(".paged")) p.fit();
}

// Which card is open, per accordion, for this page visit.
const openCard = new Map();

/**
 * Collapsible cards, one open at a time. cards: [{ title, id?, build, extra? }]
 * Bodies are built on first open. `extra` returns header controls (pin, drag).
 */
function buildAccordion(cards, key) {
  const acc = h("div", "acc");

  const open = (i) => {
    openCard.set(key, i);
    [...acc.children].forEach((card, j) => {
      const isOpen = j === i;
      card.classList.toggle("open", isOpen);
      card.querySelector(".card-toggle").setAttribute("aria-expanded", isOpen);
      if (isOpen && !card.dataset.built) {
        card.append(cards[j].build());
        card.dataset.built = "1";
      }
    });
    requestAnimationFrame(() => fitAll(acc));
  };

  cards.forEach((c, i) => {
    const card = h("div", "card");
    if (c.id) card.dataset.id = c.id;
    const head = h("div", "card-head");
    const toggle = h("button", "card-toggle");
    toggle.append(h("span", "card-title", c.title), h("span", "chev"));
    toggle.onclick = () => open(i);
    head.append(...(c.extra?.(card) ?? []), toggle);
    card.append(head);
    acc.append(card);
  });

  open(Math.min(openCard.get(key) ?? 0, cards.length - 1));
  return acc;
}

/** A section's cards: an accordion, or a single always-open card. */
function sectionBody(section) {
  const groups = groupsOf(section);
  if (groups.length === 1) {
    const card = h("div", "card open solo");
    card.append(buildCardBody(groups[0].controls));
    requestAnimationFrame(() => fitAll(card));
    return card;
  }
  return buildAccordion(
    groups.map((g) => ({ title: g.title, build: () => buildCardBody(g.controls) })),
    section.id,
  );
}

/** Pin/unpin a section to the Home (dashboard) tab. */
function makePinToggle(sectionId, onChange) {
  const b = h("button", "pin-toggle");
  const sync = () => {
    const pinned = isSectionPinned(sectionId);
    b.textContent = pinned ? "Pinned" : "Pin";
    b.title = pinned ? "Remove from Home" : "Add to Home";
    b.classList.toggle("pinned", pinned);
  };
  sync();
  b.onclick = (e) => {
    e.stopPropagation();
    toggleSectionPin(sectionId);
    sync();
    onChange?.();
  };
  return b;
}

/**
 * Drag-to-reorder for Home cards, via Pointer Events rather than HTML5
 * drag-and-drop — the latter has no reliable touch support, and this
 * project stays dependency-free. Dragging the handle swaps the card past a
 * sibling once the pointer crosses that sibling's vertical midpoint; order
 * is persisted on release.
 */
function wireDrag(card, handle) {
  let dragging = null;

  handle.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    dragging = { container: card.parentElement, pointerId: e.pointerId };
    card.classList.add("dragging");
    handle.setPointerCapture(e.pointerId);
  });

  handle.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    for (const sib of dragging.container.children) {
      if (sib === card) continue;
      const rect = sib.getBoundingClientRect();
      const mid = rect.top + rect.height / 2;
      const cardIsBefore = !!(card.compareDocumentPosition(sib) & Node.DOCUMENT_POSITION_FOLLOWING);
      if (cardIsBefore && e.clientY > mid) {
        dragging.container.insertBefore(card, sib.nextSibling);
        break;
      }
      if (!cardIsBefore && e.clientY < mid) {
        dragging.container.insertBefore(card, sib);
        break;
      }
    }
  });

  const stopDragging = () => {
    if (!dragging) return;
    card.classList.remove("dragging");
    const newOrder = [...dragging.container.children].map((c) => c.dataset.id);
    reorderPinnedSections(newOrder);
    dragging = null;
  };
  handle.addEventListener("pointerup", stopDragging);
  handle.addEventListener("pointercancel", stopDragging);
}

// ---------------------------------------------------------------
// Home stats — built from the last /api/state reply. Fields an older
// WEB BRIDGE doesn't send (version, started, fps, dil, agents) show "—".
// ---------------------------------------------------------------

function fmtUptime(sec) {
  if (!(sec >= 0)) return "—";
  const d = Math.floor(sec / 86400), hr = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
  return d ? `${d}d ${hr}h` : hr ? `${hr}h ${m}m` : `${m}m`;
}

function statTiles() {
  const st = stats ?? {};
  const [shapeFid, radius, dyn, pipes] = String(st.shape ?? "").split("|");
  const animated = fountainList.filter((f) => f.animate).length;
  const nowUnix = Math.floor(Date.now() / 1000);
  const fps = Number(st.fps), dil = Number(st.dil);
  // Sim health from time dilation: 1.0 is perfect, below 0.9 is struggling.
  const health = !(dil > 0) ? "" : dil >= 0.95 ? "good" : dil >= 0.8 ? "fair" : "poor";
  return [
    { k: "Fountains", v: stats ? String(fountainList.length) : "—",
      sub: animated ? `${animated} with Animate` : "online now" },
    { k: "Pipes", v: pipes || "—",
      sub: shapeFid ? `on ${(fountainList.find((f) => String(f.id) === shapeFid)?.code) ?? `F-${String(shapeFid % 10000).padStart(4, "0")}`}` : "after a shape change" },
    { k: "Radius", v: radius ? `${(Number(radius) / 100).toFixed(2)} m` : "—",
      sub: dyn === "" || dyn == null ? "shape size" : dyn === "1" || dyn === "ON" ? "dynamic pipes" : "fixed pipes" },
    { k: "Uptime", v: st.started ? fmtUptime(nowUnix - Number(st.started)) : "—", sub: "panel running", id: "stat-uptime" },
    { k: "Sim", v: fps > 0 ? `${Math.round(fps)} fps` : "—",
      sub: dil > 0 ? `dilation ${dil.toFixed(2)}${st.agents != null ? ` · ${st.agents} here` : ""}` : "region health", tone: health },
    { k: "Version", v: st.version ? `v${st.version}` : "—", sub: st.region || "S.M.A.R.T" },
  ];
}

/** Fills #home-stats (if Home is showing) from the latest state. */
function renderStats() {
  const grid = document.querySelector("#home-stats");
  if (!grid) return;
  grid.replaceChildren(...statTiles().map((t) => {
    const tile = h("div", `stat ${t.tone ?? ""}`);
    const v = h("span", "stat-v", t.v);
    if (t.id) v.id = t.id;
    tile.append(h("span", "stat-k", t.k), v, h("span", "stat-sub", t.sub));
    return tile;
  }));

  // One line of fountain names; whatever doesn't fit becomes "+N".
  const row = document.querySelector("#home-fountains");
  if (!row) return;
  row.replaceChildren(...fountainList.map((f) => {
    const pill = h("span", `fpill ${f.animate ? "anim" : ""}`, f.code + (f.animate ? " Ⓐ" : ""));
    pill.title = f.label; // full "Name · F-number" on hover
    return pill;
  }));
  row.hidden = fountainList.length === 0;
  requestAnimationFrame(() => {
    const pills = [...row.children];
    const right = row.getBoundingClientRect().right;
    const over = (el) => el.getBoundingClientRect().right > right + 0.5;
    if (!pills.some(over)) return;
    const more = h("span", "fpill more");
    row.append(more);
    // Drop trailing pills until the "+N" counter fits.
    let kept = pills.length;
    while (kept > 0) {
      pills[--kept].remove();
      more.textContent = `+${pills.length - kept}`;
      if (!over(more)) break;
    }
  });
}

// Uptime ticks on screen without asking the relay again.
setInterval(() => {
  const el = document.querySelector("#stat-uptime");
  if (el && stats?.started) el.textContent = fmtUptime(Math.floor(Date.now() / 1000) - Number(stats.started));
}, 30_000);

/** Home: live stats, then pinned sections as collapsible cards. */
function renderDashboard() {
  const root = document.querySelector("#sec-dashboard");
  if (!root) return; // Home isn't the active tab right now.
  const tiles = h("div", "stats");
  tiles.id = "home-stats";
  const fountains = h("div", "fountain-row");
  fountains.id = "home-fountains";
  root.replaceChildren(tiles, fountains);
  renderStats();

  const sections = getPinnedSections()
    .map((id) => SECTIONS.find((s) => s.id === id))
    .filter((s) => s && !s.top); // skip stale ids and the Power strip
  if (sections.length === 0) {
    root.append(h("p", "note pin-hint", "Tip: tap Pin on any section to keep it here."));
    return;
  }

  root.append(buildAccordion(
    sections.map((s) => ({
      id: s.id,
      title: s.title,
      build: () => {
        const body = h("div", "card-body nested");
        body.append(sectionBody(s));
        return body;
      },
      extra: (card) => {
        const handle = h("span", "drag-handle", "⠿");
        handle.setAttribute("role", "button");
        handle.setAttribute("aria-label", `Drag to reorder ${s.title}`);
        wireDrag(card, handle);
        return [handle];
      },
    })),
    "dashboard",
  ));
}

/**
 * Tabbed layout: one tab per section, only the active one rendered into
 * #panel. Home (pinned sections) comes first and is the default view for
 * anyone who has pinned something.
 */
function render() {
  const tabs = $("#tabs");
  const root = $("#panel");

  function showSection(id) {
    for (const b of tabs.children) {
      const active = b.dataset.id === id;
      b.classList.toggle("active", active);
      b.setAttribute("aria-current", active ? "page" : "false");
    }

    const s = h("section", "sec");
    s.id = `sec-${id}`;
    root.replaceChildren(s);

    if (id === "dashboard") {
      renderDashboard();
      return;
    }

    const section = SECTIONS.find((sec) => sec.id === id && !sec.top) ?? SECTIONS.find((sec) => !sec.top);
    const head = h("div", "sec-head");
    head.append(h("h2", "sec-title", section.title), makePinToggle(section.id));
    s.append(head);
    if (section.note) s.append(h("p", "note sec-note", section.note));
    s.append(sectionBody(section));
  }

  const dashTab = h("button", "tab", "Home");
  dashTab.dataset.id = "dashboard";
  dashTab.onclick = () => showSection("dashboard");
  tabs.append(dashTab);

  // Power is one button in the top strip (not a tab). All fountains get an
  // explicit ON/OFF (never a toggle, so they stay in sync); a single fountain
  // only has a toggle, which send() maps through the "power" scope.
  const pb = $("#power-btn");
  pb.dataset.label = "Power";
  pb.onclick = () => send(state.powerSent && state.isOn ? "⛲ OFF ⛲" : "⛲ ON ⛲", pb, "power");
  $("#target").onchange = (e) => {
    ctx.fountainId = Number(e.target.value);
    targetChosen = true;
    state.powerSent = false; // the new target's power state is unknown
    updateStatusDisplay();
    syncTarget();
    setStatus(ctx.fountainId === -1 ? "Controlling all fountains" : `Controlling ${e.target.selectedOptions[0].textContent}`, "ok");
  };
  $("#status-bar").hidden = false;
  updateStatusDisplay();

  for (const section of SECTIONS.filter((s) => !s.top)) {
    const b = h("button", "tab", section.title);
    b.dataset.id = section.id;
    b.onclick = () => showSection(section.id);
    tabs.append(b);
  }

  // Re-page grids when the screen size changes (rotation, desktop resize).
  let fitTimer = 0;
  addEventListener("resize", () => {
    clearTimeout(fitTimer);
    fitTimer = setTimeout(() => fitAll(root), 120);
  });

  showSection("dashboard");
}

// ---------------------------------------------------------------
// Boot
// ---------------------------------------------------------------

if (!token) {
  $("#gate").hidden = false;
  $("#panel").hidden = true;
} else {
  render();
  refreshState();
  // Any click on the page (tabs included) refreshes stale state; capture
  // phase so it starts before a button's own handler, which then shares it.
  document.addEventListener("click", freshState, true);
}
