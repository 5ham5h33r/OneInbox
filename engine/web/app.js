"use strict";
// OneInbox screens. All message text goes in through textContent, never as HTML.
// The inbox stays on the page the whole time; a chat, Settings or New chat slides in over it. Each
// screen is built once and then updated in place, so scrolling, typing and focus are never lost.

const native = window.Native || null; // the Android side; missing in a desktop browser
const smsOnly = typeof native?.requestSms === "function";
const token = smsOnly ? "" : native ? native.token() : new URLSearchParams(location.hash.slice(1)).get("token") || "";
const $ = (id) => document.getElementById(id);

const KINDS = [
  ["all", "All"], ["personal", "Personal"], ["T", "Transactions"], ["S", "Service"],
  ["G", "Government"], ["P", "Promotions"], ["business", "Other senders"],
];
const KIND_LABEL = { P: "Promotional", S: "Service", T: "Transactional", G: "Government", business: "Business sender" };
const REACTIONS = ["👍", "❤️", "😂", "😮", "😥", "👎"];
const ICONS = {
  back: "M15 5l-7 7 7 7", gear: "M4 7h9M19 7h1M4 17h1M11 17h9M16 4.5v5M8 14.5v5", find: "M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM20 20l-4.8-4.8",
  write: "M4.5 19.5h3.8L19 8.8 15.2 5 4.5 15.7zM12.8 7.4l3.8 3.8", send: "M12 19V5M6 11l6-6 6 6", clip: "M12 5v14M5 12h14", close: "M6.5 6.5l11 11M17.5 6.5l-11 11",
  more: "M12 5.5v.01M12 12v.01M12 18.5v.01", tag: "M4.5 12V4.5H12l7.5 7.5-7.5 7.5zM8.7 8.7v.01", check: "M5.5 12.5l4.2 4.2L18.5 8", plus: "M12 6v12M6 12h12",
  pin: "M9 4h6l-1 6.5 3 3H7l3-3zM12 13.5V20", mute: "M5 9.5v5h3.5l4.5 4v-13l-4.5 4zM17 10l4 4M21 10l-4 4", sound: "M5 9.5v5h3.5l4.5 4v-13l-4.5 4zM16.5 9a4.5 4.5 0 0 1 0 6",
  call: "M6.2 4.5h2.6l1.5 4-1.9 1.4a11 11 0 0 0 5.7 5.7l1.4-1.9 4 1.5v2.6a1.7 1.7 0 0 1-1.8 1.7A14.8 14.8 0 0 1 4.5 6.3a1.7 1.7 0 0 1 1.7-1.8z",
  file: "M7 3.5h6.5L18 8v12.5H7zM13.5 3.5V8H18", person: "M12 11.5a3.7 3.7 0 1 0 0-7.4 3.7 3.7 0 0 0 0 7.4zM5 20c.6-3.6 3.4-5.5 7-5.5s6.4 1.9 7 5.5",
  both: "M9.5 3h5L19 7.5v9A1.5 1.5 0 0 1 17.5 18H9.5A1.5 1.5 0 0 1 8 16.5v-12A1.5 1.5 0 0 1 9.5 3zM5 7v12.5A1.5 1.5 0 0 0 6.5 21H15",
  down: "M6 10l6 6 6-6", turn: "M8 10l4 4 4-4", alert: "M12 8v5M12 16v.01M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z", all: "M4.5 12.5l3.5 3.5 7-7M12 15l1 1 7-7",
};
// Motion, from the design: linear, settle (titles, going back), forward, popup exit, small reveals.
const EASE = { settle: "cubic-bezier(.22,.25,0,1)", forward: "cubic-bezier(.22,.5,0,1)", exit: "cubic-bezier(.33,0,.67,1)", reveal: "cubic-bezier(.33,0,.4,1)" };

let state = null;       // account, status, SIMs, settings
let chats = [];
let filter = { sim: "", kind: "all", text: "", finding: false };
let inbox = null;       // the inbox screen: {el, sync, ...}
let page = null;        // the screen on top of it, if any: {name, el, sync, ...}
let open = null;        // the chat on screen: {id, messages, cursor, loading, error, replyTo, file, sim, stick}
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

const NS = "http://www.w3.org/2000/svg";
function icon(name, cls) {
  const svg = document.createElementNS(NS, "svg"), path = document.createElementNS(NS, "path");
  svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("aria-hidden", "true");
  if (cls) svg.setAttribute("class", cls);
  path.setAttribute("d", ICONS[name]); svg.append(path);
  if (name === "more") svg.style.strokeWidth = "2.8";
  return svg;
}
// A SIM card with its number on it, so SIMs never differ by colour alone.
function simIcon(id) {
  const svg = icon("file", `sim ${simClass(id)}`), n = document.createElementNS(NS, "text");
  svg.firstChild.setAttribute("d", "M7 3h7l4.5 4.5v12A1.5 1.5 0 0 1 17 21H7a1.5 1.5 0 0 1-1.5-1.5v-15A1.5 1.5 0 0 1 7 3z");
  n.setAttribute("x", "12"); n.setAttribute("y", "17"); n.textContent = String(sims().findIndex((s) => s.id === id) + 1);
  svg.append(n);
  return svg;
}
const iconButton = (name, label, onclick, cls = "") => h("button", { class: `icon ${cls}`, "aria-label": label, onclick }, icon(name, name === "back" ? "turns" : ""));

const calm = matchMedia("(prefers-reduced-motion: reduce)");
// Plays one short animation. With reduced motion on, only fades are kept.
function play(el, frames, ms, easing = "linear") {
  if (calm.matches) { if (!frames.opacity) return; frames = { opacity: frames.opacity }; ms = Math.min(ms, 100); }
  return el.animate(frames, { duration: ms, easing });
}
// A light tap you can feel. Android decides whether it is allowed.
function tick() { if (native && native.tick) native.tick(); else if (!native) navigator.vibrate?.(12); }
const keepFocus = (el) => { el.addEventListener("mousedown", (e) => e.preventDefault()); return el; }; // so the keyboard stays up

// Makes parent's children match items, reusing every element whose sig is unchanged.
function patch(parent, items, onNew) {
  const have = parent.kept || new Map(), next = new Map(), wanted = new Set(items.map((i) => i.key));
  for (const [k, o] of have) if (!wanted.has(k)) o.el.remove();
  let at = parent.firstChild;
  for (const it of items) {
    const old = have.get(it.key);
    let el = old && old.sig === it.sig ? old.el : null;
    if (!el) {
      el = it.make();
      if (old) {
        const f = old.el.contains(document.activeElement);
        if (at === old.el) at = el;
        old.el.replaceWith(el);
        if (f) (el.matches("button") ? el : el.querySelector("button"))?.focus({ preventScroll: true });
      } else if (onNew) onNew(el, it);
    }
    if (el === at) at = at.nextSibling; else parent.insertBefore(el, at);
    next.set(it.key, { el, sig: it.sig });
  }
  parent.kept = next;
}

let nextSmsRequest = 0;
const smsRequests = new Map();
window.oneInboxSmsResult = (id, result) => {
  const done = smsRequests.get(id);
  if (!done) return;
  smsRequests.delete(id);
  if (result.error) done.reject(new Error(result.error));
  else done.resolve(result.data);
};

