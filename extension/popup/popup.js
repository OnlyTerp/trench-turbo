/* The popup: how fast your last opens were, and which links are sped up. */
'use strict';

const { FAMILIES, DEFAULTS, TERMINAL_URLS } = TurboLinks;
const $ = (id) => document.getElementById(id);
const ROWS = 6;

const state = { settings: { ...DEFAULTS }, receipts: [], lanes: {}, paused: {}, rests: {}, terminalOpen: true };

const seconds = (ms) => (ms / 1000).toFixed(ms < 9995 ? 2 : 1);
const list = (names) => names.join(', ').replace(/, ([^,]*)$/, ' and $1');

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

/** One line on what Turbo is doing at this moment. */
function status() {
  const { settings, lanes, paused, rests, terminalOpen } = state;
  if (!settings.on) return 'Off. Links open the normal way.';
  if (!terminalOpen) return 'Waiting for Axiom or Terminal';
  const open = Object.keys(FAMILIES).filter((family) => lanes[family]);
  const up = open.filter((family) => lanes[family].phase !== 'boot').map((family) => FAMILIES[family].label);
  if (up.length) return list(up) + (up.length > 1 ? ' are standing by' : ' is standing by');
  if (open.length) return 'Getting ' + list(open.map((family) => FAMILIES[family].label)) + ' ready';
  if (paused.x && settings.x) return 'X tab closed. Click an X link to resume.';
  const failed = Object.keys(FAMILIES).filter((family) => settings[family] && rests[family]?.until > Date.now());
  if (failed.length) return `${list(failed.map((family) => FAMILIES[family].label))} did not load. Trying again later.`;
  return 'On';
}

function renderSpeed() {
  const s = TurboReceipts.summary(state.receipts);
  $('speed').hidden = !s.count;
  $('start').hidden = !!s.count;
  if (!s.count) {
    $('go').hidden = state.terminalOpen;
    $('how').textContent = state.terminalOpen
      ? 'Click an X link on Axiom or Terminal. Your time shows up here.'
      : 'Turbo loads the link under your cursor in the background, so it is there when you click.';
    return;
  }
  $('wait').textContent = seconds(s.wait);
  $('says').textContent = s.count === 1 ? 'wait after your last click' : 'typical wait after you click';
  $('took').textContent = s.count === 1 ? `That page took ${seconds(s.load)} s to load.`
    : `Your last ${s.count} pages took about ${seconds(s.load)} s each to load.`;

  // One scale for both sides of the click, so the lengths can be compared.
  const rows = s.recent.slice(0, ROWS);
  const before = Math.max(...rows.map((r) => Math.max(0, r.load - r.wait)));
  const after = Math.max(...rows.map((r) => r.wait));
  const span = Math.max(before + after, 1);
  const click = Math.min(before / span, .94);
  const scale = Math.min(before ? click / before : Infinity, after ? (1 - click) / after : Infinity);
  $('speed').style.setProperty('--click', click);
  $('opens').replaceChildren(...rows.map((r) => {
    const row = el('li');
    const bar = el('div', 'bar');
    bar.style.setProperty('--before', Math.max(0, r.load - r.wait) * scale);
    bar.style.setProperty('--after', r.wait * scale);
    bar.append(el('i', 'past'), el('i', 'now'));
    row.title = `Took ${seconds(r.load)} s to load. You waited ${seconds(r.wait)} s.`;
    row.append(el('span', 'what', `${FAMILIES[r.family]?.label ?? r.family} ${r.kind}`), bar, el('span', 'took', seconds(r.wait)));
    return row;
  }));
}

function render() {
  const { settings } = state;
  document.body.classList.toggle('off', !settings.on);
  $('status').textContent = status();
  for (const key of ['on', 'dot']) $(key).setAttribute('aria-checked', settings[key]);
  for (const chip of $('chips').children) chip.setAttribute('aria-pressed', settings[chip.dataset.family]);
  renderSpeed();
}

function set(key, value) {
  state.settings = { ...state.settings, [key]: value };
  render(); // show the change now; the worker catches up
  chrome.storage.local.set({ settings: state.settings });
}

for (const [family, { label, what }] of Object.entries(FAMILIES)) {
  const chip = el('button', '', label);
  chip.dataset.family = family;
  chip.title = what;
  chip.addEventListener('click', () => set(family, !state.settings[family]));
  $('chips').append(chip);
}
for (const key of ['on', 'dot']) $(key).addEventListener('click', () => set(key, !state.settings[key]));
for (const button of $('go').children) button.addEventListener('click', () => chrome.tabs.create({ url: button.dataset.url }));

chrome.storage.onChanged.addListener((changes) => {
  for (const [key, { newValue }] of Object.entries(changes)) {
    if (key === 'settings') state.settings = { ...DEFAULTS, ...newValue };
    else if (key === 'receipts') state.receipts = newValue || [];
    else if (key === 'lanes' || key === 'paused' || key === 'rests') state[key] = newValue || {};
  }
  render();
});

(async () => {
  const [local, session, terminals] = await Promise.all([
    chrome.storage.local.get(['settings', 'receipts']),
    chrome.storage.session.get(['lanes', 'paused', 'rests']),
    chrome.tabs.query({ url: TERMINAL_URLS }),
  ]);
  state.settings = { ...DEFAULTS, ...local.settings };
  state.receipts = local.receipts || [];
  state.lanes = session.lanes || {};
  state.paused = session.paused || {};
  state.rests = session.rests || {};
  state.terminalOpen = terminals.length > 0;
  render();
  setTimeout(() => $('opens').classList.remove('play'), 600); // later updates just appear
})();
