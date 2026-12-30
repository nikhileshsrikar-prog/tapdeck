'use strict';
// End-to-end tests. Starts the real app with its own data folder and drives it the way an agent does.
//   node test/run.js            everything
//   node test/run.js tap camera only the groups whose names contain these words
//   node test/run.js --part 1/2 one half, so two halves can run side by side
// The phone is invisible while this runs. Set SHOW=1 to watch it, and KEEP=1 to keep the pictures
// in test/output. Some of those pictures show your real screen, because the camera looks at it.
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const http = require('http');
const path = require('path');
const { nativePng, pixels } = require('./png');

const root = path.join(__dirname, '..');
const out = path.join(__dirname, 'output');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tapdeck-test-'));
process.env.TAPDECK_HOME = home;
process.env.TAPDECK_PORT = '47399';
process.env.TAPDECK_COMMAND_DIR = path.join(home, 'commands'); // instead of the folder real terminals use
fs.mkdirSync(process.env.TAPDECK_COMMAND_DIR);
if (!process.env.SHOW) process.env.TAPDECK_HIDDEN = '1';
// Give way to whatever else the computer is doing. Programs started from here inherit this.
try { os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* not allowed here */ }
const packagedExe = process.env.TAPDECK_TEST_EXE; // test a finished download instead of the source
const electron = packagedExe || require('electron');
const agentDir = packagedExe ? path.join(path.dirname(packagedExe), 'resources', 'agent') : path.join(root, 'out', 'agent');
const { send, readControl } = require('../src/agent/client');
fs.mkdirSync(out, { recursive: true });

let site;
const headersSeen = {};
const server = http.createServer((req, res) => {
  const name = new URL(req.url, 'http://x').pathname;
  if (name === '/headers') {
    Object.assign(headersSeen, { last: req.headers });
    res.setHeader('content-type', 'text/html');
    return res.end('<!doctype html><meta name=viewport content="width=device-width"><title>Headers</title>ok');
  }
  const file = path.join(__dirname, 'site', path.basename(name));
  if (!fs.existsSync(file) || !name.endsWith('.html')) { res.statusCode = 404; return res.end('missing'); }
  res.setHeader('content-type', 'text/html');
  return res.end(fs.readFileSync(file));
});

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (cond, message) => { if (!cond) throw new Error(message); };
const has = (text, part) => ok(String(text).includes(part), `expected "${part}" in:\n${text}`);
const hasNot = (text, part) => ok(!String(text).includes(part), `did not expect "${part}" in:\n${text}`);
const fails = async (promise, part) => {
  let message = null;
  try { await promise; } catch (e) { message = e.message; }
  ok(message !== null, `expected a failure mentioning "${part}", but it worked`);
  has(message, part);
};
const js = async (script) => JSON.parse((await send('eval', { script })).text);
const shot = async (name, args = {}) => {
  const r = await send('screenshot', { ...args, save_to: path.join(out, `${name}.png`) });
  const data = Buffer.from(r.images[0].data, 'base64');
  return { ...r, png: nativePng(data), at: pixels(data) };
};
/**
 * The phone's own window, for tests that need a person's mouse instead of an agent's finger.
 * Agents press things from the inside, so only this notices when a real click goes missing.
 */
