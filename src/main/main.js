'use strict';
const { app, BrowserWindow, ipcMain, session, desktopCapturer, screen, nativeImage, clipboard, ClipboardItem, Menu, shell: osShell } = require('electron');
const fs = require('fs');
const net = require('net');
const path = require('path');
const QRCode = require('qrcode');
const { DEVICES, resolveDevice, layoutFor, publicDevices } = require('./devices');
const { Guest, sleep } = require('./guest');
const { startControl } = require('./control');
const { createCommands } = require('./commands');
const { installCommand } = require('./command');
const { HOME, describeConnection } = require('../agent/paths');

const SHELL_DIR = path.join(__dirname, 'shell');
const PARTITION = 'persist:phone';
const DEFAULT_LOCATION = { latitude: 37.7749, longitude: -122.4194 };
const DEFAULTS = {
  device: 'ios',
  orientation: 'portrait',
  darkMode: false,
  reducedMotion: false,
  network: 'online',
  location: DEFAULT_LOCATION,
  locale: '',
  timezone: '',
  keyboard: true,
  permissions: 'ask',
  laptopCamera: true,
  onTop: true,
  size: 0.72,
};

// Runs everything without showing it: the window is invisible, clicks go straight through it,
// and it leaves the real clipboard alone. The tests use this so they never get in anyone's way.
// Set it to 1 for that, or to 2 to keep the window's normal focus behaviour so it can be tested.
const HIDDEN = /^[12]$/.test(process.env.TAPDECK_HIDDEN || '');
const INERT = process.env.TAPDECK_HIDDEN === '1';

app.setName('Tapdeck');
fs.mkdirSync(HOME, { recursive: true });
app.setPath('userData', path.join(HOME, 'data'));
// Keep drawing while other windows cover the phone, so an agent's screenshots are never stale.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
Menu.setApplicationMenu(null);

const dirs = {
  photos: path.join(HOME, 'photos'),
  shots: path.join(HOME, 'screenshots'),
  downloads: path.join(HOME, 'downloads'),
};
for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });

const SETTINGS_FILE = path.join(HOME, 'settings.json');
const settings = { ...DEFAULTS };
try {
  const saved = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
  for (const k of Object.keys(DEFAULTS)) if (saved[k] !== undefined && typeof saved[k] === typeof DEFAULTS[k]) settings[k] = saved[k];
  if (!DEVICES[settings.device]) settings.device = DEFAULTS.device;
} catch {
  // First run, or an unreadable file: start from the defaults.
}
// Test conditions an agent left behind should never surprise someone on the next launch.
settings.network = 'online';
settings.permissions = 'ask';
const saveSettings = () => fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2));

let win = null;
let state = { view: 'home', tabs: [], activeTab: null, sheet: null, keyboard: false, device: settings.device, orientation: settings.orientation, standalone: false };
let paused = false;
let control = null;
let shellReady;
const whenShellReady = new Promise((r) => { shellReady = r; });
const guests = new Map(); // webContents id -> Guest
const byTab = new Map(); // tab id -> Guest
const tabWaiters = new Map();
const grants = new Map(); // "origin|kind" -> 'allow' | 'deny'
const camera = { source: 'laptop', displayId: null, zoom: 1, cx: 0.5, cy: 0.5, follow: true, image: '', imageId: 0, label: '' };
let cameraOpenInShell = false;
let phoneBox = null; // where the phone's screen sits inside the window
let pendingChooser = null;

// ---------------------------------------------------------------- shell RPC

let rpcId = 0;
const rpcWaiting = new Map();
function rpc(method, args = {}, timeout = 10000) {
  if (!win || win.isDestroyed()) return Promise.reject(new Error('The phone window is closed.'));
  return new Promise((resolve, reject) => {
    const id = ++rpcId;
    const timer = timeout ? setTimeout(() => { rpcWaiting.delete(id); reject(new Error(`The phone did not finish "${method}" in time.`)); }, timeout) : null;
    rpcWaiting.set(id, { resolve, reject, timer });
    win.webContents.send('shell:rpc', { id, method, args });
  });
}
ipcMain.on('shell:rpc-reply', (e, { id, ok, value, error }) => {
  if (!win || e.sender !== win.webContents) return;
  const w = rpcWaiting.get(id);
  if (!w) return;
  rpcWaiting.delete(id);
  clearTimeout(w.timer);
  if (ok) w.resolve(value);
  else w.reject(new Error(error));
});
let waitingAnswers = 0;
/** Show a dialog on the phone. A page that opens dialogs endlessly gets the extras cancelled. */
async function ask(spec) {
  if (waitingAnswers >= 6) throw new Error('Too many dialogs are open.');
  waitingAnswers++;
  try {
    return await rpc('ask', spec, 0);
  } finally {
    waitingAnswers--;
  }
}

// ---------------------------------------------------------------- window

const PAD = 10;
/**
 * Size the window around the phone. settings.size is a share of the biggest size that fits the
 * monitor. Pass scale to choose an exact size, as dragging the corner does.
 */
function fitWindow({ W, H, bezel, scale: wanted, keepCorner = false }) {
  const area = screen.getDisplayMatching(win.getBounds()).workArea;
  const outerW = W + bezel * 2;
  const outerH = H + bezel * 2;
  const most = Math.min(1, (area.height - PAD * 2 - 8) / outerH, (area.width - PAD * 2 - 72) / outerW);
  const least = Math.min(most, 300 / Math.max(outerW, outerH));
  const scale = Math.floor(Math.min(most, Math.max(least, wanted || most * settings.size)) * 1000) / 1000;
  if (wanted) settings.size = Math.min(1, scale / most);
  // The button strip folds into two columns beside a small phone.
  const tall = outerH * scale >= 494;
  const side = tall ? 62 : 102;
  const width = Math.ceil(outerW * scale) + PAD * 2 + side;
  const height = Math.ceil(Math.max(outerH * scale, tall ? 494 : 304)) + PAD * 2;
  phoneBox = { x: PAD + bezel * scale, y: PAD + bezel * scale, w: W * scale, h: H * scale };
  const old = win.getBounds();
  // Nothing to change: leave the phone where the person put it, even partly off the screen.
  if (old.width === width && old.height === height) return { scale, pad: PAD, columns: tall ? 1 : 2 };
  let x = keepCorner ? old.x : Math.round(old.x + (old.width - width) / 2);
  let y = keepCorner ? old.y : Math.round(old.y + (old.height - height) / 2);
  x = Math.max(area.x, Math.min(x, area.x + area.width - width));
  y = Math.max(area.y, Math.min(y, area.y + area.height - height));
  win.setBounds({ x, y, width, height });
  return { scale, pad: PAD, columns: tall ? 1 : 2 };
}