async function api(method, path, body) {
  if (smsOnly) return new Promise((resolve, reject) => {
    const id = ++nextSmsRequest;
    smsRequests.set(id, { resolve, reject });
    native.requestSms(id, method, path, body ? JSON.stringify(body) : "");
  });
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
// Keeps the message clear of whatever is at the bottom of this screen.
const placeToast = () => document.documentElement.style.setProperty("--toast", page ? (page.foot && !page.foot.hidden ? page.foot.offsetHeight + 8 : 20) + "px" : inbox ? "140px" : "20px");
function toast(text, label, fn) {
  const hide = () => $("toast").classList.remove("on");
  placeToast();
  $("toast").replaceChildren(h("span", {}, text), ...(label ? [h("button", { onclick: () => { hide(); fn(); } }, label)] : []));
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

// The big heading above a list. It follows the finger as the list scrolls, and hands over to the
// small title in the bar, which sticks to the top.
function heading(leading, trailing, ...body) {
  const big = h("h1"), sub = h("p"), small = h("span", { class: "bar-title clip", "aria-hidden": "true" }), fade = h("i", { class: "fade" });
  const inner = h("div", { class: "hero-in" }, big, sub), hero = h("div", { class: "hero" }, inner);
  const box = h("div", { class: "scroll" }, hero, h("div", { class: "topbar" }, fade, leading, small, trailing), ...body);
  let touching = false;
  const follow = () => {
    const tall = hero.offsetHeight, top = box.scrollTop, p = tall ? Math.min(1, Math.max(0, top / tall)) : 1;
    inner.style.opacity = String(Math.max(0, 1 - p * 1.8));
    inner.style.transform = calm.matches ? "" : `translateY(${p * tall * 0.3}px) scale(${1 - p * 0.18})`;
    small.style.opacity = String(Math.max(0, (p - 0.6) / 0.4));
    fade.style.opacity = String(tall ? Math.min(1, Math.max(0, (top - tall + 16) / 16)) : Math.min(1, top / 16));
  };
  box.addEventListener("scroll", follow, { passive: true });
  box.addEventListener("touchstart", () => { touching = true; }, { passive: true });
  for (const n of ["touchend", "touchcancel"]) box.addEventListener(n, () => { touching = false; }, { passive: true });
  // Left half way, the heading finishes opening or closing by itself.
  box.addEventListener("scrollend", () => {
    const tall = hero.offsetHeight, top = box.scrollTop;
    if (!touching && top > 1 && top < tall - 1) box.scrollTo({ top: top < tall / 2 ? 0 : tall, behavior: calm.matches ? "auto" : "smooth" });
  });
  return {
    box, hero, follow,
    title(text, note) {
      if (big.textContent !== text) big.textContent = small.textContent = text;
      if (sub.textContent !== (note || "")) sub.textContent = note || "";
      sub.hidden = !note; hero.classList.toggle("two", !!note);
    },
  };
}

// Moves a screen sideways, starting from wherever it is right now.
function slide(el, from, to, ms, easing) {
  const now = el.moving ? new DOMMatrix(getComputedStyle(el).transform).m41 : (from / 100) * el.offsetWidth * way();
  el.moving?.cancel();
  if (calm.matches) return;
  const a = el.moving = el.animate({ transform: [`translateX(${now}px)`, `translateX(${to * way()}%)`] }, { duration: ms, easing });
  a.onfinish = () => { if (el.moving === a) el.moving = null; };
}
const way = () => (getComputedStyle(document.documentElement).direction === "rtl" ? -1 : 1);

let settled = 0;
function show(next) {
  closeLayer(true);
  const old = page, back = !next;
  if (old && old.name === "chat" && !(next && next.name === "chat")) { open = null; api("POST", "/api/active", { chatId: "" }).catch(() => {}); }
  page = next;
  document.body.classList.toggle("under", !!next && next.el.classList.contains("under"));
  clearTimeout(settled);
  inbox.el.inert = !back;
  inbox.el.classList.remove("away");
  if (next) {
    $("app").append(next.el);
    if (old) { old.el.remove(); inbox.el.classList.add("away"); placeToast(); return; }
    slide(next.el, 100, 0, 450, EASE.forward);
    slide(inbox.el, 0, -33.3, 450, EASE.forward);
    play(inbox.el, { opacity: [1, 0] }, 150);
    // Faded out by now; stays hidden, with its place in the list kept, until you come back.
    settled = setTimeout(() => inbox.el.classList.add("away"), calm.matches ? 0 : 140);
  } else if (old) {
    old.el.inert = true;
    slide(old.el, 0, 100, 400, EASE.settle);
    slide(inbox.el, -33.3, 0, 400, EASE.settle);
    play(inbox.el, { opacity: [0, 1] }, 150);
    setTimeout(() => old.el.remove(), calm.matches ? 0 : 390);
    inbox.sync();
  }
  placeToast();
}

// Called by the Android back button. Returns true when there was somewhere to go back to.
window.oneInboxBack = () => {
  if (upper) { closeLayer(); return true; }
  if (page) { show(null); return true; }
  if (picked.size) { picked.clear(); inbox.sync(); return true; }
  if (filter.finding) { inbox.search(false); return true; }
  if (state && state.status.code === "pairing") { api("POST", "/api/pair/cancel"); return true; }
  if (filter.kind !== "all" || filter.sim) { inbox.choose("all", ""); return true; }
  return false;
};
window.oneInboxOpen = (id) => { if (state && state.mode && chatOf(id)) openChat(id); else pendingOpen = id; };
window.oneInboxPaused = (paused) => {
  api("POST", "/api/active", { chatId: paused || !open ? "" : open.id }).catch(() => {});
  if (!paused) {
    if (smsOnly) window.oneInboxSmsRefresh(); else api("POST", "/api/wake").catch(() => {});
    if (open) markRead(open.id);
    if (page?.name === "settings") page.sync();
  }
};
// Room for the status bar and navigation bar, in dp.
window.oneInboxInsets = (top, bottom) => {
  document.documentElement.style.setProperty("--st", top + "px");
  document.documentElement.style.setProperty("--sb", bottom + "px");
  measure();
};
let night = native && native.night ? native.night() : null; // what the phone is set to
window.oneInboxNight = (on) => { night = on; theme(); };
let pendingOpen = "";

function theme() {
  const phone = night ?? matchMedia("(prefers-color-scheme: dark)").matches, want = state ? state.settings.theme : native && native.lastDark ? (native.lastDark() ? "dark" : "light") : "system";
  const dark = want === "dark" || (want === "system" && phone);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  document.documentElement.style.setProperty("--t", String((state ? state.settings.textSize : 100) / 100));
  if (native && state) native.setDark(dark);
}

// Sizes the open heading to the screen: under a third of it, and none at all when it is short.
let tall = 0, wide = 0;
function measure() {
  const root = document.documentElement, was = parseFloat(root.style.getPropertyValue("--hero")) || 0, st = parseFloat(root.style.getPropertyValue("--st")) || 0;
  const hero = innerHeight <= 480 ? 0 : Math.max(105 + st, Math.round(innerHeight * 0.3) - 72);
  root.style.setProperty("--hero", hero + "px");
  for (const p of [inbox, page]) if (p && p.head) {
    const box = p.head.box; // keep the same rows in place
    if (hero !== was && box.scrollTop >= was && was) box.scrollTop += hero - was;
    p.head.follow();
  }
}
addEventListener("resize", () => {
  const moved = tall - innerHeight, turned = wide !== innerWidth;
  tall = innerHeight; wide = innerWidth;
  measure();
  if (turned || (upper && upper.anchored)) closeLayer(true);
  // The keyboard opened or closed: ride along with it instead of jumping.
  if (!turned && Math.abs(moved) > 120) for (const el of document.querySelectorAll(".page:not(.away) .dock, .write, .log, .box, .new .foot")) play(el, { translate: [`0 ${moved}px`, "0 0"] }, 250, EASE.settle);
});

function reset() {
  filter = { sim: "", kind: "all", text: "", finding: false };
  page = open = inbox = null; drafts = {}; picked.clear(); pictures.clear();
  closeLayer(true);
  document.body.classList.remove("under");
}

function render() {
  theme();
  if (!state) return;
  if (!state.mode) { $("app").replaceChildren(smsOnly ? smsWelcome() : state.status.code === "pairing" ? pairing() : welcome()); return; }
  if (!inbox) { inbox = makeInbox(); $("app").replaceChildren(inbox.el); }
  inbox.sync();
  if (page) page.sync();
}

function smsWelcome() {
  return h("div", { class: "page" }, h("div", { class: "scroll" }, h("div", { class: "hello" },
    h("div", { class: "top" }, h("h1", {}, "OneInbox SMS"),
      h("p", {}, "Read and send ordinary texts from both SIMs. Google Messages can stay your default app."),
      h("p", {}, "Allow SMS access to open your inbox. SIM and contact permissions add labels and names.")),
    h("button", { class: "btn", onclick: () => native.smsPermissions() }, "Allow SMS access"),
    h("button", { class: "btn alt", onclick: () => native.appSettings() }, "Open app settings"))));
}

function welcome() {
  const problem = state.pairing.error || (state.status.code === "expired" && state.status.note);
  return h("div", { class: "page" }, h("div", { class: "scroll" }, h("div", { class: "hello" },
    h("div", { class: "top" }, h("h1", {}, "OneInbox"),
      h("p", {}, "Every text on both SIMs, minus the promotions."),
      h("p", {}, "OneInbox connects to Google Messages on this phone. Google Messages stays installed and keeps sending and receiving for you.")),
    problem && h("div", { class: "err", role: "alert" }, problem),
    h("button", { class: "btn", disabled: !native, onclick: () => native.signIn() }, native ? "Sign in with Google" : "Google sign-in works on the phone"),
    h("button", { class: "btn alt", onclick: () => api("POST", "/api/pair/mock").catch(complain("Couldn't start")) }, "Use a mock account"))));
}

function pairing() {
  const emoji = state.pairing.emoji;
  return h("div", { class: "page" }, h("div", { class: "scroll" }, h("div", { class: "hello" },
    h("div", { class: "top", role: "status" }, emoji ? h("div", { class: "emoji" }, emoji) : h("div", { class: "spin", "aria-hidden": "true" }),
      h("h1", {}, emoji ? "Pick this emoji in Google Messages" : "Looking for your phone"),
      h("p", {}, emoji ? "Google Messages is showing a few emoji. Tap the one that matches. If nothing appears, open Google Messages." : "Keep Google Messages installed and this phone online.")),
    emoji && native && h("button", { class: "btn", onclick: () => native.openMessages() }, "Open Google Messages"),
    h("button", { class: "btn alt", onclick: () => api("POST", "/api/pair/cancel") }, "Cancel"))));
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

// ---- inbox ----

function makeInbox() {
  const list = h("div", { class: "rows" }), note = h("div", { class: "stay" });
  const end = h("div");
  const head = heading(null, end, note, list);
  const strip = h("div", { class: "kinds", role: "group", "aria-label": "Tabs" });
  const tray = h("div", { class: "tray" });
  const reach = h("div", { class: "reach" }, strip, h("div", { class: "base" }, tray,
    h("button", { class: "fab", "aria-label": "New chat", onclick: () => { contacts = null; show(newChat()); } }, icon("write"))));
  const box = h("input", { id: "q", type: "search", enterkeyhint: "search", placeholder: "Name, number or message", "aria-label": "Search", autocomplete: "off",
    oninput: () => { filter.text = box.value; clear.hidden = !box.value; head.box.scrollTop = 0; self.sync(); } });
  const clear = keepFocus(iconButton("close", "Clear search", () => { box.value = filter.text = ""; clear.hidden = true; self.sync(); box.focus(); }));
  const seek = h("div", { class: "tray seek" }, iconButton("back", "Close search", () => self.search(false)), box, clear);
  const tools = h("div", { class: "tray tools", role: "toolbar", "aria-label": "Selected chats" });
  const dock = h("div", { class: "dock" }, reach, seek, tools);
  const el = h("div", { class: "page" }, head.box, dock);
  const places = new Map(), place = () => filter.kind + "|" + filter.sim;
  let before = 0, mode = "", simSig = "", kindShown = "", ticked = false;

  const drawEnd = () => {
    if (picked.size) return end.replaceChildren(h("div", { class: "pill" }, iconButton("close", "Stop selecting", () => { picked.clear(); self.sync(); })));
    end.replaceChildren(filter.finding ? "" : h("div", { class: "pill" }, iconButton("gear", "Settings", () => show(settingsPage()))));
  };
  const drawStrip = () => {
    const bySim = chats.filter((c) => !filter.sim || c.simId === filter.sim);
    const kinds = [KINDS[0], KINDS[1], ...ownTabs(), ...KINDS.slice(2)].filter(([k]) => k === "all" || k === filter.kind || k.startsWith("own:") || chats.some((c) => c.category === k));
    patch(strip, [...kinds.map(([k, label]) => ({ key: k, sig: label, make: () => h("button", { onclick: () => self.choose(k, filter.sim) }, label, h("span", { class: "badge" })) })),
      { key: "+", sig: "", make: () => h("button", { class: "add", "aria-label": "Add a tab", onclick: () => tabSheet([]) }, icon("plus")) }]);
    for (const [k, label] of kinds) {
      const b = strip.kept.get(k).el, n = k === "all" ? 0 : bySim.filter((c) => c.unread && inKind(c, k)).length;
      b.setAttribute("aria-pressed", String(filter.kind === k));
      b.setAttribute("aria-label", n ? `${label}, ${n} unread` : label);
      b.lastChild.hidden = !n; b.lastChild.textContent = String(n);
    }
    if (kindShown !== filter.kind) {
      const first = !kindShown, on = strip.kept.get(filter.kind).el, a = on.getBoundingClientRect(), b = strip.getBoundingClientRect();
      kindShown = filter.kind;
      strip.scrollTo({ left: strip.scrollLeft + a.left - b.left - (b.width - a.width) / 2, behavior: first || calm.matches ? "auto" : "smooth" });
    }
  };
  const drawSims = () => {
    const sig = JSON.stringify(sims()), many = sims().length > 1;
    if (sig !== simSig) {
      simSig = sig;
      const find = () => self.search(true);
      tray.replaceChildren(...(many ? [h("div", { class: "sims", role: "group", "aria-label": "SIM" },
        h("button", { "data-sim": "", onclick: () => self.choose(filter.kind, "") }, icon("both"), h("span", {}, "Both")),
        sims().map((s) => h("button", { class: simClass(s.id), "data-sim": s.id, "aria-label": s.carrier, onclick: () => self.choose(filter.kind, s.id) }, simIcon(s.id), h("span", {}, s.carrier)))),
        h("button", { class: "look", onclick: find }, icon("find"), h("span", {}, "Search"))] : [h("button", { class: "look only", onclick: find }, icon("find"), h("span", {}, "Search"))]));
    }
    for (const b of tray.querySelectorAll("[data-sim]")) b.setAttribute("aria-pressed", String(b.dataset.sim === filter.sim));
  };
  const drawTools = () => {
    const ids = [...picked], some = ids.map(chatOf), done = () => { picked.clear(); self.sync(); };
    const muted = some.every((c) => c.muted), seen = visible(), all = seen.every((c) => picked.has(c.id));
    const tool = (name, label, fn, off) => h("button", { onclick: fn, disabled: !!off }, icon(name), h("span", {}, label));
    tools.replaceChildren(
      tool("all", all ? "Clear all" : "Select all", () => { if (all) picked.clear(); else for (const c of seen) picked.add(c.id); self.sync(); }),
      tool("check", "Mark read", () => { for (const c of some) if (c.unread) markRead(c.id); done(); }),
      tool(muted ? "sound" : "mute", muted ? "Unmute" : "Mute", () => { setMuted(ids, !muted); done(); }),
      tool("tag", "Add to tab", () => tabSheet(ids)));
  };

  const self = {
    el, head,
    sync() {
      if (swiping) { later = true; return; }
      if (filter.kind.startsWith("own:") && !ownTab(filter.kind)) filter.kind = "all";
      if (filter.sim && !simOf(filter.sim)) filter.sim = "";
      for (const id of picked) if (!chatOf(id)) picked.delete(id);
      const now = picked.size ? "pick" : filter.finding ? "find" : "list", shownChats = visible(), unread = shownChats.filter((c) => c.unread).length;
      const name = filter.kind === "all" ? "All chats" : [...KINDS, ...ownTabs()].find(([k]) => k === filter.kind)[1];
      head.title(picked.size ? `${picked.size} selected` : filter.finding ? "Search" : name, !picked.size && !filter.finding && unread ? `${unread} unread` : "");
      if (now !== mode) {
        const first = !mode;
        mode = now; drawEnd();
        reach.hidden = now !== "list"; seek.hidden = now !== "find"; tools.hidden = now !== "pick";
        el.classList.toggle("picking", now === "pick");
        if (!first) { play(now === "list" ? reach : now === "find" ? seek : tools, { opacity: [0, 1] }, 150); play(end, { opacity: [0, 1] }, 150); }
      }
      const s = statusNote();
      if (note.textContent !== (s ? s.textContent : "")) note.replaceChildren(...(s ? [s] : []));
      drawStrip(); drawSims();
      if (picked.size) drawTools();
      patch(list, rows(shownChats));
      // Selecting only touches the ticks, so it stays quick however long the list is.
      if (picked.size || ticked) for (const b of list.querySelectorAll("[data-chat]")) {
        const on = picked.has(b.dataset.chat);
        if (picked.size) b.setAttribute("aria-pressed", String(on)); else b.removeAttribute("aria-pressed");
        b.classList.toggle("picked", on);
      }
      ticked = picked.size > 0;
      head.follow();
    },
    // Each tab and SIM keeps its own place in the list.
    choose(kind, sim) {
      const tallNow = head.hero.offsetHeight, top = head.box.scrollTop;
      if (kind === filter.kind && sim === filter.sim) { head.box.scrollTo({ top: 0, behavior: calm.matches ? "auto" : "smooth" }); return; }
      places.set(place(), top);
      filter.kind = kind; filter.sim = sim;
      self.sync();
      const was = places.get(place()) || 0;
      head.box.scrollTop = top >= tallNow ? Math.max(was, tallNow) : Math.min(top, tallNow);
      head.follow();
      play(list, { opacity: [0.3, 1] }, 150);
    },
    search(on) {
      if (on) before = head.box.scrollTop;
      filter.finding = on; filter.text = box.value = ""; clear.hidden = true;
      head.hero.hidden = on;
      if (on) picked.clear(); else box.blur();
      self.sync();
      head.box.scrollTop = on ? 0 : before;
      head.follow();
      if (on) box.focus();
    },
  };
  return self;
}

function setMuted(ids, on) {
  const before = { ...state.settings.muted }, muted = { ...before };
  for (const id of ids) muted[id] = on;
  saveSettings({ muted }).then((ok) => ok && toast(ids.length > 1 ? `${ids.length} chats ${on ? "muted" : "unmuted"}` : on ? "Muted" : "Alerts are back on", "Undo", () => saveSettings({ muted: before })));
}

// What the list holds right now, ready for patch().
function rows(list) {
  const picking = picked.size > 0, q = filter.finding ? filter.text.trim() : "";
  const own = [q, filter.sim, sims().length, state.settings.swipeRight, state.settings.swipeLeft].join("|");
  const out = list.map((c) => ({ key: c.id, sig: own + shortWhen(c.time) + JSON.stringify(c), make: () => row(c, q) }));
  if (!list.length) {
    const tab = ownTab(filter.kind);
    const [a, b] = q ? ["No matches", "Try a different name or number."] : ["Nothing here", tab ? "Hold a chat in All, then tap Add to tab." : `No messages here${filter.sim ? " on this SIM" : ""}.`];
    out.push({ key: "~empty", sig: a + b, make: () => h("div", { class: "empty" }, h("b", {}, a), b) });
  }
  const promos = chats.filter((c) => c.category === "P" && (!filter.sim || c.simId === filter.sim)).length;
  if (promos && filter.kind === "all" && !q && !picking && state.settings.hidePromos) {
    const text = `${promos} promotional ${promos === 1 ? "sender" : "senders"} kept out of this list`;
    out.push({ key: "~promos", sig: text, make: () => h("button", { class: "promos", onclick: () => { if (filter.finding) inbox.search(false); inbox.choose("P", filter.sim); } }, text) });
  }
  return out;
}

// Marks where the search matched.
function marked(text, q) {
  const i = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1;
  return i < 0 ? text : [text.slice(0, i), h("mark", {}, text.slice(i, i + q.length)), text.slice(i + q.length)];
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
  if (c.group) return h("div", { class: "face duo", "aria-hidden": "true" }, c.people.slice(0, 2).map((p) => portrait(p)));
  if (c.category !== "personal") return h("div", { class: "face", "aria-hidden": "true" }, c.category === "business" ? "#" : c.category);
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
  tick();
  if (action === "read") { markRead(c.id); toast("Marked as read"); }
  else if (action === "mute") setMuted([c.id], !c.muted);
  else if (action === "call") call(c);
}

const SWIPE_ICON = { read: "check", mute: "mute", call: "call" };

function row(c, q) {
  const sim = simOf(c.simId), many = sims().length > 1;
  const about = [shown(c), c.unread && "unread", KIND_LABEL[c.category], many && sim && sim.carrier, c.muted && "muted", c.pinned && "pinned", (c.previewFromMe ? "You: " : "") + c.preview, shortWhen(c.time)].filter(Boolean).join(", ");
  const pick = () => { if (!picked.delete(c.id)) picked.add(c.id); inbox.sync(); };
  const b = h("button", { class: `row${c.unread ? " unread" : ""}`, "aria-label": about, "data-chat": c.id,
    onclick: () => { if (held || moved) { held = moved = false; return; } if (picked.size) pick(); else openChat(c.id); } },
    h("span", { class: "tick" }, icon("check")),
    h("div", { class: "slot" }, face(c)), h("div", { class: "mid" },
      h("div", { class: "line" }, h("span", { class: "name", dir: "auto" }, marked(shown(c), q)), h("span", { class: "when clip" }, shortWhen(c.time))),
      h("div", { class: "line" }, h("span", { class: "prev clip", dir: "auto" }, marked((c.previewFromMe ? "You: " : "") + c.preview, q)),
        h("span", { class: "signs" }, c.muted && icon("mute"), c.pinned && icon("pin"), c.unread && h("span", { class: "dot" }), many && !filter.sim && sim && simIcon(sim.id)))));
  hold(b, pick);
  const right = swipeName(state.settings.swipeRight, c), left = swipeName(state.settings.swipeLeft, c);
  const wrap = h("div", { class: "swipe" }, h("span", { class: "behind r" }, right && [icon(SWIPE_ICON[state.settings.swipeRight]), right]), h("span", { class: "behind l" }, left && [left, icon(SWIPE_ICON[state.settings.swipeLeft])]), b);
  swipe(wrap, b, right && (() => doSwipe(state.settings.swipeRight, c)), left && (() => doSwipe(state.settings.swipeLeft, c)));
  return wrap;
}

let moved = false; // the finger slid, so lifting it isn't a tap
function swipe(wrap, el, onRight, onLeft) {
  let x = 0, y = 0, dx = 0, id = null, going = false;
  const far = 84;
  el.addEventListener("pointerdown", (e) => { moved = false; if (e.button) return; id = e.pointerId; x = e.clientX; y = e.clientY; dx = 0; going = false; });
  el.addEventListener("pointermove", (e) => {
    if (e.pointerId !== id || held || picked.size) return;
    const mx = e.clientX - x, my = e.clientY - y;
    if (!going) {
      if (Math.abs(mx) < 14 || Math.abs(mx) < Math.abs(my) * 1.5) return;
      going = moved = swiping = true; el.setPointerCapture(id); wrap.classList.add("going");
    }
    dx = Math.max(onLeft ? -150 : 0, Math.min(onRight ? 150 : 0, mx));
    el.style.transform = `translateX(${dx}px)`;
    wrap.dataset.side = dx > 0 ? "r" : dx < 0 ? "l" : "";
    const ready = Math.abs(dx) >= far;
    if (ready && !wrap.classList.contains("ready")) tick();
    wrap.classList.toggle("ready", ready);
  });
  const end = (e) => {
    if (e.pointerId !== id) return;
    id = null;
    if (!going) return;
    going = swiping = false;
    wrap.classList.add("settling"); wrap.classList.remove("going", "ready"); el.style.transform = "";
    setTimeout(() => { wrap.classList.remove("settling"); wrap.dataset.side = ""; }, 250);
    if (e.type === "pointerup" && Math.abs(dx) >= far) (dx > 0 ? onRight : onLeft)();
    if (later) { later = false; inbox?.sync(); }
  };
  el.addEventListener("pointerup", end);
  el.addEventListener("pointercancel", end);
}

// ---- one chat ----

function openChat(id) {
  const c = chatOf(id);
  if (!c) { toast("That chat isn't in the inbox any more"); return; }
  open = { id, messages: [], cursor: "", loading: true, error: "", replyTo: null, file: null, sim: "", stick: true };
  show(chatPage(c));
  api("POST", "/api/active", { chatId: id }).catch(() => {});
  loadMessages();
  markRead(id);
}
const markRead = (id) => api("POST", `/api/chats/${encodeURIComponent(id)}/read`).then(() => {
  if (smsOnly && chatOf(id)?.unread) {
    chatOf(id).unread = false;
    inbox?.sync();
  }
}).catch(() => {});

async function loadMessages(older) {
  const at = open;
  at.loading = true;
  if (!older) paint();
  try {
    const got = await api("GET", `/api/chats/${encodeURIComponent(at.id)}/messages?cursor=${encodeURIComponent(older ? at.cursor : "")}`);
    if (open !== at) return;
    const ids = new Set(got.messages.map((m) => m.id)), tmp = new Set(got.messages.map((m) => m.tmpId).filter(Boolean));
    const keep = at.messages.filter((m) => !ids.has(m.id) && !(m.tmpId && tmp.has(m.tmpId)));
    at.messages = [...got.messages, ...keep].sort((a, b) => a.time - b.time);
    if (older || !at.started) at.cursor = got.cursor;
    at.started = true; at.error = "";
  } catch (e) {
    if (open !== at) return;
    at.error = e.message;
  }
  at.loading = false;
  paint();
}

function chatPage(first) {
  const id = first.id, me = open;
  const log = h("div", { class: "log", role: "log" }), box = h("div", { class: "scroll talk" }, log), foot = h("div", { class: "write" });
  const head = h("div", { class: "head-in" }), note = h("div");
  const down = h("button", { class: "down", "aria-label": "Go to the latest message", hidden: true, onclick: () => {
    const far = box.scrollHeight - box.clientHeight * 3;
    if (box.scrollTop < far) box.scrollTop = far; // skip most of a long way, then glide
    box.scrollTo({ top: box.scrollHeight, behavior: calm.matches ? "auto" : "smooth" });
  } }, icon("down"));
  const el = h("div", { class: "page" }, box, h("div", { class: "head" }, head, note), down, foot);
  let headSig = "", footSig = "", footParts = null, high = 0;
  const end = () => { box.scrollTop = box.scrollHeight; };

  box.addEventListener("scroll", () => {
    if (open !== me) return;
    const left = box.scrollHeight - box.scrollTop - box.clientHeight;
    me.stick = left < 80;
    if (down.hidden !== left < 400) { down.hidden = left < 400; if (!down.hidden) play(down, { opacity: [0, 1] }, 150); }
    if (box.scrollTop < 120 && me.cursor && !me.loading) loadMessages(true);
  }, { passive: true });
  // The keyboard, a rotation or a growing editor changes the room left: keep the same messages in view.
  new ResizeObserver(() => {
    const now = box.clientHeight;
    if (me.stick) end(); else if (high) box.scrollTop += high - now;
    high = now;
  }).observe(box);
  new ResizeObserver(() => { el.style.setProperty("--comp", foot.offsetHeight + "px"); if (me.stick) end(); }).observe(foot);
  pinch(box);

  const self = {
    name: "chat", el, box, log, foot, end,
    sync() {
      const c = chatOf(id);
      if (!c || open !== me) return;
      const sim = simOf(c.simId), biz = c.category !== "personal", many = sims().length > 1;
      const look = state.settings.looks[c.id] || { color: "", back: "" };
      el.className = `page ${simClass(c.simId)} ${look.color ? "c-" + look.color : ""} ${look.back ? "b-" + look.back : ""}`;
      const s = JSON.stringify([c.name, c.people, c.simId, c.category, state.sims]);
      if (s !== headSig) {
        headSig = s;
        const sub = c.group ? c.people.map((p) => p.name.split(" ")[0]).join(", ") + " and you"
          : [biz ? c.name : c.address !== c.name && c.address, KIND_LABEL[c.category], many && sim && sim.carrier].filter(Boolean).join(" · ");
        head.replaceChildren(iconButton("back", "Back", () => show(null)), face(c),
          h("div", { class: "who" }, h("b", { class: "clip", dir: "auto" }, shown(c)), sub && h("span", { class: "clip" }, sub)),
          ...(callable(c) ? [iconButton("call", "Call", () => call(chatOf(id) || c))] : []),
          iconButton("more", "Chat options", (e) => chatMenu(chatOf(id) || c, e.currentTarget)));
      }
      const n = statusNote();
      if (note.textContent !== (n ? n.textContent : "")) note.replaceChildren(...(n ? [n] : []));
      const closed = c.readOnly || (biz && !smsOnly);
      const f = JSON.stringify([closed, c.protocol]);
      if (f !== footSig) {
        footSig = f;
        footParts = closed ? null : composer(id);
        foot.replaceChildren(...(footParts ? footParts.els : [h("div", { class: "closed" }, "You can't reply to this sender.")]));
      }
      footParts?.sync(c);
      paint();
    },
  };
  self.sync();
  queueMicrotask(() => { if (open === me) self.sync(); });
  return self;
}

function paint() {
  if (!open || page?.name !== "chat") return;
  const { box, log, end } = page, c = chatOf(open.id);
  if (!c) return;
  const was = box.scrollHeight, at = box.scrollTop, list = open.messages, items = [];
  if (open.cursor) items.push({ key: "~more", sig: "", make: () => h("div", { class: "sys" }, "Loading earlier messages…") });
  if (!list.length) items.push({ key: "~none", sig: open.loading + open.error, make: () => h("div", { class: "empty" }, open.loading ? "Loading…" : open.error
    ? [h("b", {}, "Couldn't load messages"), cap(open.error) + ".", h("button", { class: "btn alt", onclick: () => loadMessages() }, "Try again")] : "No messages yet. Say hello.") });
  const lastMine = list.findLast((m) => m.fromMe && !m.system);
  const joins = (a, b) => a && b && !a.system && !b.system && a.fromMe === b.fromMe && a.sender === b.sender && b.time - a.time <= 6e5 && sameDay(a.time, b.time);
  list.forEach((m, i) => {
    const prev = list[i - 1], key = m.tmpId || m.id;
    if (!prev || !sameDay(prev.time, m.time)) items.push({ key: "~day" + new Date(m.time).toDateString(), sig: dayName(m.time), make: () => h("div", { class: "day" }, dayName(m.time)) });
    if (m.system) { if (m.text) items.push({ key, sig: m.text, make: () => h("div", { class: "sys", dir: "auto" }, m.text) }); return; }
    const first = !joins(prev, m), last = !joins(m, list[i + 1]), quoted = m.replyTo && list.find((x) => x.id === m.replyTo);
    items.push({ key, sig: JSON.stringify([m, first, last, m === lastMine, quoted?.text, c.group, c.protocol]), make: () => bubble(m, first, last, m === lastMine, quoted) });
  });
  const fresh = open.painted;
  patch(log, items, (el, it) => { if (fresh && open.arrived === it.key) play(el, { opacity: [0, 1] }, 150); });
  const grew = box.scrollHeight - was;
  if (open.stick || !fresh) {
    end();
    if (fresh && open.arrived && grew > 0 && grew < 400) play(log, { translate: [`0 ${grew}px`, "0 0"] }, 200, EASE.settle);
  } else if (open.top !== undefined && list[0] && list[0].id !== open.top) box.scrollTop = at + grew; // older messages went in above
  open.arrived = null;
  if (list.length) { open.painted = true; open.top = list[0].id; }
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
  el.addEventListener("touchend", (e) => { if (from && e.touches.length < 2) { from = 0; if (size !== state.settings.textSize) { saveSettings({ textSize: size }); toast(`Text size ${size}%`); } } });
}

const STATUS = { sending: "Sending", sent: "Sent", delivered: "Delivered", read: "Read" };

function bubble(m, first, last, lastMine, quoted) {
  const kids = [], rich = m.media.some((f) => /^(image|video)\//.test(f.mime));
  if (m.replyTo) kids.push(h("span", { class: "quote", dir: "auto" }, quoted ? quoted.text || "Attachment" : "Earlier message"));
  for (const f of m.media) kids.push(attachment(f));
  if (m.text) kids.push(h("span", { class: "words", dir: "auto" }, linkify(m.text)));
  if (!kids.length) kids.push(h("i", {}, m.statusNote || "Unsupported message"));
  const bare = rich && !m.text && !m.replyTo && m.media.every((f) => /^(image|video)\//.test(f.mime));
  const b = h("div", { class: "bub" + (rich ? " rich" : "") + (bare ? " bare" : "") + (m.status === "sending" ? " wait" : "") }, kids);
  hold(b, () => messageMenu(m, b), true);
  const c = chatOf(m.chatId), code = !m.fromMe && oneTimeCode(m.text), bad = m.status === "failed";
  const note = m.fromMe && !bad && (lastMine || m.status === "sending") ? STATUS[m.status] : "";
  return h("div", { class: `msg ${m.fromMe ? "me " + simClass(m.simId) : ""} ${first ? "first" : ""} ${last ? "last" : ""}`, "data-id": m.id },
    c && c.group && !m.fromMe && first && h("div", { class: "from" }, m.sender || "Unknown"),
    h("div", { class: "beside" }, b, (last || note) && !bad && h("div", { class: "meta" }, note && h("span", {}, note), last && h("span", {}, clock(m.time)))),
    m.reactions.length > 0 && h("div", { class: "reacts" }, m.reactions.map((r) =>
      h("button", { class: r.mine ? "mine" : "", "aria-label": `${r.emoji} from ${r.names.join(", ")}`, onclick: () => react(m, r.emoji, r.mine) }, r.emoji + (r.names.length > 1 ? " " + r.names.length : "")))),
    code && h("button", { class: "code", onclick: () => copy(code, "Code copied") }, `Copy ${code}`),
    m.statusNote && m.text && h("div", { class: "why" }, m.statusNote),
    bad && h("button", { class: "why bad", onclick: () => retry(m) }, icon("alert"), "Not sent. Tap to try again."));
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

const sizeName = (n) => (!n ? "" : n < 1e6 ? `${Math.max(1, Math.round(n / 1e3))} KB` : `${(n / 1e6).toFixed(1)} MB`);

// Fits a picture inside 130-228 wide and 104-300 high, keeping its shape and cropping only extremes.
function fitPicture(el, w, hgt) {
  const r = w && hgt ? w / hgt : 4 / 3, width = Math.max(130, Math.min(228, 300 * r));
  el.style.width = width + "px"; el.style.height = Math.max(104, Math.min(300, width / r)) + "px";
}

function attachment(f) {
  if (/^image\//.test(f.mime)) {
    const img = h("img", { class: "pic", alt: f.name || "Photo" });
    fitPicture(img, f.width, f.height);
    img.addEventListener("load", () => { if (!f.width) { fitPicture(img, img.naturalWidth, img.naturalHeight); if (open && open.stick && page?.end) page.end(); } });
    blobURL(f).then((u) => { img.src = u; }, () => { img.alt = "Photo couldn't be loaded"; });
    img.addEventListener("click", () => { if (img.src && !held) viewer(img.src, f.name || "Photo"); });
    return img;
  }
  if (/^(video|audio)\//.test(f.mime)) {
    const el = h(f.mime.slice(0, 5), { class: "pic", controls: true });
    if (/^video/.test(f.mime)) fitPicture(el, f.width || 16, f.height || 9);
    blobURL(f).then((u) => { el.src = u; }, () => {});
    return el;
  }
  return h("button", { class: "doc", onclick: async () => {
    if (held) { held = false; return; }
    try {
      const u = await blobURL(f);
      if (native) { const b = await (await fetch(u)).blob(), r = new FileReader(); r.onload = () => native.saveFile(f.name || "file", f.mime || "application/octet-stream", String(r.result).split(",")[1] || ""); r.readAsDataURL(b); }
      else h("a", { href: u, download: f.name || "file" }).click();
    } catch (e) { complain("Couldn't open the file")(e); }
  } }, icon("file"), h("span", { class: "clip" }, h("b", { class: "clip" }, f.name || "File"), h("small", {}, ["Tap to save", sizeName(f.size)].filter(Boolean).join(" · "))));
}

let held = false; // a press and hold just opened something, so lifting the finger isn't a tap on it
for (const n of ["pointerdown", "keydown"]) document.addEventListener(n, () => { held = false; }, true);
document.addEventListener("click", (e) => { if (held) { held = false; e.preventDefault(); e.stopPropagation(); } }, true);
// Press and hold, or right-click. keys is for things that aren't buttons, so Enter can open them too.
function hold(el, fn, keys) {
  let timer, x, y;
  const stop = () => clearTimeout(timer);
  el.addEventListener("pointerdown", (e) => { held = false; x = e.clientX; y = e.clientY; stop(); timer = setTimeout(() => { held = true; tick(); fn(); }, 420); });
  el.addEventListener("pointermove", (e) => { if (Math.hypot(e.clientX - x, e.clientY - y) > 10) stop(); });
  for (const n of ["pointerup", "pointercancel", "pointerleave"]) el.addEventListener(n, stop);
  el.addEventListener("contextmenu", (e) => { e.preventDefault(); if (!held) { stop(); if (e.pointerType === "touch") { held = true; tick(); } fn(); } });
  if (!keys) return;
  el.tabIndex = 0;
  el.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target === el) fn(); });
}

function composer(id) {
  const box = h("textarea", { id: "msg", rows: "1", dir: "auto", "aria-label": "Message", oninput: () => { drafts[id] = box.value; fit(); } });
  const send = keepFocus(h("button", { class: "go", "aria-label": "Send", onclick: () => submit(id) }, icon("send")));
  const extra = h("div"), via = h("div");
  let extraFor = null, viaFor = "";
  const ready = () => (!smsOnly || !open?.sending) && (!!box.value.trim() || !!open?.file);
  const fit = () => {
    box.style.height = "auto"; box.style.height = Math.max(38, box.scrollHeight) + "px";
    if (send.disabled === ready()) { send.disabled = !ready(); if (ready()) play(send, { scale: [0.6, 1], opacity: [0, 1] }, 200, EASE.reveal); }
  };
  box.value = drafts[id] || "";
  send.disabled = !ready();
  requestAnimationFrame(fit);
  const strip = (title, text, label, fn, pic) => h("div", { class: "extra" }, pic, h("div", {}, h("b", {}, title), h("div", { class: "clip", dir: "auto" }, text)), keepFocus(iconButton("close", label, fn)));
  return {
    els: [via, extra, h("div", { class: "in" }, !smsOnly && keepFocus(h("button", { class: "clip-on", "aria-label": "Add a photo or file", onclick: () => $("file").click() }, icon("clip"))), h("div", { class: "field" }, box), send)],
    fit,
    sync(c) {
      box.placeholder = c.protocol === "rcs" ? "RCS message" : "Text message";
      // RCS belongs to one SIM, so only SMS chats can switch.
      const chosen = simOf(open.sim || c.simId), can = sims().length > 1 && c.protocol === "sms" && (chosen || smsOnly), sig = can ? (chosen ? chosen.id + chosen.carrier : "choose") : "";
      foot(chosen);
      if (sig !== viaFor) {
        viaFor = sig;
        via.replaceChildren(...(can ? [keepFocus(h("button", { class: "via", onclick: (e) => simMenu(chatOf(id) || c, e.currentTarget) }, chosen && simIcon(chosen.id), chosen ? h("span", {}, "Sending on ", h("b", {}, chosen.carrier)) : h("span", {}, "Choose a SIM"), icon("turn", "turn")))] : []));
      }
      const now = open.replyTo || open.file;
      if (now !== extraFor || (open.replyTo && open.file)) {
        extraFor = now;
        const f = open.file, pic = f && /^image\//.test(f.type) && h("img", { src: f.url || (f.url = URL.createObjectURL(f)), alt: "" });
        extra.replaceChildren(...[
          open.replyTo && strip(open.replyTo.fromMe ? "Reply to yourself" : `Reply to ${open.replyTo.sender || shown(c)}`, open.replyTo.text || "Attachment", "Cancel reply", () => { open.replyTo = null; page.sync(); }),
          f && strip(f.name, sizeName(f.size), "Remove file", () => { open.file = null; page.sync(); }, pic)].filter(Boolean));
        if (now) play(extra, { opacity: [0, 1] }, 150);
        fit();
      }
    },
  };
  function foot(sim) { const el = box.closest(".write"); if (el) el.className = `write ${sim ? simClass(sim.id) : ""}`; }
}

$("file").addEventListener("change", (e) => {
  const f = e.target.files[0]; e.target.value = "";
  if (!f || !open) return;
  if (f.size > 100 * 1024 * 1024) { toast("Files can be up to 100 MB"); return; }
  open.file = f; page.sync();
});

function submit(id) {
  const c = chatOf(id), text = $("msg").value;
  if (!c || (!text.trim() && !open.file)) return;
  if (smsOnly) { sendSms(c, text); return; }
  const tmpId = crypto.randomUUID ? crypto.randomUUID() : [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const form = new FormData();
  form.append("tmpId", tmpId);
  if (text.trim()) form.append("text", text);
  if (open.replyTo) form.append("replyTo", open.replyTo.id);
  if (open.sim && open.sim !== c.simId) form.append("sim", open.sim);
  if (open.file) form.append("file", open.file, open.file.name);
  const m = { id: tmpId, tmpId, chatId: c.id, time: Date.now(), fromMe: true, sender: "", text: text.trim() ? text : "", status: "sending", media: [], reactions: [], replyTo: open.replyTo?.id || "", protocol: c.protocol, system: false, simId: open.sim || c.simId };
  if (open.file) {
    m.media = [{ id: tmpId, mime: open.file.type, name: open.file.name, size: open.file.size }];
    blobs.set(tmpId, Promise.resolve(URL.createObjectURL(open.file)));
  }
  open.messages.push(m);
  drafts[c.id] = $("msg").value = ""; open.replyTo = null; open.file = null;
  open.stick = true; open.arrived = tmpId;
  $("msg").dispatchEvent(new Event("input"));
  page.sync();
  $("msg").focus();
  deliver(c.id, m, form);
}

async function sendSms(c, text) {
  const at = open, box = $("msg");
  if (!text.trim() || at.sending) return;
  if (!state.canSend) { native.smsPermissions(); return; }
  at.sending = true;
  page.sync();
  try {
    const sent = await api("POST", "/api/chats/" + encodeURIComponent(c.id) + "/send", { text, sim: at.sim });
    if (open === at) {
      if (box.value === text) {
        box.value = drafts[c.id] = "";
        box.dispatchEvent(new Event("input"));
      }
      if (sent.chatId !== c.id) pendingOpen = sent.chatId;
    }
    toast("SMS queued");
    window.oneInboxSmsRefresh();
  } catch (error) {
    complain("SMS not sent")(error);
  } finally {
    at.sending = false;
    if (open === at) page.sync();
  }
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

// ---- popups, dialogs and sheets ----

let upper = null; // the one on screen: {el, leave, from, anchored}

function raise(el, { from, leave, anchored, keep }) {
  closeLayer(true);
  const over = h("div", { class: `over${anchored ? "" : " dim"}`, onclick: (e) => { if (e.target === over && !held) closeLayer(); held = false; } }, el);
  upper = { el: over, leave, from: from || document.activeElement, anchored };
  $("layer").replaceChildren(over);
  // While you're typing, focus stays in the box so the keyboard doesn't drop.
  if (!keep) { $("app").inert = true; el.focus({ preventScroll: true }); }
  if (!anchored) play(over, { backgroundColor: ["rgba(0,0,0,0)", getComputedStyle(over).backgroundColor] }, 150);
  over.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { closeLayer(); return; }
    const all = [...over.querySelectorAll("button:not(:disabled), input")], i = all.indexOf(document.activeElement);
    const move = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (move && anchored && all.length) { e.preventDefault(); all[(i + move + all.length) % all.length].focus(); }
    if (e.key === "Tab" && all.length && (e.shiftKey ? i <= 0 : i === all.length - 1)) { e.preventDefault(); all[e.shiftKey ? all.length - 1 : 0].focus(); }
  });
}

function closeLayer(now) {
  if (!upper) return;
  const { el, leave, from } = upper;
  upper = null;
  $("app").inert = false;
  if (now || !leave) el.remove();
  else {
    el.classList.add("leaving");
    const ms = leave();
    if (el.classList.contains("dim")) el.animate({ backgroundColor: [getComputedStyle(el).backgroundColor, "rgba(0,0,0,0)"] }, { duration: ms, fill: "forwards" });
    setTimeout(() => el.remove(), calm.matches ? 90 : ms - 10);
  }
  if (from && from.isConnected && from !== document.body && !from.matches("input, textarea")) from.focus({ preventScroll: true });
}
const hide = (el, frames, ms, easing) => { if (calm.matches) frames = { opacity: [1, 0] }; el.animate(frames, { duration: ms, easing, fill: "forwards" }); };

// A small menu next to what was pressed. items: [label, fn, {sub, on}], "-" for a line, or {title} / {info}.
function popup(at, items, faces) {
  const r = at.getBoundingClientRect(), typing = document.activeElement?.matches("input, textarea");
  const menu = h("div", { class: "pop", role: "menu", tabindex: "-1" }, items.filter(Boolean).map((it) => {
    if (it === "-") return h("hr");
    if (it.title) return h("h3", {}, it.title);
    if (it.info) return h("p", {}, it.info);
    const [label, fn, { sub, on } = {}] = it;
    return keepFocus(h("button", { role: on === undefined ? "menuitem" : "menuitemradio", "aria-checked": on === undefined ? null : String(on), onclick: () => { closeLayer(); fn(); } }, h("span", { dir: "auto" }, label, sub && h("small", {}, sub)), on && icon("check")));
  }));
  const both = h("div", { tabindex: "-1" }, faces, menu);
  const leave = () => {
    hide(menu, { opacity: [1, 0] }, 200); hide(menu, { scale: [1, 0.8] }, 250, EASE.exit);
    if (faces) { hide(faces, { scale: [1, 0.8], opacity: [1, 0] }, 200); }
    return 200;
  };
  raise(both, { from: at, anchored: true, keep: typing, leave });
  const css = getComputedStyle(document.documentElement), lo = (parseFloat(css.getPropertyValue("--st")) || 0) + 8, hi = innerHeight - (parseFloat(css.getPropertyValue("--sb")) || 0) - 8;
  menu.style.maxHeight = hi - lo - (faces ? 60 : 0) + "px";
  const mw = menu.offsetWidth, mh = menu.offsetHeight, end = r.left + r.width / 2 > innerWidth / 2;
  const x = (w) => Math.max(10, Math.min(innerWidth - w - 10, end ? r.right - w : r.left));
  let up = 0;
  if (faces) {
    // Reactions sit above the message, the menu below it; both stay on screen.
    let y = Math.max(lo, r.top - 60);
    let my = r.bottom + 8;
    if (my + mh > hi) my = hi - mh;
    if (y + 60 > my) y = my - 60;
    faces.style.left = x(faces.offsetWidth) + "px"; faces.style.top = y + "px"; menu.style.top = my + "px";
    faces.style.transformOrigin = `${end ? "right" : "left"} bottom`;
    play(faces, { scale: [0.8, 1] }, 300, EASE.settle); play(faces, { opacity: [0, 1] }, 200);
  } else {
    const below = r.bottom + 4;
    up = below + mh > hi && r.top - mh - 4 >= lo ? 1 : 0;
    menu.style.top = Math.max(lo, up ? r.top - mh - 4 : Math.min(below, hi - mh)) + "px";
  }
  menu.style.left = x(mw) + "px";
  menu.style.transformOrigin = `${end ? "right" : "left"} ${up ? "bottom" : "top"}`;
  play(menu, { opacity: [0, 1] }, 200); play(menu, { scale: [0.8, 1] }, 350, EASE.settle);
}

function dialog(title, body, actions) {
  const box = h("div", { class: "box", role: "dialog", "aria-modal": "true", "aria-label": title, tabindex: "-1" }, h("h3", {}, title), body,
    h("div", { class: "acts" }, actions.map(([label, fn, cls]) => h("button", { class: cls, onclick: () => { if (fn() !== false) closeLayer(); } }, label))));
  raise(box, { leave: () => { hide(box, { translate: ["0 0", "0 32px"] }, 300, EASE.settle); hide(box, { opacity: [1, 0] }, 100); return 150; } });
  play(box, { translate: ["0 32px", "0 0"] }, 300, EASE.settle); play(box, { opacity: [0, 1] }, 150);
}

function sheet(title, ...kids) {
  const pane = h("div", { class: "pane", role: "dialog", "aria-modal": "true", "aria-label": title, tabindex: "-1" }, h("h3", {}, title), kids), far = `0 ${Math.round(innerHeight * 0.2)}px`;
  raise(pane, { leave: () => { hide(pane, { translate: ["0 0", far], opacity: [1, 0] }, 150); return 150; } });
  play(pane, { translate: [far, "0 0"], opacity: [0, 1] }, 150, EASE.settle);
}

function viewer(src, name) {
  const el = h("div", { class: "photo", role: "dialog", "aria-modal": "true", "aria-label": name, tabindex: "-1", onclick: () => closeLayer() }, h("img", { src, alt: name }), iconButton("back", "Close photo", () => closeLayer()));
  raise(el, { leave: () => { hide(el, { opacity: [1, 0] }, 150); return 150; } });
  play(el, { opacity: [0, 1] }, 150);
}

function messageMenu(m, at) {
  if (m.status === "sending") { held = false; return; }
  const c = chatOf(m.chatId), mine = m.reactions.find((r) => r.mine)?.emoji, canReact = !smsOnly && c && c.category === "personal" && !c.readOnly && m.status !== "failed";
  at.classList.add("lit");
  popup(at, [
    c && c.protocol === "rcs" && !c.readOnly && m.status !== "failed" && ["Reply", () => { open.replyTo = m; page.sync(); $("msg")?.focus(); }],
    m.text && ["Copy text", () => copy(m.text)], "-",
    { info: `${m.fromMe ? "Sent" : "Received"} ${dayName(m.time).replace(/^(To|Yester)day$/, (d) => d.toLowerCase())} at ${clock(m.time)} by ${m.protocol.toUpperCase()}` },
  ], canReact && h("div", { class: "faces", role: "group", "aria-label": "React" }, REACTIONS.map((e) => keepFocus(h("button", { class: e === mine ? "mine" : "", "aria-label": `React with ${e}`, "aria-pressed": String(e === mine), onclick: () => react(m, e, e === mine) }, e)))));
  const leave = upper.leave;
  upper.leave = () => { at.classList.remove("lit"); return leave(); };
}

function chatMenu(c, at) {
  const biz = c.category !== "personal";
  popup(at, [
    [c.muted ? "Turn alerts back on" : "Mute alerts", () => setMuted([c.id], !c.muted)],
    ["Add to a tab", () => tabSheet([c.id])],
    !biz && ["Colour and background", () => lookSheet(c)],
    !c.group && c.address && [biz ? "Copy sender name" : "Copy number", () => copy(c.address)],
    c.group && "-", c.group && { info: c.people.map((p) => `${p.name} (${p.number})`).join(", ") },
  ]);
}

const tabName = (value, enter) => h("input", { id: "tab", value, placeholder: "Tab name, like Family", "aria-label": "Tab name", maxlength: "24", autocomplete: "off", enterkeyhint: "done", onkeydown: (e) => { if (e.key === "Enter") enter(); } });

// Adds chats to the user's own tabs, or with no chats just makes a new tab.
function tabSheet(ids) {
  let cats = state.settings.categories.map((x) => ({ ...x, chats: [...x.chats] }));
  const save = () => saveSettings({ categories: cats });
  const list = h("div");
  const draw = () => patch(list, ids.length ? cats.map((x) => ({ key: x.id, sig: x.name, make: () => {
    const b = h("button", { class: "set", role: "switch", "aria-checked": String(ids.every((id) => x.chats.includes(id))), onclick: () => {
      const on = b.getAttribute("aria-checked") === "true";
      x.chats = on ? x.chats.filter((id) => !ids.includes(id)) : [...new Set([...x.chats, ...ids])];
      b.setAttribute("aria-checked", String(!on)); save();
    } }, h("span", {}, x.name), h("i", { class: "sw" }));
    return b;
  } })) : []);
  const add = () => {
    const name = box.value.trim();
    if (!name) { box.focus(); return false; }
    if (cats.length >= 20) { toast("20 tabs is the most you can have"); return false; }
    const fresh = { id: [...crypto.getRandomValues(new Uint8Array(6))].map((b) => b.toString(16).padStart(2, "0")).join(""), name, chats: [...ids] };
    cats.push(fresh);
    save().then((ok) => { if (ok && !ids.length && !page) inbox.choose("own:" + fresh.id, filter.sim); });
    if (ids.length) { box.value = ""; draw(); }
  };
  const box = tabName("", () => { if (add() !== false && !ids.length) closeLayer(); });
  if (!ids.length) { dialog("New tab", h("div", { class: "line-in field" }, box), [["Cancel", () => {}], ["Add", add, "yes"]]); box.focus(); return; }
  draw();
  sheet(ids.length > 1 ? `Add ${ids.length} chats to` : "Add to", list, h("div", { class: "line-in field" }, box, h("button", { class: "mini", onclick: add }, "Add")),
    h("button", { class: "btn", onclick: () => { closeLayer(); picked.clear(); inbox.sync(); } }, "Done"));
}

const COLORS = [["", "Same as SIM"], ["teal", "Teal"], ["rust", "Rust"], ["blue", "Blue"], ["plum", "Plum"], ["rose", "Rose"], ["olive", "Olive"], ["slate", "Slate"]];
const BACKS = [["", "Plain"], ["dots", "Dots"], ["waves", "Waves"], ["grid", "Grid"], ["dusk", "Dusk"], ["mist", "Mist"]];
function lookSheet(c) {
  const now = { color: "", back: "", ...state.settings.looks[c.id] };
  const body = h("div");
  const set = (k, v) => { now[k] = v; draw(); saveSettings({ looks: { ...state.settings.looks, [c.id]: { ...now } } }); };
  const draw = () => {
    const at = document.activeElement?.dataset?.look;
    body.replaceChildren(
      h("div", { class: `try ${simClass(c.simId)} ${now.color ? "c-" + now.color : ""} ${now.back ? "b-" + now.back : ""}`, "aria-hidden": "true" }, h("div", { class: "msg first last" }, h("div", { class: "bub" }, "How does this look?")), h("div", { class: "msg me first last" }, h("div", { class: "bub" }, "Better, I think"))),
      h("div", { class: "chips" }, COLORS.map(([k, label]) => h("button", { class: `chip ${simClass(c.simId)} ${k ? "c-" + k : ""}`, "data-look": "c" + k, "aria-label": label, "aria-pressed": String(now.color === k), onclick: () => set("color", k) }, k ? now.color === k && icon("check") : "SIM"))),
      h("div", { class: "chips" }, BACKS.map(([k, label]) => h("button", { class: `tile ${k ? "b-" + k : ""}`, "data-look": "b" + k, "aria-pressed": String(now.back === k), onclick: () => set("back", k) }, h("span", {}, label)))));
    if (at) body.querySelector(`[data-look="${at}"]`)?.focus({ preventScroll: true });
  };
  draw();
  sheet("Colour and background", body, h("button", { class: "btn", onclick: () => closeLayer() }, "Done"));
}

function simMenu(c, at) {
  popup(at, [{ title: "Send this chat's texts from" }, ...sims().map((s) => [s.carrier, () => { open.sim = s.id; page.sync(); }, { sub: s.number, on: s.id === (open.sim || c.simId) }])]);
}

// ---- new chat ----

function newChat() {
  const to = [], names = h("div"), chips = h("div", { class: "to" }), title = h("span", { class: "bar-title clip", role: "heading", "aria-level": "1" });
  const who = h("input", { id: "who", "aria-label": "Name or phone number", autocomplete: "off", oninput: () => list() });
  const group = h("input", { id: "gname", placeholder: "Group name", "aria-label": "Group name", autocomplete: "off" }), groupLine = h("div", { class: "line-in field" }, group);
  const go = h("button", { class: "btn" }), foot = h("div", { class: "foot" }, go);
  const list = () => {
    const text = who.value.trim(), q = text.toLowerCase(), digits = q.replace(/[^\d+]/g, ""), out = [];
    const person = (x, sub) => ({ key: x.number + (sub || ""), sig: x.name, make: () => h("button", { class: "row", onclick: () => { if (smsOnly) to.splice(0, to.length, x); else if (!to.some((t) => t.number === x.number)) to.push(x); who.value = ""; draw(); } },
      h("div", { class: "slot" }, h("div", { class: "face", "aria-hidden": "true" }, portrait({ name: x.name }))), h("div", { class: "mid" }, h("div", { class: "name", dir: "auto" }, x.name), h("div", { class: "prev clip" }, sub || x.number))) });
    const say = (a, b) => ({ key: "~say", sig: a + b, make: () => h("div", { class: "empty" }, b ? [h("b", {}, a), b] : a) });
    if (/^\+?\d{3,15}$/.test(digits) && !/[a-z]/i.test(q)) out.push(person({ name: text, number: digits }, "Use this number"));
    if (contacts === null) out.push(say("Loading contacts…", ""));
    else {
      const hits = contacts.filter((x) => !to.some((t) => t.number === x.number) && (!q || x.name.toLowerCase().includes(q) || (digits && x.number.replace(/[^\d+]/g, "").includes(digits))));
      const seen = new Set();
      out.push(...hits.filter((x) => !seen.has(x.number) && seen.add(x.number)).slice(0, 200).map((x) => person(x)));
      if (!out.length) out.push(say(q || !to.length ? "No matches" : "Everyone's added", "Type a full phone number to use it."));
    }
    patch(names, out);
  };
  const draw = () => {
    title.textContent = to.length > 1 ? "New group" : "New chat";
    who.placeholder = to.length ? (smsOnly ? "Change recipient" : "Add another person") : "Name or phone number";
    chips.hidden = foot.hidden = !to.length; groupLine.hidden = to.length < 2;
    go.textContent = to.length > 1 ? "Start group" : "Start chat";
    patch(chips, to.map((t) => ({ key: t.number, sig: t.name, make: () => h("button", { "aria-label": `Remove ${t.name}`, onclick: () => { to.splice(to.indexOf(t), 1); draw(); } }, h("span", { class: "clip", dir: "auto" }, t.name), icon("close")) })));
    list();
  };
  const self = { name: "new", foot, sync() {}, el: h("div", { class: "page" }, h("div", { class: "new" },
    h("div", { class: "topbar" }, h("div", { class: "pill" }, iconButton("back", "Back", () => show(null))), title),
    chips, h("div", { class: "line-in field" }, who), groupLine, h("div", { class: "scroll" }, names), foot)) };
  go.addEventListener("click", async () => {
    go.disabled = true;
    try {
      const r = await api("POST", "/api/chats", { numbers: to.map((t) => t.number), name: to.length > 1 ? group.value : "", ...(smsOnly ? { sim: filter.sim } : {}) });
      if (smsOnly) {
        if (smsRefreshing) await smsRefreshing;
        await refreshSms();
      }
      for (let i = 0; i < 20 && !chatOf(r.id); i++) await new Promise((ok) => setTimeout(ok, 50));
      if (page === self) openChat(r.id);
    } catch (err) { complain("Couldn't start the chat")(err); }
    go.disabled = false;
  });
  if (contacts === null) api("GET", "/api/contacts").then((r) => { contacts = r; list(); }, (e) => { contacts = []; list(); complain("Couldn't load contacts")(e); });
  draw();
  return self;
}

// ---- settings ----

// Shows the change at once, and puts it back if it can't be saved. Resolves to true once saved.
function saveSettings(change) {
  const before = state.settings;
  state.settings = { ...before, ...change };
  render();
  return api("PUT", "/api/settings", state.settings).then(() => {
    if (smsOnly) window.oneInboxSmsRefresh();
    return true;
  }, (e) => { state.settings = before; render(); complain("Couldn't save")(e); return false; });
}

const SWIPES = [["read", "Mark read"], ["mute", "Mute"], ["call", "Call"], ["none", "Nothing"]];
const THEMES = [["system", "Same as phone"], ["light", "Light"], ["dark", "Dark"]];

function settingsPage() {
  const s = () => state.settings, live = []; // live: things to refresh when settings change
  const line = (label, sub, fn) => h(fn ? "button" : "div", { class: "set", onclick: fn }, h("span", {}, label, sub && h("small", {}, sub)));
  const group = (title, ...kids) => [title && h("h2", {}, title), h("div", { class: "group" }, kids)];
  const toggle = (key, label, sub) => {
    const b = h("button", { class: "set", role: "switch", onclick: () => saveSettings({ [key]: !s()[key] }) }, h("span", {}, label, h("small", {}, sub)), h("i", { class: "sw" }));
    live.push(() => b.setAttribute("aria-checked", String(!!s()[key])));
    return b;
  };
  const choice = (key, label, options) => {
    const now = h("small", { class: "now" });
    const b = h("button", { class: "set", "aria-haspopup": "menu", onclick: () => popup(now, options.map(([k, name]) => [name, () => saveSettings({ [key]: k }), { on: s()[key] === k }])) }, h("span", {}, label, now));
    live.push(() => { now.textContent = options.find(([k]) => k === s()[key])[1]; });
    return b;
  };
  const drawn = (fn) => { const el = h("div"); live.push(() => patch(el, fn())); return el; };
  const mock = (kind, label) => line(label, "", () => api("POST", `/api/mock/${kind}`).then(() => toast("Done"), complain("Didn't work")));

  const out = h("output"), size = h("input", { id: "size", type: "range", min: "80", max: "160", step: "5", "aria-label": "Message text size",
    oninput: () => { document.documentElement.style.setProperty("--t", String(size.value / 100)); out.textContent = size.value + "%"; }, onchange: () => saveSettings({ textSize: Number(size.value) }) });
  live.push(() => { if (document.activeElement !== size || Number(size.value) === s().textSize) { size.value = String(s().textSize); out.textContent = s().textSize + "%"; } });

  const body = h("div", { class: "sets" },
    group("Promotions", toggle("mutePromos", "Mute promotional senders", "No alerts from senders ending in -P"), toggle("hidePromos", "Keep promotions out of All", "They stay in the Promotions tab")),
    smsOnly && group("On this phone",
      line("SMS permissions", "Manage SMS, SIM and contact access", () => native.smsPermissions()),
      line("OneInbox alerts", "Sound, vibration and lock screen", () => native.notificationSettings())),
    native && !smsOnly && group("Alerts",
      line("OneInbox alerts", "Sound, vibration and what shows on the lock screen", () => native.notificationSettings()),
      line("Turn off Google Messages alerts", "Otherwise you'll get two for every message", () => native.messagesNotificationSettings()),
      drawn(() => { const ok = native.batteryOk(); return [{ key: "b", sig: String(ok), make: () => (ok ? line("Background use is allowed", "OneInbox can stay connected") : line("Allow background use", "Without this, Android may delay new messages", () => native.batterySettings())) }]; })),
    group("Swiping a chat", choice("swipeRight", "Swipe right", SWIPES), choice("swipeLeft", "Swipe left", SWIPES)),
    group("Your tabs", drawn(() => s().categories.map((x) => ({ key: x.id, sig: JSON.stringify(x), make: () => line(x.name, `${x.chats.length} ${x.chats.length === 1 ? "chat" : "chats"}`, () => editTab(x)) }))), line("Add a tab", "", () => tabSheet([]))),
    group("Message text size", h("div", { class: "size" }, size, out), h("div", { class: "sample msg first last" }, h("div", { class: "bub" }, "Messages will be this size"))),
    group("Look", choice("theme", "Theme", THEMES)),
    group("SIMs", drawn(() => (sims().length ? sims().map((x) => ({ key: x.id, sig: JSON.stringify(x), make: () => line(x.carrier, [x.number, x.rcs ? "RCS on" : "SMS only"].filter(Boolean).join(" · ")) })) : [{ key: "-", sig: "", make: () => line("No SIM details yet") }]))),
    state.mode === "mock" && group("Try it out", mock("promo", "Promotion arrives"), mock("otp", "Bank code arrives"), mock("personal", "Friend texts"), mock("group", "Group message"), mock("offline", "Phone goes offline"), mock("online", "Phone comes back")),
    !smsOnly && group("Account", line(state.account), h("button", { class: "set bad", onclick: () => dialog("Sign out?", h("p", {}, "This unpairs OneInbox and deletes its saved sign-in. Your messages stay in Google Messages."),
      [["Cancel", () => {}], ["Sign out", () => { api("POST", "/api/signout").catch(complain("Couldn't sign out")); }, "bad"]]) }, h("span", {}, "Sign out"))));
  const head = heading(h("div", { class: "pill" }, iconButton("back", "Back", () => show(null))), null, body);
  head.title("Settings");
  const self = { name: "settings", head, el: h("div", { class: "page under" }, head.box), sync() { for (const fn of live) fn(); } };
  self.sync();
  requestAnimationFrame(head.follow);
  return self;
}

function editTab(x) {
  const rest = () => state.settings.categories;
  const save = () => { const name = box.value.trim(); if (!name) { box.focus(); return false; } saveSettings({ categories: rest().map((c) => (c.id === x.id ? { ...c, name } : c)) }); };
  const box = tabName(x.name, () => { if (save() !== false) closeLayer(); });
  dialog("Edit tab", h("div", { class: "line-in field" }, box), [
    ["Remove", () => { const before = rest(); saveSettings({ categories: before.filter((c) => c.id !== x.id) }).then((ok) => ok && toast("Tab removed. Its chats are still in All.", "Undo", () => saveSettings({ categories: before }))); }, "bad"],
    ["Cancel", () => {}], ["Save", save, "yes"]]);
}

// ---- live updates ----

function apply(ev) {
  if (ev.type === "state") {
    const before = state;
    state = ev.data;
    if (before && before.mode !== state.mode) reset();
    if (smsOnly && filter.sim && !simOf(filter.sim)) filter.sim = "";
    render();
  } else if (ev.type === "chats") {
    chats = ev.data;
    if (!state || !state.mode || !inbox) return;
    inbox.sync();
    if (page?.name === "chat") page.sync();
    if (pendingOpen && chatOf(pendingOpen)) { const id = pendingOpen; pendingOpen = ""; openChat(id); }
  } else if (ev.type === "message") gotMessage(ev.data);
}

function gotMessage(m) {
  if (!open || m.chatId !== open.id) return;
  const i = open.messages.findIndex((x) => x.id === m.id || (m.tmpId && x.tmpId === m.tmpId));
  if (m.deleted) { if (i >= 0) open.messages.splice(i, 1); }
  else if (i >= 0) open.messages[i] = m;
  else { open.messages.push(m); if (m.time >= Math.max(...open.messages.map((x) => x.time))) open.arrived = m.tmpId || m.id; }
  open.messages.sort((a, b) => a.time - b.time);
  paint();
  if (!m.fromMe && !document.hidden) markRead(open.id);
}

let smsRefreshTimer;
let smsRefreshing = null;
async function refreshSms() {
  if (smsRefreshing) return smsRefreshing;
  smsRefreshing = (async () => {
    const snapshot = await api("GET", "/api/sms/snapshot");
    apply({ type: "state", data: snapshot.state });
    apply({ type: "chats", data: snapshot.chats });
    if (open && !open.loading) {
      const chat = chatOf(open.id);
      if (chat?.unread && !document.hidden) markRead(open.id);
      loadMessages(false);
    }
  })();
  try {
    await smsRefreshing;
  } finally {
    smsRefreshing = null;
  }
}

window.oneInboxSmsRefresh = () => {
  clearTimeout(smsRefreshTimer);
  smsRefreshTimer = setTimeout(async () => {
    if (smsRefreshing) {
      window.oneInboxSmsRefresh();
      return;
    }
    try {
      await refreshSms();
    } catch (error) {
      if (!state) $("app").replaceChildren(h("div", { class: "empty" }, h("b", {}, "Couldn't open the SMS inbox"), error.message));
      else complain("Couldn't refresh SMS")(error);
    }
  }, 140);
};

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

tall = innerHeight; wide = innerWidth;
if (native && native.insets) { const [a, b] = native.insets().split(",").map(Number); oneInboxInsets(a || 0, b || 0); } else measure();
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", theme);
// Times such as "Yesterday" move on while the app stays open.
document.addEventListener("visibilitychange", () => { if (!document.hidden && inbox) inbox.sync(); });
render();
if (smsOnly) window.oneInboxSmsRefresh(); else listen();
