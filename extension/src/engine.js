/* The worker: keeps background tabs one step ahead of the click.
 *
 * Each site has at most one "lane": a muted background tab that the next click
 * can use. Hovering a link points the lane at that page. Clicking moves the tab
 * next to the terminal and shows it. From that moment it is an ordinary tab that
 * belongs to the user and Turbo never touches it again; a fresh lane is opened
 * for the next click.
 *
 * Rules this file must keep:
 *   1. Only tabs Turbo opened itself are ever navigated, moved or closed.
 *   2. Hovering never shows anything and never touches a tab the user has seen.
 *   3. If a lane cannot do better than a normal click, the click stays normal.
 *   4. A lane the user closes stays closed until they click that kind of link.
 *   5. No lanes without a terminal open.
 *   6. A site that answers with a bot check, or not at all, is left to ordinary
 *      clicks for a while.
 */
'use strict';
importScripts('links.js', 'receipts.js');

const L = self.TurboLinks;
const R = self.TurboReceipts;

const REFILL_MS = 1500;          // let the page the user just opened have the CPU
const TERMINAL_SETTLE_MS = 2500; // and the terminal, when it is starting up
const CLOSE_GRACE_MS = 8000;     // a refresh briefly looks like "no terminal"
const FRESH_MS = 2 * 60e3;       // older pages show old balances and replies
const PARK_REFRESH_MS = 45 * 60e3; // hours-old pages lose their session
const REST_MS = 2 * 60e3;        // after a refusal; doubles each time in a row
const REST_DOUBLINGS = 4;
const CHROME_PICKED_MS = 300;    // after a tab closes, Chrome chooses the next one itself
const ROUTE_ACK_MS = 600;
const MAX_HINTS_PER_MIN = 40;
const MAX_IGNORED = 2;           // then X must have changed: load its pages the ordinary way

/* lane: { tabId, phase, url, kind, id, bootMs, at, req, want }
 *   phase  'boot'  its parking page is still starting
 *          'idle'  parked, ready to go anywhere
 *          'load'  on its way to url
 *          'ready' url is fully loaded
 *   at     when it was last sent somewhere
 *   req    changes whenever an earlier instruction to it stops being valid
 */
let settings = { ...L.DEFAULTS };
let lanes = {};
let paused = {};   // families whose lane the user closed
let rests = {};    // families that refused or failed to load: { times, until }
let used = {};     // families the user has ever clicked
let ignored = 0;   // times in a row X did not move when asked
let seq = 0;

const opening = new Map();   // family -> promise, so two triggers never open two tabs
const showing = new Map();   // tabId -> what we need to time an open
const coldClicks = [];       // ordinary opens waiting for their tab to say hello
const leaveAlone = new Map(); // terminal tabId -> time until which its new tabs are the user's own doing
const tabClosedIn = new Map(); // windowId -> when a tab there last closed
let hints = [];

const hydrated = (async () => {
  // Content scripts read lane state directly, so a click can decide on the spot.
  await chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS' });
  const [local, session] = await Promise.all([
    chrome.storage.local.get(['settings', 'used', 'open']),
    chrome.storage.session.get(['lanes', 'paused', 'rests', 'ignored']),
  ]);
  settings = { ...L.DEFAULTS, ...local.settings };
  used = local.used || {};
  lanes = session.lanes || {};
  paused = session.paused || {};
  rests = session.rests || {};
  ignored = session.ignored || 0;
  if (!session.lanes) { await closeLeftovers(local.open); await publish(); }
})();

/** Save the lanes: for the pages, and for tidying up if we are cut short. */
const publish = () => Promise.all([
  chrome.storage.session.set({ lanes, paused, rests, ignored }),
  chrome.storage.local.set({ open: Object.fromEntries(Object.entries(lanes).map(([family, lane]) => [family, lane.tabId])) }),
]);
const laneOfTab = (tabId) => Object.keys(lanes).find((f) => lanes[f].tabId === tabId) || null;
const hostOf = (url) => { try { return new URL(url).hostname; } catch { return ''; } };
const isTerminal = (url) => L.TERMINAL_URLS.some((pattern) => url?.startsWith(pattern.slice(0, -1)));

