// The real extension in a real browser, against stand-in sites.
//   node --test test/e2e/turbo.e2e.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { launch } from './browser.mjs';
import { COIN, POST, startSites } from './sites.mjs';

const EXTENSION = path.resolve(import.meta.dirname, '../../extension');
const SCRATCH = process.env.TURBO_SCRATCH || path.join(os.tmpdir(), 'trench-turbo');
fs.mkdirSync(SCRATCH, { recursive: true });

let sites; let b; let page;
const HOME = 'https://axiom.trade/pulse';

const until = async (what, fn, ms = 15000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) assert.fail('Timed out waiting for: ' + what + '\n' + JSON.stringify(await world(), null, 1));
    await b.sleep(40);
  }
};
const world = () => b.sw.evaluate(async () => ({
  lanes: (await chrome.storage.session.get('lanes')).lanes || {},
  paused: (await chrome.storage.session.get('paused')).paused || {},
  rests: (await chrome.storage.session.get('rests')).rests || {},
  receipts: (await chrome.storage.local.get('receipts')).receipts || [],
  tabs: (await chrome.tabs.query({})).map((t) => ({ id: t.id, url: t.url || t.pendingUrl || '', title: t.title, active: t.active, index: t.index, muted: t.mutedInfo.muted, keep: !t.autoDiscardable })),
}));
const lane = async (family) => (await world()).lanes[family];
const active = async () => (await world()).tabs.find((t) => t.active);
const setSettings = (s) => b.sw.evaluate((v) => chrome.storage.local.set({ settings: v }), s);