/**
 * Dragging with the mouse. Pages can miss the end of a drag, or all of it, when the focus moves
 * as it starts. So drags are followed from here, where every movement and release is seen first.
 */
let drag = null;
let lastMouse = { x: 0, y: 0 };
const cursor = () => (HIDDEN ? lastMouse : screen.getCursorScreenPoint());
function startDrag(move, end = () => {}) {
  endDrag();
  const start = cursor();
  let last = start;
  drag = { end, began: Date.now() };
  drag.timer = setInterval(() => {
    const now = cursor();
    if (now.x === last.x && now.y === last.y) return;
    last = now;
    move(now.x - start.x, now.y - start.y);
  }, 16);
}
function endDrag() {
  if (!drag) return;
  const { timer, end } = drag;
  clearInterval(timer);
  drag = null;
  end();
}
/** Mouse shortcuts anywhere on the phone's screen: the middle button goes back, the right one home. */
const SHORTCUTS = { middle: 'back', right: 'home' };
function onPhone(wc, m) {
  if (!win || wc !== win.webContents) return true; // a web page fills only the phone
  const b = phoneBox;
  return !!b && m.x >= b.x && m.x < b.x + b.w && m.y >= b.y && m.y < b.y + b.h;
}
function watchMouse(wc) {
  wc.on('before-mouse-event', (e, m) => {
    const name = SHORTCUTS[m.button];
    if (name && /^(mouseDown|mouseUp|contextMenu)$/.test(m.type) && onPhone(wc, m)) {
      e.preventDefault();
      if (m.type === 'mouseDown') rpc('shortcut', { name }).catch(() => {});
      return;
    }
    if (m.globalX !== undefined) lastMouse = { x: m.globalX, y: m.globalY };
    if (!drag || Date.now() - drag.began < 40) return;
    if (m.type === 'mouseUp' || (m.type === 'mouseMove' && m.button !== 'left')) endDrag();
  });
}

/** The yellow corner makes the phone any size. */
function startResize(box) {
  const w = box.W + box.bezel * 2;
  const h = box.H + box.bezel * 2;
  startDrag((x, y) => {
    const dx = x / w;
    const dy = y / h;
    // Follow whichever direction the hand moved most.
    const want = Math.max(0.05, box.scale + (Math.abs(dx) > Math.abs(dy) ? dx : dy));
    const fit = fitWindow({ ...box, scale: want, keepCorner: true });
    rpc('place', fit).catch(() => {});
    // Pulled far past the largest or smallest size: nothing more can happen, so let go.
    if (Math.abs(want - fit.scale) * h > 160) endDrag();
  }, () => {
    saveSettings();
    rpc('resized', { size: settings.size }).catch(() => {});
  });
}
/** Moving the phone, by its body or by the camera picture. */
function startMove() {
  const from = win.getBounds();
  startDrag((dx, dy) => {
    const at = cursor();
    const d = screen.getDisplayNearestPoint({ x: Math.round(at.x), y: Math.round(at.y) }).bounds;
    // It may hang off any edge, so the camera can reach the corners, but never get lost.
    const x = Math.round(Math.max(d.x - from.width + 90, Math.min(from.x + dx, d.x + d.width - 90)));
    const y = Math.round(Math.max(d.y - from.height + 90, Math.min(from.y + dy, d.y + d.height - 60)));
    win.setBounds({ x, y, width: from.width, height: from.height });
  });
}
/** With look-through off, dragging the camera picture looks around the laptop screen. */
const startPan = ({ cx, cy, perX, perY }) => startDrag((x, y) => { setCamera({ cx: cx - x * perX, cy: cy - y * perY }).catch(() => {}); });

function createWindow({ background }) {
  const area = screen.getPrimaryDisplay().workArea;
  win = new BrowserWindow({
    width: 420,
    height: 640,
    x: area.x + area.width - 440,
    y: area.y + 10,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    hasShadow: false,
    title: 'Tapdeck',
    alwaysOnTop: settings.onTop && !HIDDEN,
    opacity: HIDDEN ? 0 : 1,
    focusable: !INERT,
    skipTaskbar: INERT,
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'shell', 'preload.js'),
      webviewTag: true,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      disableHtmlFullscreenWindowResize: true,
      spellcheck: false,
    },
  });
  watchMouse(win.webContents);
  win.webContents.on('will-attach-webview', (_e, prefs, params) => {
    prefs.preload = path.join(__dirname, 'guest-preload.js');
    prefs.sandbox = true;
    prefs.contextIsolation = true;
    prefs.nodeIntegration = false;
    prefs.nodeIntegrationInSubFrames = true; // so dialogs inside iframes are handled too
    prefs.webSecurity = true;
    prefs.backgroundThrottling = false;
    prefs.disableHtmlFullscreenWindowResize = true;
    prefs.spellcheck = false;
    params.partition = PARTITION;
    if (params.src !== 'about:blank') params.src = 'about:blank';
  });
  win.webContents.on('did-attach-webview', (_e, wc) => prepareGuest(wc));
  // The phone's own interface never navigates or opens windows.
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('render-process-gone', () => app.exit(1));
  win.once('ready-to-show', () => (background || HIDDEN ? win.showInactive() : win.show()));
  if (HIDDEN) win.setIgnoreMouseEvents(true);
  win.on('minimize', () => {
    setAside(false);
    rest(true);
  });
  win.on('restore', () => rest(false));
  win.on('show', () => rest(false));
  win.on('move', () => { if (camera.follow) pushCamera(); });
  win.on('closed', () => { win = null; app.quit(); });
  win.loadFile(path.join(SHELL_DIR, 'index.html'));
}