/** Turbo was updated or switched off and on: its old background tabs are still
 * open and nobody is looking after them. After a browser restart tab numbers
 * change, so there the tab's own mark is used instead (see `hello`). */
async function closeLeftovers(open) {
  for (const [family, tabId] of Object.entries(open || {})) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (tab && !tab.active && !tab.pinned && L.familyOfHost(hostOf(tab.url)) === family) await chrome.tabs.remove(tabId).catch(() => {});
  }
}

const newLane = (tabId, target) => ({
  tabId, phase: target ? 'load' : 'boot', url: target?.url || null, kind: target?.kind || null, id: target?.id || null,
  bootMs: 0, at: Date.now(), req: ++seq, want: null,
});

/** Start a lane again from its parking page. */
async function park(family) {
  const lane = lanes[family];
  Object.assign(lane, { phase: 'boot', url: null, kind: null, id: null, at: Date.now(), req: ++seq, want: null });
  await publish();
  const { req } = lane;
  await go(lane.tabId, { url: L.FAMILIES[family].park }, () => lane.req === req, true);
}

/* ---------------------------------------------------------------- lanes */

function openLane(family, { target = null, near = null } = {}) {
  if (lanes[family] || opening.has(family) || !L.enabled(settings, family)) return opening.get(family);
  const job = (async () => {
    const url = target?.url || L.FAMILIES[family].park;
    const make = (extra) => chrome.tabs.create({ url, active: false, ...extra });
    // A terminal installed as an app has its own window that takes no tabs.
    const tab = await make(near ? { windowId: near.windowId } : {}).catch(() => make({}));
    lanes[family] = newLane(tab.id, target);
    await Promise.all([publish(), chrome.tabs.update(tab.id, { muted: true, autoDiscardable: false }).catch(() => {})]);
  })().catch(() => {}).finally(() => opening.delete(family));
  opening.set(family, job);
  return job;
}

async function closeLane(family) {
  const lane = lanes[family];
  if (!lane) return;
  delete lanes[family]; // first, so the removal below is not mistaken for the user's
  await publish();
  await chrome.tabs.remove(lane.tabId).catch(() => {});
}

const resting = (family) => (rests[family]?.until || 0) > Date.now();

/** The site said no, or the page never came. Asking again and again would only
 * make that worse, so let ordinary clicks have it for a while. */
async function rest(family) {
  const times = (rests[family]?.times || 0) + 1;
  rests[family] = { times, until: Date.now() + REST_MS * 2 ** Math.min(times - 1, REST_DOUBLINGS) };
  await publish();
  await closeLane(family);
}

/** A page of this site loaded properly: whatever was wrong is over. */
function working(family) {
  if (!rests[family]) return;
  delete rests[family];
  publish();
  tendIn(REFILL_MS);
}

const terminalTabs = async () => (await chrome.tabs.query({ url: L.TERMINAL_URLS })).filter((t) => !t.incognito);

/** Bring the set of lanes in line with what is open and switched on. */
async function tend() {
  await hydrated;
  await Promise.all(opening.values());
  for (const family of Object.keys(lanes)) if (!L.enabled(settings, family)) await closeLane(family);
  const terminals = settings.on ? await terminalTabs() : [];
  if (!terminals.length) {
    for (const family of Object.keys(lanes)) await closeLane(family);
    await chrome.alarms.clear('tend');
    return;
  }
  if (!await chrome.alarms.get('tend')) await chrome.alarms.create('tend', { periodInMinutes: 1 });
  if (!paused.x && !resting('x')) await openLane('x', { near: terminals.find((t) => t.active) || terminals[0] });
}

let tendTimer = 0;
let tendAt = Infinity;
function tendIn(ms) {
  const at = Date.now() + ms;
  if (tendTimer && tendAt <= at) return;
  clearTimeout(tendTimer);
  tendAt = at;
  tendTimer = setTimeout(() => { tendTimer = 0; tendAt = Infinity; tend().catch(() => {}); }, ms);
}

/** Point a tab at a page. Its own page does it when it can, because that is
 * faster on X and leaves nothing odd behind the Back button anywhere else. A
 * frozen or still-starting tab does not answer, and is simply navigated. */
