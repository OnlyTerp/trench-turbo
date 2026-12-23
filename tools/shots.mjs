// Pictures of the popup in each of its states, for looking at.
//   node tools/shots.mjs <output folder>
import fs from 'node:fs';
import path from 'node:path';
import { launch } from '../test/e2e/browser.mjs';
import { startSites } from '../test/e2e/sites.mjs';

const out = path.resolve(process.argv[2] || 'dist/shots');
fs.mkdirSync(out, { recursive: true });

const now = Date.now();
const receipts = [
  ['x', 'post', 'ready', 47, 1610], ['solscan', 'token', 'cold', 1710, 1710], ['x', 'post', 'ready', 61, 1480],
  ['pumpfun', 'coin', 'early', 420, 1890], ['x', 'profile', 'ready', 52, 1570], ['solscan', 'token', 'ready', 58, 1240],
  ['x', 'post', 'ready', 44, 1690], ['dexscreener', 'pair', 'ready', 73, 2050],
].map(([family, kind, how, wait, load], i) => ({ t: now + i, family, kind, how, wait, load }));
const lane = (tabId, phase) => ({ tabId, phase, url: null });

const STATES = {
  used: { local: { receipts }, session: { lanes: { x: lane(-1, 'idle') } } },
  one: { local: { receipts: receipts.slice(0, 1) }, session: { lanes: { x: lane(-1, 'idle'), solscan: lane(-2, 'ready') } } },
  off: { local: { receipts, settings: { on: false } }, session: {} },
  mixed: { local: { receipts, settings: { gmgn: false, dexscreener: false, coins: true } }, session: { lanes: { x: lane(-1, 'boot') } } },
  closed: { local: { receipts }, session: { paused: { x: true } } },
  first: { local: {}, session: { lanes: { x: lane(-1, 'idle') } } },
  empty: { local: {}, session: {}, terminal: false },
};

const sites = await startSites(out);
const b = await launch({ extension: path.resolve(import.meta.dirname, '../extension'), scratch: out, args: sites.args });
try {
  // The real worker would tidy these made-up states away while we look at them.
  await b.sw.evaluate(() => { tend = async () => {}; });
  const terminal = await b.open('https://axiom.trade/pulse');
  const page = await b.open(`chrome-extension://${b.sw.extensionId}/popup/popup.html`);
  await page.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 600, deviceScaleFactor: 2, mobile: false });
  const only = process.argv[3]?.split(',');
  for (const [name, s] of Object.entries(STATES)) {
    if (only && !only.includes(name)) continue;
    if (s.terminal === false) {
      await b.send('Target.closeTarget', { targetId: terminal.targetId });
      while ((await b.targets()).some((t) => t.targetId === terminal.targetId)) await b.sleep(50);
    }
    await b.sw.evaluate(async (v) => {
      await chrome.storage.local.clear(); await chrome.storage.session.clear();
      await chrome.storage.local.set(v.local); await chrome.storage.session.set(v.session);
      await new Promise((r) => setTimeout(r, 200));
    }, s);
    await page.send('Page.reload');
    await b.sleep(600);
    const height = await page.evaluate(async () => { await document.fonts.ready; return document.body.getBoundingClientRect().height; });
    const wide = await page.evaluate(() => document.documentElement.scrollWidth);
    const { data } = await page.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 360, height, scale: 1 }, captureBeyondViewport: true });
    fs.writeFileSync(path.join(out, name + '.png'), Buffer.from(data, 'base64'));
    console.log(name.padEnd(8), `${wide} x ${height}`, height > 600 ? 'TOO TALL (600 is the most Chrome allows)' : '');
  }
} finally {
  await b.close();
  await sites.close();
}
