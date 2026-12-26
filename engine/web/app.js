"use strict";
// OneInbox screens. All message text goes in through textContent, never as HTML.

const native = window.Native || null; // the Android side; missing in a desktop browser
const token = native ? native.token() : new URLSearchParams(location.hash.slice(1)).get("token") || "";
const $ = (id) => document.getElementById(id);

const KINDS = [
  ["all", "All"], ["personal", "Personal"], ["T", "Transactions"], ["S", "Service"],
  ["G", "Government"], ["P", "Promotions"], ["business", "Other senders"],
];
const KIND_LABEL = { P: "Promotional", S: "Service", T: "Transactional", G: "Government", business: "Business sender" };
const REACTIONS = ["👍", "❤️", "😂", "😮", "😥", "👎"];
const ICONS = {
  back: "M19 12H5M12 19l-7-7 7-7", gear: "M4 7h10M18 7h2M4 17h2M10 17h10M14 4v6M6 14v6", find: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4",
  write: "M4 20h4L19 9l-4-4L4 16zM13 7l4 4", send: "M5 12h14M12 5l7 7-7 7", clip: "M12 5v14M5 12h14", close: "M6 6l12 12M18 6L6 18",
  more: "M12 5v.01M12 12v.01M12 19v.01", tag: "M4 12V4h8l8 8-8 8zM8.5 8.5v.01", check: "M5 13l4 4L19 7", plus: "M12 5v14M5 12h14", pin: "M9 4h6l-1 7 3 3H7l3-3zM12 14v6", mute: "M5 9v6h4l5 4V5L9 9zM18 9l4 6M22 9l-4 6",
};

let state = null;       // account, status, SIMs, settings
let chats = [];
let view = { name: "inbox" };
let filter = { sim: "", kind: "all", text: "", finding: false };
let open = null;        // the chat on screen: {id, messages, cursor, loading, error, replyTo, file, sim}
let drafts = {};
let failed = {};        // tmpId -> the form to send again
let contacts = null;
let picked = new Set();  // chats selected in the inbox
let swiping = false, later = false; // a swipe in progress holds back redraws

// ---- small helpers ----

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== "list" && typeof v !== "string") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat(Infinity)) if (kid !== null && kid !== undefined && kid !== false) el.append(kid);
  return el;
}

function icon(name, cls) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg"), path = document.createElementNS(ns, "path");
  svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("aria-hidden", "true");
  if (cls) svg.setAttribute("class", cls);
  path.setAttribute("d", ICONS[name]); svg.append(path);
  return svg;
}
const iconButton = (name, label, onclick) => h("button", { class: "icon", "aria-label": label, onclick }, icon(name));

async function api(method, path, body) {
  const headers = { "X-OneInbox-Token": token };
  let payload = body;
  if (body && !(body instanceof FormData)) { payload = JSON.stringify(body); headers["Content-Type"] = "application/json"; }
  const r = await fetch(path, { method, headers, body: payload });
  if (r.status === 204) return null;
  if (!r.ok) {
    let why = "something went wrong";
    try { why = (await r.json()).error || why; } catch { /* not JSON */ }
    throw new Error(why);
  }
  return r.json();
}

let toastTimer;
function toast(text, label, fn) {
  const hide = () => $("toast").classList.remove("on");
  $("toast").replaceChildren(text, ...(label ? [h("button", { onclick: () => { hide(); fn(); } }, label)] : []));
  $("toast").classList.add("on");
  clearTimeout(toastTimer); toastTimer = setTimeout(hide, label ? 5000 : 2800);
}
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const complain = (what) => (e) => toast(`${what}: ${e.message}`);

function copy(text, said) {
  if (native) native.copy(text); else navigator.clipboard?.writeText(text);
  toast(said || "Copied");
}

const sims = () => (state ? state.sims : []);
const simOf = (id) => sims().find((s) => s.id === id);
const simClass = (id) => { const i = sims().findIndex((s) => s.id === id); return i === 0 ? "sim1" : i === 1 ? "sim2" : ""; };
const chatOf = (id) => chats.find((c) => c.id === id);

// "VM-FRSHCT-P" reads better as "FRSHCT"; the full header is shown inside the chat.
function shown(chat) {
  const m = /^[A-Z0-9]{2}-(.+)-[PSTG]$/i.exec(chat.name);
  return m && chat.category !== "personal" ? m[1] : chat.name;
}