async function go(tabId, target, stillWanted, reload = false) {
  const asked = await Promise.race([
    chrome.tabs.sendMessage(tabId, { type: 'route', target, reload: reload || ignored >= MAX_IGNORED }).then((r) => r?.ok === true, () => false),
    new Promise((r) => setTimeout(() => r(false), ROUTE_ACK_MS)),
  ]);
  if (!asked && stillWanted()) await chrome.tabs.update(tabId, { url: target.url }).catch(() => {});
}

/* ---------------------------------------------------------------- hover */

async function prepare(target, tab) {
  const { family } = target;
  if (!L.enabled(settings, family)) return;
  const lane = lanes[family];
  const now = Date.now();
  if (lane?.url && L.same(lane.url, target.url) && now - lane.at < FRESH_MS) return;

  hints = hints.filter((t) => now - t < 60e3);
  if (hints.length >= MAX_HINTS_PER_MIN) return;
  hints.push(now);

  if (!lane) {
    // Never open a tab for a site this person does not use.
    if (!paused[family] && !resting(family) && used[family]) await openLane(family, { target, near: tab });
    return;
  }
  if (lane.phase === 'boot') { lane.want = target; return; }
  aimAt(lane, target);
  const { req } = lane;
  publish();
  // The number, not the lane list: if this tab has been handed to the user for
  // this very page in the meantime, it still has to get there.
  await go(lane.tabId, target, () => lane.req === req);
}

const aimAt = (lane, target) => Object.assign(lane, { phase: 'load', url: target.url, kind: target.kind, id: target.id || null, at: Date.now(), req: ++seq });

/* ---------------------------------------------------------------- click */

async function open(target, tab, clickAt) {
  const { family } = target;
  noteUse(family);
  const lane = lanes[family];
  if (!L.enabled(settings, family) || !L.canOpen(lane, target)) return { ok: false };

  // Out of the lane first: from here on the tab is the user's, so no hover, no
  // cleanup and no second click can reach it.
  delete lanes[family];
  const how = lane.phase === 'ready' && L.same(lane.url, target.url) ? 'ready' : 'early';
  if (!lane.url || !L.same(lane.url, target.url)) {
    aimAt(lane, target);
    const { req } = lane;
    go(lane.tabId, target, () => lane.req === req);
  }
  showing.set(lane.tabId, { target, clickAt, how, bootMs: lane.bootMs });
  try {
    await show(lane.tabId, tab);
  } catch {
    // Chrome refuses while a tab is being dragged. Keep it for the next click.
    showing.delete(lane.tabId);
    if (!lanes[family]) lanes[family] = lane;
    await publish();
    return { ok: false };
  }
  chrome.tabs.sendMessage(lane.tabId, { type: 'shown?', target }).catch(() => {}); // mid-load pages ask for this in hello
  publish();
  tendIn(REFILL_MS);
  return { ok: true };
}

/** Put the tab where a normal new tab would have gone, and switch to it. */
async function show(tabId, from) {
  try {
    await chrome.tabs.move(tabId, { windowId: from.windowId, index: from.index + 1 });
    await chrome.tabs.update(tabId, { active: true, muted: false, openerTabId: from.id });
    if (from.groupId > -1) chrome.tabs.group({ groupId: from.groupId, tabIds: [tabId] }).catch(() => {});
  } catch {
    // The terminal is an app window, or closed mid-click: show the tab where it is.
    const tab = await chrome.tabs.update(tabId, { active: true, muted: false });
    await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
  }
  chrome.tabs.update(tabId, { autoDiscardable: true }).catch(() => {});
}

function noteUse(family) {
  if (paused[family]) { delete paused[family]; publish(); }
  if (!used[family]) { used[family] = true; chrome.storage.local.set({ used }); }
}

function noteCold(target, clickAt) {
  noteUse(target.family);
  coldClicks.push({ target, clickAt });
  if (coldClicks.length > 5) coldClicks.shift();
  tendIn(REFILL_MS);
}

/* ------------------------------------------------- messages from pages */

let writing = Promise.resolve();
function record(receipt) {
  writing = writing.then(async () => {
    const { receipts } = await chrome.storage.local.get('receipts');
    await chrome.storage.local.set({ receipts: R.add(receipts, receipt) });
  }).catch(() => {});
}