/**
 * Never pull the keyboard away from what the person is doing. Windows brings a window forward
 * whenever a page inside it is touched, even by an agent. So while an agent is working, and only
 * then, the phone cannot be activated. The rest of the time it is an ordinary window: it has a
 * taskbar button, and clicking it brings it forward.
 */
/** While the phone is minimized nobody sees it, so its pages and camera stop working. */
function rest(on) {
  if (!win || win.isDestroyed()) return;
  for (const wc of [win.webContents, ...[...guests.values()].map((g) => g.wc)]) if (!wc.isDestroyed()) wc.setBackgroundThrottling(on);
  rpc('rest', { on }).catch(() => {});
}

/** An agent can use the phone while it is minimized: it wakes up for that and rests again after. */
let restTimer = 0;
function wake() {
  if (!win || win.isDestroyed() || !win.isMinimized()) return;
  rest(false);
  clearTimeout(restTimer);
  const again = () => {
    if (!win || win.isDestroyed() || !win.isMinimized()) return;
    if (commands.busy()) restTimer = setTimeout(again, 5000);
    else rest(true);
  };
  restTimer = setTimeout(again, 10000);
}

const AFTER_AGENT = 2500;
let steppedAside = false;
let asideTimer = 0;
function setAside(on) {
  if (!win || win.isDestroyed() || steppedAside === on) return;
  steppedAside = on;
  win.setFocusable(!on);
  win.setSkipTaskbar(false); // setFocusable removes the taskbar button as a side effect
}
function stepAside() {
  if (process.platform !== 'win32' || INERT || !win || win.isDestroyed()) return;
  if (!win.isFocused()) setAside(true);
  clearTimeout(asideTimer);
  const back = () => {
    if (commands.busy()) asideTimer = setTimeout(back, AFTER_AGENT);
    else setAside(false);
  };
  asideTimer = setTimeout(back, AFTER_AGENT);
}
/** A finished click while no command is running can only come from a person, so let them in. */
function personClicked() {
  if (!steppedAside || !win || win.isDestroyed() || commands.busy()) return;
  setAside(false);
  win.focus();
}

// ---------------------------------------------------------------- browser tabs

const WEB = /^(https?|about|blob|data):/i;

function prepareGuest(wc) {
  watchMouse(wc);
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) rpc('newTab', {}).then(({ tabId }) => navigate(tabId, url)).catch(() => {});
    else if (url && !/^about:/i.test(url)) deepLink(wc, url);
    return { action: 'deny' };
  });
  const guard = (e) => {
    const url = e.url;
    if (WEB.test(url)) return;
    if (/^file:/i.test(url) && /^file:/i.test(wc.getURL())) return;
    e.preventDefault();
    deepLink(wc, url);
  };
  wc.on('will-frame-navigate', guard);
  wc.on('will-redirect', guard);
  wc.on('will-prevent-unload', (e) => e.preventDefault());
  wc.on('did-navigate', () => {
    const g = guests.get(wc.id);
    if (!g) return;
    g.usesCamera = false;
    g.cameraFrames = new Set();
    updateProtection();
  });
  wc.on('did-fail-load', async (_e, code, description, url, isMainFrame) => {
    if (!isMainFrame || code === -3) return;
    if (code === -2) await sleep(300);
    if (Date.now() - downloadStarted < 1500) return;
    const g = guests.get(wc.id);
    if (g) {
      g.lastError = { code, description, url };
      rpc('pageError', { tabId: g.tabId, code, description, url }).catch(() => {});
    }
  });
  wc.on('did-start-navigation', (d) => {
    const g = guests.get(wc.id);
    if (g && d.isMainFrame && !d.isSameDocument) g.lastError = null;
  });
  wc.on('render-process-gone', (_e, d) => {
    const g = guests.get(wc.id);
    if (g) rpc('pageError', { tabId: g.tabId, code: 0, description: `This page crashed (${d.reason})`, url: wc.getURL() }).catch(() => {});
  });
  wc.on('destroyed', () => {
    const g = guests.get(wc.id);
    guests.delete(wc.id);
    if (g && byTab.get(g.tabId) === g) byTab.delete(g.tabId);
  });
}

const linkApps = { tel: 'Phone', sms: 'Messages', mailto: 'Mail', facetime: 'FaceTime', maps: 'Maps', geo: 'Maps', 'itms-apps': 'App Store', market: 'Play Store', whatsapp: 'WhatsApp', intent: 'an Android app' };
let lastDeepLink = { url: '', at: 0 };
function deepLink(wc, url) {
  // Chromium can report one tap twice (navigation, then the permission request).
  if (lastDeepLink.url === url && Date.now() - lastDeepLink.at < 800) return;
  lastDeepLink = { url, at: Date.now() };
  const g = guests.get(wc.id);
  if (g) g.log('link', `The page opened an app link: ${url}`);
  const scheme = url.split(':')[0].toLowerCase();
  ask({ kind: 'deeplink', app: linkApps[scheme] || 'another app', url: url.slice(0, 300) }).catch(() => {});
}

async function registerGuest(tabId, wcId) {
  const { webContents } = require('electron');
  const wc = webContents.fromId(wcId);
  if (!wc || wc.hostWebContents !== win.webContents) throw new Error('Unknown page');
  const g = new Guest(wc, tabId, onGuestEvent);
  guests.set(wc.id, g);
  await g.attach();
  await g.applyDevice(state.device, currentLayout(g), settings);
  byTab.set(tabId, g);
  const waiting = tabWaiters.get(tabId);
  if (waiting) waiting();
  tabWaiters.delete(tabId);
}

