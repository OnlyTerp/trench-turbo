# Trench Turbo

Links on [Axiom](https://axiom.trade) and [Terminal](https://trade.padre.gg) open already loaded.

It makes pages fast and does nothing else.

<img src="docs/popup.png" width="360" alt="The popup: a typical wait of 0.06 seconds, and a chart of recent pages that loaded before the click">

*Example numbers. Yours are measured on your own clicks.*

## What you get

You point at a link. Turbo loads that page in a muted background tab. You click, and the finished page is moved in next to your terminal.

| Link | What happens |
|---|---|
| X posts, profiles, communities | One X tab is kept open in the background and sent to the post you point at, without reloading |
| pump.fun, Solscan, DEX Screener, GMGN | Loaded in the background when you point at a link, once you have used that site at least once |

A small lime dot next to a link means its page is ready. The popup shows how long you really waited, measured on your own clicks.

## Install

1. Download the zip from the [latest release](https://github.com/OnlyTerp/trench-turbo/releases/latest) and unzip it somewhere it can stay. Chrome runs it from that folder.
2. Open `chrome://extensions` and switch on **Developer mode**.
3. Click **Load unpacked** and pick the folder.

It starts working right away, including in Axiom and Terminal tabs that are already open. Needs Chrome 123 or newer, or another browser built on it.

If you also run PaperTrench, switch off its Turbo mode so the two do not both open background tabs.

## Good to know

- **It is one extra tab.** Usually an X tab, muted, in the background. Close it and it stays closed until you next click an X link. It goes away with your last terminal tab.
- **A tab you have seen is yours.** Turbo never reuses, reloads or closes it.
- **Pages stay fresh.** One you pointed at more than two minutes ago is loaded again, so you do not see old balances.
- **When it cannot help, it stays out of the way.** The click is then an ordinary click. So are Ctrl, Shift and middle clicks, and any button inside a link.
- **It backs off.** If a site answers with a bot check, or does not load, Turbo leaves it to ordinary clicks for a few minutes, longer if it happens again.
- **Links you point at are really visited.** The site sees a page view, as if you had opened it. At most 40 a minute.

## Safety

This runs next to real money, so it does as little as possible:

- It adds no code to the terminal's own page, and never touches orders, keys, or wallet requests.
- It sends nothing anywhere. There is no server, no account and no tracking. Your times are stored on your computer, without addresses.
- Coin pages on Axiom and Terminal are left to the terminal. They can place orders, so Turbo never opens or shows one.

Permissions: `storage` for your switches and times, `alarms` to refresh and tidy up background tabs, `scripting` to start in terminals that were open before you installed it, and access to the eight sites above and nothing else.

## What has been tested

- The extension in a real Chromium: on Terminal's live front page, opening real pump.fun coins. Normal clicks took 1.5 and 1.7 s, clicks on a page Turbo had ready took 0.07 s both times. That is two tries, not a benchmark.
- Its X page script, on the real X, signed out: profiles, posts and a missing post, all without a reload.
- Every feature, on copies of the sites, with an automated browser.

Not yet tested signed in to Axiom, Terminal or X. If something is off there, please [open an issue](https://github.com/OnlyTerp/trench-turbo/issues).

## Working on it

```
npm test               # link matching, timing maths, cursor prediction
npm run test:browser   # the real extension in Chromium, against stand-in sites
npm run shots          # pictures of the popup in every state
npm run pack           # dist/trench-turbo-<version>.zip
```

There is nothing to build and nothing to install. The browser tests need Node 22, `openssl`, and a Chromium from Playwright (or set `TURBO_CHROMIUM`).

| File | Job |
|---|---|
| `src/engine.js` | Background tabs: open, aim, hand over, tidy up |
| `src/watch.js` | On the terminals: which link are you about to click? |
| `src/arrive.js` | On the pages: move without reloading, notice when loaded, time the wait |
| `src/links.js` | Which links count, and what they are |
| `src/aim.js` | Where the cursor is heading |
| `src/receipts.js` | Timing records |

Made by [OnlyTerp](https://x.com/onlyterp). MIT licence.