const handlers = {
  // --- from a terminal ---
  hint({ target }, tab) { return prepare(target, tab); },
  open({ target, clickAt }, tab) { return open(target, tab, clickAt); },
  cold({ target, clickAt }) { noteCold(target, clickAt); },
  native(_, tab) { leaveAlone.set(tab.id, Date.now() + 1000); },

  // --- from a destination ---
  /** Every page on a handled site asks once what it is. Almost always: nothing. */
  async hello({ url, marked }, tab) {
    await Promise.all(opening.values());
    const family = laneOfTab(tab.id);
    if (family) {
      const lane = lanes[family];
      return { role: 'lane', target: lane.url ? { family, kind: lane.kind, id: lane.id, url: lane.url } : null };
    }
    const opened = showing.get(tab.id);
    if (opened) return { role: 'shown', target: opened.target };
    // One of ours from before a restart, which nobody has looked at since.
    if (marked && !tab.active) { await chrome.tabs.remove(tab.id).catch(() => {}); return null; }
    const now = Date.now();
    const i = coldClicks.findIndex((c) => now - c.clickAt < 15e3 && L.same(c.target.url, url));
    if (i < 0) return null;
    const [cold] = coldClicks.splice(i, 1);
    showing.set(tab.id, { ...cold, how: 'cold', bootMs: 0 });
    return { role: 'shown', target: cold.target };
  },

  /** A lane finished loading something. */
  async ready({ ms, target, routed }, tab) {
    if (routed) ignored = 0;
    const family = laneOfTab(tab.id);
    if (!family) return;
    working(family);
    const lane = lanes[family];
    if (!target) {
      if (lane.phase !== 'boot') return;
      const { want } = lane;
      Object.assign(lane, { phase: 'idle', bootMs: ms, want: null });
      await publish();
      if (want) { const [from] = await terminalTabs(); if (from) await prepare(want, from); }
      return;
    }
    if (lane.phase !== 'load' || !L.same(lane.url, target.url)) return; // the cursor has moved on
    lane.phase = 'ready';
    await publish();
  },

  ignored() { ignored++; publish(); },

  /** A lane got a bot check or an error instead of its page. */
  refused(_, tab) { const family = laneOfTab(tab.id); return family && rest(family); },

  /** An opened page is on screen with its content. */
  shown({ at, ms, routed, skip, refused }, tab) {
    const o = showing.get(tab.id);
    if (!o) return null;
    showing.delete(tab.id);
    if (refused) return rest(o.target.family);
    if (skip) return null;
    working(o.target.family);
    const wait = Math.max(0, at - o.clickAt);
    // A page X moved to by itself still needed X to be started first.
    const load = o.how === 'cold' ? wait : ms + (routed ? o.bootMs : 0);
    record({ t: at, family: o.target.family, kind: o.target.kind, how: o.how, wait, load });
    return null;
  },
};

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  const handle = Object.hasOwn(handlers, message?.type) ? handlers[message.type] : null;
  if (!handle || !sender.tab || sender.id !== chrome.runtime.id) return false;
  (async () => {
    await hydrated;
    if (sender.tab.incognito) return null;
    // Never trust an address from a page: work it out again from scratch.
    if (message.target) {
      message.target = L.classify(message.target.url);
      if (!message.target) return null;
    }
    return handle(message, sender.tab);
  })().then((r) => reply(r ?? null), () => reply(null));
  return true;
});

/* --------------------------------------------------------- browser events */

/* Some buttons open their page from script, so there is no link to catch. The
 * new tab is caught here instead, and swapped for the lane if that is faster. */
chrome.tabs.onCreated.addListener(async (tab) => {
  await hydrated;
  if (!tab.openerTabId || !tab.active || tab.incognito) return;
  const target = L.classify(tab.pendingUrl || tab.url || '');
  if (!target || !L.canOpen(lanes[target.family], target)) return;
  if ((leaveAlone.get(tab.openerTabId) || 0) > Date.now()) return;
  const opener = await chrome.tabs.get(tab.openerTabId).catch(() => null);
  if (!opener || !isTerminal(opener.url)) return;
  const result = await open(target, opener, Date.now());
  if (result.ok) await chrome.tabs.remove(tab.id).catch(() => {});
});

