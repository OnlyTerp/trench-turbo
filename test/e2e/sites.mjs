// Stand-ins for the real sites, served over HTTPS at their real addresses.
// They copy the behaviour that matters: an app that takes a while to start, a
// router that listens to history, data that arrives late, lists that never stop
// changing. Delays are close to what was measured on the live sites.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';

export const COIN = (n) => 'So1Coin' + String(n).padStart(2, '1').replace(/0/g, '2') + 'xxxxxxxxxxxxxxxxxxxxxxxxxxxxxpump';
export const POST = (n) => `https://x.com/dev${n}/status/21000000000000000${n}`;

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Each page is a function that runs in the browser.
const X_APP = async (cfg) => {
  await fetch('/slow?ms=' + cfg.boot);
  if (cfg.signedOut && location.pathname === '/home') {
    document.title = 'X. It’s what’s happening / X';
    document.getElementById('app').innerHTML = '<div>Happening now</div>';
    return;
  }
  const app = document.getElementById('app');
  let turn = 0;
  async function render() {
    const mine = ++turn;
    const path = location.pathname;
    await fetch('/slow?ms=' + cfg.data);
    if (mine !== turn) return;
    const post = /^\/(\w+)\/status\/(\d+)/.exec(path);
    const gone = path.includes('gone');
    const banned = path === '/banned';
    document.title = gone ? 'Post Not Found - X | 404 Error' : banned ? 'alon (@banned) / X' : post ? `(3) ${post[1]} on X: "post ${post[2]}" / X` : path === '/home' ? '(3) Home / X' : `${path.slice(1)} (@${path.slice(1)}) / X`;
    app.innerHTML = '<main>' + (gone ? '<p>This page does not exist</p>' : banned ? '<p>Account suspended</p>'
      : post ? `<article><a href="${path}">now</a><p>${post[2]}</p></article>` : '<article><p>timeline</p></article>') + '</main>';
  }
  if (!cfg.deafRouter) addEventListener('popstate', () => { window.routed = (window.routed || 0) + 1; render(); });
  render();
};

const TERMINAL_APP = async (cfg) => {
  await fetch('/slow?ms=' + cfg.boot);
  window.wallet = localStorage.getItem('wallet') || 'main';
  const app = document.getElementById('app');
  const rows = cfg.links.map(([id, href, extra]) => `<div class="row"><a id="${id}" href="${href}" ${extra || 'target="_blank" rel="noopener"'}>${id}</a></div>`).join('');
  let bought = 0;
  async function render() {
    if (/^\/(meme|trade)\//.test(location.pathname)) {
      const key = location.pathname.split('/').pop();
      await fetch('/slow?ms=' + cfg.data);
      document.title = `${key.slice(3, 9)} | chart`;
      app.innerHTML = `<h1 id="coin">${key}</h1><canvas></canvas><p id="wallet">${window.wallet}</p>`;
    } else {
      document.title = 'Pulse';
      app.innerHTML = rows + `<div class="row"><a href="${cfg.popup}" target="_blank"><span id="card">a whole row</span> <button id="buy">Buy</button></a></div>`
        + '<button id="popup">script open</button><p id="ticks"></p>';
      document.getElementById('buy').onclick = (e) => { e.preventDefault(); e.stopPropagation(); document.body.dataset.bought = ++bought; };
      document.getElementById('popup').onclick = () => window.open(cfg.popup, '_blank');
    }
  }
  addEventListener('popstate', render);
  document.addEventListener('click', (e) => {
    const a = e.target.closest?.('a[data-spa]');
    if (!a || e.ctrlKey) return;
    e.preventDefault();
    history.pushState({}, '', a.getAttribute('href'));
    render();
  });
  await render();
  setInterval(() => { const t = document.getElementById('ticks'); if (t) t.textContent = Math.random(); }, 50);
};

const PLAIN_PAGE = async (cfg) => {
  await fetch('/slow?ms=' + cfg.data);
  document.getElementById('app').innerHTML = '<h1>' + location.pathname + '</h1>';
  document.title = 'Token ' + location.pathname.slice(-6);
};

const html = (fn, cfg, title) => `<!doctype html><meta charset="utf-8"><title>${title}</title>
<style>body{background:#111;color:#eee;font:16px sans-serif}.row{padding:12px}a{color:#9cf;display:inline-block;padding:4px 10px}</style>
<div id="app"></div><script>(${fn})(${JSON.stringify(cfg)})</script>`;

export async function startSites(scratch, cfg = {}) {
  const key = path.join(scratch, 'key.pem');
  const crt = path.join(scratch, 'crt.pem');
  if (!fs.existsSync(crt)) {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '30', '-subj', '/CN=turbo-test', '-keyout', key, '-out', crt],
      { stdio: 'ignore', env: { ...process.env, MSYS_NO_PATHCONV: '1' } });
  }
  const state = { requests: [], deafRouter: false, signedOut: false, xBoot: 900, xData: 350, ...cfg };
  const links = [
    ['post1', POST(1)], ['post2', POST(2)], ['post3', POST(3)], ['gone', 'https://x.com/gone/status/2100000000000000099'],
    ['profile', 'https://x.com/alon'], ['banned', 'https://x.com/banned'], ['old', 'https://twitter.com/dev4/status/2100000000000000004'],
    ['scan1', 'https://solscan.io/token/' + COIN(1)], ['scan2', 'https://solscan.io/token/' + COIN(2)],
    ['other', 'https://example.test/'],
    ['coin1', '/meme/' + COIN(1), 'data-spa'], ['coin2', '/meme/' + COIN(2), 'data-spa'],
  ];
  const server = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(crt) }, async (req, res) => {
    const host = req.headers.host.split(':')[0];
    const url = new URL(req.url, 'https://' + host);
    if (url.pathname === '/slow') { await wait(+url.searchParams.get('ms')); res.end('{}'); return; }
    if (url.pathname === '/favicon.ico') { res.statusCode = 404; res.end(); return; }
    state.requests.push(host + url.pathname);
    if (state.drop === host) { req.socket.destroy(); return; }
    if (state.refuse === host) { res.statusCode = 403; res.setHeader('content-type', 'text/html'); res.end('<title>Attention Required! | Cloudflare</title><p>Are you a robot?'); return; }
    res.setHeader('content-type', 'text/html');
    await wait(60);
    if (host === 'x.com' || host === 'twitter.com') res.end(html(X_APP, { boot: state.xBoot, data: state.xData, deafRouter: state.deafRouter, signedOut: state.signedOut }, 'X'));
    else if (host === 'axiom.trade' || host === 'trade.padre.gg') res.end(html(TERMINAL_APP, { boot: 200, data: 300, links, popup: POST(7) }, 'Terminal'));
    else res.end(html(PLAIN_PAGE, { data: 700 }, host));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const hosts = ['x.com', 'twitter.com', 'axiom.trade', 'trade.padre.gg', 'solscan.io', 'pump.fun', 'dexscreener.com', 'gmgn.ai', 'example.test'];
  return {
    state,
    // Everything else resolves to nothing, so a test can never touch the internet.
    args: [`--host-resolver-rules=${hosts.map((h) => `MAP ${h}:443 127.0.0.1:${port}`).join(',')},MAP * ~NOTFOUND`, '--ignore-certificate-errors'],
    close: () => { server.closeAllConnections(); return new Promise((r) => server.close(r)); },
  };
}
