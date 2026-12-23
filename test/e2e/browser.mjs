// A thin DevTools client that drives a real Chromium with the extension loaded.
//
// Playwright is deliberately not used here: it forces every page to report
// itself as visible, and hidden-versus-visible is the thing this extension is
// about. We only attach to targets we need to read, and never emulate focus.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function findChromium() {
  if (process.env.TURBO_CHROMIUM) return process.env.TURBO_CHROMIUM;
  const base = process.platform === 'win32'
    ? path.join(process.env.LOCALAPPDATA, 'ms-playwright')
    : path.join(os.homedir(), '.cache/ms-playwright');
  const dirs = fs.existsSync(base)
    ? fs.readdirSync(base).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => b.split('-')[1] - a.split('-')[1])
    : [];
  for (const d of dirs) {
    for (const file of ['chrome-win64/chrome.exe', 'chrome-linux64/chrome', 'chrome-linux/chrome']) {
      const exe = path.join(base, d, file);
      if (fs.existsSync(exe)) return exe;
    }
  }
  throw new Error('No Chromium found. Set TURBO_CHROMIUM to a Chromium or Chrome for Testing binary.');
}

export async function launch({ extension, args = [], scratch, headless = true }) {
  const profile = fs.mkdtempSync(path.join(scratch, 'profile-'));
  const child = spawn(findChromium(), [
    `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check',
    '--disable-search-engine-choice-screen', '--no-proxy-server',
    '--password-store=basic', '--window-size=1440,900', '--mute-audio',
    ...(headless ? ['--headless=new'] : []),
    ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
    ...(extension ? [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] : []),
    ...args, 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });

  const wsUrl = await new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error('Chromium did not start: ' + buf.slice(-400))), 20000);
    child.stderr.on('data', (d) => {
      buf += d;
      const m = /DevTools listening on (ws:\S+)/.exec(buf);
      if (m) { clearTimeout(timer); resolve(m[1]); }
    });
    child.on('exit', (c) => reject(new Error('Chromium exited early: ' + c)));
  });

  const ws = new WebSocket(wsUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let seq = 0;
  const waiting = new Map();
  const listeners = new Set();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id) {
      const w = waiting.get(m.id);
      waiting.delete(m.id);
      if (w) { clearTimeout(w.timer); m.error ? w.reject(new Error(w.method + ': ' + m.error.message)) : w.resolve(m.result); }
    } else for (const l of listeners) l(m);
  };
  const send = (method, params = {}, sessionId, timeoutMs = 60000) => new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => { waiting.delete(id); reject(new Error(method + ' timed out')); }, timeoutMs);
    waiting.set(id, { resolve, reject, method, timer });
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });

  const targets = async () => (await send('Target.getTargets')).targetInfos;
  const attach = async (targetId) => {
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const evaluate = async (fn, ...a) => {
      const expression = typeof fn === 'string' ? fn : `(${fn})(${a.map((x) => JSON.stringify(x)).join(',')})`;
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    };
    return { targetId, sessionId, evaluate, send: (m, p) => send(m, p, sessionId), detach: () => send('Target.detachFromTarget', { sessionId }) };
  };
  const waitTarget = async (pred, timeout = 10000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const t = (await targets()).find(pred);
      if (t) return t;
      await sleep(50);
    }
    throw new Error('Target not found');
  };

  let sw = null;
  if (extension) {
    // Chromium ships built-in extensions with workers of their own, so match on
    // the name in our manifest rather than taking the first worker we see.
    const want = JSON.parse(fs.readFileSync(path.join(extension, 'manifest.json'), 'utf8')).name;
    const end = Date.now() + 15000;
    while (!sw && Date.now() < end) {
      for (const t of (await targets()).filter((x) => x.type === 'service_worker' && x.url.startsWith('chrome-extension://'))) {
        // A worker that is still starting has no `chrome` yet; try again next lap.
        const s = await attach(t.targetId).catch(() => null);
        const name = s && await s.evaluate('globalThis.chrome?.runtime?.getManifest?.().name').catch(() => null);
        if (name === want) { sw = s; sw.extensionId = new URL(t.url).host; break; }
        if (s) await s.detach().catch(() => {});
      }
      if (!sw) await sleep(100);
    }
    if (!sw) { child.kill(); throw new Error('The extension worker never started'); }
  }

  return {
    sw, targets, attach, waitTarget, send, sleep,
    onEvent: (l) => { listeners.add(l); return () => listeners.delete(l); },
    async open(url, { active = true } = {}) {
      const { targetId } = await send('Target.createTarget', { url, background: !active });
      return attach(targetId);
    },
    async close() {
      try { await send('Browser.close', {}, undefined, 4000); } catch { /* already gone */ }
      await Promise.race([new Promise((r) => child.once('exit', r)), sleep(5000)]);
      if (child.exitCode === null) child.kill();
      for (let i = 0; i < 10; i++) {
        try { fs.rmSync(profile, { recursive: true, force: true }); break; } catch { await sleep(300); }
      }
    },
  };
}