chrome.tabs.onUpdated.addListener(async (tabId, change, tab) => {
  if (change.status !== 'complete') return;
  await hydrated;
  if (isTerminal(tab.url)) tendIn(TERMINAL_SETTLE_MS);
  const family = laneOfTab(tabId);
  if (family) await checkArrival(family, lanes[family]);
});

/** An error page, or one on another site, has none of our code to answer. Asked
 * twice, because the first time it may just be between two pages. */
async function checkArrival(family, lane) {
  const { req } = lane;
  for (const pause of [0, 1000]) {
    await new Promise((r) => setTimeout(r, pause));
    if (lanes[family] !== lane || lane.req !== req) return;
    if (await chrome.tabs.sendMessage(lane.tabId, { type: 'there?' }).then(() => true, () => false)) return;
  }
  const tab = await chrome.tabs.get(lane.tabId).catch(() => null);
  if (tab?.status === 'complete' && lanes[family] === lane && lane.req === req) await rest(family);
}

chrome.tabs.onRemoved.addListener(async (tabId, { windowId, isWindowClosing }) => {
  tabClosedIn.set(windowId, Date.now());
  await hydrated;
  showing.delete(tabId);
  leaveAlone.delete(tabId);
  const family = laneOfTab(tabId);
  if (family) {
    delete lanes[family];
    if (!isWindowClosing) paused[family] = true; // closing it is an instruction
    await publish();
  }
  if (Object.keys(lanes).length) tendIn(CLOSE_GRACE_MS);
});

chrome.tabs.onDetached.addListener((_, { oldWindowId }) => { tabClosedIn.set(oldWindowId, Date.now()); });

chrome.tabs.onActivated.addListener(async ({ tabId, windowId }) => {
  const chromePicked = Date.now() - (tabClosedIn.get(windowId) || 0) < CHROME_PICKED_MS;
  await hydrated;
  const family = laneOfTab(tabId);
  if (!family) return;
  if (chromePicked) {
    // The tab beside it was closed and Chrome moved here. Nobody asked for it.
    await closeLane(family);
    tendIn(REFILL_MS);
    return;
  }
  // The user went to a background tab on their own. It is theirs now.
  lanes[family].req = ++seq;
  delete lanes[family];
  paused[family] = true;
  await Promise.all([publish(), chrome.tabs.update(tabId, { muted: false, autoDiscardable: true }).catch(() => {})]);
});

chrome.alarms.onAlarm.addListener(async ({ name }) => {
  if (name !== 'tend') return;
  await hydrated;
  for (const [family, lane] of Object.entries(lanes)) {
    if (lanes[family] !== lane) continue; // clicked while we were busy with another
    const age = Date.now() - lane.at;
    if (lane.phase === 'boot' && age > FRESH_MS) await rest(family);
    else if (!L.FAMILIES[family].park) { if (age > FRESH_MS) await closeLane(family); }
    else if (age > (lane.url ? FRESH_MS : PARK_REFRESH_MS)) await park(family);
  }
  await tend();
});

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'local' || !changes.settings) return;
  await hydrated;
  settings = { ...L.DEFAULTS, ...changes.settings.newValue };
  paused = {}; rests = {}; // changing a switch is asking for a fresh start
  await publish();
  paintIcon();
  tend().catch(() => {});
});

function paintIcon() {
  const v = settings.on ? '' : '-off';
  chrome.action.setIcon({ path: { 16: `/icons/16${v}.png`, 32: `/icons/32${v}.png` } }).catch(() => {});
}

hydrated.then(() => { paintIcon(); tendIn(500); });
chrome.runtime.onStartup.addListener(() => {}); // wakes this worker with the browser

/* Work straight away in terminals that were already open when Turbo was installed. */
chrome.runtime.onInstalled.addListener(async () => {
  const { js } = chrome.runtime.getManifest().content_scripts[0];
  for (const tab of await chrome.tabs.query({ url: L.TERMINAL_URLS })) {
    if (!tab.discarded) chrome.scripting.executeScript({ target: { tabId: tab.id }, files: js }).catch(() => {});
  }
});