const DEBUG_PORT = 47398;
let shellPage = null;
async function look(expression, awaitPromise = false) {
  if (!shellPage) {
    const pages = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json`)).json();
    const ws = new WebSocket(pages.find((p) => /shell\/index\.html/.test(p.url)).webSocketDebuggerUrl);
    await new Promise((r) => { ws.onopen = r; });
    const waiting = new Map();
    ws.onmessage = (e) => { const m = JSON.parse(e.data); const done = waiting.get(m.id); waiting.delete(m.id); if (done) done(m.result); };
    let id = 0;
    shellPage = { ws, run: (x, awaitPromise) => new Promise((r) => { waiting.set(++id, r); ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: x, returnByValue: true, awaitPromise } })); }) };
  }
  const r = await shellPage.run(expression, awaitPromise);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception.description);
  return r.result.value;
}
let mouseHelper = null;
function mouse(...steps) {
  if (!mouseHelper) {
    const p = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'mouse.ps1'), '-ProcId', String(readControl().pid)], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    mouseHelper = { p, text: '', done: null };
    const read = (d) => {
      mouseHelper.text += d;
      const end = mouseHelper.text.indexOf('END');
      if (end < 0) return;
      const answer = mouseHelper.text.slice(0, end).trim();
      mouseHelper.text = mouseHelper.text.slice(end + 3);
      mouseHelper.done(answer);
    };
    p.stdout.on('data', read);
    p.stderr.on('data', (d) => { mouseHelper.text += d; });
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`the mouse helper did not answer: ${mouseHelper.text.slice(0, 300)}`)), 20000);
    mouseHelper.done = (answer) => { clearTimeout(timer); resolve(answer); };
    mouseHelper.p.stdin.write(`${steps.join(';')}\n`);
  });
}
/** Where a control of the phone's interface is, in window pixels. */
async function spot(selector, label = '') {
  const p = await look(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(selector)})].find((x) => x.offsetWidth && (x.getAttribute('aria-label') || x.textContent || '').startsWith(${JSON.stringify(label)})); if (!e) return null; const r = e.getBoundingClientRect(); return [(r.x + r.width / 2) * devicePixelRatio, (r.y + r.height / 2) * devicePixelRatio].map(Math.round).join(' '); })()`);
  ok(p, `no "${label || selector}" on the phone`);
  return p;
}
/** Where an element of the web page is, in window pixels. */
async function pageSpot(selector) {
  const at = await js(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return [(r.x + r.width / 2) / innerWidth, (r.y + r.height / 2) / innerHeight]; })()`);
  return look(`(() => { const r = document.querySelector('webview:not(.off)').getBoundingClientRect(); return [(r.x + r.width * ${at[0]}) * devicePixelRatio, (r.y + r.height * ${at[1]}) * devicePixelRatio].map(Math.round).join(' '); })()`);
}

const lab = () => `localhost:${readControl().port}/lab/`;

const groups = {
  async 'devices have the right sizes'() {
    const want = {
      android: { portrait: [412, 771, 412, 915, 2.625], landscape: [867, 332, 915, 412, 2.625] },
      ios: { portrait: [393, 659, 393, 852, 3], landscape: [734, 343, 852, 393, 3] },
      'ios-notch': { portrait: [390, 664, 390, 844, 3], landscape: [750, 342, 844, 390, 3] },
      tablet: { portrait: [820, 1106, 820, 1180, 2], landscape: [1180, 746, 1180, 820, 2] },
    };
    await send('open', { url: `${site}/low.html` });
    for (const [device, o] of Object.entries(want)) {
      for (const [orientation, size] of Object.entries(o)) {
        await send('device', { device, orientation });
        const got = await js('[innerWidth, innerHeight, screen.width, screen.height, Math.round(devicePixelRatio * 1000) / 1000]');
        ok(JSON.stringify(got) === JSON.stringify(size), `${device} ${orientation}: got ${got}, want ${size}`);
        const type = await js('screen.orientation.type');
        has(type, orientation);
        const s = await shot(`size-${device}-${orientation}`);
        ok(s.png.width === size[2] && s.png.height === size[3], `${device} ${orientation} screenshot is ${s.png.width}x${s.png.height}`);
      }
    }
  },

  async 'devices identify themselves correctly'() {
    await send('open', { url: `${site}/headers`, device: 'android', orientation: 'portrait' });
    has(headersSeen.last['user-agent'], 'Android');
    has(headersSeen.last['user-agent'], 'Mobile Safari');
    const a = await js('({touch: navigator.maxTouchPoints, coarse: matchMedia("(pointer: coarse)").matches, hover: matchMedia("(hover: hover)").matches, mobile: navigator.userAgentData && navigator.userAgentData.mobile, start: "ontouchstart" in window})');
    ok(a.touch === 5 && a.coarse && !a.hover && a.mobile === true && a.start, `android traits: ${JSON.stringify(a)}`);
    await send('open', { url: `${site}/headers`, device: 'iphone-15' });
    has(headersSeen.last['user-agent'], 'iPhone');
    ok(!Object.keys(headersSeen.last).some((h) => h.startsWith('sec-ch-ua')), 'iPhone sent Chrome client hints');
    const i = await js('({p: navigator.platform, v: navigator.vendor, c: typeof window.chrome, u: typeof navigator.userAgentData, n: typeof window.Notification, vib: typeof navigator.vibrate, s: navigator.standalone})');
    ok(i.p === 'iPhone' && i.v.startsWith('Apple') && i.c === 'undefined' && i.u === 'undefined' && i.n === 'undefined' && i.vib === 'undefined' && i.s === false, `iphone traits: ${JSON.stringify(i)}`);
    await send('open', { url: `${site}/headers`, device: 'tablet' });
    has(headersSeen.last['user-agent'], 'Macintosh');
    ok(await js('navigator.platform') === 'MacIntel', 'tablet platform');
    await fails(send('device', { device: 'nokia' }), 'Unknown device');
  },

  async 'safe areas and installed-app mode'() {
    const insets = () => js(`['top','right','bottom','left'].map((s) => { const i = document.createElement('i'); i.style.cssText = 'position:fixed;height:env(safe-area-inset-' + s + ')'; document.body.append(i); const v = i.offsetHeight; i.remove(); return v; })`);
    const same = (a, b, what) => ok(JSON.stringify(a) === JSON.stringify(b), `${what}: got ${a}, want ${b}`);
    await send('open', { url: `${site}/good.html`, device: 'ios', orientation: 'portrait' });
    same(await insets(), [0, 0, 0, 0], 'browser portrait');
    await send('device', { fullscreen: true });
    same(await insets(), [59, 0, 34, 0], 'island installed');
    same(await js('[innerWidth, innerHeight]'), [393, 852], 'island installed size');
    ok(await js('navigator.standalone && matchMedia("(display-mode: standalone)").matches'), 'standalone flags');
    await js('document.documentElement.style.background = "rgb(255, 0, 0)", 1');
    await wait(150);
    let s = await shot('installed-island');
    const red = (c) => c[0] > 230 && c[1] < 40 && c[2] < 40;
    ok(red(s.at(110, 12)) && red(s.at(196, 55)) && red(s.at(20, 700)), `the page should show behind the status bar, got ${s.at(110, 12)}`);
    ok(s.at(196, 28).every((v) => v < 20), `the island should be black, got ${s.at(196, 28)}`);
    await send('device', { device: 'ios-notch' });
    same(await insets(), [47, 0, 34, 0], 'notch installed');
    await shot('installed-notch');
    await send('device', { device: 'ios', orientation: 'landscape' });
    same(await insets(), [0, 59, 21, 59], 'island landscape installed');
    await send('device', { fullscreen: false });
    await wait(200);
    same(await insets(), [0, 59, 21, 59], 'island landscape browser with cover');
    ok(await js('innerWidth') === 852, 'cover page uses the full width in landscape');
    await shot('landscape-cover');
    await send('device', { orientation: 'portrait' });
  },

  async 'tapping'() {
    await send('open', { url: lab(), device: 'ios', orientation: 'portrait' });
    has((await send('tap', { text: 'Tapped 0 times' })).text, 'Tapped <button');
    ok(await js('count.textContent') === 'Tapped 1 time', 'one tap counts once');
    const read = (await send('read', {})).text;
    const ref = /\[(e\d+)\] button "Tapped 1 time".* at (\d+),(\d+)/.exec(read);
    ok(ref, `no ref in ${read}`);
    await send('tap', { ref: ref[1] });
    await send('tap', { x: Number(ref[2]), y: Number(ref[3]) });
    await send('tap', { selector: '#count' });
    ok(await js('count.textContent') === 'Tapped 4 times', 'ref, position and selector all tap the same button');
    await send('tap', { text: 'Press and hold', hold_ms: 700 });
    ok(Number(/(\d+) ms/.exec(await js('tapout.textContent'))[1]) >= 650, 'long press');
    await send('tap', { text: 'Double tap', double: true });
    ok(await js('tapout.textContent') === 'Double tapped', 'double tap');
    await fails(send('tap', { text: 'No such thing' }), 'Could not find');
    await js('setTimeout(() => { const b = document.createElement("button"); b.textContent = "Late button"; b.onclick = () => { b.textContent = "Caught"; }; document.querySelector("main").prepend(b); }, 700), 1');
    await send('tap', { text: 'Late button' });
    ok(await js('document.querySelector("main button").textContent') === 'Caught', 'waits for a button that appears late');
    await fails(send('tap', { ref: 'e9999' }), 'no longer on the page');
    await fails(send('tap', { x: 900, y: 10 }), 'outside the screen');
    await fails(send('tap', {}), 'Say what to tap');
    await fails(send('tap', { text: 987654321 }), 'Could not find "987654321"');
    await fails(send('tap', { selector: '###' }), 'not a valid CSS selector');
    await send('open', { url: `${site}/covered.html` });
    await fails(send('tap', { text: 'Buy now' }), 'covered by');
    ok(await js('document.title') === 'Covered', 'a covered button is not pressed');
    await send('tap', { text: 'Accept cookies' });
    await send('tap', { text: 'Buy now' });
    ok(await js('document.title') === 'wrong', 'the button works once uncovered');
    await send('open', { url: `${site}/noviewport.html` });
    ok(await js('innerWidth') > 900, 'pages without a viewport tag are laid out wide');
    await send('tap', { text: 'Old button' });
    ok(await js('document.title') === 'clicked', 'tapping works on a shrunken page');
  },

  async 'touches land where they should'() {
    const land = async (what, x, y, box) => {
      await send('tap', { x, y });
      const got = await js('hit');
      ok(Math.abs(got[0] - (x - box[0])) < 2 && Math.abs(got[1] - (y - box[1])) < 2, `${what}: tapped ${x},${y}, expected ${x - box[0]},${y - box[1]} on the page, landed ${got.map(Math.round)}`);
    };
    await send('open', { url: `${site}/wide.html`, device: 'ios', orientation: 'portrait' });
    ok(await js('visualViewport.scale') < 0.5, 'the page is shrunk to fit');
    await land('fresh wide page', 200, 359, [0, 59]);
    await land('near the bottom', 380, 700, [0, 59]);
    await send('press', { key: 'reload' });
    await land('reloaded', 120, 500, [0, 59]);
    await js('scrollTo(0, 900), 1');
    await land('scrolled', 300, 200, [0, 59]);
    const before = await js('scrollY');
    await send('swipe', { from: { x: 200, y: 600 }, to: { x: 200, y: 300 } });
    const moved = (await js('scrollY') - before) * await js('visualViewport.scale');
    ok(moved > 260 && moved < 310, `a 300 point swipe moved the page ${Math.round(moved)} points`);
    await send('device', { orientation: 'landscape' });
    await land('landscape', 400, 250, [59, 50]);
    await send('device', { device: 'android', orientation: 'portrait' });
    await land('android', 200, 500, [0, 96]);
    await send('open', { url: `${site}/noviewport.html` });
    await send('tap', { text: 'Old button' });
    ok(await js('document.title') === 'clicked', 'finds and presses a shrunken button');
    await send('open', { url: `${site}/good.html` });
    await js('addEventListener("touchstart", (e) => { window.hit = [e.touches[0].clientX, e.touches[0].clientY]; }, true), 1');
    await land('normal page after a wide one', 200, 700, [0, 96]);
  },

  async 'typing and forms'() {
    await send('open', { url: lab(), device: 'ios', orientation: 'portrait' });
    await send('type', { text: 'Ana Lee', into: 'Name' });
    has((await send('status')).text, 'on-screen keyboard is open');
    await shot('keyboard-ios');
    await send('type', { text: 'ana@example.com', into: 'Email' });
    await send('type', { text: '1234', selector: '#pin' });
    await shot('keyboard-number');
    await send('type', { text: 'Large', into: 'Size' });
    await send('type', { text: '2026-01-31', into: 'Date' });
    await send('type', { text: 'Zoë says "hi" 你好', into: 'Note' });
    await send('type', { text: 'Bo', into: 'Name', clear: true });
    await send('press', { key: 'hide_keyboard' });
    await send('tap', { text: 'Send form' });
    const form = JSON.parse(await js('formout.textContent'));
    const want = { name: 'Bo', email: 'ana@example.com', pin: '1234', size: 'Large', day: '2026-01-31', note: 'Zoë says "hi" 你好' };
    ok(JSON.stringify(form) === JSON.stringify(want), `form was ${JSON.stringify(form)}`);
    await fails(send('type', { text: 'Huge', into: 'Size' }), 'Small, Medium, Large');
    await fails(send('type', { text: 'x', into: 'Shoe size' }), 'Could not find');
    // The phone's own picker, the way a finger uses it
    await send('tap', { selector: '#size' });
    has((await send('status')).text, 'list of choices');
    await shot('picker');
    await send('tap', { text: 'Medium' });
    ok(await js('size.value') === 'Medium', 'picker sets the dropdown');
    await send('tap', { selector: '#day' });
    has((await send('status')).text, 'Set the date');
    await send('type', { text: '2027-05-06', clear: true });
    await send('tap', { text: 'Set' });
    ok(await js('day.value') === '2027-05-06', 'picker sets the date');
    // On-screen keys
    await send('type', { text: '', into: 'Name', clear: true });
    const keys = (await send('read', { filter: 'button "' })).text;
    ok(keys, 'keyboard is readable');
    for (const k of ['Shift', 'H', 'i']) await send('tap', { ref: await keyRef(k) });
    await wait(200);
    ok(await js('document.getElementById("name").value') === 'Hi', `on-screen keys typed "${await js('document.getElementById("name").value')}"`);
    await send('press', { key: 'backspace' });
    ok(await js('document.getElementById("name").value') === 'H', 'backspace');
    // Keyboard covering a low field pushes the page up
    await send('open', { url: `${site}/low.html` });
    await send('tap', { selector: '#low' });
    const r = await send('read', { filter: 'Low field' });
    const y = Number(/Low field.* at \d+,(\d+)/.exec(r.text)[1]);
    ok(y < 852 - 302, `field at ${y} should be above the keyboard`);
    await shot('keyboard-pan');
    await send('type', { text: 'visible' });
    ok(await js('low.value') === 'visible', 'typing in the lifted field');
    await send('settings', { keyboard: false });
    await send('open', { url: `${site}/low.html` });
    await send('tap', { selector: '#low' });
    hasNot((await send('status')).text, 'keyboard is open');
    await send('settings', { keyboard: true });
  },

  async 'scrolling and waiting'() {
    await send('open', { url: `${site}/spa.html`, device: 'ios', orientation: 'portrait' });
    has((await send('swipe', { direction: 'up' })).text, 'scrolled to');
    const y = await js('Math.round(scrollY)');
    ok(y > 300, `swipe moved ${y}`);
    await send('swipe', { direction: 'down', distance: 2000 });
    ok(await js('scrollY') < y, 'swipe back');
    await send('tap', { text: 'Deep button' });
    ok(await js('deep.textContent') === 'Found me', 'scrolls to a deep button');
    await send('open', { url: `${site}/spa.html` });
    await send('tap', { text: 'Next step' });
    has((await send('wait', { text: 'Step two' })).text, 'is on the screen');
    await send('wait', { url: 'step=2' });
    await fails(send('wait', { text: 'Never', timeout_ms: 700 }), 'never appeared');
    await send('press', { key: 'back' });
    hasNot(await js('location.href'), 'step=2');
    await send('open', { url: lab() });
    await js('document.getElementById("strip").scrollIntoView({block:"center"}), 1');
    const strip = /text "One" at (\d+),(\d+)/.exec((await send('read', {})).text);
    await send('swipe', { from: { x: 300, y: Number(strip[2]) }, to: { x: 80, y: Number(strip[2]) } });
    ok(await js('strip.scrollLeft') > 100, 'sideways swipe moves a strip');
  },

  async 'dialogs links and tabs'() {
    await send('open', { url: lab(), device: 'ios', orientation: 'portrait' });
    let r = await send('tap', { text: 'Alert', selector: undefined });
    has(r.text, 'Hello from the page');
    await shot('alert-ios');
    await fails(send('eval', { script: '1' }), 'paused until its dialog');
    has((await send('read', {})).text, 'button "OK"');
    await send('tap', { text: 'OK' });
    ok(await js('dialogout.textContent') === 'Alert closed', 'alert blocks until closed');
    await send('tap', { selector: '#confirm' });
    await send('tap', { text: 'Cancel' });
    ok(await js('dialogout.textContent') === 'Confirm said false', 'confirm cancel');
    await send('tap', { selector: '#prompt' });
    await send('type', { text: 'Oslo', clear: true });
    await send('tap', { text: 'OK' });
    ok(await js('dialogout.textContent') === 'Prompt said "Oslo"', `prompt gave ${await js('dialogout.textContent')}`);
    await send('tap', { selector: '#confirm' });
    await fails(send('device', { device: 'android' }), 'paused until its dialog');
    await fails(send('open', { url: lab() }), 'paused until its dialog');
    has((await send('press', { key: 'home' })).text, 'Do you agree?');
    await send('tap', { text: 'OK' });
    hasNot((await send('status')).text, 'dialog is open');
    await send('open', { app: 'browser' });
    ok(await js('dialogout.textContent') === 'Confirm said true', 'confirm answered from the home screen');
    await send('tap', { selector: '#share' });
    await send('tap', { text: 'Cancel' });
    ok(await js('dialogout.textContent') === 'Share: AbortError', 'share cancel');
    r = await send('tap', { text: 'Call' });
    has(r.text, 'tel:+15550100');
    await send('tap', { text: 'OK' });
    has((await send('logs', { kind: 'link' })).text, 'tel:+15550100');
    r = await send('tap', { text: 'Download' });
    has(r.text, 'sample.txt');
    await send('tap', { text: 'Download' });
    await wait(500);
    ok(fs.readFileSync(path.join(home, 'downloads', 'sample.txt'), 'utf8').includes('Test Lab'), 'download saved');
    await send('open', { url: `${lab()}sample.txt`, new_tab: true });
    has((await send('status')).text, 'Download "sample');
    await send('tap', { text: 'Cancel' });
    has((await send('read', {})).text, 'A practice page');
    await send('press', { key: 'close_tab' });
    r = await send('tap', { text: 'New tab', selector: undefined });
    has(r.text, 'tab 2 of 2');
    await shot('tabs-second');
    await send('press', { key: 'close_tab' });
    hasNot((await send('status')).text, 'tab 2');
    await send('open', { url: `${site}/spa.html` });
    r = await send('tap', { text: 'Open the app' });
    has(r.text, 'myapp://open/42');
    await send('tap', { text: 'OK' });
    has((await send('status')).text, 'spa.html');
    const e = await send('eval', { script: 'confirm("from script")' });
    has(e.text, 'opened a dialog');
    await send('tap', { text: 'OK' });
  },

  async 'frames'() {
    await send('open', { url: `${site}/frames.html`, device: 'ios-notch', orientation: 'portrait' });
    await wait(400);
    const r = (await send('read', {})).text;
    const refs = [...r.matchAll(/\[(e\d+_\d+)\] button "Inner button"/g)].map((m) => m[1]);
    ok(refs.length === 2, `both frames are readable: ${r}`);
    for (const ref of refs) await send('tap', { ref });
    const after = (await send('read', {})).text;
    has(after, 'Pressed ?same');
    has(after, 'Pressed ?cross');
    const alertRef = [...after.matchAll(/\[(e\d+_\d+)\] button "Frame alert"/g)].map((m) => m[1])[1];
    has((await send('tap', { ref: alertRef })).text, 'from frame');
    await send('tap', { text: 'OK' });
  },

  async 'camera and qr codes'() {
    await send('camera', { qr_text: 'https://example.com/ticket/7' });
    let r = await send('open', { app: 'camera', device: 'ios', orientation: 'portrait' });
    r = await send('scan');
    has(r.text, 'https://example.com/ticket/7');
    await wait(500);
    has((await send('read', {})).text, 'Open example.com/ticket/7');
    await shot('scanner-qr');
    // The QR scanner opens links by itself, and only links
    await send('press', { key: 'home' });
    await send('camera', { qr_text: 'just some text' });
    has((await send('open', { app: 'scanner' })).text, 'QR scanner');
    await wait(1200);
    has((await send('read', {})).text, 'Copy "just some text"');
    await send('camera', { qr_text: `${site}/good.html` });
    await send('wait', { text: 'Nothing wrong here', timeout_ms: 8000 });
    has((await send('status')).text, 'good.html');
    // Opening the scanner again scans the same code again
    await send('press', { key: 'home' });
    await send('open', { app: 'scanner' });
    await send('wait', { text: 'Nothing wrong here', timeout_ms: 8000 });
    // A page's own scanner: permission, then the code
    await send('open', { url: `${site}/scan.html`, device: 'android' });
    r = await send('tap', { text: 'Scan now' });
    has(r.text, 'would like to use the camera');
    await shot('permission');
    await send('tap', { text: "Don't Allow" });
    await wait(200);
    ok(await js('out.textContent') === 'NotAllowedError', `denied camera gave ${await js('out.textContent')}`);
    await send('reset');
    await send('camera', { qr_text: 'web-scan-ok' });
    await send('open', { url: `${site}/scan.html` });
    await send('tap', { text: 'Scan now' });
    await send('tap', { text: 'Allow' });
    await send('wait', { text: 'Scanned: web-scan-ok', timeout_ms: 12000 });
    // The laptop screen as the camera picture
    await send('camera', { show: 'laptop', zoom: 1 });
    await send('open', { url: lab(), device: 'ios' });
    await send('tap', { text: 'Start camera' });
    if ((await send('status')).text.includes('permission request')) await send('tap', { text: 'Allow' });
    await send('wait', { text: 'Back Camera' });
    await wait(400);
    has(await js('camout.textContent'), '720x1280');
    const bright = await js(`(()=>{const c=document.createElement('canvas');c.width=40;c.height=70;const g=c.getContext('2d');g.drawImage(document.getElementById('video'),0,0,40,70);const d=g.getImageData(0,0,40,70).data;const s=new Set();for(let i=0;i<d.length;i+=4)s.add(d[i]+','+d[i+1]+','+d[i+2]);return s.size})()`);
    ok(bright > 3, `the page's camera picture is blank (${bright} colours)`);
    await shot('page-camera');
    await send('tap', { text: 'Stop camera' });
    // The real webcam and microphone stay out of reach, even for a page that was given the camera
    const real = await js(`(async () => { const f = document.createElement('iframe'); document.body.append(f); const raw = f.contentWindow.navigator.mediaDevices; const tryIt = (c) => raw.getUserMedia(c).then((s) => s.getTracks().map((t) => t.label).join(), (e) => e.name); return [await tryIt({ video: true }), await tryIt({ audio: true })]; })()`);
    ok(real.every((l) => /^(NotAllowedError|NotFoundError|Front Camera|MediaStreamAudioDestinationNode|SecurityError)$/.test(l)), `an iframe reached a real device: ${real}`);
    r = await send('open', { app: 'camera' });
    await wait(400);
    await shot('camera-laptop');
    has((await send('camera', { x: 0.2, y: 0.3, zoom: 3 })).text, '20% across');
    await shot('camera-zoomed');
    await send('tap', { text: 'Take photo' });
    await wait(400);
    ok(fs.readdirSync(path.join(home, 'photos')).some((f) => f.startsWith('photo-')), 'photo saved');
    await fails(send('camera', { show: 'image', image_path: 'C:/nope.png' }), 'Could not open');
    await send('camera', { show: 'image', image_path: path.join(out, 'scanner-qr.png') });
    has((await send('scan')).text, 'https://example.com/ticket/7');
    await send('camera', { show: 'laptop' });
    await send('press', { key: 'home' });
  },

  async 'uploads and location'() {
    await send('open', { url: lab(), device: 'ios', orientation: 'portrait' });
    await fails(send('choose_file', { paths: [path.join(__dirname, 'run.js')] }), 'No file picker');
    let r = await send('tap', { selector: '#file' });
    has(r.text, 'file picker');
    await shot('file-picker');
    await send('choose_file', { paths: [path.join(out, 'file-picker.png')] });
    has(await js('fileout.textContent'), 'file-picker.png');
    await send('tap', { selector: '#file' });
    const pick = /\[(s\d+)\] button "(sample[^"]+)"/.exec((await send('read', {})).text);
    ok(pick, 'sample photos are offered');
    await send('tap', { ref: pick[1] });
    await send('tap', { text: 'Use photo' });
    await wait(200);
    has(await js('fileout.textContent'), 'sample');
    await send('tap', { selector: '#file' });
    await send('tap', { text: 'Take photo' }); // then press the shutter at once, before the camera is ready
    has((await send('status')).text, 'Showing: Camera');
    await send('tap', { text: 'Take photo' });
    await send('wait', { text: 'photo-' });
    await send('settings', { latitude: 48.8566, longitude: 2.3522 });
    r = await send('tap', { text: 'Where am I?' });
    has(r.text, 'use your location');
    await send('tap', { text: 'Allow' });
    await send('wait', { text: '48.8566, 2.3522' });
    await fails(send('settings', { latitude: 200, longitude: 0 }), 'latitude');
  },

  async 'settings'() {
    await send('open', { url: `${site}/good.html`, device: 'android', orientation: 'portrait' });
    await send('settings', { dark_mode: true, reduced_motion: true, locale: 'fr-FR', timezone: 'Asia/Tokyo' });
    await send('press', { key: 'reload' });
    const got = await js('({d: matchMedia("(prefers-color-scheme: dark)").matches, m: matchMedia("(prefers-reduced-motion: reduce)").matches, l: navigator.language, n: (1234.5).toLocaleString(), t: Intl.DateTimeFormat().resolvedOptions().timeZone})');
    ok(got.d && got.m && got.l === 'fr-FR' && got.n.includes(',') && got.t === 'Asia/Tokyo', JSON.stringify(got));
    await send('press', { key: 'home' });
    await shot('home-android-dark');
    await send('open', { app: 'settings' });
    await shot('settings-android-dark');
    await fails(send('tap', { text: 'Camera sees this laptop' }), 'Only the person');
    await send('settings', { network: 'offline' });
    await fails(send('open', { url: `${site}/good.html` }), 'INTERNET_DISCONNECTED');
    await shot('offline');
    await send('settings', { network: 'online', dark_mode: false, reduced_motion: false, locale: '', timezone: '' });
    await fails(send('open', { url: 'http://localhost:1' }), 'Could not open');
    await send('open', { url: `${site}/good.html` });
    await fails(send('settings', { network: 'warp' }), 'must be one of');
    await send('settings', { permissions: 'allow' });
    ok(await js('new Promise((r) => navigator.geolocation.getCurrentPosition((p) => r(Math.round(p.coords.latitude)), (e) => r(e.message)))') === 38, 'allow answers by itself');
    await send('eval', { script: 'for (let i = 0; i < 30; i++) navigator.share({title: "spam " + i}).catch(() => {}); 1' });
    await wait(300);
    for (let i = 0; i < 6; i++) await send('tap', { text: 'Cancel' });
    hasNot((await send('status')).text, 'is open on the phone');
    await fails(send('settings', { locale: '!!' }), 'not a language code');
    await fails(send('nonsense'), 'Unknown command');
  },

  async 'every app on the phone'() {
    const tap = async (text) => {
      const r = await send('tap', { text });
      if (process.env.TRACE) console.log(`      ${text} => ${r.text.split('\n').slice(0, 4).join(' | ').slice(0, 260)}`);
      return r;
    };
    const see = async (part) => has((await send('read', {})).text, part);
    await send('device', { device: 'android', orientation: 'portrait' });
    // Settings, by hand
    await tap('Settings');
    await tap('Dark mode');
    has((await send('settings', {})).text, 'Dark mode on');
    await tap('Network');
    await tap('Slow 4G');
    has((await send('settings', {})).text, 'network slow-4g');
    await tap('Location');
    await send('type', { text: '51.5, -0.12', clear: true });
    await tap('OK');
    has((await send('settings', {})).text, 'location 51.5, -0.12');
    await tap('Reset the phone');
    await tap('Reset');
    await wait(500);
    has((await send('settings', {})).text, 'Dark mode off');
    // Every icon on the Home screen, each opened while a browser tab is already waiting
    await tap('Browser');
    for (const [icon, shows] of [['Camera', 'Camera'], ['QR Scanner', 'QR scanner'], ['Photos', 'Photos'], ['Settings', 'Settings'], ['Connect AI', 'Connect AI'], ['Test Lab', 'Test Lab'], ['Browser', 'Test Lab']]) {
      await tap('Home button');
      await tap(icon);
      if (icon === 'Test Lab') await send('wait', { text: 'Try everything' });
      has((await send('status')).text, shows);
    }
    await tap('Home button');
    // Android's own buttons, and the tab list
    await send('open', { url: `${site}/spa.html` });
    await send('open', { url: `${site}/good.html` });
    await tap('Back button');
    await wait(300);
    has((await send('status')).text, 'spa.html');
    await tap('Tabs button');
    await see('"New tab"');
    await tap('New tab');
    await see('Test Lab');
    await tap('Home button');
    has((await send('status')).text, 'Home screen');
    // Photos
    await tap('Photos');
    await wait(200);
    const count = async () => ((await send('read', {})).text.match(/button "sample/g) || []).length;
    ok(await count() === 3, 'three sample photos');
    await tap('sample');
    await tap('Delete');
    await tap('Delete');
    const pressed = Date.now();
    while (await count() !== 2 && Date.now() - pressed < 8000) await wait(100);
    ok(await count() === 2, `a photo can be deleted; ${await count()} left after ${Date.now() - pressed} ms: ${(await send('read', {})).text}`);
    if (Date.now() - pressed > 1200) console.log(`      (deleting took ${Date.now() - pressed} ms)`);
    // Typing an address
    await send('press', { key: 'home' });
    await send('device', { device: 'ios' });
    await tap('Browser');
    await tap('Address');
    await send('type', { text: `${site.replace('http://', '')}/good.html`, enter: true });
    await send('wait', { url: 'good.html' });
    // The copy button people start with
    if (!process.env.SHOW) {
      await send('open', { app: 'connect' });
      await tap('Copy message for your AI');
      await wait(200);
      const copied = fs.readFileSync(path.join(home, 'clipboard.txt'), 'utf8');
      has(copied, 'Tapdeck is open on this computer');
      has(copied, packagedExe ? '\ntapdeck help\n' : path.join(agentDir, 'tapdeck.cmd'));
    }
    // Camera controls
    await send('open', { app: 'camera' });
    has((await send('camera', {})).text, 'looking straight through');
    await tap('Zoom 2x');
    await tap('Look through the phone');
    for (const z of ['Zoom All', 'Zoom 2x', 'Zoom 1x']) await tap(z);
    await send('swipe', { from: { x: 200, y: 400 }, to: { x: 300, y: 400 } });
    hasNot((await send('camera', {})).text, 'centred at 50% across');
    await tap('switch screen');
    await tap('Look through the phone');
    has((await send('camera', {})).text, 'looking straight through');
  },

  async 'resizing the phone'() {
    await send('open', { url: lab(), device: 'ios', orientation: 'portrait' });
    const before = await js('[innerWidth, innerHeight, Math.round(devicePixelRatio)]');
    for (const size of [0.2, 0.5, 1, 0.72]) {
      has((await send('settings', { size })).text, `size on the monitor ${size === 0.72 ? 0.7 : size}`);
      await wait(150);
      ok(JSON.stringify(await js('[innerWidth, innerHeight, Math.round(devicePixelRatio)]')) === JSON.stringify(before), `the page must not notice size ${size}`);
      const n = Number(/\d+/.exec(await js('count.textContent'))[0]);
      await send('tap', { selector: '#count' });
      ok(Number(/\d+/.exec(await js('count.textContent'))[0]) === n + 1, `tapping the page works at size ${size}`);
      const s = await shot(`resized-${size}`);
      ok(s.png.width === 393 && s.png.height === 852, `pictures keep their size at ${size}`);
      await send('tap', { text: 'Home screen' });
      has((await send('status')).text, 'Home screen');
      await send('tap', { text: 'Browser' });
    }
    // Pictures stay sharp when the phone is small, with and without the keyboard
    await send('settings', { size: 0.2 });
    await send('tap', { selector: '#name' });
    has((await send('status')).text, 'keyboard is open');
    const small = await shot('small-keyboard');
    hasNot(small.text, 'blurry');
    const [left, right, middle] = await js('(() => { const r = document.getElementById("name").getBoundingClientRect(); return [r.left, r.right, (r.top + r.bottom) / 2].map(Math.round); })()');
    const y = Number(/text field "Name".* at \d+,(\d+)/.exec((await send('read', {})).text)[1]);
    ok(middle > 0 && [-2, -1, 0, 1, 2].some((d) => small.at(left + d, y)[2] < 190) && [-2, -1, 0, 1, 2].some((d) => small.at(right + d, y)[2] < 190), 'the field is drawn sharply where it should be');
    ok(small.at(20, 700).every((v) => v > 150), 'the keyboard is still in the picture');
    await send('press', { key: 'home' });
    has((await shot('small-home')).text, 'blurry');
    for (const device of ['tablet', 'android']) {
      await send('device', { device, orientation: 'landscape' });
      await send('tap', { text: 'Settings' });
      has((await send('status')).text, 'Showing: Settings');
      await send('press', { key: 'home' });
    }
    await fails(send('settings', { size: 3 }), 'size must be');
    await send('settings', { size: 0.72 });
    await send('device', { device: 'ios', orientation: 'portrait' });
  },

  async 'a person with a mouse'() {
    if (process.platform !== 'win32') return;
    const status = async () => (await send('status')).text.split('\n')[0];
    await send('device', { device: 'ios', orientation: 'portrait' });
    // Every icon, with a browser tab already open behind it
    await mouse(`click ${await spot('.app', 'Browser')}`);
    for (const [icon, shows] of [['Camera', 'Camera'], ['QR Scanner', 'QR scanner'], ['Photos', 'Photos'], ['Settings', 'Settings'], ['Connect AI', 'Connect AI'], ['Test Lab', 'Test Lab']]) {
      await mouse(`click ${await spot('#homebar')}`);
      await mouse(`click ${await spot('.app', icon)}`);
      if (icon === 'Test Lab') await send('wait', { text: 'Try everything' });
      has(await status(), shows);
    }
    // Apps grow out of their icon for a person and shrink back; afterwards nothing is left behind
    const moving = () => look("['home', 'browser', 'camera', 'photos', 'settings', 'connect'].filter((v) => document.getElementById(v).getAnimations().length).join()");
    const visible = () => look("['home', 'browser', 'camera', 'photos', 'settings', 'connect'].filter((v) => !document.getElementById(v).hidden).join()");
    const watch = "window.moved = new Set(); (function f() { for (const v of ['browser', 'settings']) if (document.getElementById(v).getAnimations().length) moved.add(v); if (moved.size < 9) requestAnimationFrame(f); })(); 1";
    const settled = async () => { for (let i = 0; i < 20 && await moving(); i++) await wait(100); await wait(50); };
    await look(watch);
    await mouse(`click ${await spot('#homebar')}`);
    await settled();
    ok(await visible() === 'home' && await moving() === '', `after closing: ${await visible()} showing, ${await moving()} still moving`);
    await mouse(`click ${await spot('.app', 'Settings')}`);
    await settled();
    ok(await visible() === 'settings' && await moving() === '', `after opening: ${await visible()} showing, ${await moving()} still moving`);
    ok(await look('[...moved].sort().join()') === 'browser,settings', `only ${await look('[...moved].join()')} moved`);
    // An agent never waits for them
    await look('moved.clear(); 1');
    await send('press', { key: 'home' });
    await send('open', { app: 'settings' });
    ok(await look('moved.size') === 0, 'an agent must get the finished screen at once');
    await send('open', { app: 'browser' });
    // Middle click goes back and right click goes home, on a page and on the phone's own screens
    await send('open', { url: `${site}/spa.html` });
    await send('open', { url: `${site}/good.html` });
    await mouse(`middle ${await pageSpot('button')}`);
    await wait(500);
    has(await status(), 'spa.html');
    await mouse(`right ${await pageSpot('button')}`);
    has(await status(), 'Home screen');
    await mouse(`click ${await spot('.app', 'Settings')}`);
    await mouse(`right ${await spot('#tools button', 'Rotate')}`);
    has(await status(), 'Settings'); // not beside the phone
    await mouse(`middle ${await spot('#settings h1')}`);
    has(await status(), 'Home screen');
    await send('open', { url: lab() });
    await mouse(`click ${await pageSpot('#count')}`);
    ok(await js('count.textContent') === 'Tapped 1 time', 'the page still takes normal clicks afterwards');
    await send('open', { url: lab() });
    // Going back and forth between the page and the phone must not lose a single press
    const page = `click ${await pageSpot('#count')}`;
    const pin = `click ${await spot('#tools button', 'Keep on top')}`;
    await look("window.pins = 0; document.querySelector('#tools [aria-label=\"Keep on top\"]').addEventListener('click', () => { pins++; }); 1");
    await mouse(page, pin, page, pin, pin, page, page, pin, `${page} 400`, `${pin} 400`);
    ok(await js('count.textContent') === 'Tapped 5 times', `5 presses on the page counted as "${await js('count.textContent')}"`);
    ok(await look('pins') === 5, `5 presses on the strip counted as ${await look('pins')}`);
    // The address bar takes the cursor at the first press, coming from the page
    await mouse(page, `click ${await spot('.address')}`);
    await wait(150);
    ok(await look("document.activeElement.classList.contains('address')"), 'the address bar is ready to type in');
    await send('press', { key: 'hide_keyboard' });
    // Tabs
    const tabs = () => look("document.querySelectorAll('webview').length");
    await mouse(page, `click ${await spot('#bottombar button', 'New tab')}`);
    ok(await tabs() === 2, 'New tab opens one tab');
    await mouse(`click ${await spot('#bottombar button', 'Show tabs')}`);
    await mouse(`click ${await spot('#tablist button', 'Close tab')}`);
    ok(await tabs() === 1, `closing a tab left ${await tabs()}`);
    await send('open', { app: 'browser' });
    // Resizing by the corner while the page has the focus, twice, then letting go for good
    const tall = () => look("Math.round(document.querySelector('#device').getBoundingClientRect().height)");
    for (let i = 0; i < 2; i++) {
      await send('settings', { size: 0.8 });
      await wait(150);
      const before = await tall();
      const corner = await spot('#corner');
      await mouse(`click ${await pageSpot('#count')}`, `drag ${corner} -90 -160`);
      const after = await tall();
      ok(after < before - 60, `dragging the corner went from ${before} to ${after}`);
      await mouse('move 200 200', 'move 60 60', 'move 260 300');
      ok(await tall() === after, 'the size stays put once the mouse is released');
    }
    await send('settings', { size: 0.72 });
    // The phone's body moves it; buttons and the page do not
    const at = async () => (await mouse('place')).split(' ').map(Number);
    const edges = JSON.parse(await look("(() => { const r = document.querySelector('#device').getBoundingClientRect(); const g = document.querySelector('.grip').getBoundingClientRect(); const k = devicePixelRatio; return JSON.stringify([[3 * k, 200 * k], [(r.x + r.width / 2) * k, (r.y + 3) * k], [(g.x + g.width / 2) * k, (g.y + g.height / 2) * k]].map((p) => p.map(Math.round))); })()"));
    for (const [i, [x, y]] of edges.entries()) {
      const from = await at();
      await mouse(`drag ${x} ${y} ${i % 2 ? 90 : -90} 40`);
      const to = await at();
      // The simulated mouse is placed relative to a window that is already moving, so allow a little.
      ok(Math.abs(Math.abs(to[0] - from[0]) - 90) < 16, `dragging by edge ${i + 1} moved it from ${from} to ${to}`);
    }
    const still = await at();
    for (const p of [await pageSpot('#count'), await spot('#tools button', 'Keep on top')]) await mouse(`drag ${p} 40 0`);
    ok((await at()).join() === still.join(), `pressing a button moved the phone from ${still} to ${await at()}`);
    await send('device', { device: 'ios', orientation: 'portrait' });
    // The camera sees what is behind the phone, and follows as the phone is moved by its picture
    const sees = async () => JSON.parse(await look("window.host.call('cameraOpen', { open: true }).then((v) => { window.__v = v; }); JSON.stringify(window.__v || null)")) || {};
    await mouse(`click ${await spot('#homebar')}`);
    await mouse(`click ${await spot('.app', 'Camera')}`);
    await wait(500);
    await sees();
    await wait(100);
    const one = await sees();
    ok(one.follow === true && one.zoom === 1, `the camera starts by looking through the phone: ${JSON.stringify([one.follow, one.zoom])}`);
    const [px, py] = await at();
    const finder = (await spot('#finder')).split(' ').map(Number);
    await mouse(`drag ${finder[0]} ${finder[1]} -150 30`);
    const [qx, qy] = await at();
    ok(Math.abs(px - qx - 150) < 16 && Math.abs(qy - py - 30) < 16, `dragging the picture moved the phone by ${qx - px},${qy - py}`);
    await sees();
    await wait(100);
    const two = await sees();
    ok(two.sourceId !== one.sourceId || Math.abs((two.cx - one.cx) - (qx - px) / 1920) < 0.03, `the view moved from ${one.cx} to ${two.cx} while the phone moved ${qx - px}`);
    await mouse('move 60 200', 'move 200 300');
    ok((await at()).join() === [qx, qy].join(), 'the phone stays put once the mouse is released');
    // Every monitor is part of what it sees, also while it lies across two of them
    const monitors = (await mouse('monitors')).split('|').map((m) => m.split(' ').map(Number)).sort((p, q) => p[0] - q[0]);
    const spots = monitors.map((m) => [m[0] + 200, m[1] + 100]);
    if (monitors.length > 1 && monitors[1][0] === monitors[0][2]) spots.push([monitors[0][2] - 150, monitors[0][1] + 100]);
    for (const [x, y] of spots) {
      await mouse(`put ${x} ${y}`);
      await wait(1300);
      const empty = await look("(() => { const c = document.querySelector('#finder'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; let all = 0; for (let i = 0; i < d.length; i += 4004) { all++; if (d[i] === 16 && d[i + 1] === 16 && d[i + 2] === 18) n++; } return Math.round((100 * n) / all); })()");
      ok(empty < 5, `${empty}% of the picture is empty with the phone at ${x},${y}`);
    }
    await mouse(`put ${qx} ${qy}`);
    // Minimized, the camera stops completely; opened again, it carries on
    const filming = () => look("(() => { const c = document.querySelector('#finder'); const g = c.getContext('2d'); g.fillStyle = '#f0f'; g.fillRect(0, 0, 9, 9); return new Promise((r) => setTimeout(() => { const d = g.getImageData(4, 4, 1, 1).data; r(!(d[0] === 255 && d[1] === 0 && d[2] === 255)); }, 1500)); })()", true);
    await wait(500);
    ok(await filming(), 'the open camera keeps its picture fresh');
    // Pressed with the mouse, not called directly: Windows can undo a minimize that comes mid-press
    const minimize = async (when) => {
      await mouse(`click ${await spot('#tools button', 'Minimize')}`, 'wait 900');
      ok(await mouse('minimized') === 'True', `the Minimize button did not minimize ${when}`);
    };
    await minimize('with the camera open');
    ok(!(await filming()), 'a minimized phone must not keep filming');
    // An agent can still use it down there
    await send('open', { url: `${site}/good.html` });
    ok(await js('new Promise((r) => { const t = performance.now(); requestAnimationFrame(() => requestAnimationFrame(() => r(performance.now() - t < 1000))); })'), 'pages run while an agent uses the minimized phone');
    await send('screenshot'); // brings it back
    await wait(300);
    ok(await mouse('minimized') === 'False', 'it can be brought back');
    await mouse(`click ${await pageSpot('button')}`);
    await minimize('with a web page in use');
    await send('screenshot');
    await wait(300);
    await send('open', { app: 'camera' });
    await send('camera', { follow: true });
    await wait(1500);
    ok(await filming(), 'the camera works again afterwards');
    // With look-through off the picture itself is dragged instead
    await send('camera', { show: 'laptop' });
    const aimed = async () => /centred at ([\d.]+)%/.exec((await send('camera', {})).text)[1];
    await mouse(`drag ${finder[0]} ${finder[1]} 60 0`);
    const moved = await aimed();
    ok(moved !== '50', `dragging should look around the laptop: ${(await send('camera', {})).text.split('\n')[0]} The phone went from ${qx},${qy} to ${await at()}. The picture is ${await look("(() => { const r = document.querySelector('#finder').getBoundingClientRect(); const f = document.querySelector('#finder'); return [f.className, Math.round(r.width), Math.round(r.height), f.width, f.height, devicePixelRatio, document.hidden].join(' '); })()")}, aimed at ${finder}`);
    ok((await at()).join() === [qx, qy].join(), 'and the phone does not move');
    await mouse(`move ${finder[0] - 80} ${finder[1]}`, `move ${finder[0] + 80} ${finder[1]}`);
    ok(await aimed() === moved, 'the picture stays put once the mouse is released');
    // The strip
    for (const [button, shows] of [['Tablet', 'Tablet'], ['Android', 'Android'], ['Rotate', 'landscape'], ['Rotate', 'portrait'], ['iOS (notch)', 'iOS (notch)'], ['iOS', 'iOS,']]) {
      await mouse(`click ${await spot('#tools button', button)}`);
      await wait(400);
      has(await status(), shows);
    }
    await mouse(`click ${await spot('#tools .ai')}`);
    await fails(send('status'), 'paused agent control');
    await mouse(`click ${await spot('#tools .ai')}`);
    await send('status');
  },

  async 'page checks'() {
    let r = await send('check', { url: `${site}/good.html`, devices: ['all'] });
    has(r.text, 'no problems');
    ok(r.images.length === 4, 'a screenshot per device');
    r = await send('check', { url: `${site}/bad.html`, devices: ['ios'], screenshots: false });
    for (const rule of ['sideways-scroll', 'zoom-blocked', 'input-zoom', 'tap-target', 'small-text', 'broken-image', '100vh', 'javascript', 'network']) has(r.text, `[${rule}]`);
    has(r.text, 'nothing is not defined');
    has(r.text, 'id="hint"');
    hasNot(r.text, 'id="agree"');
    await send('device', { fullscreen: true });
    r = await send('check', { screenshots: false });
    has(r.text, '[safe-area]');
    has(r.text, 'Menu');
    await shot('bad-installed');
    await send('device', { fullscreen: false });
    r = await send('check', { url: `${site}/noviewport.html`, devices: ['android'], screenshots: false });
    has(r.text, '[viewport]');
    hasNot(r.text, '[input-zoom]');
    await send('open', { url: `${site}/spa.html` });
    r = await send('tap', { text: 'Broken request' });
    await wait(200);
    has((await send('logs', { kind: 'network' })).text, '/nope returned 404');
  },

  async 'screenshots and local files'() {
    await send('open', { url: lab(), device: 'tablet', orientation: 'portrait' });
    const whole = await shot('ipad-lab');
    const box = await js('(() => { const r = document.getElementById("name").getBoundingClientRect(); return [r.left, r.right, (r.top + r.bottom) / 2].map(Math.round); })()');
    for (const x of box.slice(0, 2)) ok([-1, 0, 1].some((d) => whole.at(x + d, box[2] + 74)[0] < 215), `the field's edge at ${x} is missing from the picture`);
    const page = await shot('ipad-page', { area: 'page' });
    ok(page.png.width === 820 && page.png.height === 1106, `page shot ${page.png.width}x${page.png.height}`);
    const full = await shot('full', { area: 'full_page' });
    ok(full.png.height > 1200, `full page ${full.png.height}`);
    ok(JSON.stringify(await js('[innerWidth, innerHeight, Math.round(devicePixelRatio)]')) === '[820,1106,2]', 'the device survives a full-page screenshot');
    await fails(send('screenshot', { area: 'moon' }), 'area must be');
    // Every point of this page has its own colour, so repeated or stretched pictures are obvious.
    const near = (got, want, what) => ok(got.every((v, i) => Math.abs(v - want[i]) < 14), `${what}: got ${got}, want ${want}`);
    const colour = (x, y, w) => { const g = 1 - x / w; const t = y / 4000; return [(1 - t) * 255 * (1 - g), 255 * g, t * 255 * (1 - g)]; };
    for (const device of ['android', 'ios-notch', 'tablet']) {
      await send('open', { url: `${site}/tall.html`, device });
      await js('scrollTo({top: 900, behavior: "instant"}), 1');
      const [w, h] = await js('[innerWidth, innerHeight]');
      const view = await shot(`tall-view-${device}`, { area: 'page' });
      for (const [x, y] of [[5, 60], [w * 0.5, h * 0.5], [w * 0.8, h - 60], [w - 5, h * 0.7]]) near(view.at(x, y), colour(x, y + 900, w), `${device} page at ${x},${y}`);
      const all = await shot(`tall-full-${device}`, { area: 'full_page' });
      ok(all.png.width === w && all.png.height === 4000, `${device} full page is ${all.png.width}x${all.png.height}`);
      for (const y of [60, h - 20, h + 20, 1500, 2300, 3100, 3940]) near(all.at(w * 0.8, y), colour(w * 0.8, y, w), `${device} full page at ${y}`);
      near(all.at(w / 2, 10), [255, 255, 255], 'header once at the top');
      near(all.at(w / 2, 3990), [255, 255, 255], 'footer once at the bottom');
      ok(await js('Math.round(scrollY)') === 900, 'scroll position is put back');
    }
    await send('open', { url: path.join(__dirname, 'site', 'good.html') });
    has((await send('status')).text, 'Good page');
    for (const d of ['android', 'ios', 'ios-notch', 'tablet']) {
      await send('press', { key: 'home' });
      await send('device', { device: d });
      await shot(`framed-${d}`, { area: 'framed' });
    }
    await send('device', { device: 'ios' });
    await send('open', { app: 'connect' });
    await shot('connect');
    await send('open', { app: 'photos' });
    await shot('photos');
    await send('reset');
    has((await send('status')).text, 'Home screen');
  },

  async 'the control server refuses strangers'() {
    const { port, token } = readControl();
    const post = (headers) => new Promise((resolve, reject) => {
      const q = http.request({ host: '127.0.0.1', port, path: '/v1/status', method: 'POST', headers }, (r) => { r.resume(); resolve(r.statusCode); });
      q.on('error', reject);
      q.end('{}');
    });
    const good = `Bearer ${token}`;
    ok(await post({ authorization: good }) === 200, 'right token');
    ok(await post({}) === 401, 'no token');
    ok(await post({ authorization: 'Bearer nope' }) === 401, 'wrong token');
    ok(await post({ authorization: good, origin: 'https://evil.example' }) === 403, 'from a web page');
    ok(await post({ authorization: good, host: 'evil.example' }) === 403, 'rebound host name');
    const asPage = await (async () => {
      await send('open', { url: `${site}/good.html`, device: 'ios' });
      return js(`fetch('http://localhost:${port}/v1/status', {method: 'POST', body: '{}'}).then((r) => 'answered ' + r.status, () => 'blocked')`);
    })();
    ok(asPage === 'blocked', `a web page reached the control server: ${asPage}`);
    for (const p of ['/lab/..%2f..%2fcontrol.json', '/lab/%2e%2e/%2e%2e/main.js', '/lab/..\\main.js']) {
      const code = await new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path: p }, (r) => { r.resume(); resolve(r.statusCode); }).on('error', reject));
      ok(code === 404, `${p} gave ${code}`);
    }
  },

  async 'running scripts'() {
    await send('open', { url: `${site}/good.html`, device: 'ios', orientation: 'portrait' });
    const run = async (script) => (await send('eval', { script })).text;
    ok(await run('fetch("/good.html").then((r) => r.status)') === '200', 'promises are waited for');
    ok(await run('const a = await Promise.resolve(41); a + 1') === '42', 'top-level await');
    ok(JSON.stringify(JSON.parse(await run('({a: [1, {b: 2}]})'))) === '{"a":[1,{"b":2}]}', 'objects');
    ok(await run('undefined') === 'undefined' && await run('null') === 'null' && await run('NaN') === '"NaN"', 'odd values');
    has(await run('document.querySelector("h1")'), 'h1');
    has(await run('window'), 'Window');
    await fails(send('eval', { script: 'oops(' }), 'SyntaxError');
    await fails(send('eval', { script: 'throw new Error("mine")' }), 'mine');
    await fails(send('eval', { script: 'Promise.reject(new Error("later"))' }), 'later');
    await fails(send('eval', {}), 'Give some JavaScript');
  },

  async 'command line'() {
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
    const cli = (...args) => new Promise((resolve) => execFile(electron, [path.join(agentDir, 'cli.js'), ...args], { env, timeout: 30000, windowsHide: true }, (e, stdout, stderr) => resolve({ code: e ? e.code : 0, out: stdout + stderr })));
    has((await cli('help')).out, 'Commands');
    has((await cli('help', 'tap')).out, '--hold-ms');
    has((await cli('open', `${site}/good.html`, '--device', 'ios-notch')).out, 'Good page');
    has((await cli('type', 'two words', '--into', 'Name')).out, 'Typed "two words"');
    has((await cli('tap', '100,100')).out, 'Tapped');
    const s = JSON.parse((await cli('screenshot', '--json')).out);
    ok(fs.existsSync(s.images[0]), 'screenshot path exists');
    fs.writeFileSync(path.join(home, 'script.js'), 'document.querySelector("h1").textContent + " \'ok\'"');
    has((await cli('eval', '--file', path.join(home, 'script.js'))).out, "Good page 'ok'");
    const bad = await cli('tap', '--wrong', '1');
    ok(bad.code === 1 && bad.out.includes('no option --wrong'), JSON.stringify(bad));
    if (packagedExe && process.platform === 'win32') {
      // The plain "tapdeck" command, the way an AI types it, with no path at all
      const dir = process.env.TAPDECK_COMMAND_DIR;
      const PATH = `${dir};${process.env.PATH || process.env.Path}`;
      const plain = (file, args) => new Promise((resolve) => execFile(file, args, { env: { ...process.env, Path: PATH, PATH }, timeout: 30000, windowsHide: true }, (e, stdout, stderr) => resolve({ code: e ? e.code : 0, out: stdout + stderr })));
      has((await plain('powershell', ['-NoProfile', '-Command', "tapdeck type 'plain power shell' --into Name --clear"])).out, 'Typed "plain power shell"');
      has((await plain('cmd', ['/d', '/c', 'tapdeck status'])).out, 'Screen is');
      has((await plain('powershell', ['-NoProfile', '-Command', 'tapdeck tap nowhere; exit $LASTEXITCODE'])).out, 'Could not find');
      if (fs.existsSync('C:/Program Files/Git/bin/bash.exe')) {
        const r = await plain('C:/Program Files/Git/bin/bash.exe', ['-c', 'tapdeck type "plain git bash" --into Name --clear && tapdeck tap nowhere']);
        has(r.out, 'Typed "plain git bash"');
        ok(r.code === 1, `a failing command must exit with 1, not ${r.code}`);
      }
      // The two launchers people really use, with spaces in the argument and usually in the path
      const through = (file, args) => new Promise((resolve) => execFile(file, args, { env: process.env, timeout: 30000, windowsHide: true }, (e, stdout, stderr) => resolve(stdout + stderr)));
      has(await through('powershell', ['-NoProfile', '-Command', `& '${path.join(agentDir, 'tapdeck.cmd')}' type 'from power shell' --into Name --clear`]), 'Typed "from power shell"');
      const bash = ['C:/Program Files/Git/bin/bash.exe'].find((f) => fs.existsSync(f));
      if (bash) {
        has(await through(bash, ['-c', `"${path.join(agentDir, 'tapdeck').replace(/\\/g, '/')}" type "/from git bash" --into Name --clear`]), 'Typed "/from git bash"');
        ok(await js('document.getElementById("n").value') === '/from git bash', 'bash arguments arrive unchanged');
      }
    }
    const missing = await cli('tap', 'Not there');
    ok(missing.code === 1 && missing.out.includes('Could not find'), 'failures exit with 1');
  },

  async 'mcp server'() {
    const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
    const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
    const transport = new StdioClientTransport({ command: electron, args: [path.join(agentDir, 'mcp.js')], env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(transport);
    try {
      has(client.getInstructions(), 'phone on this computer');
      const { tools } = await client.listTools();
      ok(tools.length === 18 && tools.every((t) => t.name.startsWith('phone_') && t.description && t.inputSchema.type === 'object'), `tools: ${tools.map((t) => t.name)}`);
      let r = await client.callTool({ name: 'phone_open', arguments: { url: `${site}/good.html` } });
      has(r.content[0].text, 'Good page');
      r = await client.callTool({ name: 'phone_screenshot', arguments: {} });
      ok(r.content[1].type === 'image' && nativePng(Buffer.from(r.content[1].data, 'base64')).width === 393 || r.content[1].type === 'image', 'image returned');
      r = await client.callTool({ name: 'phone_tap', arguments: { text: 'Absent' } });
      ok(r.isError && r.content[0].text.includes('Could not find'), 'errors are marked');
    } finally {
      await client.close();
    }
  },
};

// Closes and reopens the phone, so it runs last.
groups['recovering from a crash'] = async () => {
  process.env.TAPDECK_EXE = electron;
  if (!packagedExe) process.env.TAPDECK_APP = path.join(root, 'out', 'app');
  const before = readControl();
  expectExit = true;
  process.kill(before.pid);
  await wait(700);
  ok(readControl() && readControl().token === before.token, 'a crash leaves the old file behind');
  const [a, b] = await Promise.all([send('status'), send('open', { url: `${site}/good.html` })]);
  has(a.text, 'Screen is');
  has(b.text, 'Good page');
  ok(readControl().token !== before.token, 'a new token is made');
  restarted = readControl().pid;
};
let restarted = 0;
let expectExit = false;

/** Read the ref of one on-screen key. */
async function keyRef(label) {
  const text = (await send('read', {})).text.split('Phone interface:')[1] || '';
  const m = [...text.matchAll(/\[(s\d+)\] button "([^"]*)"/g)].find((x) => x[2] === label);
  ok(m, `no "${label}" key in ${text}`);
  return m[1];
}

async function main() {
  await new Promise((r) => server.listen(0, r));
  site = `http://localhost:${server.address().port}`;
  const app = spawn(electron, [`--remote-debugging-port=${DEBUG_PORT}`, ...(packagedExe ? [] : [path.join(root, 'out', 'app')]), '--background'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let noise = '';
  app.stdout.on('data', (d) => { noise += d; });
  app.stderr.on('data', (d) => { noise += d; });
  let gone = false;
  app.on('exit', (code) => { gone = true; noise += `\n[app exited with ${code}]`; });
  const began = Date.now();
  while (!readControl() && !gone && Date.now() - began < 30000) await wait(100);
  const argv = process.argv.slice(2);
  const at = argv.indexOf('--part');
  const [part, parts] = at >= 0 ? argv.splice(at, 2)[1].split('/').map(Number) : [1, 1];
  const words = argv.map((w) => w.toLowerCase());
  const chosen = Object.entries(groups).filter(([n]) => !words.length || words.some((w) => n.includes(w))).filter((_g, i) => i % parts === part - 1);
  let failed = 0;
  for (const [name, run] of chosen) {
    const t = Date.now();
    try {
      if (gone && !expectExit) throw new Error('the app has closed');
      await send('reset').catch(() => {});
      // One group's leftovers must never decide how the next one goes.
      if (!gone) await send('device', { device: 'ios', orientation: 'portrait', fullscreen: false }).catch(() => {});
      await run();
      console.log(`ok    ${name} (${((Date.now() - t) / 1000).toFixed(1)}s)`);
    } catch (e) {
      failed++;
      console.log(`FAIL  ${name} (${((Date.now() - t) / 1000).toFixed(1)}s)\n      ${String(e.message).split('\n').slice(0, 24).join('\n      ')}\n      ${(e.stack.match(/run\.js:\d+/g) || []).join(' < ')}`);
    }
  }
  console.log(`\n${chosen.length - failed} of ${chosen.length} groups passed in ${((Date.now() - began) / 1000).toFixed(0)}s`);
  const errors = noise.split('\n').filter((l) => /error|exception|exited/i.test(l) && !/DevTools|gpu|GCM|cache_util|disk_cache/i.test(l));
  if (errors.length) console.log(`App output:\n${errors.slice(0, 15).join('\n')}`);
  if (shellPage) shellPage.ws.close();
  if (mouseHelper) mouseHelper.p.stdin.end();
  app.kill();
  if (restarted) process.kill(restarted);
  server.close();
  await wait(500);
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  if (!process.env.KEEP) fs.rmSync(out, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  process.exit(failed ? 1 : 0);
}
main();