async function guestForTab(tabId) {
  if (byTab.has(tabId)) return byTab.get(tabId);
  await Promise.race([
    new Promise((r) => tabWaiters.set(tabId, r)),
    sleep(10000).then(() => { throw new Error('The browser tab did not open.'); }),
  ]);
  return byTab.get(tabId);
}

const activeGuest = () => (state.view === 'browser' && state.activeTab ? byTab.get(state.activeTab) || null : null);

function currentLayout(g) {
  return layoutFor(state.device, state.orientation, { standalone: state.standalone, cover: !!(g && g.viewport.cover) });
}

function normaliseUrl(input, { files = false } = {}) {
  const raw = String(input || '').trim();
  if (!raw) return null;
  if (/^(https?|about|data):/i.test(raw)) return raw;
  if (files) {
    if (/^file:/i.test(raw)) return raw;
    if (/^([a-z]:[\\/]|\/|\.{1,2}[\\/])/i.test(raw) && fs.existsSync(raw)) return require('url').pathToFileURL(path.resolve(raw)).href;
  }
  if (/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[::1\]|0\.0\.0\.0)[^\s]*$/i.test(raw)) return `http://${raw}`;
  if (/^[^\s/?#]+:\d{2,5}([/?#]|$)/.test(raw)) return `http://${raw}`;
  if (/^[^\s/?#]+\.[a-z]{2,}([/?#:]|$)/i.test(raw)) return `https://${raw}`;
  return `https://duckduckgo.com/?q=${encodeURIComponent(raw)}`;
}

let downloadStarted = 0;
async function navigate(tabId, url) {
  const g = await guestForTab(tabId);
  await rpc('pageLoading', { tabId, url }).catch(() => {});
  const began = Date.now();
  try {
    await Promise.race([g.wc.loadURL(url), sleep(25000)]);
  } catch (e) {
    if (e.code === 'ERR_FAILED') await sleep(350); // the download is announced just after the failure
    if (downloadStarted >= began) return { ok: true }; // the address was a file, not a page
    // Aborted loads happen when a page redirects itself straight away; that is not a failure.
    if (e.code !== 'ERR_ABORTED' && e.errno !== -3) return { ok: false, error: e.code || e.message };
  } finally {
    rpc('pageSettled', { tabId }).catch(() => {});
  }
  return { ok: true };
}

async function relayout({ reload = false } = {}) {
  await Promise.all([...byTab.values()].map((g) => g.applyDevice(state.device, currentLayout(g), settings).catch(() => {})));
  if (!reload) return;
  const g = byTab.get(state.activeTab);
  for (const other of byTab.values()) other.stale = other !== g;
  if (g && WEB.test(g.wc.getURL()) && g.wc.getURL() !== 'about:blank') {
    g.wc.reload();
    await sleep(80);
    await g.settle(12000);
  }
}

// ---------------------------------------------------------------- permissions

const PERMISSION_TEXT = {
  camera: 'use the camera',
  microphone: 'use the microphone',
  'camera and microphone': 'use the camera and microphone',
  geolocation: 'use your location',
  notifications: 'send you notifications',
  'clipboard-read': 'read the clipboard',
};

const originOf = (url) => {
  try {
    const u = new URL(url);
    return u.origin === 'null' ? u.protocol + u.pathname : u.origin;
  } catch {
    return String(url);
  }
};

const isLocal = (origin) => /^(file:|https?:\/\/(localhost|127\.0\.0\.1|\[::1\]|10\.[\d.]+|192\.168\.[\d.]+|172\.(1[6-9]|2\d|3[01])\.[\d.]+|[^/:]+\.localhost)(:\d+)?$)/i.test(origin);

const asking = new Map();
async function permit(url, kind) {
  const origin = originOf(url);
  const key = `${origin}|${kind}`;
  if (grants.has(key)) return grants.get(key) === 'allow';
  const showsLaptop = kind.startsWith('camera') && settings.laptopCamera && camera.source === 'laptop';
  if (settings.permissions === 'deny') return false;
  // Automatic approval never lets a public site watch the laptop's screen unasked.
  if (settings.permissions === 'allow' && (!showsLaptop || isLocal(origin))) {
    grants.set(key, 'allow');
    return true;
  }
  if (!asking.has(key)) {
    const note = showsLaptop ? "The phone's camera shows this laptop's screen." : '';
    const p = ask({ kind: 'permission', site: origin.replace(/^https?:\/\//, ''), wants: PERMISSION_TEXT[kind] || kind, note })
      .then((answer) => {
        grants.set(key, answer === 'allow' ? 'allow' : 'deny');
        return answer === 'allow';
      })
      .finally(() => asking.delete(key));
    asking.set(key, p);
  }
  return asking.get(key);
}

function setupSession() {
  const ses = session.fromPartition(PARTITION);
  ses.setPermissionRequestHandler(async (wc, permission, done, details) => {
    try {
      const url = details.requestingUrl || details.securityOrigin || wc.getURL();
      if (permission === 'media') {
        done(false); // the real webcam and microphone are never available to pages
      } else if (permission === 'display-capture') {
        // The phone's camera looking at the laptop. The page has already been asked about by now.
        const origin = originOf(url);
        done(settings.laptopCamera && camera.source === 'laptop' && ['camera', 'camera and microphone'].some((k) => grants.get(`${origin}|${k}`) === 'allow'));
      } else if (permission === 'openExternal') {
        done(false);
        if (details.externalURL) deepLink(wc, details.externalURL);
      } else if (permission === 'geolocation' || permission === 'notifications' || permission === 'clipboard-read') {
        done(await permit(url, permission));
      } else if (permission === 'fullscreen') {
        done(DEVICES[state.device].os !== 'ios'); // iOS phones only allow this for video
      } else done(permission === 'clipboard-sanitized-write' || permission === 'pointerLock');
    } catch {
      done(false);
    }
  });
  ses.setPermissionCheckHandler((_wc, permission, origin) => {
    if (permission === 'clipboard-sanitized-write' || permission === 'fullscreen') return true;
    const o = originOf(origin);
    if (settings.permissions === 'allow') return true;
    return [...grants].some(([k, v]) => v === 'allow' && k.startsWith(`${o}|`) && (k.includes(permission) || (permission === 'media' && k.includes('camera'))));
  });
  ses.webRequest.onBeforeSendHeaders((d, done) => {
    // Safari never sends Chrome's client hints.
    if (state.device !== 'android') for (const h of Object.keys(d.requestHeaders)) if (/^sec-ch-ua/i.test(h)) delete d.requestHeaders[h];
    done({ requestHeaders: d.requestHeaders });
  });
  ses.on('will-download', (_e, item) => {
    downloadStarted = Date.now();
    const safe = path.basename(item.getFilename()).replace(/[^\w.\- ()]/g, '_') || 'download';
    let file = path.join(dirs.downloads, safe);
    for (let i = 1; fs.existsSync(file); i++) file = path.join(dirs.downloads, `${path.parse(safe).name} (${i})${path.extname(safe)}`);
    item.setSavePath(file);
    item.pause();
    const g = activeGuest();
    ask({ kind: 'download', name: path.basename(file), size: item.getTotalBytes() }).then((answer) => {
      if (answer !== 'download') {
        item.cancel();
        return;
      }
      item.once('done', (_ev, result) => {
        if (g) g.log('download', result === 'completed' ? `Downloaded ${file}` : `Download of ${safe} failed: ${result}`);
        rpc('toast', { text: result === 'completed' ? `Saved ${path.basename(file)}` : 'Download failed' }).catch(() => {});
      });
      item.resume();
    }, () => item.cancel());
  });
}

// Developers often run local sites with a home-made certificate. Accept those for this computer only.
app.on('certificate-error', (event, _wc, url, _error, _cert, callback) => {
  const host = (() => { try { return new URL(url).hostname; } catch { return ''; } })();
  if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]') {
    event.preventDefault();
    callback(true);
  } else callback(false);
});

// ---------------------------------------------------------------- camera

/** A monitor's edges in real screen pixels. */
function realPixels(d) {
  if (process.platform !== 'win32') return d.bounds;
  // Ask about a point just inside: the corner itself can count as part of the monitor next door.
  const inside = screen.dipToScreenPoint({ x: d.bounds.x + 10, y: d.bounds.y + 10 });
  const k = d.scaleFactor;
  return { x: Math.round(inside.x - 10 * k), y: Math.round(inside.y - 10 * k), width: Math.round(d.bounds.width * k), height: Math.round(d.bounds.height * k) };
}

let sourceCache = { at: 0, list: [] };
async function displays() {
  // Slow to ask for, and only different after a monitor is plugged in, removed or changed.
  if (sourceCache.at && sourceCache.list.length) return sourceCache.list;
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
  const all = screen.getAllDisplays();
  const list = sources.map((s, i) => {
    const d = all.find((x) => String(x.id) === String(s.display_id)) || all[i] || all[0];
    return { sourceId: s.id, displayId: d.id, bounds: d.bounds, real: realPixels(d), primary: d.id === screen.getPrimaryDisplay().id };
  });
  // Laptop's main screen first, then left to right.
  list.sort((a, b) => Number(b.primary) - Number(a.primary) || a.bounds.x - b.bounds.x);
  sourceCache = { at: Date.now(), list };
  return list;
}

const OFF_CARD = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="720" height="1280"><rect width="720" height="1280" fill="#17181b"/><text x="360" y="620" fill="#e8e8ea" font-family="Segoe UI,Arial" font-size="38" text-anchor="middle">The laptop camera is off</text><text x="360" y="676" fill="#9a9aa2" font-family="Segoe UI,Arial" font-size="27" text-anchor="middle">Turn it on in the phone&#8217;s Settings</text></svg>').toString('base64')}`;
const FRONT_CARD = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1440"><rect width="1080" height="1440" fill="#8fb3c7"/><circle cx="540" cy="600" r="210" fill="#f0c9a4"/><path d="M120 1440c0-260 180-430 420-430s420 170 420 430z" fill="#2f4858"/><circle cx="465" cy="580" r="20" fill="#2b2b2b"/><circle cx="615" cy="580" r="20" fill="#2b2b2b"/><path d="M455 690q85 70 170 0" stroke="#2b2b2b" stroke-width="14" fill="none" stroke-linecap="round"/></svg>').toString('base64')}`;

async function cameraView() {
  const base = { ok: true, front: FRONT_CARD, zoom: camera.zoom, source: camera.source, label: camera.label };
  if (camera.source !== 'laptop') return { ...base, kind: 'image', image: camera.image, imageId: camera.imageId };
  if (!settings.laptopCamera) return { ...base, kind: 'image', image: OFF_CARD, imageId: 'off' };
  const list = await displays();
  if (!list.length) return { ...base, kind: 'image', image: OFF_CARD, imageId: 'off' };
  let target = list.find((d) => d.displayId === camera.displayId) || list[0];
  let { cx, cy } = camera;
  let h = 1 / camera.zoom;
  let tiles = null;
  if (camera.follow && win && phoneBox) {
    // Look straight through the phone at whatever is behind it, like the camera on a real one.
    // Measured in real screen pixels, because each monitor can have its own scaling.
    const b = win.getBounds();
    const real = process.platform === 'win32' ? screen.dipToScreenRect(win, b) : b;
    const k = real.width / b.width;
    const px = real.x + (phoneBox.x + phoneBox.w / 2) * k;
    const py = real.y + (phoneBox.y + phoneBox.h / 2) * k;
    target = list.find(({ real: r }) => px >= r.x && px < r.x + r.width && py >= r.y && py < r.y + r.height) || target;
    cx = (px - target.real.x) / target.real.width;
    cy = (py - target.real.y) / target.real.height;
    const unit = (phoneBox.h * k) / camera.zoom;
    h = unit / target.real.height;
    // All monitors form one space, so the phone can lie across two of them. Each one's place is
    // measured from the middle of the picture, in units of the picture's height.
    tiles = list.map(({ sourceId, real: r }) => ({ sourceId, x: (r.x - px) / unit, y: (r.y - py) / unit, w: r.width / unit, h: r.height / unit }));
  }
  return {
    ...base,
    kind: 'laptop',
    sourceId: target.sourceId,
    screenIndex: list.indexOf(target),
    screens: list.length,
    aspect: target.bounds.width / target.bounds.height,
    cx,
    cy,
    h,
    follow: !!tiles,
    tiles,
  };
}

let cameraPushQueued = false;
async function pushCamera() {
  if (cameraPushQueued) return;
  cameraPushQueued = true;
  await sleep(16);
  cameraPushQueued = false;
  const view = await cameraView();
  rpc('camera', view).catch(() => {});
  for (const g of guests.values()) {
    for (const f of g.cameraFrames || []) {
      try { f.send('guest:camera-update', view); } catch { g.cameraFrames.delete(f); }
    }
  }
}

// Leave the phone itself out of what its camera sees; otherwise it films itself.
function updateProtection() {
  if (!win) return;
  const on = camera.source === 'laptop' && (cameraOpenInShell || [...guests.values()].some((g) => g.usesCamera));
  win.setContentProtection(on);
}

/** A person who opens the camera gets a real one, even if an agent aimed it somewhere earlier. */
function lookThrough() {
  if (!commands.busy() && camera.source === 'laptop') Object.assign(camera, { follow: true, zoom: 1 });
}

async function setCamera(patch) {
  if (patch.source === 'laptop') Object.assign(camera, { source: 'laptop', image: '', label: '' });
  if (patch.source === 'qr') {
    if (!patch.text) throw new Error('Give the text or link to put in the QR code.');
    camera.image = await QRCode.toDataURL(patch.text, { margin: 4, width: 720, errorCorrectionLevel: 'M' });
    Object.assign(camera, { source: 'qr', imageId: `qr${Date.now()}`, label: `QR code: ${patch.text.slice(0, 80)}` });
  }
  if (patch.source === 'image') {
    const img = nativeImage.createFromPath(patch.path || '');
    if (img.isEmpty()) throw new Error(`Could not open a PNG or JPEG picture at "${patch.path}".`);
    const size = img.getSize();
    const big = Math.max(size.width, size.height) > 2000;
    camera.image = (big ? img.resize(size.width > size.height ? { width: 2000 } : { height: 2000 }) : img).toDataURL();
    Object.assign(camera, { source: 'image', imageId: `img${Date.now()}`, label: path.basename(patch.path) });
  }
  if (patch.screen !== undefined) {
    const list = await displays();
    const d = list[Number(patch.screen) - 1];
    if (!d) throw new Error(`There ${list.length === 1 ? 'is 1 screen' : `are ${list.length} screens`}; choose a number from 1 to ${list.length}.`);
    camera.displayId = d.displayId;
  }
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, Number(v)));
  if (patch.zoom !== undefined && Number.isFinite(Number(patch.zoom))) camera.zoom = clamp(patch.zoom, 0.2, 12);
  if (patch.cx !== undefined && Number.isFinite(Number(patch.cx))) camera.cx = clamp(patch.cx, 0, 1);
  if (patch.cy !== undefined && Number.isFinite(Number(patch.cy))) camera.cy = clamp(patch.cy, 0, 1);
  // Aiming at a place on the laptop only makes sense when the phone's own position is ignored.
  if (patch.follow !== undefined) camera.follow = !!patch.follow;
  else if (patch.cx !== undefined || patch.cy !== undefined || patch.screen !== undefined) camera.follow = false;
  updateProtection();
  await pushCamera();
  return cameraView();
}

// ---------------------------------------------------------------- photos

const stamp = () => new Date().toISOString().replace(/[:T]/g, '-').replace(/\..+/, '');
const listPhotos = () =>
  fs.readdirSync(dirs.photos)
    .filter((f) => /\.(png|jpe?g)$/i.test(f))
    .map((name) => ({ name, file: path.join(dirs.photos, name), at: fs.statSync(path.join(dirs.photos, name)).mtimeMs }))
    .sort((a, b) => b.at - a.at);
const photoPath = (name) => {
  const hit = listPhotos().find((p) => p.name === name);
  if (!hit) throw new Error('That photo no longer exists.');
  return hit.file;
};
function savePhoto(dataUrl, label = 'photo') {
  const m = /^data:image\/(png|jpeg);base64,(.+)$/.exec(dataUrl);
  if (!m) throw new Error('Not a picture');
  let file = path.join(dirs.photos, `${label}-${stamp()}.${m[1] === 'png' ? 'png' : 'jpg'}`);
  for (let i = 2; fs.existsSync(file); i++) file = file.replace(/( \d+)?(\.\w+)$/, ` ${i}$2`);
  fs.writeFileSync(file, Buffer.from(m[2], 'base64'));
  return { name: path.basename(file), file };
}

// ---------------------------------------------------------------- events from pages

function onGuestEvent(type, data) {
  if (type === 'file-chooser') openChooser(data);
}

async function openChooser({ guest, backendNodeId, multiple }) {
  if (pendingChooser) rpc('dismiss', { id: pendingChooser.id }).catch(() => {});
  const chooser = { id: `chooser${Date.now()}`, guest, backendNodeId, multiple, done: false };
  pendingChooser = chooser;
  const photos = listPhotos().slice(0, 12).map((p) => ({ name: p.name, thumb: thumb(p.file) }));
  const answer = await ask({ kind: 'files', id: chooser.id, multiple, photos }).catch(() => null);
  if (chooser.done || !answer) {
    if (pendingChooser === chooser) pendingChooser = null;
    return;
  }
  await finishChooser(answer.map(photoPath)).catch(() => {});
}

async function finishChooser(files) {
  const c = pendingChooser;
  if (!c) throw new Error('No file picker is open. Tap the upload button on the page first.');
  if (files.length > 1 && !c.multiple) throw new Error('This page only accepts one file.');
  c.done = true;
  pendingChooser = null;
  await rpc('dismiss', { id: c.id }).catch(() => {});
  await c.guest.setFiles(c.backendNodeId, files);
}

const thumbs = new Map();
function thumb(file) {
  if (!thumbs.has(file)) thumbs.set(file, nativeImage.createFromPath(file).resize({ width: 240 }).toJPEG(80).toString('base64'));
  return `data:image/jpeg;base64,${thumbs.get(file)}`;
}

const fromGuest = (e) => guests.get(e.sender.id);

ipcMain.on('guest:config', (e) => {
  const d = DEVICES[state.device];
  e.returnValue = { ios: d.os !== 'android', phone: d.id !== 'tablet', vendor: d.vendor, standalone: state.standalone };
});
ipcMain.on('guest:dialog', async (e, { type, message, value }) => {
  const g = fromGuest(e);
  if (!g) { e.returnValue = type === 'confirm' ? false : null; return; }
  g.dialogs++;
  g.log('dialog', `${type}: ${message}`);
  try {
    const url = e.senderFrame ? e.senderFrame.url : g.wc.getURL();
    e.returnValue = await ask({ kind: type, site: originOf(url).replace(/^https?:\/\//, ''), message: message.slice(0, 2000), value });
  } catch {
    e.returnValue = type === 'confirm' ? false : null;
  }
  g.dialogs--;
});
ipcMain.handle('guest:camera', async (e, { video, audio }) => {
  const g = fromGuest(e);
  if (!g) return { ok: false };
  const kind = video && audio ? 'camera and microphone' : video ? 'camera' : 'microphone';
  if (!(await permit(e.senderFrame.url, kind))) return { ok: false, error: 'NotAllowedError', message: 'Permission denied' };
  if (video) {
    lookThrough();
    g.usesCamera = true;
    g.cameraFrames = g.cameraFrames || new Set();
    g.cameraFrames.add(e.senderFrame);
    updateProtection();
  }
  return cameraView();
});
ipcMain.handle('guest:share', async (e, data) => {
  const g = fromGuest(e);
  if (!g) return false;
  g.log('share', `The page shared: ${[data.title, data.text, data.url].filter(Boolean).join(' | ')}`);
  return (await ask({ kind: 'share', ...data }).catch(() => null)) === 'share';
});
ipcMain.handle('guest:detect', (e, image) => (fromGuest(e) && typeof image === 'string' && image.startsWith('data:image/png') ? rpc('decode', { image }) : []));
ipcMain.handle('guest:pick', (e, spec) => (fromGuest(e) ? ask({ ...spec, kind: spec.kind === 'select' ? 'select' : 'value', type: spec.kind }).catch(() => null) : null));
ipcMain.on('guest:clicked', (e) => { if (fromGuest(e)) personClicked(); });
ipcMain.on('guest:toast', (e, text) => { if (fromGuest(e)) rpc('toast', { text: String(text).slice(0, 120) }).catch(() => {}); });
ipcMain.on('guest:focus', (e, info) => {
  const g = fromGuest(e);
  if (!g) return;
  g.focus = info.editable ? info : null;
  rpc('focus', { tabId: g.tabId, ...info }).catch(() => {});
});
ipcMain.on('guest:head', async (e, info) => {
  const g = fromGuest(e);
  if (!g) return;
  const changed = !!g.viewport.cover !== info.cover;
  g.viewport = info;
  await rpc('head', { tabId: g.tabId, ...info }).catch(() => {});
  if (changed) g.applyDevice(state.device, currentLayout(g), settings).catch(() => {});
});

// ---------------------------------------------------------------- calls from the phone's interface

const EMULATED = ['darkMode', 'reducedMotion', 'network', 'location', 'locale', 'timezone'];
async function changeSettings(patch) {
  for (const [k, v] of Object.entries(patch)) if (k in DEFAULTS && typeof v === typeof DEFAULTS[k]) settings[k] = v;
  saveSettings();
  if ('onTop' in patch && win) win.setAlwaysOnTop(settings.onTop && !HIDDEN);
  if (EMULATED.some((k) => k in patch)) await relayout();
  if ('permissions' in patch) grants.clear();
  if ('laptopCamera' in patch) await pushCamera();
  await rpc('settings', publicSettings()).catch(() => {});
}
const publicSettings = () => ({ ...settings });

async function localSites() {
  const ports = [3000, 3001, 4200, 4321, 5000, 5173, 5174, 8000, 8080, 8081, 8888];
  const open = await Promise.all(ports.map((port) => new Promise((resolve) => {
    const s = net.connect({ port, host: 'localhost' });
    const end = (ok) => { s.destroy(); resolve(ok ? port : 0); };
    s.setTimeout(350, () => end(false));
    s.once('connect', () => end(true));
    s.once('error', () => end(false));
  })));
  return open.filter(Boolean);
}

async function resetPhone() {
  const ses = session.fromPartition(PARTITION);
  await ses.clearStorageData();
  await ses.clearCache();
  grants.clear();
  for (const g of guests.values()) g.logs = [];
  Object.assign(camera, { source: 'laptop', zoom: 1, cx: 0.5, cy: 0.5, follow: true, image: '', label: '' });
  await changeSettings({ darkMode: false, reducedMotion: false, network: 'online', location: DEFAULT_LOCATION, locale: '', timezone: '', permissions: 'ask', keyboard: true });
  await rpc('closeAllTabs');
  await pushCamera();
}

// Only the real, visible app sets up the command; a test run must not redirect it to itself.
const plainCommand = (() => {
  const where = describeConnection();
  return where.packaged && (!HIDDEN || !!process.env.TAPDECK_COMMAND_DIR) && installCommand(where);
})();

const labUrl = () => `http://localhost:${control.port}/lab/`;

const shellCalls = {
  init: () => ({ devices: publicDevices(), settings: publicSettings(), version: app.getVersion(), lab: labUrl(), connection: describeConnection({ plain: plainCommand }), sample: !listPhotos().length }),
  ready: () => { shellReady(); },
  clicked: () => personClicked(),
  // Moving focus inside the window is only safe when that cannot also bring the window forward.
  mayFocus: () => INERT || steppedAside || (!!win && win.isFocused()),
  decoder: () => fs.readFileSync(path.join(SHELL_DIR, 'zxing_reader.wasm')),
  state: (next) => { state = { ...state, ...next }; },
  fit: (a) => fitWindow(a),
  startResize: (box) => startResize(box),
  startPan: (from) => startPan(from),
  startMove: () => startMove(),
  register: ({ tabId, wcId }) => registerGuest(tabId, wcId),
  relayout: ({ device, orientation, standalone, reload }) => {
    state = { ...state, device, orientation, standalone };
    settings.device = device;
    settings.orientation = orientation;
    saveSettings();
    return relayout({ reload });
  },
  go: ({ tabId, input }) => {
    const url = normaliseUrl(input);
    return url ? navigate(tabId, url) : null;
  },
  nav: async ({ tabId, action }) => {
    const g = byTab.get(tabId);
    if (!g) return;
    const h = g.wc.navigationHistory;
    if (action === 'back' && h.canGoBack()) h.goBack();
    if (action === 'forward' && h.canGoForward()) h.goForward();
    if (action === 'reload') g.wc.reload();
    if (action === 'stop') g.wc.stop();
  },
  activate: async ({ tabId }) => {
    const g = byTab.get(tabId);
    if (g && g.stale) {
      g.stale = false;
      if (/^https?:/.test(g.wc.getURL())) g.wc.reload();
    }
  },
  type: async ({ tabId, text }) => { const g = byTab.get(tabId); if (g) await g.type(text); },
  key: async ({ tabId, key }) => { const g = byTab.get(tabId); if (g) await g.key(key); },
  cameraOpen: ({ open }) => {
    if (open && !cameraOpenInShell) lookThrough();
    cameraOpenInShell = open;
    updateProtection();
    return cameraView();
  },
  setCamera: (patch) => setCamera(patch),
  nextScreen: async () => {
    const list = await displays();
    const i = list.findIndex((d) => d.displayId === camera.displayId);
    return setCamera({ screen: ((i < 0 ? 0 : i) + 1) % list.length + 1 });
  },
  photos: () => listPhotos().slice(0, 60).map((p) => ({ name: p.name, thumb: thumb(p.file) })),
  photo: ({ name }) => `data:image/${/png$/i.test(name) ? 'png' : 'jpeg'};base64,${fs.readFileSync(photoPath(name)).toString('base64')}`,
  savePhoto: ({ dataUrl, label }) => savePhoto(dataUrl, label === 'sample' ? 'sample' : 'photo'),
  deletePhoto: async ({ name }) => { await osShell.trashItem(photoPath(name)); },
  screenshot: async () => {
    const { png } = await commands.takeScreenshot('screen');
    const { name } = savePhoto(`data:image/png;base64,${png.toString('base64')}`, 'screenshot');
    if (!HIDDEN) await clipboard.write([new ClipboardItem({ 'image/png': new Blob([png], { type: 'image/png' }) })]);
    return name;
  },
  settings: (patch) => changeSettings(patch),
  localSites: () => localSites(),
  copy: ({ text }) => (HIDDEN ? fs.promises.writeFile(path.join(HOME, 'clipboard.txt'), String(text)) : clipboard.writeText(String(text))),
  reset: () => resetPhone(),
  pause: ({ on }) => { paused = !!on; },
  minimize: () => win.minimize(),
  close: () => win.close(),
};
ipcMain.handle('shell:call', (e, method, args) => {
  if (!win || e.sender !== win.webContents) throw new Error('Not allowed');
  if (!Object.hasOwn(shellCalls, method)) throw new Error(`Unknown call ${method}`);
  return shellCalls[method](args || {});
});

// ---------------------------------------------------------------- start

const phone = {
  stepAside,
  wake,
  get win() { return win; },
  get state() { return state; },
  get paused() { return paused; },
  settings,
  camera,
  dirs,
  rpc,
  activeGuest,
  guestForTab,
  navigate,
  normaliseUrl,
  currentLayout,
  changeSettings,
  setCamera,
  cameraView,
  displays,
  finishChooser,
  resetPhone,
  labUrl,
  resolveDevice,
  hasChooser: () => !!pendingChooser,
};
const commands = createCommands(phone);

if (!app.requestSingleInstanceLock()) {
  app.exit(0);
} else {
  app.on('second-instance', (_e, argv) => {
    if (!win) return;
    if (argv.includes('--background')) {
      if (win.isMinimized()) win.showInactive();
      return;
    }
    if (win.isMinimized()) win.restore();
    win.show();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => { if (control) control.stop(); });
  app.whenReady().then(async () => {
    for (const change of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(change, () => { sourceCache.at = 0; if (camera.follow) pushCamera(); });
    setupSession();
    control = await startControl({
      labDir: path.join(__dirname, 'lab'),
      version: app.getVersion(),
      run: async (name, args) => {
        await whenShellReady;
        return commands.run(name, args);
      },
    });
    createWindow({ background: process.argv.includes('--background') });
    await whenShellReady;
    control.announce();
    displays().catch(() => {}); // so the camera opens quickly the first time
  }).catch((e) => {
    console.error(e);
    app.exit(1);
  });
}