const mouse = (type, p, extra = {}) => page.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'none', ...extra });
const at = (id) => page.evaluate((i) => { const r = document.getElementById(i).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, id);
const hover = async (id) => { const p = await at(id); await mouse('mouseMoved', { x: p.x + 1, y: p.y }); await mouse('mouseMoved', p); return p; };
const click = async (id, modifiers = 0) => {
  const p = await hover(id);
  await mouse('mousePressed', p, { button: 'left', buttons: 1, clickCount: 1, modifiers });
  await mouse('mouseReleased', p, { button: 'left', clickCount: 1, modifiers });
};
const rest = () => mouse('mouseMoved', { x: 900, y: 700 });
const xIdle = () => until('X tab parked', async () => (await lane('x'))?.phase === 'idle');

/** Clean slate: one Axiom tab, default settings, no history. */
async function fresh(settings = {}, x = {}) {
  await b.sw.evaluate(async (s) => {
    await chrome.storage.local.set({ settings: { on: false } });
    await new Promise((r) => setTimeout(r, 400));
    const tabs = await chrome.tabs.query({});
    const keep = await chrome.tabs.create({ url: 'about:blank' });
    await chrome.tabs.remove(tabs.map((t) => t.id));
    await new Promise((r) => setTimeout(r, 200));
    await chrome.storage.local.clear();
    await chrome.storage.local.set({ settings: s });
    used = {}; paused = {}; rests = {}; hints = []; ignored = 0; // worker globals
    return keep.id;
  }, settings);
  sites.state.requests.length = 0;
  Object.assign(sites.state, { deafRouter: false, signedOut: false, drop: null, refuse: null }, x);
  page = await b.open(HOME);
  await until('Axiom list', () => page.evaluate(() => !!document.getElementById('post1')));
  await b.sw.evaluate(() => tend()); // do not sit through the start-up delay in every test
  await xIdle();
}

before(async () => {
  sites = await startSites(SCRATCH);
  b = await launch({ extension: EXTENSION, scratch: SCRATCH, args: sites.args });
});
after(async () => { await b?.close(); await sites?.close(); });

describe('X links', () => {
  beforeEach(() => fresh());

  it('keeps exactly one muted X tab ready in the background', async () => {
    const w = await world();
    const x = w.tabs.filter((t) => t.url.startsWith('https://x.com'));
    assert.equal(x.length, 1);
    assert.equal(x[0].active, false);
    assert.equal(x[0].muted, true);
    assert.equal(x[0].keep, true, 'Chrome must not unload it');
    assert.equal((await active()).url, HOME);
  });

  it('has the post loaded before the click, then shows it next to the terminal', async () => {
    await hover('post1');
    await until('post loaded', async () => (await lane('x'))?.phase === 'ready');
    assert.equal((await active()).url, HOME, 'hovering shows nothing');
    await click('post1');
    const tab = await until('post on screen', async () => { const t = await active(); return t.url === POST(1) && t; });
    assert.match(tab.title, /post 21000000000000000/);
    const w = await world();
    assert.equal(tab.index, w.tabs.find((t) => t.url === HOME).index + 1);
    assert.equal(tab.muted, false);
    assert.equal(tab.keep, false);
    const [r] = await until('receipt', async () => { const { receipts } = await world(); return receipts.length && receipts; });
    assert.equal(r.how, 'ready');
    assert.ok(r.wait < 400, 'waited ' + r.wait);
    assert.ok(r.load > 1000, 'the page itself took ' + r.load);
    assert.equal(sites.state.requests.filter((u) => u.includes('/status/')).length, 0, 'moved without a reload');
    const shown = await b.attach((await b.targets()).find((t) => t.url === POST(1)).targetId);
    assert.equal(await shown.evaluate('history.length'), 1, 'nothing extra behind the Back button');
  });

  it('never changes a tab the user has seen', async () => {
    await hover('post1');
    await until('post loaded', async () => (await lane('x'))?.phase === 'ready');
    await click('post1');
    const seen = await until('shown', async () => { const t = await active(); return t.url === POST(1) && t; });
    await b.sw.evaluate(async () => { const [t] = await chrome.tabs.query({ url: 'https://axiom.trade/*' }); await chrome.tabs.update(t.id, { active: true }); });
    await xIdle();
    await hover('post2');
    await until('next post loaded', async () => (await lane('x'))?.url === POST(2) && (await lane('x')).phase === 'ready');
    const w = await world();
    assert.equal(w.tabs.find((t) => t.id === seen.id).url, POST(1));
    assert.notEqual(w.lanes.x.tabId, seen.id);
  });

  it('follows the cursor: the last link hovered wins', async () => {
    await hover('post1'); await b.sleep(180);
    await hover('post2'); await b.sleep(180);
    await hover('post3');
    await until('third post', async () => { const l = await lane('x'); return l.url === POST(3) && l.phase === 'ready'; });
    const l = await lane('x');
    const t = (await world()).tabs.find((v) => v.id === l.tabId);
    assert.equal(t.url, POST(3));
  });

  it('still helps when clicked before the page is done', async () => {
    await click('post2');
    await until('on screen', async () => (await active()).url === POST(2));
    const [r] = await until('receipt', async () => { const { receipts } = await world(); return receipts.length && receipts; });
    assert.equal(r.how, 'early');
    assert.ok(r.wait < 1200, 'waited ' + r.wait);
  });

  it('shows a deleted post as deleted, without retrying it', async () => {
    await hover('gone');
    await until('answer', async () => (await lane('x'))?.phase === 'ready');
    assert.equal(sites.state.requests.filter((u) => u.includes('gone')).length, 0);
  });

  it('shows a suspended profile as suspended', async () => {
    await hover('banned');
    await until('answer', async () => (await lane('x'))?.phase === 'ready', 3000);
  });

  it('is ready at once when the cursor comes back to a page it only brushed away from', async () => {
    await hover('post1');
    await until('first post', async () => (await lane('x'))?.phase === 'ready');
    // Straight after each other, before the second post has had time to load.
    await b.sw.evaluate(async (two, one) => {
      const [t] = await chrome.tabs.query({ url: 'https://axiom.trade/*' });
      const hint = (url) => prepare(TurboLinks.classify(url), t);
      await hint(two); await hint(one);
    }, POST(2), POST(1));
    await until('first post again', async () => { const l = await lane('x'); return l.url === POST(1) && l.phase === 'ready'; }, 3000);
    await click('post1');
    await until('on screen', async () => (await active()).url === POST(1));
    const shown = await b.attach((await b.targets()).find((t) => t.url === POST(1)).targetId);
    await shown.evaluate(() => { window.typed = 'a reply'; });
    await b.sleep(5600);
    assert.equal(await shown.evaluate(() => window.typed), 'a reply', 'not reloaded while being read');
    assert.equal(await shown.evaluate(() => document.querySelector('article p').textContent), '210000000000000001');
  });

  it('does not pass the second half of a double-click on to the page', async () => {
    await hover('post1');
    await until('post loaded', async () => (await lane('x'))?.phase === 'ready');
    const shown = await b.attach((await b.targets()).find((t) => t.url === POST(1)).targetId);
    await shown.evaluate(() => { window.presses = 0; document.addEventListener('click', () => { window.presses++; }); });
    await click('post1');
    await until('on screen', () => shown.evaluate(() => document.visibilityState === 'visible'));
    const press = async () => { for (const type of ['mousePressed', 'mouseReleased']) await shown.send('Input.dispatchMouseEvent', { type, x: 300, y: 300, button: 'left', clickCount: 1 }); };
    await press();
    assert.equal(await shown.evaluate(() => window.presses), 0);
    await b.sleep(400);
    await press();
    assert.equal(await shown.evaluate(() => window.presses), 1, 'and works normally right after');
  });

  it('handles profiles and old twitter.com links', async () => {
    await hover('profile');
    await until('profile', async () => (await lane('x'))?.phase === 'ready');
    await hover('old');
    await until('old link', async () => { const l = await lane('x'); return l.url === 'https://x.com/dev4/status/2100000000000000004' && l.phase === 'ready'; });
  });

  it('works signed out, where X has only a welcome page to park on', async () => {
    await fresh({}, { signedOut: true });
    await hover('post1');
    await until('post loaded', async () => (await lane('x'))?.phase === 'ready');
    await hover('post2');
    await until('next post loaded', async () => { const l = await lane('x'); return l.url === POST(2) && l.phase === 'ready'; });
    assert.equal(sites.state.requests.filter((u) => u.includes('/status/')).length, 1, 'one real load, then in place');
  });

  it('falls back to normal loads if X stops moving when asked', async () => {
    await fresh({}, { deafRouter: true });
    await hover('post1');
    await until('loaded after giving up', async () => (await lane('x'))?.phase === 'ready');
    assert.ok(sites.state.requests.includes('x.com/dev1/status/210000000000000001'));
    // Clicked straight away this time, so the wrong page is on screen until it notices.
    await rest(); await click('post2');
    await until('noticed quickly', () => sites.state.requests.includes('x.com/dev2/status/210000000000000002'), 4000);
    // Twice is enough: from now on it does not even ask.
    await b.sw.evaluate(async () => { const [t] = await chrome.tabs.query({ url: 'https://axiom.trade/*' }); await chrome.tabs.update(t.id, { active: true }); });
    await xIdle();
    await rest(); await hover('post3');
    await until('ordinary load at once', async () => (await lane('x'))?.phase === 'ready' && sites.state.requests.includes('x.com/dev3/status/210000000000000003'), 3500);
  });

  it('catches a post opened by a script instead of a link', async () => {
    await click('popup');
    await until('on screen', async () => (await active()).url === POST(7));
    await b.sleep(300);
    const w = await world();
    assert.equal(w.tabs.filter((t) => t.url === POST(7)).length, 1, 'one tab, not two');
    assert.equal(sites.state.requests.filter((u) => u.includes('/status/')).length <= 1, true);
  });

  it('leaves ctrl+click alone', async () => {
    const { tabId } = await lane('x');
    await click('post1', 2);
    await b.sleep(900);
    const w = await world();
    assert.equal(w.tabs.find((t) => t.active).url, HOME);
    assert.equal(w.lanes.x.tabId, tabId);
    assert.equal(w.tabs.filter((t) => t.url === POST(1) && t.id !== tabId).length, 1);
  });

  it('leaves links to other sites alone', async () => {
    await click('other');
    await until('opened normally', async () => (await b.targets()).some((t) => t.url.startsWith('https://example.test'))); // no permission there, so ask the browser
    assert.equal((await lane('x')).phase, 'idle');
  });
});

describe('background tabs', () => {
  beforeEach(() => fresh());

  it('stays closed when the user closes it, until they click an X link', async () => {
    const { tabId } = await lane('x');
    await b.sw.evaluate((id) => { const real = chrome.tabs.remove; return real(id); }, tabId);
    await until('paused', async () => (await world()).paused.x);
    await b.sw.evaluate(() => tend());
    assert.equal(await lane('x'), undefined);
    await rest();
    await click('post1');
    await until('opened normally', async () => (await active()).url === POST(1));
    await xIdle();
    const { receipts } = await until('timed as an ordinary open', async () => { const w = await world(); return w.receipts.length && w; });
    assert.equal(receipts[0].how, 'cold');
  });

  it('becomes the user\'s tab if they open it themselves', async () => {
    const { tabId } = await lane('x');
    await b.sw.evaluate((id) => chrome.tabs.update(id, { active: true }), tabId);
    await until('released', async () => !(await lane('x')));
    const t = (await world()).tabs.find((v) => v.id === tabId);
    assert.equal(t.muted, false);
  });

  it('goes away with the last terminal', async () => {
    await b.sw.evaluate(async () => {
      await chrome.tabs.create({ url: 'about:blank' });
      const [t] = await chrome.tabs.query({ url: 'https://axiom.trade/*' });
      await chrome.tabs.remove(t.id);
      await tend();
    });
    const w = await world();
    assert.deepEqual(w.lanes, {});
    assert.equal(w.tabs.filter((t) => t.url.startsWith('https://x.com')).length, 0);
  });

  it('is not left on screen when the terminal beside it is closed', async () => {
    const { tabId } = await lane('x');
    await b.sw.evaluate(async () => {
      const [t] = await chrome.tabs.query({ url: 'https://axiom.trade/*' });
      const all = await chrome.tabs.query({});
      await chrome.tabs.create({ url: 'about:blank', active: false, index: 0 });
      for (const other of all) if (other.id !== t.id && !(other.url || '').startsWith('https://x.com')) await chrome.tabs.remove(other.id);
      await chrome.tabs.remove(t.id);
    });
    await until('closed', async () => !(await world()).tabs.some((t) => t.id === tabId));
    assert.deepEqual((await world()).paused, {}, 'and not mistaken for a wish');
  });

  it('is tidied away if a restart leaves it behind, but the user\'s own X tab is not', async () => {
    const { tabId } = await lane('x');
    const mine = await b.sw.evaluate(async () => (await chrome.tabs.create({ url: 'https://x.com/home', active: false })).id);
    await b.sleep(1500);
    await b.sw.evaluate(async (ids) => { // what a restored browser looks like: tabs, but no memory of them
      lanes = {}; await chrome.storage.session.clear();
      for (const id of ids) await chrome.tabs.reload(id);
    }, [tabId, mine]);
    await until('leftover closed', async () => !(await world()).tabs.some((t) => t.id === tabId));
    await b.sleep(500);
    assert.ok((await world()).tabs.some((t) => t.id === mine));
  });

  it('starts again from home when its page gets old', async () => {
    await hover('post1');
    await until('post loaded', async () => (await lane('x'))?.phase === 'ready');
    await rest();
    await b.sw.evaluate(async () => { lanes.x.at -= 3 * 60e3; await chrome.alarms.create('tend', { when: Date.now() }); });
    await until('parked again', async () => { const l = await lane('x'); return l?.phase === 'idle' && !l.url; });
    const t = (await world()).tabs.find((v) => v.url === 'https://x.com/home');
    const shown = await b.attach((await b.targets()).find((v) => v.url === t.url).targetId);
    assert.equal(await shown.evaluate('history.length'), 1);
  });

  it('goes away when Turbo is switched off, and links are ordinary again', async () => {
    await setSettings({ on: false });
    await until('closed', async () => !Object.keys((await world()).lanes).length);
    await click('post1');
    await until('opened normally', async () => (await active()).url === POST(1));
    assert.ok(sites.state.requests.includes('x.com/dev1/status/210000000000000001'));
  });

  it('opens other sites in advance only once they have been used', async () => {
    await hover('scan1'); await b.sleep(600);
    assert.equal(await lane('solscan'), undefined, 'never used: hovering opens nothing');
    await click('scan1');
    await until('first open is ordinary', async () => (await active()).url.includes('solscan.io'));
    const [first] = await until('timed', async () => { const { receipts } = await world(); return receipts.length && receipts; });
    assert.equal(first.how, 'cold');
    assert.ok(first.wait > 700, 'counts until the data is there, not until the empty page is: ' + first.wait);
    await b.sw.evaluate(async () => { const [t] = await chrome.tabs.query({ url: 'https://axiom.trade/*' }); await chrome.tabs.update(t.id, { active: true }); });
    await rest(); await hover('scan2');
    await until('loaded ahead', async () => (await lane('solscan'))?.phase === 'ready');
    await click('scan2');
    await until('on screen', async () => (await active()).url.endsWith(COIN(2)));
    const { receipts } = await until('receipt', async () => { const w = await world(); return w.receipts.length === 2 && w; });
    assert.deepEqual(receipts.map((r) => r.how), ['cold', 'ready']);
    assert.ok(receipts[1].wait < receipts[0].wait / 2, JSON.stringify(receipts));
    await b.sw.evaluate(async () => { const [t] = await chrome.tabs.query({ url: 'https://axiom.trade/*' }); await chrome.tabs.update(t.id, { active: true }); });
    await rest(); await hover('scan1');
    await until('one loaded', async () => (await lane('solscan'))?.phase === 'ready');
    await rest(); await b.sleep(50); await hover('scan2');
    await until('then the other', async () => { const l = await lane('solscan'); return l.phase === 'ready' && l.url.endsWith(COIN(2)); });
    const { tabId } = await lane('solscan');
    assert.equal(await b.sw.evaluate(async (id) => (await chrome.scripting.executeScript({ target: { tabId: id }, func: () => history.length }))[0].result, tabId), 1, 'Back cannot lead to a page nobody saw');
  });

  it('leaves a site alone after a bot check, and never counts one as a page', async () => {
    const back = () => b.sw.evaluate(async () => { const [t] = await chrome.tabs.query({ url: 'https://axiom.trade/*' }); await chrome.tabs.update(t.id, { active: true }); });
    await click('scan1');
    await until('first open timed', async () => (await world()).receipts.length === 1);
    await back(); await rest();
    sites.state.refuse = 'solscan.io';
    await hover('scan2');
    await until('tried', async () => lane('solscan'));
    await b.sleep(3000);
    assert.notEqual((await lane('solscan'))?.phase, 'ready', 'a bot check is not a page: no dot');
    await until('gave up', async () => { const w = await world(); return !w.lanes.solscan && w.rests.solscan?.times === 1; }, 12000);
    assert.equal((await world()).paused.solscan, undefined);
    const asked = sites.state.requests.length;
    await rest(); await b.sleep(4100); await hover('scan2'); await b.sleep(800);
    assert.equal(sites.state.requests.length, asked, 'does not keep asking');
    await click('scan2');
    await until('ordinary click', async () => (await active()).url.endsWith(COIN(2)));
    await until('still refused', async () => (await world()).rests.solscan?.times === 2);
    assert.equal((await world()).receipts.length, 1, 'the check was not timed');
    sites.state.refuse = null;
    await back(); await click('scan1');
    await until('works again', async () => !(await world()).rests.solscan);
  });

  it('tries again later when X did not load', async () => {
    sites.state.drop = 'x.com';
    await setSettings({ x: false });
    await until('no X tab', async () => !(await lane('x')));
    await setSettings({ x: true });
    await until('gave up on the error page', async () => { const w = await world(); return !w.lanes.x && w.rests.x?.times === 1; });
    const w = await world();
    assert.equal(w.paused.x, undefined, 'not mistaken for the user closing it');
    assert.equal(w.tabs.length, 2, 'no error page left behind');
    await b.sw.evaluate(() => tend());
    assert.equal(await lane('x'), undefined, 'waits first');
    sites.state.drop = null;
    await b.sw.evaluate(() => { rests.x.until = 0; return tend(); });
    await xIdle();
    assert.equal((await world()).rests.x, undefined);
  });

  it('does not time an open the user walked away from', async () => {
    await click('scan1');
    await until('opened', async () => (await active()).url.includes('solscan.io'));
    await b.sw.evaluate(async () => { const [t] = await chrome.tabs.query({ url: 'https://axiom.trade/*' }); await chrome.tabs.update(t.id, { active: true }); });
    await b.sleep(2500);
    await b.sw.evaluate(async () => { const [t] = await chrome.tabs.query({ url: 'https://solscan.io/*' }); await chrome.tabs.update(t.id, { active: true }); });
    await b.sleep(1500);
    assert.deepEqual((await world()).receipts, []);
  });

  it('survives Chrome putting the worker to sleep between hover and click', async () => {
    await hover('post1');
    await until('post loaded', async () => (await lane('x'))?.phase === 'ready');
    const id = b.sw.extensionId;
    await b.send('Target.closeTarget', { targetId: b.sw.targetId }).catch(() => {});
    await b.sleep(500);
    await click('post1');
    const t = await b.waitTarget((x) => x.type === 'service_worker' && x.url.includes(id), 5000);
    b.sw = Object.assign(await b.attach(t.targetId), { extensionId: id });
    await until('on screen', async () => (await active()).url === POST(1));
    assert.equal(sites.state.requests.filter((u) => u.includes('/status/')).length, 0, 'the loaded tab was used');
  });
});

describe('the terminal itself', () => {
  beforeEach(() => fresh());

  it('keeps its own coin links: same tab, no background tab', async () => {
    await hover('coin1'); await b.sleep(500);
    await click('coin1');
    await until('same tab', async () => (await page.evaluate(() => document.getElementById('coin')?.textContent)) === COIN(1));
    const w = await world();
    assert.equal(w.tabs.filter((t) => t.url.includes('axiom')).length, 1);
    assert.deepEqual(Object.keys(w.lanes), ['x']);
  });

  it('keeps clicks on a button inside a link', async () => {
    await hover('card');
    await until('its page is loaded', async () => (await lane('x'))?.phase === 'ready');
    await click('buy');
    await b.sleep(400);
    assert.equal(await page.evaluate(() => document.body.dataset.bought), '1');
    assert.equal((await active()).url, HOME);
  });
});

describe('the popup', () => {
  const popup = async () => {
    const p = await b.open(`chrome-extension://${b.sw.extensionId}/popup/popup.html`);
    await until('popup drawn', () => p.evaluate(() => !!document.getElementById('status')?.textContent));
    return p;
  };
  const checked = (p, id) => p.evaluate((i) => document.getElementById(i).getAttribute('aria-checked'), id);
  const saved = () => b.sw.evaluate(async () => (await chrome.storage.local.get('settings')).settings);

  it('shows the time you waited', async () => {
    await fresh();
    await hover('post1');
    await until('post loaded', async () => (await lane('x'))?.phase === 'ready');
    await click('post1');
    const [r] = await until('receipt', async () => { const { receipts } = await world(); return receipts.length && receipts; });
    const p = await popup();
    assert.equal(await p.evaluate(() => document.getElementById('wait').textContent), (r.wait / 1000).toFixed(2));
    assert.equal(await p.evaluate(() => document.querySelectorAll('#opens li').length), 1);
    assert.equal(await p.evaluate(() => document.getElementById('start').hidden), true);
  });

  it('switches work by mouse and by keyboard, and take effect at once', async () => {
    await fresh();
    const p = await popup();
    const box = await p.evaluate(() => { const r = document.getElementById('on').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
    await p.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...box, button: 'left', buttons: 1, clickCount: 1 });
    await p.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...box, button: 'left', clickCount: 1 });
    assert.equal(await checked(p, 'on'), 'false');
    await until('background tab closed', async () => !(await lane('x')));
    const key = async (k, code, text) => {
      await p.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code: k === ' ' ? 'Space' : k, windowsVirtualKeyCode: code, ...(text ? { text } : {}) });
      await p.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k === ' ' ? 'Space' : k, windowsVirtualKeyCode: code });
    };
    await key(' ', 32, ' '); // still on the main switch
    assert.equal(await checked(p, 'on'), 'true');
    await key('Tab', 9);
    await key(' ', 32, ' ');
    await until('X switched off', async () => (await saved()).x === false);
    assert.equal(await p.evaluate(() => document.activeElement.getAttribute('aria-pressed')), 'false');
  });
});

describe('the page itself', () => {
  it('cannot tell Turbo is there, apart from the dot', async () => {
    await fresh();
    const seen = await page.evaluate(() => ({
      native: [window.fetch, window.open, XMLHttpRequest.prototype.send, WebSocket, history.pushState].every((f) => /\[native code\]/.test(Function.prototype.toString.call(f))),
      globals: Object.keys(window).filter((k) => /turbo/i.test(k)),
    }));
    assert.deepEqual(seen, { native: true, globals: [] });
  });
});