const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
const clock = (t) => new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
function dayName(t) {
  const now = Date.now(), d = new Date(t);
  if (sameDay(t, now)) return "Today";
  if (sameDay(t, now - 864e5)) return "Yesterday";
  if (now - t < 6 * 864e5) return d.toLocaleDateString([], { weekday: "long" });
  return d.toLocaleDateString([], { day: "numeric", month: "short", year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
}
const shortWhen = (t) => (!t ? "" : sameDay(t, Date.now()) ? clock(t) : dayName(t).slice(0, Date.now() - t < 6 * 864e5 && !sameDay(t, Date.now() - 864e5) ? 3 : 20));

// ---- screens ----

function go(next) {
  if (view.name === "chat" && next.name !== "chat") { open = null; api("POST", "/api/active", { chatId: "" }).catch(() => {}); }
  const forward = view.name === "inbox" && next.name !== "inbox";
  view = next;
  picked.clear();
  closeLayer();
  render();
  $("app").firstElementChild?.classList.add(forward ? "enter" : "return");
}

// Called by the Android back button. Returns true when there was somewhere to go back to.
window.oneInboxBack = () => {
  if ($("layer").firstChild) { closeLayer(); return true; }
  if (picked.size) { picked.clear(); render(); return true; }
  if (filter.finding && view.name === "inbox") { filter.finding = false; filter.text = ""; render(); return true; }
  if (state && state.status.code === "pairing") { api("POST", "/api/pair/cancel"); return true; }
  if (view.name !== "inbox") { go({ name: "inbox" }); return true; }
  if (filter.kind !== "all" || filter.sim) { filter.kind = "all"; filter.sim = ""; render(); return true; }
  return false;
};
window.oneInboxOpen = (id) => { if (state && state.mode) openChat(id); else pendingOpen = id; };
window.oneInboxPaused = (paused) => {
  api("POST", "/api/active", { chatId: paused || !open ? "" : open.id }).catch(() => {});
  if (!paused) { api("POST", "/api/wake").catch(() => {}); if (open) markRead(open.id); }
};
let pendingOpen = "";

function render() {
  const app = $("app");
  const dark = state && state.settings.theme === "dark" || (!state || state.settings.theme === "system") && matchMedia("(prefers-color-scheme: dark)").matches;
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  document.documentElement.style.setProperty("--t", String((state ? state.settings.textSize : 100) / 100));
  if (native) native.setDark(!!dark);
  if (!state) return;
  if (!state.mode) { app.replaceChildren(state.status.code === "pairing" ? pairing() : welcome()); return; }
  if (view.name === "inbox") {
    const pos = app.querySelector(".rows")?.parentElement.scrollTop, across = app.querySelector(".kinds")?.scrollLeft;
    app.replaceChildren(inbox());
    if (pos) app.querySelector(".rows").parentElement.scrollTop = pos;
    const bar = app.querySelector(".kinds"), on = bar?.querySelector('[aria-pressed="true"]');
    if (on) {
      bar.scrollLeft = across || 0;
      const a = on.getBoundingClientRect(), b = bar.getBoundingClientRect();
      if (a.left < b.left || a.right > b.right) bar.scrollLeft += a.left - b.left - (b.width - a.width) / 2;
    }
  }
  else if (view.name === "chat") app.replaceChildren(chatView());
  else if (view.name === "new") app.replaceChildren(newChat());
  else app.replaceChildren(settingsView());
}

function welcome() {
  const problem = state.pairing.error || (state.status.code === "expired" && state.status.note);
  return h("div", { class: "view" }, h("div", { class: "scroll" }, h("div", { class: "hello" },
    h("div", { class: "swatch", "aria-hidden": "true" }, h("div", { class: "bub sim1" }, "This one goes out on SIM 1"), h("div", { class: "bub sim2" }, "and this one on SIM 2")),
    h("h1", {}, "Every text on both SIMs, minus the promotions"),
    h("p", {}, "OneInbox connects to Google Messages on this phone. Google Messages stays installed and keeps sending and receiving for you."),
    problem && h("div", { class: "err", role: "alert" }, problem),
    h("button", { class: "big", disabled: !native, onclick: () => native.signIn() }, native ? "Sign in with Google" : "Google sign-in works on the phone"),
    h("button", { class: "big alt", onclick: () => api("POST", "/api/pair/mock").catch(complain("Couldn't start")) }, "Use a mock account"))));
}

function pairing() {
  const emoji = state.pairing.emoji;
  return h("div", { class: "view" }, h("div", { class: "scroll" }, h("div", { class: "hello" },
    h("div", { class: "emoji" }, emoji || "…"),
    h("h1", {}, emoji ? "Pick this emoji in Google Messages" : "Looking for your phone"),
    h("p", {}, emoji ? "Google Messages is showing a few emoji. Tap the one that matches. If nothing appears, open Google Messages." : "Keep Google Messages installed and this phone online."),
    emoji && native && h("button", { class: "big", onclick: () => native.openMessages() }, "Open Google Messages"),
    h("button", { class: "big alt", onclick: () => api("POST", "/api/pair/cancel") }, "Cancel"))));
}

const NOTES = {
  connecting: "Connecting to Google Messages…", phone_offline: "Google Messages isn't responding. New messages may be late.",
  offline: "No connection. Trying again.", inactive: "Messages is open on another device. Tap to use it here.", error: "The connection stopped. Tap to try again.",
};

function statusNote() {
  const text = NOTES[state.status.code];
  if (!text) return null;
  return h("button", { class: "note", onclick: () => { api("POST", "/api/wake"); toast("Reconnecting"); } }, text);
}

const ownTabs = () => state.settings.categories.map((c) => ["own:" + c.id, c.name]);
const ownTab = (kind) => kind.startsWith("own:") && state.settings.categories.find((c) => c.id === kind.slice(4));
const inKind = (c, kind) => { const own = ownTab(kind); return own ? own.chats.includes(c.id) : c.category === kind; };

function visible() {
  const q = filter.text.trim().toLowerCase();
  return chats.filter((c) => {
    if (filter.sim && c.simId !== filter.sim) return false;
    if (q) return [c.name, c.preview, c.address, ...c.people.flatMap((p) => [p.name, p.number, p.number.replace(/\D/g, "")])].some((s) => s && s.toLowerCase().includes(q));
    if (filter.kind === "all") return !(state.settings.hidePromos && c.category === "P");
    return inKind(c, filter.kind);
  });
}

function inbox() {
  if (filter.kind.startsWith("own:") && !ownTab(filter.kind)) filter.kind = "all";
  for (const id of picked) if (!chatOf(id)) picked.delete(id);
  const list = visible(), unread = list.filter((c) => c.unread).length;
  const title = filter.finding ? "Search" : filter.kind === "all" ? "All chats" : [...KINDS, ...ownTabs()].find(([k]) => k === filter.kind)[1];
  return h("div", { class: "view" },
    h("header", { class: "head" }, h("h1", {}, title), h("span", { class: "count" }, unread && !filter.finding ? `${unread} unread` : ""), iconButton("gear", "Settings", () => go({ name: "settings" }))),
    statusNote(),
    h("div", { class: "scroll" }, h("div", { class: "rows" }, rows(list))),
    picked.size ? pickBar() : dock());
}

function dock() {
  const bySim = chats.filter((c) => !filter.sim || c.simId === filter.sim), many = sims().length > 1;
  if (filter.finding) {
    return h("div", { class: "dock" }, h("div", { class: "find" },
      h("input", { id: "q", type: "search", placeholder: "Name, number or message", value: filter.text, "aria-label": "Search",
        oninput: (e) => { filter.text = e.target.value; $("app").querySelector(".rows").replaceChildren(...rows()); } }),
      iconButton("close", "Close search", () => { filter.finding = false; filter.text = ""; render(); })));
  }
  const kinds = [KINDS[0], KINDS[1], ...ownTabs(), ...KINDS.slice(2)].filter(([k]) => k === "all" || k === filter.kind || k.startsWith("own:") || chats.some((c) => c.category === k));
  return h("div", { class: "dock" },
    h("div", { class: "kinds", role: "group", "aria-label": "Tabs" }, kinds.map(([k, label]) => {
      const n = k === "all" ? 0 : bySim.filter((c) => c.unread && inKind(c, k)).length;
      return h("button", { "aria-pressed": String(filter.kind === k), onclick: () => { filter.kind = k; render(); } }, label, n > 0 && h("span", { class: "n" }, String(n)));
    }), h("button", { class: "add", "aria-label": "Add a tab", onclick: () => tabSheet([]) }, icon("plus"))),
    h("div", { class: "reach" },
      many ? h("div", { class: "sims", role: "group", "aria-label": "SIM" },
        h("button", { "aria-pressed": String(!filter.sim), onclick: () => { filter.sim = ""; render(); } }, "Both"),
        sims().map((s) => h("button", { class: simClass(s.id), "aria-pressed": String(filter.sim === s.id), onclick: () => { filter.sim = s.id; render(); } }, s.carrier)))
        : h("span", { class: "gap" }),
      iconButton("find", "Search", () => { filter.finding = true; render(); $("q").focus(); }),
      h("button", { class: "icon new", "aria-label": "New chat", onclick: () => { contacts = null; go({ name: "new", to: [], text: "" }); } }, icon("write"))));
}

function pickBar() {
  const ids = [...picked], list = ids.map(chatOf), done = () => { picked.clear(); render(); };
  const allMuted = list.every((c) => c.muted), tool = (name, label, fn) => h("button", { onclick: fn }, icon(name), h("span", {}, label));
  return h("div", { class: "dock picking" },
    h("div", { class: "picks" }, h("b", {}, `${ids.length} selected`),
      h("button", { onclick: () => { for (const c of visible()) picked.add(c.id); render(); } }, "Select all"), iconButton("close", "Stop selecting", done)),
    h("div", { class: "tools" },
      tool("check", "Mark read", () => { for (const c of list) if (c.unread) markRead(c.id); done(); }),
      tool("mute", allMuted ? "Unmute" : "Mute", () => { setMuted(ids, !allMuted); done(); }),
      tool("tag", "Add to tab", () => tabSheet(ids))));
}

function setMuted(ids, on) {
  const before = { ...state.settings.muted }, muted = { ...before };
  for (const id of ids) muted[id] = on;
  saveSettings({ muted }).then((ok) => ok && toast(ids.length > 1 ? `${ids.length} chats ${on ? "muted" : "unmuted"}` : on ? "Muted" : "Alerts are back on", "Undo", () => saveSettings({ muted: before })));
}

function section(c) {
  if (c.pinned) return "Pinned";
  if (sameDay(c.time, Date.now())) return "Today";
  if (sameDay(c.time, Date.now() - 864e5)) return "Yesterday";
  return Date.now() - c.time < 6 * 864e5 ? "This week" : "Earlier";
}

function rows(list = visible()) {
  const out = [];
  let last = "";
  for (const c of list) {
    const name = section(c);
    if (name !== last) out.push(h("h2", { class: "sect" }, name));
    last = name;
    out.push(row(c));
  }
  if (!list.length) {
    const own = ownTab(filter.kind);
    out.push(h("div", { class: "empty" }, h("b", {}, filter.text ? "No matches" : "Nothing here"),
      filter.text ? "Try a different name or number." : own ? "Hold a chat in All, then tap Add to tab." : `No messages here${filter.sim ? " on this SIM" : ""}.`));
  }
  const promos = chats.filter((c) => c.category === "P" && (!filter.sim || c.simId === filter.sim)).length;
  if (promos && filter.kind === "all" && !filter.text && state.settings.hidePromos) {
    out.push(h("button", { class: "promos", onclick: () => { filter.kind = "P"; render(); } }, `${promos} promotional ${promos === 1 ? "sender" : "senders"} kept out of this list`));
  }
  return out;
}

// Contact pictures load two at a time as they scroll into view, and are kept while the app is open.
const pictures = new Map(), waiting = [];
let loading = 0;
const seen = new IntersectionObserver((all) => { for (const e of all) if (e.isIntersecting) { seen.unobserve(e.target); waiting.push(e.target); nextPicture(); } });
function nextPicture() {
  while (loading < 2 && waiting.length) {
    const el = waiting.shift(), id = el.dataset.person;
    if (pictures.has(id)) { showPicture(el); continue; }
    loading++;
    fetch(`/api/avatar?id=${encodeURIComponent(id)}`, { headers: { "X-OneInbox-Token": token } })
      .then(async (r) => { if (r.ok) pictures.set(id, URL.createObjectURL(await r.blob())); else if (r.status === 404) pictures.set(id, ""); })
      .catch(() => {}).finally(() => { loading--; for (const x of document.querySelectorAll("[data-person]")) if (x.dataset.person === id) showPicture(x); nextPicture(); });
  }
}
function showPicture(el) { const u = pictures.get(el.dataset.person); if (u && !el.querySelector("img")) el.replaceChildren(h("img", { src: u, alt: "" })); }

function portrait(p, cls = "") {
  const tint = [...p.name].reduce((n, ch) => (n * 31 + ch.codePointAt(0)) >>> 0, 7) % 6;
  const el = h("span", { class: `portrait t${tint} ${cls}`, "data-person": p.id || "" }, (p.name.match(/\p{L}/u) || ["+"])[0].toUpperCase());
  if (p.id) { if (pictures.has(p.id)) showPicture(el); else seen.observe(el); }
  return el;
}

function face(c) {
  if (picked.has(c.id)) return h("div", { class: "face on", "aria-hidden": "true" }, icon("check"));
  if (c.group) return h("div", { class: "face duo", "aria-hidden": "true" }, c.people.slice(0, 2).map((p) => portrait(p)));
  if (c.category !== "personal") return h("div", { class: "face biz", "aria-hidden": "true" }, c.category === "business" ? "#" : c.category);
  return h("div", { class: "face", "aria-hidden": "true" }, portrait(c.people[0] || { name: c.name }));
}

const callable = (c) => !c.group && c.category === "personal" && /^\+?[\d\s().-]{5,}$/.test(c.address);
function swipeName(action, c) {
  if (action === "read") return c.unread ? "Mark read" : "";
  if (action === "mute") return c.muted ? "Unmute" : "Mute";
  return action === "call" && callable(c) ? "Call" : "";
}
function call(c) { const n = c.address.replace(/[^\d+]/g, ""); if (native) native.dial(n); else toast(`Would call ${n}`); }
function doSwipe(action, c) {
  if (action === "read") { markRead(c.id); toast("Marked as read"); }
  else if (action === "mute") setMuted([c.id], !c.muted);
  else if (action === "call") call(c);
}

function row(c) {
  const sim = simOf(c.simId), on = picked.has(c.id);
  const about = [on && "Selected", shown(c), c.unread && "unread", KIND_LABEL[c.category], sims().length > 1 && sim && sim.carrier, c.preview].filter(Boolean).join(", ");
  const pick = () => { if (on) picked.delete(c.id); else picked.add(c.id); render(); };
  const b = h("button", { class: `row ${c.unread ? "unread" : ""} ${on ? "picked" : ""}`, "aria-label": about, "data-chat": c.id,
    onclick: () => { if (held || moved) { held = moved = false; return; } if (picked.size) pick(); else openChat(c.id); } },
    face(c), h("div", { class: "body" },
      h("div", { class: "line" }, h("span", { class: "name" }, shown(c)), c.muted && icon("mute", "small"), h("span", { class: "when" }, shortWhen(c.time))),
      h("div", { class: "line" }, h("span", { class: "text" }, (c.previewFromMe ? "You: " : "") + c.preview), c.unread && h("span", { class: "dot" }))));
  hold(b, pick);
  const right = swipeName(state.settings.swipeRight, c), left = swipeName(state.settings.swipeLeft, c);
  const wrap = h("div", { class: `swipe ${simClass(c.simId)}` }, h("span", { class: "under r" }, right), h("span", { class: "under l" }, left), b);
  if (!picked.size) slide(wrap, b, right && (() => doSwipe(state.settings.swipeRight, c)), left && (() => doSwipe(state.settings.swipeLeft, c)));
  return wrap;
}

let moved = false; // the finger slid, so lifting it isn't a tap
function slide(wrap, el, onRight, onLeft) {
  let x = 0, y = 0, dx = 0, id = null, going = false;
  const far = 84;
  el.addEventListener("pointerdown", (e) => { moved = false; if (e.button) return; id = e.pointerId; x = e.clientX; y = e.clientY; dx = 0; going = false; });
  el.addEventListener("pointermove", (e) => {
    if (e.pointerId !== id || held) return;
    const mx = e.clientX - x, my = e.clientY - y;
    if (!going) {
      if (Math.abs(mx) < 14 || Math.abs(mx) < Math.abs(my) * 1.5) return;
      going = moved = swiping = true; el.setPointerCapture(id); wrap.classList.add("going");
    }
    dx = Math.max(onLeft ? -150 : 0, Math.min(onRight ? 150 : 0, mx));
    el.style.transform = `translateX(${dx}px)`;
    wrap.dataset.side = dx > 0 ? "r" : dx < 0 ? "l" : "";
    wrap.classList.toggle("ready", Math.abs(dx) >= far);
  });
  const end = (e) => {
    if (e.pointerId !== id) return;
    id = null;
    if (!going) return;
    going = swiping = false;
    el.style.transform = ""; wrap.classList.remove("going", "ready");
    if (e.type === "pointerup" && Math.abs(dx) >= far) (dx > 0 ? onRight : onLeft)();
    if (later) { later = false; softRender(); }
  };
  el.addEventListener("pointerup", end);
  el.addEventListener("pointercancel", end);
}

// ---- one chat ----

function openChat(id) {
  if (!chatOf(id)) { toast("That chat isn't in the inbox any more"); return; }
  open = { id, messages: [], cursor: "", loading: true, error: "", replyTo: null, file: null, sim: "" };
  go({ name: "chat" });
  api("POST", "/api/active", { chatId: id }).catch(() => {});
  loadMessages();
  markRead(id);
}
const markRead = (id) => api("POST", `/api/chats/${encodeURIComponent(id)}/read`).catch(() => {});

async function loadMessages(older) {
  const at = open;
  at.loading = true;
  if (!older) paint();
  try {
    const page = await api("GET", `/api/chats/${encodeURIComponent(at.id)}/messages?cursor=${encodeURIComponent(older ? at.cursor : "")}`);
    if (open !== at) return;
    const got = new Set(page.messages.map((m) => m.id)), tmp = new Set(page.messages.map((m) => m.tmpId).filter(Boolean));
    const keep = at.messages.filter((m) => !got.has(m.id) && !(m.tmpId && tmp.has(m.tmpId)));
    at.messages = [...page.messages, ...keep].sort((a, b) => a.time - b.time);
    if (older || !at.started) at.cursor = page.cursor;
    at.started = true; at.error = "";
  } catch (e) {
    if (open !== at) return;
    at.error = e.message;
  }
  at.loading = false;
  paint(older);
}

function chatView() {
  const c = chatOf(open.id);
  if (!c) return h("div");
  const sim = simOf(c.simId), biz = c.category !== "personal";
  const sub = c.group ? c.people.map((p) => p.name.split(" ")[0]).join(", ") + " and you"
    : [biz ? c.name : c.address !== c.name && c.address, KIND_LABEL[c.category], sims().length > 1 && sim && sim.carrier].filter(Boolean).join(" · ");
  const look = state.settings.looks[c.id] || { color: "", back: "" };
  const v = h("div", { class: `view ${simClass(c.simId)} ${look.color ? "c-" + look.color : ""}` },
    h("div", { class: "bar" }, iconButton("back", "Back", () => go({ name: "inbox" })), face(c),
      h("div", { class: "who" }, h("b", {}, shown(c)), h("span", {}, sub)), iconButton("more", "Chat options", () => chatSheet(c))),
    statusNote(),
    h("div", { class: `scroll talk ${look.back ? "b-" + look.back : ""}`, onscroll: (e) => { if (e.target.scrollTop < 120 && open && open.cursor && !open.loading) loadMessages(true); } }, h("div", { class: "log" })),
    c.readOnly || biz ? h("div", { class: "closed" }, "You can't reply to this sender.") : composer(c));
  pinch(v.querySelector(".talk"));
  queueMicrotask(() => paint());
  return v;
}

function paint(older) {
  const log = $("app").querySelector(".log");
  if (!log || !open) return;
  const box = log.parentElement, c = chatOf(open.id);
  const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 80, was = box.scrollHeight;
  const kids = [];
  if (open.cursor) kids.push(h("div", { class: "sys" }, "Loading earlier messages…"));
  if (!open.messages.length) kids.push(h("div", { class: "empty" }, open.loading ? "Loading…" : open.error
    ? [h("b", {}, "Couldn't load messages"), cap(open.error) + ".", h("button", { class: "big alt", onclick: () => loadMessages() }, "Try again")] : "No messages yet. Say hello."));
  const lastMine = open.messages.findLast((m) => m.fromMe && !m.system);
  open.messages.forEach((m, i) => {
    const prev = open.messages[i - 1];
    if (!prev || !sameDay(prev.time, m.time)) kids.push(h("div", { class: "day" }, dayName(m.time)));
    if (m.system) { if (m.text) kids.push(h("div", { class: "sys" }, m.text)); return; }
    const first = !prev || prev.system || prev.fromMe !== m.fromMe || prev.sender !== m.sender || m.time - prev.time > 6e5 || !sameDay(prev.time, m.time);
    kids.push(bubble(m, c, first, m === lastMine));
  });
  log.replaceChildren(...kids);
  if (older) box.scrollTop += box.scrollHeight - was;
  else if (atEnd || !open.painted) box.scrollTop = box.scrollHeight;
  if (open.messages.length) open.painted = true;
}

// Two fingers change the text size; it is saved when they lift.
function pinch(el) {
  let from = 0, base = 0, size = 0;
  const gap = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  el.addEventListener("touchstart", (e) => { if (e.touches.length === 2) { from = gap(e.touches); base = size = state.settings.textSize; } }, { passive: true });
  el.addEventListener("touchmove", (e) => {
    if (e.touches.length !== 2 || !from) return;
    e.preventDefault();
    size = Math.max(80, Math.min(160, Math.round(base * gap(e.touches) / from / 5) * 5));
    document.documentElement.style.setProperty("--t", String(size / 100));
  }, { passive: false });
  el.addEventListener("touchend", (e) => { if (from && e.touches.length < 2) { from = 0; if (size !== state.settings.textSize) { state.settings.textSize = size; saveSettings({ textSize: size }); toast(`Text size ${size}%`); } } });
}

const STATUS = { sending: "Sending", sent: "Sent", delivered: "Delivered", read: "Read" };

function bubble(m, c, first, last) {
  const kids = [];
  const quoted = m.replyTo && open.messages.find((x) => x.id === m.replyTo);
  if (m.replyTo) kids.push(h("span", { class: "quote" }, quoted ? quoted.text || "Attachment" : "Earlier message"));
  for (const f of m.media) kids.push(attachment(f));
  if (m.text) kids.push(h("span", { class: "words" }, linkify(m.text)));
  if (!kids.length) kids.push(h("i", {}, m.statusNote || "Unsupported message"));
  const bare = m.media.length > 0 && !m.text && !m.replyTo && m.media.every((f) => /^(image|video)\//.test(f.mime));
  const b = h("div", { class: "bub" + (bare ? " only" : "") + (m.status === "sending" ? " wait" : "") }, kids);
  hold(b, () => messageSheet(m, c));
  const code = !m.fromMe && oneTimeCode(m.text);
  const note = m.status === "failed" ? "Not sent. Tap to try again." : m.fromMe && (last || m.status === "sending") ? STATUS[m.status] : "";
  const time = m.fromMe && last || (!m.fromMe && first) ? clock(m.time) : "";
  return h("div", { class: `msg ${m.fromMe ? "me " + simClass(m.simId) : ""} ${first ? "first" : ""}`, "data-id": m.id },
    c && c.group && !m.fromMe && first && h("div", { class: "from" }, m.sender || "Unknown"), b,
    m.reactions.length > 0 && h("div", { class: "reacts" }, m.reactions.map((r) =>
      h("button", { class: r.mine ? "mine" : "", "aria-label": `${r.emoji} from ${r.names.join(", ")}`, onclick: () => react(m, r.emoji, r.mine) }, r.emoji + (r.names.length > 1 ? " " + r.names.length : "")))),
    code && h("button", { class: "code", onclick: () => copy(code, "Code copied") }, `Copy ${code}`),
    m.statusNote && m.text && h("div", { class: "meta" }, m.statusNote),
    (note || time) && (m.status === "failed" ? h("button", { class: "meta bad", onclick: () => retry(m) }, note) : h("div", { class: "meta" }, [note, time].filter(Boolean).join(" · "))));
}

// Finds a 4 to 8 digit code, but only in messages that say they contain one.
function oneTimeCode(text) {
  if (!/\b(otp|code|one[- ]time|passcode|verification|pin)\b/i.test(text)) return "";
  const m = /(?<![\d.,-])(\d{3}[ -]\d{3}|\d{4,8})(?![\d-]|[.,]\d)/.exec(text);
  return m ? m[1].replace(/\D/g, "") : "";
}

function linkify(text) {
  const out = []; let at = 0;
  for (const m of text.matchAll(/https?:\/\/[^\s<>"]+/g)) {
    const url = m[0].replace(/[.,!?;:)\]}'"]+$/, "");
    out.push(text.slice(at, m.index), h("a", { href: url, rel: "noopener noreferrer", onclick: (e) => { e.preventDefault(); native ? native.openLink(url) : window.open(url, "_blank", "noopener"); } }, url));
    at = m.index + url.length;
  }
  out.push(text.slice(at));
  return out;
}

const blobs = new Map();
function blobURL(f) {
  if (!blobs.has(f.id)) {
    const p = fetch(`/api/media?id=${encodeURIComponent(f.id)}`, { headers: { "X-OneInbox-Token": token } })
      .then((r) => { if (!r.ok) throw new Error("couldn't load it"); return r.blob(); }).then((b) => URL.createObjectURL(b.type.startsWith("application/octet") && f.mime ? b.slice(0, b.size, f.mime) : b));
    p.catch(() => blobs.delete(f.id));
    blobs.set(f.id, p);
  }
  return blobs.get(f.id);
}

function attachment(f) {
  if (/^image\//.test(f.mime)) {
    const img = h("img", { class: "pic", alt: f.name || "Photo", onload: keepEnd });
    if (f.width && f.height) { img.width = f.width; img.height = f.height; img.style.aspectRatio = `${f.width} / ${f.height}`; img.style.height = "auto"; }
    blobURL(f).then((u) => { img.src = u; }, () => { img.alt = "Photo couldn't be loaded"; });
    img.addEventListener("click", () => { if (img.src && !held) { layer(h("div", { class: "photo", onclick: closeLayer }, h("img", { src: img.src, alt: f.name || "Photo" }))); } });
    return img;
  }
  if (/^(video|audio)\//.test(f.mime)) {
    const el = h(f.mime.slice(0, 5), { class: "pic", controls: true });
    blobURL(f).then((u) => { el.src = u; }, () => {});
    return el;
  }
  return h("button", { class: "doc", onclick: async () => {
    try {
      const u = await blobURL(f);
      if (native) { const b = await (await fetch(u)).blob(), r = new FileReader(); r.onload = () => native.saveFile(f.name || "file", f.mime || "application/octet-stream", String(r.result).split(",")[1] || ""); r.readAsDataURL(b); }
      else h("a", { href: u, download: f.name || "file" }).click();
    } catch (e) { complain("Couldn't open the file")(e); }
  } }, f.name || "File");
}
function keepEnd() {
  const box = $("app").querySelector(".log")?.parentElement;
  if (box && open && box.scrollHeight - box.scrollTop - box.clientHeight < 400) box.scrollTop = box.scrollHeight;
}

let held = false;
function hold(el, fn) {
  let timer, x, y;
  const stop = () => clearTimeout(timer);
  el.addEventListener("pointerdown", (e) => { held = false; x = e.clientX; y = e.clientY; stop(); timer = setTimeout(() => { held = true; navigator.vibrate?.(12); fn(); }, 420); });
  el.addEventListener("pointermove", (e) => { if (Math.hypot(e.clientX - x, e.clientY - y) > 10) stop(); });
  for (const n of ["pointerup", "pointercancel", "pointerleave"]) el.addEventListener(n, stop);
  el.addEventListener("contextmenu", (e) => { e.preventDefault(); if (!held) { stop(); fn(); } });
  el.tabIndex = 0;
  el.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target === el) fn(); });
}

function composer(c) {
  const chosen = simOf(open.sim || c.simId);
  const box = h("textarea", { id: "msg", rows: "1", placeholder: c.protocol === "rcs" ? "RCS message" : "Text message", "aria-label": "Message", oninput: () => { drafts[c.id] = box.value; fit(); } });
  box.value = drafts[c.id] || "";
  const send = h("button", { class: "icon go", "aria-label": "Send", onclick: () => submit(c) }, icon("send"));
  const fit = () => { box.style.height = "47px"; box.style.height = Math.min(box.scrollHeight, 140) + "px"; send.disabled = !box.value.trim() && !open.file; };
  queueMicrotask(fit);
  // RCS belongs to one SIM, so only SMS chats can switch.
  const canSwitch = sims().length > 1 && c.protocol === "sms";
  return h("div", { class: `write ${chosen ? simClass(chosen.id) : ""}` },
    canSwitch && chosen && h("button", { class: "via", onclick: () => simSheet(c) }, h("i"), "Sending on ", h("u", {}, chosen.carrier)),
    open.replyTo && h("div", { class: "extra" }, h("span", {}, "Replying to: " + (open.replyTo.text || "attachment")), iconButton("close", "Cancel reply", () => { open.replyTo = null; render(); })),
    open.file && h("div", { class: "extra" }, h("span", {}, open.file.name), iconButton("close", "Remove file", () => { open.file = null; render(); })),
    h("div", { class: "in" }, iconButton("clip", "Add a photo or file", () => $("file").click()), box, send));
}

$("file").addEventListener("change", (e) => {
  const f = e.target.files[0]; e.target.value = "";
  if (!f || !open) return;
  if (f.size > 100 * 1024 * 1024) { toast("Files can be up to 100 MB"); return; }
  open.file = f; render();
});

function submit(c) {
  const text = $("msg").value;
  if (!text.trim() && !open.file) return;
  const tmpId = crypto.randomUUID ? crypto.randomUUID() : [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const form = new FormData();
  form.append("tmpId", tmpId);
  if (text.trim()) form.append("text", text);
  if (open.replyTo) form.append("replyTo", open.replyTo.id);
  if (open.sim && open.sim !== c.simId) form.append("sim", open.sim);
  if (open.file) form.append("file", open.file, open.file.name);
  const m = { id: tmpId, tmpId, chatId: c.id, time: Date.now(), fromMe: true, sender: "", text: text.trim() ? text : "", status: "sending", media: [], reactions: [], replyTo: open.replyTo?.id || "", protocol: c.protocol, system: false, simId: open.sim || c.simId };
  if (open.file) {
    m.media = [{ id: tmpId, mime: open.file.type, name: open.file.name }];
    blobs.set(tmpId, Promise.resolve(URL.createObjectURL(open.file)));
  }
  open.messages.push(m);
  drafts[c.id] = ""; open.replyTo = null; open.file = null; open.painted = false;
  render();
  $("msg").focus();
  deliver(c.id, m, form);
}

function deliver(chatId, m, form) {
  api("POST", `/api/chats/${encodeURIComponent(chatId)}/send`, form).then(() => { delete failed[m.tmpId]; }, (e) => {
    failed[m.tmpId] = form;
    m.status = "failed"; m.statusNote = cap(e.message) + ".";
    if (open && open.id === chatId) paint(); else toast(`Message not sent: ${e.message}`);
  });
}

function retry(m) {
  const form = failed[m.tmpId];
  if (form) { m.status = "sending"; m.statusNote = ""; paint(); deliver(m.chatId, m, form); return; }
  if (!m.text) { toast("Please attach the file again"); return; }
  $("msg").value = drafts[m.chatId] = m.text; $("msg").dispatchEvent(new Event("input")); $("msg").focus();
}

function react(m, emoji, remove) {
  closeLayer();
  api("POST", `/api/chats/${encodeURIComponent(m.chatId)}/react`, { messageId: m.id, emoji, remove }).catch(complain("Couldn't react"));
}

// ---- sheets ----

function layer(el) { $("layer").replaceChildren(el); }
function closeLayer() { $("layer").replaceChildren(); }
function sheet(cls, ...kids) {
  layer(h("div", { class: "scrim", onclick: (e) => { if (e.target === e.currentTarget && !held) closeLayer(); held = false; } }, h("div", { class: `sheet ${cls}`, role: "dialog", "aria-modal": "true" }, kids)));
}
const act = (label, fn) => h("button", { class: "act", onclick: () => { closeLayer(); fn(); } }, label);

function messageSheet(m, c) {
  if (m.status === "sending") return;
  const mine = m.reactions.find((r) => r.mine)?.emoji, canReact = c && c.category === "personal" && !c.readOnly && m.status !== "failed";
  sheet(simClass(c?.simId),
    canReact && h("div", { class: "emojis" }, REACTIONS.map((e) => h("button", { class: e === mine ? "mine" : "", "aria-label": `React with ${e}`, onclick: () => react(m, e, e === mine) }, e))),
    c && c.protocol === "rcs" && !c.readOnly && m.status !== "failed" && act("Reply", () => { open.replyTo = m; render(); $("msg")?.focus(); }),
    m.text && act("Copy text", () => copy(m.text)),
    h("p", {}, `${m.fromMe ? "Sent" : "Received"} ${dayName(m.time).replace(/^(To|Yester)day$/, (d) => d.toLowerCase())} at ${clock(m.time)} by ${m.protocol.toUpperCase()}`));
}

function chatSheet(c) {
  const biz = c.category !== "personal";
  sheet("",
    callable(c) && act("Call", () => call(c)),
    act(c.muted ? "Turn alerts back on" : "Mute alerts from this chat", () => setMuted([c.id], !c.muted)),
    act("Add to a tab", () => tabSheet([c.id])),
    !biz && act("Colour and background", () => lookSheet(c)),
    !c.group && c.address && act(biz ? "Copy sender name" : "Copy number", () => copy(c.address)),
    c.group && h("p", {}, c.people.map((p) => `${p.name} (${p.number})`).join(", ")));
}

// Adds chats to the user's own tabs, or with no chats just makes a new tab.
function tabSheet(ids) {
  let cats = state.settings.categories.map((x) => ({ ...x, chats: [...x.chats] }));
  const save = () => saveSettings({ categories: cats });
  const list = h("div");
  const draw = () => list.replaceChildren(...(ids.length ? cats.map((x) => {
    const on = ids.every((id) => x.chats.includes(id));
    return h("button", { class: "set tight", role: "switch", "aria-checked": String(on), onclick: () => { x.chats = on ? x.chats.filter((id) => !ids.includes(id)) : [...new Set([...x.chats, ...ids])]; save(); draw(); } }, h("span", {}, x.name), h("i", { class: "sw" }));
  }) : []));
  const add = () => {
    const name = box.value.trim();
    if (!name) { box.focus(); return; }
    if (cats.length >= 20) { toast("20 tabs is the most you can have"); return; }
    const fresh = { id: [...crypto.getRandomValues(new Uint8Array(6))].map((b) => b.toString(16).padStart(2, "0")).join(""), name, chats: [...ids] };
    cats.push(fresh);
    save().then((ok) => { if (ok && !ids.length) { closeLayer(); filter.kind = "own:" + fresh.id; render(); } });
    box.value = ""; draw();
  };
  const box = h("input", { id: "tab", placeholder: "New tab name, like Family", "aria-label": "New tab name", maxlength: "24", onkeydown: (e) => { if (e.key === "Enter") add(); } });
  sheet("", h("h3", {}, ids.length > 1 ? `Add ${ids.length} chats to` : ids.length ? "Add to" : "New tab"), list,
    h("div", { class: "addrow" }, box, h("button", { class: "mini", onclick: add }, "Add")),
    ids.length > 0 && h("button", { class: "big", onclick: () => { closeLayer(); picked.clear(); render(); } }, "Done"));
  draw();
  if (!ids.length) box.focus();
}

const COLORS = [["", "Same as SIM"], ["teal", "Teal"], ["rust", "Rust"], ["blue", "Blue"], ["plum", "Plum"], ["rose", "Rose"], ["olive", "Olive"], ["slate", "Slate"]];
const BACKS = [["", "Plain"], ["dots", "Dots"], ["waves", "Waves"], ["grid", "Grid"], ["dusk", "Dusk"], ["mist", "Mist"]];
function lookSheet(c) {
  const now = { color: "", back: "", ...state.settings.looks[c.id] };
  const body = h("div");
  const set = (k, v) => { now[k] = v; draw(); saveSettings({ looks: { ...state.settings.looks, [c.id]: { ...now } } }); };
  const draw = () => body.replaceChildren(
    h("div", { class: `try ${simClass(c.simId)} ${now.color ? "c-" + now.color : ""} ${now.back ? "b-" + now.back : ""}`, "aria-hidden": "true" }, h("div", { class: "bub" }, "How does this look?"), h("div", { class: "msg me" }, h("div", { class: "bub" }, "Better, I think"))),
    h("div", { class: "chips" }, COLORS.map(([k, label]) => h("button", { class: `chip ${simClass(c.simId)} ${k ? "c-" + k : ""}`, "aria-label": label, "aria-pressed": String(now.color === k), onclick: () => set("color", k) }, k ? now.color === k && icon("check") : "SIM"))),
    h("div", { class: "chips" }, BACKS.map(([k, label]) => h("button", { class: `tile ${k ? "b-" + k : ""}`, "aria-pressed": String(now.back === k), onclick: () => set("back", k) }, h("span", {}, label)))));
  draw();
  sheet("", h("h3", {}, "Colour and background"), body, h("button", { class: "big", onclick: closeLayer }, "Done"));
}

function simSheet(c) {
  sheet("", h("p", {}, "Send this chat's texts from"), sims().map((s) => act(`${s.carrier}${s.number ? " · " + s.number : ""}`, () => { open.sim = s.id; render(); $("msg")?.focus(); })));
}

// ---- new chat ----

function newChat() {
  const names = h("div");
  const list = () => {
    const q = view.text.trim().toLowerCase(), digits = q.replace(/[^\d+]/g, "");
    const out = [];
    if (/^\+?\d{3,15}$/.test(digits) && !/[a-z]/i.test(q)) out.push(person({ name: view.text.trim(), number: digits }, "Use this number"));
    if (contacts === null) out.push(h("div", { class: "empty" }, "Loading contacts…"));
    else {
      const hits = contacts.filter((x) => !q || x.name.toLowerCase().includes(q) || (digits && x.number.replace(/[^\d+]/g, "").includes(digits)));
      out.push(...hits.slice(0, 200).map((x) => person(x)));
      if (!out.length) out.push(h("div", { class: "empty" }, h("b", {}, "No matches"), "Type a full phone number to use it."));
    }
    names.replaceChildren(...out);
  };
  const person = (x, sub) => h("button", { class: "row", onclick: () => { if (!view.to.some((t) => t.number === x.number)) view.to.push(x); view.text = ""; render(); } },
    h("div", { class: "face", "aria-hidden": "true" }, portrait({ name: x.name })), h("div", { class: "body" }, h("div", { class: "name" }, x.name), h("div", { class: "text" }, sub || x.number)));
  if (contacts === null) api("GET", "/api/contacts").then((r) => { contacts = r; if (view.name === "new") list(); }, (e) => { contacts = []; list(); complain("Couldn't load contacts")(e); });
  list();
  const start = async (e) => {
    e.target.disabled = true;
    try {
      const r = await api("POST", "/api/chats", { numbers: view.to.map((t) => t.number), name: view.to.length > 1 ? $("gname").value : "" });
      for (let i = 0; i < 20 && !chatOf(r.id); i++) await new Promise((ok) => setTimeout(ok, 50));
      openChat(r.id);
    } catch (err) { e.target.disabled = false; complain("Couldn't start the chat")(err); }
  };
  return h("div", { class: "view" },
    h("div", { class: "bar" }, iconButton("back", "Back", () => go({ name: "inbox" })), h("div", { class: "who" }, h("b", {}, view.to.length > 1 ? "New group" : "New chat"))),
    view.to.length > 0 && h("div", { class: "to" }, view.to.map((t) => h("button", { "aria-label": `Remove ${t.name}`, onclick: () => { view.to = view.to.filter((x) => x !== t); render(); } }, t.name + "  ×"))),
    h("div", { class: "find" }, h("input", { id: "who", placeholder: view.to.length ? "Add another person" : "Name or phone number", value: view.text, "aria-label": "Name or phone number", autocomplete: "off", oninput: (e) => { view.text = e.target.value; list(); } })),
    view.to.length > 1 && h("div", { class: "find" }, h("input", { id: "gname", placeholder: "Group name", "aria-label": "Group name", value: view.group || "", oninput: (e) => { view.group = e.target.value; } })),
    h("div", { class: "scroll" }, names),
    view.to.length > 0 && h("div", { class: "write" }, h("button", { class: "big", onclick: start }, view.to.length > 1 ? "Start group" : "Start chat")));
}

// ---- settings ----

// Resolves to true once saved, so nothing claims success when it failed.
const saveSettings = (change) => api("PUT", "/api/settings", { ...state.settings, ...change }).then(() => true, (e) => { complain("Couldn't save")(e); return false; });

function settingsView() {
  const s = state.settings;
  const toggle = (key, label, sub) => h("button", { class: "set", role: "switch", "aria-checked": String(s[key]), onclick: () => saveSettings({ [key]: !s[key] }) }, h("span", {}, label, h("small", {}, sub)), h("i", { class: "sw" }));
  const line = (label, sub, fn) => h(fn ? "button" : "div", { class: "set", onclick: fn }, h("span", {}, label, sub && h("small", {}, sub)));
  const mock = (kind, label) => h("button", { onclick: () => api("POST", `/api/mock/${kind}`).then(() => toast("Done"), complain("Didn't work")) }, label);
  return h("div", { class: "view" },
    h("div", { class: "bar" }, iconButton("back", "Back", () => go({ name: "inbox" })), h("div", { class: "who" }, h("b", {}, "Settings"))),
    h("div", { class: "scroll" }, h("div", { class: "page" },
      h("h2", {}, "Promotions"),
      toggle("mutePromos", "Mute promotional senders", "No alerts from senders ending in -P"),
      toggle("hidePromos", "Keep promotions out of All", "They stay in the Promotions tab"),
      native && [h("h2", {}, "Alerts"),
        line("OneInbox alerts", "Sound, vibration and what shows on the lock screen", () => native.notificationSettings()),
        line("Turn off Google Messages alerts", "Otherwise you'll get two for every message", () => native.messagesNotificationSettings()),
        native.batteryOk() ? line("Background use is allowed", "OneInbox can stay connected") : line("Allow background use", "Without this, Android may delay new messages", () => native.batterySettings())],
      h("h2", {}, "Swiping a chat"),
      [["swipeRight", "Swipe right"], ["swipeLeft", "Swipe left"]].map(([key, label]) => h("div", { class: "choice" }, h("span", {}, label),
        h("div", { class: "pick", role: "group", "aria-label": label }, [["read", "Mark read"], ["mute", "Mute"], ["call", "Call"], ["none", "Nothing"]].map(([k, name]) => h("button", { "aria-pressed": String(s[key] === k), onclick: () => saveSettings({ [key]: k }) }, name))))),
      h("h2", {}, "Your tabs"),
      s.categories.map((x) => line(x.name, `${x.chats.length} ${x.chats.length === 1 ? "chat" : "chats"}`, () => editTab(x))),
      h("button", { class: "set", onclick: () => tabSheet([]) }, h("span", {}, "Add a tab")),
      h("h2", {}, "Message text size"),
      h("div", { class: "size" }, h("input", { id: "size", type: "range", min: "80", max: "160", step: "5", value: String(s.textSize), "aria-label": "Message text size",
        oninput: (e) => { document.documentElement.style.setProperty("--t", String(e.target.value / 100)); e.target.nextSibling.textContent = e.target.value + "%"; }, onchange: (e) => saveSettings({ textSize: Number(e.target.value) }) }), h("output", {}, s.textSize + "%")),
      h("div", { class: "msg sample" }, h("div", { class: "bub" }, "Messages will be this size")),
      h("h2", {}, "Look"),
      h("div", { class: "pick", role: "group", "aria-label": "Theme" }, [["system", "Same as phone"], ["light", "Light"], ["dark", "Dark"]].map(([k, label]) => h("button", { "aria-pressed": String(s.theme === k), onclick: () => saveSettings({ theme: k }) }, label))),
      h("h2", {}, "SIMs"),
      sims().length ? sims().map((x) => line(x.carrier, [x.number, x.rcs ? "RCS on" : "SMS only"].filter(Boolean).join(" · "))) : line("No SIM details yet"),
      state.mode === "mock" && [h("h2", {}, "Try it out"), h("div", { class: "pick" }, mock("promo", "Promotion arrives"), mock("otp", "Bank code arrives"), mock("personal", "Friend texts"), mock("group", "Group message"), mock("offline", "Phone goes offline"), mock("online", "Phone comes back"))],
      h("h2", {}, "Account"), line(state.account),
      h("button", { class: "big danger", onclick: () => sheet("", h("p", {}, "This unpairs OneInbox and deletes its saved sign-in. Your messages stay in Google Messages."), act("Sign out", () => { view = { name: "inbox" }; api("POST", "/api/signout").catch(complain("Couldn't sign out")); }), act("Cancel", () => {})) }, "Sign out"))));
}

function editTab(x) {
  const box = h("input", { id: "tab", value: x.name, "aria-label": "Tab name", maxlength: "24" });
  const rest = () => state.settings.categories;
  sheet("", h("h3", {}, "Edit tab"), h("div", { class: "addrow" }, box, h("button", { class: "mini", onclick: () => { const name = box.value.trim(); if (name) { closeLayer(); saveSettings({ categories: rest().map((c) => (c.id === x.id ? { ...c, name } : c)) }); } } }, "Save")),
    act("Remove this tab", () => { const before = rest(); saveSettings({ categories: before.filter((c) => c.id !== x.id) }).then((ok) => ok && toast("Tab removed. Its chats are still in All.", "Undo", () => saveSettings({ categories: before }))); }));
}

// ---- live updates ----

function apply(ev) {
  if (ev.type === "state") {
    const before = state;
    state = ev.data;
    if (before && before.mode !== state.mode) { view = { name: "inbox" }; filter = { sim: "", kind: "all", text: "", finding: false }; open = null; drafts = {}; picked.clear(); pictures.clear(); closeLayer(); }
    if (view.name === "chat" || view.name === "new") { if (JSON.stringify(before?.sims) !== JSON.stringify(state.sims) || before?.status.code !== state.status.code || before?.settings.theme !== state.settings.theme || JSON.stringify(before?.settings.looks) !== JSON.stringify(state.settings.looks)) softRender(); }
    else if (swiping) later = true;
    else softRender();
  } else if (ev.type === "chats") {
    const old = open && chatOf(open.id);
    chats = ev.data;
    if (pendingOpen && chatOf(pendingOpen)) { const id = pendingOpen; pendingOpen = ""; openChat(id); return; }
    if (view.name === "inbox" && state && state.mode) { if (swiping) later = true; else if (filter.finding) $("app").querySelector(".rows")?.replaceChildren(...rows()); else softRender(); }
    const now = open && chatOf(open.id);
    if (view.name === "chat" && old && now && (old.name !== now.name || old.simId !== now.simId || old.protocol !== now.protocol || old.readOnly !== now.readOnly)) softRender();
  } else if (ev.type === "message") gotMessage(ev.data);
}

// Redraws without losing what's being typed or where the chat was scrolled to.
function softRender() {
  const f = document.activeElement, id = f && f.id, at = f && f.selectionStart, box = $("app").querySelector(".log")?.parentElement, top = box?.scrollTop;
  const end = box && box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  render();
  if (view.name === "chat" && box) queueMicrotask(() => { const b = $("app").querySelector(".log")?.parentElement; if (b) b.scrollTop = end ? b.scrollHeight : top; });
  if (id && id !== "file" && $(id)) { $(id).focus(); try { $(id).setSelectionRange(at, at); } catch { /* not a text box */ } }
}

function gotMessage(m) {
  if (!open || m.chatId !== open.id) return;
  const i = open.messages.findIndex((x) => x.id === m.id || (m.tmpId && x.tmpId === m.tmpId));
  if (m.deleted) { if (i >= 0) open.messages.splice(i, 1); }
  else if (i >= 0) open.messages[i] = m;
  else open.messages.push(m);
  open.messages.sort((a, b) => a.time - b.time);
  paint();
  if (!m.fromMe && !document.hidden) markRead(open.id);
}

async function listen() {
  for (let wait = 500, again = false; ; wait = Math.min(wait * 2, 10000)) {
    try {
      const r = await fetch("/api/events", { headers: { "X-OneInbox-Token": token } });
      if (r.status === 401) { $("app").replaceChildren(h("div", { class: "empty" }, h("b", {}, "This page can't connect"), "Close OneInbox and open it again.")); return; }
      const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
      let rest = "";
      wait = 500;
      if (again && open) loadMessages();
      again = true;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        const lines = (rest + value).split("\n");
        rest = lines.pop();
        for (const l of lines) if (l) apply(JSON.parse(l));
      }
    } catch (e) { console.warn("updates stopped", e); }
    await new Promise((ok) => setTimeout(ok, wait));
  }
}

matchMedia("(prefers-color-scheme: dark)").addEventListener("change", softRender);
render();
listen();
