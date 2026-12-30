// The phone's own interface: home screen, browser bars, camera, keyboard, dialogs.
import { layoutFor } from '../main/devices.js';
import { icon } from './icons.js';
import { createCamera } from './camera.js';
import { createKeyboard } from './keyboard.js';

const $ = (id) => document.getElementById(id);
const root = document.documentElement;
const call = (method, args) => window.host.call(method, args);

/** Build an element: h('button', { class: 'x', onclick }, child, 'text'). */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}
const svg = (name, size) => h('span', { html: icon(name, size) }).firstChild;

const S = {
  devices: {},
  device: 'ios',
  orientation: 'portrait',
  standalone: false,
  view: 'home',
  settings: {},
  tabs: [], // { id, url, title, loading, error, head, view: <webview>, canBack, canForward }
  activeTab: null,
  sheets: [],
  scale: 1,
  layout: null,
  picking: null, // set while a page is waiting for a photo from the camera
};
let info = {};
let tabCount = 0;

const activeTab = () => S.tabs.find((t) => t.id === S.activeTab) || null;
const layoutOf = (tab) => layoutFor(S.device, S.orientation, { standalone: S.standalone, cover: !!(tab && tab.head && tab.head.cover) });
const blank = (t) => !t || !t.url || t.url === 'about:blank';

// ------------------------------------------------------------ telling the main process

let publishQueued = false;
function publish() {
  if (publishQueued) return;
  publishQueued = true;
  queueMicrotask(() => {
    publishQueued = false;
    publishNow();
  });
}
/** The dialog in front, ignoring one that is waiting while the camera is open for it. */
const topSheet = () => S.sheets.filter((s) => !s.waiting).pop() || null;
function publishNow() {
  const top = topSheet();
  const tab = activeTab();
  return call('state', {
    view: S.view,
    device: S.device,
    orientation: S.orientation,
    standalone: S.standalone,
    activeTab: S.activeTab,
    tabs: S.tabs.map(({ id, url, title, error }) => ({ id, url: blank({ url }) ? '' : url, title: title || '', error: error ? error.description : '' })),
    sheet: top ? { what: top.what, title: top.title, message: top.message, buttons: top.buttons() } : null,
    keyboard: keyboard.open,
    pageVisible: S.view === 'browser' && !blank(tab) && !tab.error && $('tablist').hidden,
  });
}

// ------------------------------------------------------------ layout

/** Put the phone, its resize corner and the button strip where the window has room for them. */
function place({ scale, pad, columns }) {
  const d = S.devices[S.device];
  const w = (S.layout.W + d.bezel * 2) * scale;
  const hh = (S.layout.H + d.bezel * 2) * scale;
  S.scale = scale;
  Object.assign($('device').style, { left: `${pad}px`, top: `${pad}px`, transform: `scale(${scale})` });
  Object.assign($('tools').style, { left: `${pad + Math.ceil(w) + 10}px`, top: `${pad}px` });
  $('tools').dataset.columns = columns;
  // The handle follows the curve of the phone's rounded corner.
  const curve = (d.radius + d.bezel) * scale;
  const r = curve + 5;
  const half = Math.min(0.7, 14 / r);
  const mid = r * Math.SQRT1_2;
  const at = (angle) => `${(17 + r * Math.cos(angle) - mid).toFixed(1)} ${(17 + r * Math.sin(angle) - mid).toFixed(1)}`;
  for (const line of $('corner').querySelectorAll('path')) line.setAttribute('d', `M${at(Math.PI / 4 - half)}A${r} ${r} 0 0 1 ${at(Math.PI / 4 + half)}`);
  Object.assign($('corner').style, { left: `${pad + w - curve + mid - 17}px`, top: `${pad + hh - curve + mid - 17}px` });
}

/** Drag the bottom corner to make the phone any size. The main process follows the mouse. */
function grabCorner() {
  $('corner').classList.add('on');
  call('startResize', { W: S.layout.W, H: S.layout.H, bezel: S.devices[S.device].bezel, scale: S.scale });
}

async function render() {
  const d = S.devices[S.device];
  const tab = activeTab();
  const L = layoutOf(tab);
  S.layout = L;
  const { W, H, bars, page } = L;
  Object.assign(root.dataset, { device: S.device, orient: S.orientation, view: S.view, dark: S.settings.darkMode ? '1' : '0' });

  place(await call('fit', { W, H, bezel: d.bezel }));
  Object.assign($('device').style, { width: `${W + d.bezel * 2}px`, height: `${H + d.bezel * 2}px`, borderRadius: `${d.radius + d.bezel}px` });
  Object.assign($('screen').style, { left: `${d.bezel}px`, top: `${d.bezel}px`, width: `${W}px`, height: `${H}px`, borderRadius: `${d.radius}px` });

  // Browser bars
  const browsing = !S.standalone;
  const top = $('topbar');
  const bottom = $('bottombar');
  top.style.height = `${bars.status + (browsing ? bars.top : 0)}px`;
  top.style.right = `${bars.side}px`;
  top.hidden = page.y === 0; // an installed app draws behind the status bar itself
  const useBottom = browsing && bars.bottom > 0;
  bottom.hidden = !useBottom;
  bottom.style.height = `${bars.bottom}px`;
  bottom.style.bottom = `${bars.nav}px`;
  drawBars(L);
  const pages = $('pages');
  Object.assign(pages.style, { left: `${page.x}px`, top: `${page.y}px`, width: `${page.w}px`, height: `${page.h}px` });
  for (const id of ['start', 'pagefail']) Object.assign($(id).style, { left: `${page.x}px`, top: `${page.y}px`, width: `${page.w}px`, height: `${page.h}px` });
  $('progress').style.top = useBottom ? `${H - bars.nav - bars.bottom}px` : `${bars.status + bars.top}px`;
  for (const x of S.tabs) {
    const p = layoutOf(x).page;
    x.view.style.width = `${p.w}px`;
    x.view.style.height = `${p.h}px`;
    x.view.classList.toggle('off', x.id !== S.activeTab);
  }

  const start = blank(tab) && !(tab && tab.going); // going = a real address is on its way
  $('start').hidden = !start;
  $('pagefail').hidden = !(tab && tab.error);
  switchView();
  camera.layout(L, S.view);
  keyboard.layout(L, d);
  tint();
  drawTools();
  publish();
}

// ------------------------------------------------------------ motion

const viewOf = (name) => $(name === 'scanner' ? 'camera' : name);
let shown = 'home'; // the screen that was showing before this one
let launched = ''; // the icon the open app came from
let motion = null; // the screens that are moving right now
function applyViews() {
  for (const v of ['home', 'browser', 'camera', 'photos', 'settings', 'connect']) $(v).hidden = viewOf(S.view) !== $(v) && !(motion && motion.keep === $(v));
}
function endMotion() {
  if (!motion) return;
  const { runs, keep, top } = motion;
  motion = null;
  runs.forEach((r) => r.cancel());
  keep.style.pointerEvents = '';
  top.style.zIndex = '';
  applyViews();
}
/** Animations are for people. An agent gets the finished screen at once, so nothing it sees is halfway. */
function lively(on) {
  if (on) document.documentElement.dataset.lively = '1';
  else {
    delete document.documentElement.dataset.lively;
    endMotion();
  }
}
/** Show the current screen. Apps grow out of their icon and shrink back into it. */
function switchView() {
  const from = viewOf(shown);
  const to = viewOf(S.view);
  shown = S.view;
  if (from === to) {
    applyViews();
    return;
  }
  endMotion();
  // Whoever opened the browser, the page should be ready for the first press on it.
  if (to === $('browser')) call('mayFocus').then((yes) => { if (yes) returnFocus(); });
  if (!document.documentElement.dataset.lively || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    applyViews();
    return;
  }
  const home = $('home');
  const opening = from === home;
  const closing = to === home;
  const top = closing ? from : to;
  const run = { runs: [], keep: from, top };
  motion = run;
  from.style.pointerEvents = 'none'; // presses go to the new screen straight away
  top.style.zIndex = '2';
  applyViews();
  const go = (el, frames, duration) => run.runs.push(el.animate(frames, { duration, easing: 'cubic-bezier(0.22, 0.9, 0.24, 1)', fill: 'both' }));
  const icon = document.querySelector(`.app[data-app="${launched}"] i`);
  if ((opening || closing) && icon) {
    const { W, H } = S.layout;
    const ui = $('ui').getBoundingClientRect();
    const r = icon.getBoundingClientRect();
    const k = r.width / S.scale / W;
    // The top left square of the screen, shrunk to the icon's size and place.
    const small = {
      transformOrigin: '0 0',
      transform: `translate(${(r.x - ui.x) / S.scale}px, ${(r.y - ui.y) / S.scale}px) scale(${k})`,
      clipPath: `inset(0 ${Math.max(0, W - H)}px ${Math.max(0, H - W)}px 0 round ${W * 0.24}px)`,
      opacity: 0,
    };
    const full = { transformOrigin: '0 0', transform: 'translate(0, 0) scale(1)', clipPath: 'inset(0 0 0 0 round 0px)', opacity: 1 };
    const solid = { opacity: 1, offset: opening ? 0.25 : 0.7 };
    go(top, opening ? [small, solid, full] : [full, solid, small], opening ? 320 : 280);
    if (closing) go(home, [{ transform: 'scale(1.06)' }, { transform: 'scale(1)' }], 280);
  } else go(top, closing ? [{ opacity: 1 }, { opacity: 0 }] : [{ opacity: 0, transform: 'translateY(24px)' }, { opacity: 1, transform: 'none' }], 200);
  Promise.all(run.runs.map((x) => x.finished)).then(() => { if (motion === run) endMotion(); }, () => {});
}

/** Colour the bars like the page asked, with text that stays readable on top. */
function tint() {
  const tab = activeTab();
  const theme = S.view === 'browser' && tab && !blank(tab) && !tab.error && tab.head && tab.head.theme;
  const probe = h('i', { style: 'display:none' });
  if (theme) probe.style.color = theme;
  document.body.append(probe);
  const rgb = theme && probe.style.color ? getComputedStyle(probe).color.match(/[\d.]+/g).map(Number) : null;
  probe.remove();
  const dark = !!S.settings.darkMode;
  let ink = '';
  if (rgb) ink = rgb[0] * 0.299 + rgb[1] * 0.587 + rgb[2] * 0.114 > 150 ? '#15171a' : '#ffffff';
  const top = $('topbar');
  top.style.setProperty('--chrome', rgb ? `rgb(${rgb.slice(0, 3).join(',')})` : '');
  top.style.setProperty('--chrome-ink', ink);
  const onPicture = ['home', 'camera', 'scanner'].includes(S.view);
  const covered = S.view === 'browser' && S.standalone && S.layout.page.y === 0;
  // The page may have used a dark or light header behind the status bar, so follow the theme.
  root.style.setProperty('--status', onPicture ? '#fff' : ink || (covered && dark ? '#fff' : ''));
  root.style.setProperty('--homebar', onPicture ? '#fff' : '');
}

function drawBars(L) {
  const tab = activeTab();
  const typing = document.activeElement && document.activeElement.classList.contains('address');
  const top = $('topbar');
  const bottom = $('bottombar');
  if (S.standalone) {
    top.replaceChildren();
    return;
  }
  const shape = `${S.device}|${S.orientation}`;
  if (top.dataset.shape !== shape) {
    // Rebuild only when the arrangement changes, so typing in the address bar is never lost.
    top.dataset.shape = shape;
    const back = () => h('button', { class: 'ib back', 'aria-label': 'Back', onclick: () => nav('back') }, svg('back'));
    const forward = () => h('button', { class: 'ib forward', 'aria-label': 'Forward', onclick: () => nav('forward') }, svg('forward'));
    const tabs = () => h('button', { class: 'ib', 'aria-label': 'Show tabs', onclick: showTabs }, h('span', { class: 'count' }));
    const plus = () => h('button', { class: 'ib', 'aria-label': 'New tab', onclick: () => newTab() }, svg('plus'));
    const address = () => {
      const input = h('input', { class: 'address', 'aria-label': 'Address', placeholder: 'Search or type an address', spellcheck: 'false', autocomplete: 'off', enterkeyhint: 'go' });
      input.addEventListener('focus', () => {
        const t = activeTab();
        input.value = blank(t) ? '' : t.url;
        input.select();
        keyboard.show('shell', { type: 'url' });
      });
      input.addEventListener('blur', () => { drawBars(S.layout); keyboard.hideSoon('shell'); });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') input.blur();
        if (e.key !== 'Enter') return;
        const value = input.value;
        input.blur();
        go(value);
      });
      const pill = h('div', { class: 'pill' }, h('span', { class: 'lock' }), input, h('button', { class: 'ib reload', 'aria-label': 'Reload', onclick: () => nav(activeTab() && activeTab().loading ? 'stop' : 'reload') }, svg('reload', 19)));
      pill.addEventListener('click', (e) => { if (!e.target.closest('button')) input.focus(); });
      return pill;
    };
    top.replaceChildren();
    bottom.replaceChildren();
    if (L.bars.bottom) {
      bottom.append(
        h('div', { class: 'row' }, address()),
        h('div', { class: 'row buttons' }, back(), forward(), plus(), tabs(), h('button', { class: 'ib', 'aria-label': 'Home screen', onclick: goHome }, svg('home'))),
      );
    } else {
      const wide = S.device === 'tablet' || S.orientation === 'landscape';
      const pad = S.device.startsWith('ios') ? L.safe.left : 6;
      top.append(h('div', { class: 'row', style: `height:${L.bars.top}px;padding:0 ${pad}px` }, wide ? [back(), forward()] : null, address(), S.device === 'android' && !wide ? null : plus(), tabs()));
    }
  }
  for (const bar of [top, bottom]) {
    const q = (s) => bar.querySelector(s);
    if (q('.address') && !typing) {
      let shown = '';
      if (!blank(tab)) {
        try {
          const u = new URL(tab.url);
          shown = u.protocol === 'file:' ? decodeURIComponent(u.pathname.split('/').pop()) : S.device === 'android' ? u.host + (u.pathname === '/' ? '' : u.pathname) : u.host;
        } catch { shown = tab.url; }
      }
      q('.address').value = shown;
      q('.lock').innerHTML = blank(tab) ? icon('search', 17) : /^https:/.test(tab.url) ? icon('lock', 15) : '';
      q('.reload').innerHTML = icon(tab && tab.loading ? 'close' : 'reload', 19);
      q('.reload').setAttribute('aria-label', tab && tab.loading ? 'Stop' : 'Reload');
      q('.reload').hidden = blank(tab);
    }
    if (q('.back')) q('.back').disabled = !(tab && tab.canBack);
    if (q('.forward')) q('.forward').disabled = !(tab && tab.canForward);
    if (q('.count')) q('.count').textContent = String(S.tabs.length || 1);
  }
  $('progress').classList.toggle('on', !!(tab && tab.loading));
}

// ------------------------------------------------------------ browser

function newTab(activate = true) {
  const id = `tab${++tabCount}`;
  const view = document.createElement('webview');
  const tab = { id, url: '', title: '', loading: false, error: null, head: null, view, canBack: false, canForward: false };
  view.setAttribute('partition', 'persist:phone');
  view.setAttribute('allowpopups', '');
  view.setAttribute('src', 'about:blank');
  tab.ready = new Promise((resolve) => {
    view.addEventListener('dom-ready', async () => {
      await call('register', { tabId: id, wcId: view.getWebContentsId() });
      resolve();
    }, { once: true });
  });
  const update = () => {
    if (!view.isConnected) return;
    tab.canBack = view.canGoBack() && tab.url !== '';
    tab.canForward = view.canGoForward();
    if (tab.id === S.activeTab) render();
    else publish();
  };
  const moved = (e) => {
    if (e.isMainFrame === false) return;
    tab.url = e.url;
    update();
  };
  view.addEventListener('did-navigate', (e) => { tab.error = null; tab.head = null; moved(e); });
  view.addEventListener('did-navigate-in-page', moved);
  view.addEventListener('page-title-updated', (e) => { tab.title = e.title; update(); });
  view.addEventListener('did-start-loading', () => { tab.loading = true; update(); });
  view.addEventListener('did-stop-loading', () => { call('mayFocus').then((yes) => { if (yes && tab.id === S.activeTab) returnFocus(); }); tab.loading = false; if (!blank(tab)) tab.going = false; update(); });
  $('pages').append(view);
  S.tabs.push(tab);
  if (activate || !S.activeTab) selectTab(id);
  else render();
  return tab;
}

function selectTab(id) {
  S.activeTab = id;
  S.view = 'browser';
  $('tablist').hidden = true;
  keyboard.hide();
  call('activate', { tabId: id });
  drawStart();
  return render();
}

function closeTab(id) {
  const i = S.tabs.findIndex((t) => t.id === id);
  if (i < 0) return;
  const [tab] = S.tabs.splice(i, 1);
  for (const s of [...S.sheets]) if (s.tabId === id) s.close(null);
  tab.view.remove();
  if (S.activeTab === id) {
    const next = S.tabs[Math.min(i, S.tabs.length - 1)];
    S.activeTab = next ? next.id : null;
    if (next) call('activate', { tabId: next.id });
  }
  if (!S.tabs.length) goHome();
  else if (!$('tablist').hidden) showTabs();
  render();
}

function ensureTab() {
  return activeTab() || newTab();
}

async function go(input) {
  if (!String(input).trim()) return;
  const tab = ensureTab();
  S.view = 'browser'; // the tab may have been left open behind another app
  $('tablist').hidden = true;
  tab.going = true;
  tab.loading = true;
  tab.error = null;
  render();
  await tab.ready;
  await call('go', { tabId: tab.id, input });
}

function nav(action) {
  const tab = activeTab();
  if (!tab) return;
  if (action === 'reload' && tab.error) tab.error = null;
  call('nav', { tabId: tab.id, action });
}

function showTabs() {
  const L = S.layout;
  const list = $('tablist');
  list.style.padding = `${L.bars.status + 18}px ${L.safe.right + 20}px ${L.bars.nav + 40}px ${L.safe.left + 20}px`;
  list.replaceChildren(
    h('h2', { style: 'margin:0 0 16px;font-size:26px' }, 'Tabs'),
    h('div', { class: 'list' }, S.tabs.map((t) => h('div', {},
      h('button', { class: 'grow', style: 'text-align:left;min-height:44px', onclick: () => selectTab(t.id) }, blank(t) ? 'New tab' : t.title || t.url, h('small', {}, blank(t) ? 'Empty' : t.url)),
      h('button', { class: 'ib', 'aria-label': `Close ${t.title || 'tab'}`, onclick: () => closeTab(t.id) }, svg('close', 18))))),
    h('button', { class: 'primary', onclick: () => newTab() }, 'New tab'),
  );
  list.hidden = false;
  publish();
}

async function drawStart() {
  const box = $('start');
  const list = h('div', { class: 'list' });
  const link = (name, note, url) => h('button', { onclick: () => go(url) }, h('span', { class: 'grow' }, name, h('small', {}, note)));
  list.append(link('Test Lab', 'A practice page with buttons, forms, camera and QR codes', info.lab));
  box.replaceChildren(h('h2', {}, 'Open a site'), h('p', {}, 'Type an address such as localhost:3000, or pick one below.'), list);
  const ports = await call('localSites');
  for (const p of ports) list.prepend(link(`localhost:${p}`, 'Running on this computer', `http://localhost:${p}`));
}

function showError(tab, { code, description, url }) {
  tab.error = { description: plainError(description, code), url };
  tab.loading = false;
  tab.going = false;
  if (url) tab.url = url;
  $('pagefail').replaceChildren(
    h('h2', {}, "This page didn't load"),
    h('p', {}, plainError(description, code)),
    h('p', {}, url || ''),
    h('button', { class: 'primary', onclick: () => { tab.error = null; render(); go(url); } }, 'Try again'),
  );
  render();
}

function plainError(text, code) {
  if (/CONNECTION_REFUSED/.test(text)) return 'Nothing is running at that address. If it is your own site, start its dev server.';
  if (/NAME_NOT_RESOLVED/.test(text)) return 'There is no site with that name. Check the spelling.';
  if (/INTERNET_DISCONNECTED/.test(text)) return "The phone is offline. Turn the network back on in the phone's Settings.";
  if (/CERT/.test(text)) return 'The security certificate for this site is not valid.';
  if (/TIMED_OUT/.test(text)) return 'The site took too long to answer.';
  return `${text}${code ? ` (${code})` : ''}`;
}

// ------------------------------------------------------------ moving between apps

function openApp(name) {
  keyboard.hide();
  $('tablist').hidden = true;
  if (name === 'testlab') return go(info.lab);
  if (name === 'browser') {
    const tab = ensureTab();
    if (blank(tab)) drawStart();
  }
  S.view = name;
  if (name === 'photos') drawPhotos();
  if (name === 'settings') drawSettings();
  if (name === 'connect') drawConnect();
  return render();
}
function goHome() {
  if (S.picking) S.picking(null);
  keyboard.hide();
  $('tablist').hidden = true;
  S.view = 'home';
  return render();
}

/** Android's back button: closes whatever is on top, then goes back in the page, then home. */
function goBack() {
  if (topSheet()) return topSheet().back();
  if (keyboard.open) return keyboard.hide();
  if (!$('tablist').hidden) {
    $('tablist').hidden = true;
    return publish();
  }
  if (S.picking) return S.picking(null);
  const viewer = document.querySelector('.viewer');
  if (S.view === 'photos' && viewer) return viewer.remove();
  const tab = activeTab();
  if (S.view === 'browser' && tab && tab.canBack) return nav('back');
  return goHome();
}

function drawHome() {
  const app = (id, name, colour) => h('button', { class: 'app', 'data-app': id, onclick: () => { launched = id; openApp(id); } }, h('i', { style: `background:${colour}` }, svg(id, 32)), name);
  $('home').replaceChildren(
    h('div', { class: 'clockface' }, h('b', { id: 'bigclock' }), h('span', { id: 'date' })),
    h('div', { class: 'apps' },
      app('browser', 'Browser', '#1c6dd0'), app('camera', 'Camera', '#3b3f46'), app('scanner', 'QR Scanner', '#0f7b6c'), app('photos', 'Photos', '#b5483a'),
      app('testlab', 'Test Lab', '#7a4fb0'), app('settings', 'Settings', '#676d76'), app('connect', 'Connect AI', '#1f7a45')),
  );
}

function tick() {
  const now = new Date();
  const time = now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: false });
  if ($('clock').textContent === time) return;
  $('clock').textContent = time;
  $('bigclock').textContent = time;
  $('date').textContent = now.toLocaleDateString('en', { weekday: 'long', day: 'numeric', month: 'long' });
}

// ------------------------------------------------------------ photos

const scroller = (...children) => {
  const { bars, safe } = S.layout;
  return h('div', { class: 'page', style: `padding:${bars.status + 22}px ${Math.max(20, safe.right + bars.side)}px ${Math.max(bars.nav, safe.bottom) + 30}px ${Math.max(20, safe.left)}px` }, h('div', { class: 'inner' }, children));
};

async function drawPhotos() {
  const photos = await call('photos');
  $('photos').replaceChildren(scroller(
    h('h1', {}, 'Photos'),
    photos.length
      ? h('div', { class: 'grid' }, photos.map((p) => h('button', { 'aria-label': p.name, onclick: () => viewPhoto(p.name) }, h('img', { src: p.thumb, alt: '' }))))
      : h('p', { class: 'note', style: 'margin:0' }, 'Photos you take with the camera appear here.'),
  ));
}
async function viewPhoto(name) {
  const src = await call('photo', { name });
  const viewer = h('div', { class: 'viewer' }, h('img', { src, alt: name }), h('div', { class: 'row' },
    h('button', { onclick: () => viewer.remove() }, 'Done'),
    h('button', { onclick: async () => {
      const answer = await ask({ kind: 'confirm-own', title: 'Delete this photo?', message: "It moves to this computer's Recycle Bin.", yes: 'Delete' });
      if (answer) { await call('deletePhoto', { name }); drawPhotos(); }
    } }, 'Delete')));
  $('photos').append(viewer);
}

// ------------------------------------------------------------ settings

function drawSettings() {
  const s = S.settings;
  const toggle = (key, name, note, human) => h('button', { role: 'switch', 'aria-checked': String(!!s[key]), ...(human ? { 'data-human': true } : {}), onclick: () => change({ [key]: !s[key] }) }, h('span', { class: 'grow' }, name, note ? h('small', {}, note) : null), h('span', { class: 'switch' }));
  const choice = (key, name, options) => h('button', {
    onclick: async () => {
      const i = await ask({ kind: 'select', title: name, options: options.map(([v, label]) => ({ text: label, selected: s[key] === v })) });
      if (i !== null) change({ [key]: options[i][0] });
    },
  }, h('span', { class: 'grow' }, name), h('span', { class: 'value' }, (options.find(([v]) => v === s[key]) || ['', s[key]])[1]));
  const text = (name, value, set, hint) => h('button', { onclick: async () => {
    const v = await ask({ kind: 'prompt', own: true, message: name, value, hint });
    if (typeof v === 'string') set(v.trim());
  } }, h('span', { class: 'grow' }, name), h('span', { class: 'value' }, value || 'Default'));
  const keep = $('settings').firstChild ? $('settings').firstChild.scrollTop : 0;
  $('settings').replaceChildren(scroller(
    h('h1', {}, 'Settings'),
    h('h3', {}, 'Conditions'),
    h('div', { class: 'list' },
      toggle('darkMode', 'Dark mode'),
      choice('network', 'Network', [['online', 'Full speed'], ['4g', '4G'], ['slow-4g', 'Slow 4G'], ['3g', '3G'], ['offline', 'Offline']]),
      toggle('reducedMotion', 'Reduce motion'),
      toggle('keyboard', 'On-screen keyboard')),
    h('h3', {}, 'Place and language'),
    h('div', { class: 'list' },
      text('Location', `${s.location.latitude}, ${s.location.longitude}`, (v) => {
        const [latitude, longitude] = v.split(',').map(Number);
        if (Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180) change({ location: { latitude, longitude } });
        else toast('Type it as latitude, longitude');
      }, '48.8566, 2.3522'),
      text('Language', s.locale, (v) => {
        try { Intl.getCanonicalLocales(v || []); change({ locale: v }); } catch { toast('Use a code such as fr-FR'); }
      }, 'fr-FR'),
      text('Time zone', s.timezone, (v) => {
        try { if (v) new Intl.DateTimeFormat('en', { timeZone: v }); change({ timezone: v }); } catch { toast('Use a name such as Europe/Paris'); }
      }, 'Europe/Paris')),
    h('p', { class: 'note' }, 'Sites see this made-up location, never where you really are.'),
    h('h3', {}, 'Privacy'),
    h('div', { class: 'list' },
      toggle('laptopCamera', 'Camera sees this laptop', 'Shows your screen in the phone camera. AI agents cannot change this.', true),
      choice('permissions', 'When sites ask for access', [['ask', 'Ask me'], ['allow', 'Always allow'], ['deny', 'Always refuse']])),
    h('div', { class: 'list' }, h('button', { style: 'color:var(--bad)', onclick: async () => {
      if (await ask({ kind: 'confirm-own', title: 'Reset the phone?', message: 'This clears cookies, site data, tabs and permissions. Photos are kept.', yes: 'Reset' })) {
        await call('reset');
        toast('The phone has been reset');
      }
    } }, 'Reset the phone')),
    h('p', { class: 'note' }, `Tapdeck ${info.version}. Sites here are drawn by Chromium. Sizes, touch and safe areas match each device, but check important pages on a real device before launch.`),
    h('p', { class: 'note', style: 'margin-top:0' }, 'Tapdeck is an independent project. It is not made, approved or sponsored by Apple, Google, Anthropic or OpenAI. iOS, Safari, Android and other names belong to their owners and only say what is being simulated.'),
  ));
  $('settings').firstChild.scrollTop = keep;
}
async function change(patch) {
  await call('settings', patch);
}

// ------------------------------------------------------------ connect an AI

function drawConnect() {
  const c = info.connection;
  const copy = (text, label) => h('button', { class: 'primary', style: 'margin-bottom:26px', onclick: async () => { await call('copy', { text }); toast('Copied'); } }, label);
  $('connect').replaceChildren(scroller(
    h('h1', {}, 'Connect AI'),
    h('p', { class: 'note', style: 'margin:0 0 18px;font-size:15px' }, 'Paste this to Claude Code or Codex on this computer. There is nothing to set up.'),
    h('pre', { class: 'code' }, c.message),
    copy(c.message, 'Copy message for your AI'),
    h('h3', { style: 'margin-left:0' }, 'Connect Claude Code for good'),
    h('p', { class: 'note', style: 'margin:0 0 10px' }, 'Run this once in a terminal. After that, every new Claude session has the phone.'),
    h('pre', { class: 'code' }, c.claude),
    copy(c.claude, 'Copy command for Claude Code'),
    h('h3', { style: 'margin-left:0' }, 'Connect Codex for good'),
    h('pre', { class: 'code' }, c.codex),
    copy(c.codex, 'Copy command for Codex'),
    h('h3', { style: 'margin-left:0' }, 'Any other app that supports MCP'),
    h('pre', { class: 'code' }, JSON.stringify(c.json, null, 2)),
    copy(JSON.stringify(c.json, null, 2), 'Copy MCP settings'),
  ));
}

// ------------------------------------------------------------ dialogs and sheets

let sheetId = 0;
/** Show something the person or agent has to answer. Resolves with the answer. */
function ask(spec) {
  return new Promise((resolve) => {
    const tab = activeTab();
    const veil = h('div', { class: 'veil' });
    const box = h('div', { class: 'alert', role: 'dialog' });
    veil.append(box);
    let cancelValue = null;
    const sheet = {
      id: spec.id || `sheet${++sheetId}`,
      tabId: ['alert', 'confirm', 'prompt', 'files', 'select', 'value', 'share'].includes(spec.kind) && !spec.own ? tab && tab.id : null,
      what: 'dialog',
      title: '',
      message: '',
      buttons: () => [...box.querySelectorAll('.acts button, .picks button')].map((b) => b.getAttribute('aria-label') || b.textContent).slice(0, 40),
      back: () => sheet.close(cancelValue),
      close(value) {
        const i = S.sheets.indexOf(sheet);
        if (i < 0) return;
        S.sheets.splice(i, 1);
        veil.remove();
        keyboard.hide();
        publishNow().then(() => resolve(value));
      },
    };
    const say = (title, message, ...more) => {
      sheet.title = title || '';
      sheet.message = message || '';
      box.append(h('div', { class: 'say' }, title ? h('h4', {}, title) : null, message ? h('p', {}, message) : null, more));
    };
    const acts = (list, tall) => box.append(h('div', { class: `acts${tall ? ' tall' : ''}` }, list.map(([label, value, props = {}]) => h('button', { ...props, onclick: () => sheet.close(typeof value === 'function' ? value() : value) }, label))));
    const field = (value, hint, type = 'text') => {
      const input = h('input', { value: value || '', placeholder: hint || '', 'aria-label': spec.message || 'Value', spellcheck: 'false', enterkeyhint: 'done' });
      input.addEventListener('focus', () => keyboard.show('shell', { type }));
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') sheet.close(input.value); });
      setTimeout(() => { input.focus(); input.select(); }, 30);
      return input;
    };

    switch (spec.kind) {
      case 'alert':
        say(`${spec.site} says`, spec.message);
        acts([['OK', true, { class: 'strong' }]]);
        cancelValue = true;
        break;
      case 'confirm':
        say(`${spec.site} says`, spec.message);
        acts([['Cancel', false], ['OK', true, { class: 'strong' }]]);
        cancelValue = false;
        break;
      case 'prompt': {
        const input = field(spec.value, spec.hint);
        say(spec.own ? spec.message : `${spec.site} says`, spec.own ? '' : spec.message, input);
        acts([['Cancel', null], ['OK', () => input.value, { class: 'strong' }]]);
        break;
      }
      case 'confirm-own':
        say(spec.title, spec.message);
        acts([['Cancel', false], [spec.yes, true, { class: 'strong' }]]);
        cancelValue = false;
        break;
      case 'permission':
        sheet.what = 'permission request';
        say(`${spec.site} would like to ${spec.wants}`, spec.note);
        acts([["Don't Allow", 'deny'], ['Allow', 'allow', { class: 'strong' }]]);
        cancelValue = 'deny';
        break;
      case 'select':
        sheet.what = 'list of choices';
        say(spec.title || 'Choose one', '');
        acts([...spec.options.map((o, i) => [o.text || ' ', i, { disabled: o.disabled, 'aria-selected': o.selected ? 'true' : null }]), ['Cancel', null, { class: 'strong' }]], true);
        break;
      case 'value': {
        const formats = { date: '2026-01-31', time: '14:30', month: '2026-01', week: '2026-W05', 'datetime-local': '2026-01-31T14:30', color: '#3366ff' };
        const input = field(spec.value, formats[spec.type]);
        say(`Set the ${spec.type.replace('-local', '').replace('datetime', 'date and time')}`, `For example ${formats[spec.type]}`, input);
        acts([['Cancel', null], ['Set', () => input.value.trim(), { class: 'strong' }]]);
        break;
      }
      case 'share':
        sheet.what = 'share sheet';
        say('Share', [spec.title, spec.text, spec.url, spec.files ? `${spec.files} file${spec.files > 1 ? 's' : ''}` : ''].filter(Boolean).join('\n'));
        acts([['Cancel', 'cancel'], ['Share', 'share', { class: 'strong' }]]);
        cancelValue = 'cancel';
        break;
      case 'deeplink':
        sheet.what = 'message';
        say(`This opens ${spec.app}`, `On a real phone this link would leave the browser:\n${spec.url}`);
        acts([['OK', true, { class: 'strong' }]]);
        break;
      case 'download':
        sheet.what = 'download request';
        say(`Download "${spec.name}"?`, spec.size > 0 ? `${spec.size > 1e6 ? `${(spec.size / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(spec.size / 1000))} KB`}. It is saved in Tapdeck's own downloads folder.` : "It is saved in Tapdeck's own downloads folder.");
        acts([['Cancel', 'cancel'], ['Download', 'download', { class: 'strong' }]]);
        cancelValue = 'cancel';
        break;
      case 'files': {
        sheet.what = 'file picker';
        const chosen = new Set();
        const use = h('button', { class: 'strong', disabled: true, onclick: () => sheet.close([...chosen]) }, spec.multiple ? 'Use photos' : 'Use photo');
        const picks = h('div', { class: 'picks' }, spec.photos.map((p) => {
          const b = h('button', { 'aria-label': p.name, 'aria-pressed': 'false', onclick: () => {
            if (!spec.multiple) {
              chosen.clear();
              picks.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', 'false'));
            }
            if (chosen.has(p.name)) chosen.delete(p.name);
            else chosen.add(p.name);
            b.setAttribute('aria-pressed', String(chosen.has(p.name)));
            use.disabled = !chosen.size;
          } }, h('img', { src: p.thumb, alt: '' }));
          return b;
        }));
        say('Choose a photo', spec.photos.length ? '' : 'There are no photos yet. Take one with the camera.', picks);
        box.append(h('div', { class: 'acts tall' }, use, h('button', { onclick: async () => {
          sheet.waiting = veil.hidden = true;
          const name = await pickFromCamera();
          sheet.waiting = veil.hidden = false;
          publish();
          if (name) sheet.close([name]);
        } }, 'Take photo'), h('button', { onclick: () => sheet.close(null) }, 'Cancel')));
        break;
      }
      default:
        resolve(null);
        return;
    }
    S.sheets.push(sheet);
    $('sheets').append(veil);
    publishNow();
  });
}

/** Open the camera and wait for one photo, then come back to the page. */
function pickFromCamera() {
  return new Promise((resolve) => {
    const from = S.view;
    S.picking = (name) => {
      S.picking = null;
      S.view = from;
      render();
      resolve(name);
    };
    openApp('camera');
  });
}

// ------------------------------------------------------------ feedback

let toastTimer = 0;
function toast(text) {
  const t = $('toast');
  t.textContent = text;
  t.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('on'), 1800);
}
function ripple({ x, y, toX, toY }) {
  const dot = h('i', { class: 'finger', style: `left:${x}px;top:${y}px` });
  $('ripples').append(dot);
  if (toX !== undefined) dot.animate([{ left: `${x}px`, top: `${y}px` }, { left: `${toX}px`, top: `${toY}px` }], { duration: 400, fill: 'forwards' });
  dot.addEventListener('animationend', () => dot.remove());
}

// ------------------------------------------------------------ controls beside the phone

let paused = false;
let busyTimer = 0;
/**
 * Minimize or close once the mouse button is up. Windows finishes a press by bringing the window
 * forward, and giving the page its focus back does the same, so doing it any earlier is undone.
 */
let leaving = false;
function leave(how) {
  if (leaving) return;
  leaving = true;
  let gone = false;
  const go = () => {
    if (gone) return;
    gone = true;
    document.removeEventListener('mouseup', up, true);
    call(how);
    setTimeout(() => { leaving = false; }, 400);
  };
  const up = () => setTimeout(go, 60);
  document.addEventListener('mouseup', up, true);
  setTimeout(go, 450); // in case the release is one that gets lost
}

/** The strip is built once. Rebuilding it while a button is held down would lose the click. */
const strip = {};
function buildTools() {
  const b = (id, name, label, onclick) => {
    strip[id] = h('button', { 'aria-label': label, 'data-human': true, onclick }, svg(name, 20));
    return strip[id];
  };
  $('tools').replaceChildren(
    h('div', { class: 'grip' }),
    b('android', 'android', 'Android', () => setDevice({ device: 'android' })),
    b('ios', 'island', 'iOS', () => setDevice({ device: 'ios' })),
    b('ios-notch', 'notch', 'iOS (notch)', () => setDevice({ device: 'ios-notch' })),
    b('tablet', 'tablet', 'Tablet', () => setDevice({ device: 'tablet' })),
    h('hr'),
    b('rotate', 'rotate', 'Rotate', () => setDevice({ orientation: S.orientation === 'portrait' ? 'landscape' : 'portrait' })),
    b('app', 'fullscreen', 'Installed-app mode (no browser bars)', () => setDevice({ standalone: !S.standalone })),
    b('shot', 'shot', 'Screenshot (copies it and saves to Photos)', async () => { await call('screenshot'); toast('Copied and saved to Photos'); }),
    b('size', 'size', "Small, medium or large (or drag the phone's bottom corner)", () => call('settings', { size: S.settings.size < 0.6 ? 0.72 : S.settings.size < 0.9 ? 1 : 0.5 })),
    b('pin', 'pin', 'Keep on top', () => call('settings', { onTop: !S.settings.onTop })),
    h('hr'),
    b('ai', 'pause', 'Pause AI control', () => { paused = !paused; call('pause', { on: paused }); drawTools(); }),
    h('hr'),
    b('min', 'minus', 'Minimize', () => leave('minimize')),
    b('close', 'close', 'Close Tapdeck', () => leave('close')),
  );
  strip.ai.classList.add('ai');
}
function drawTools() {
  for (const id of ['android', 'ios', 'ios-notch', 'tablet']) strip[id].setAttribute('aria-pressed', String(S.device === id));
  strip.app.setAttribute('aria-pressed', String(S.standalone));
  strip.pin.setAttribute('aria-pressed', String(!!S.settings.onTop));
  strip.ai.setAttribute('aria-label', paused ? 'Let AI control the phone' : 'Pause AI control');
  strip.ai.classList.remove('busy');
  if (strip.ai.classList.contains('paused') !== paused || !strip.ai.dataset.drawn) {
    strip.ai.dataset.drawn = '1';
    strip.ai.classList.toggle('paused', paused);
    strip.ai.innerHTML = icon(paused ? 'play' : 'pause', 20);
  }
}
function tips() {
  const tip = h('div', { id: 'tip', hidden: true });
  document.body.append(tip);
  const show = (text, near) => {
    tip.textContent = text;
    tip.hidden = false;
    const r = near.getBoundingClientRect();
    tip.style.left = `${Math.max(4, r.left - tip.offsetWidth - 8)}px`;
    tip.style.top = `${r.top + r.height / 2 - tip.offsetHeight / 2}px`;
  };
  $('tools').addEventListener('mouseover', (e) => {
    const b = e.target.closest('button');
    if (b) show(b.getAttribute('aria-label'), b);
    else tip.hidden = true;
  });
  $('tools').addEventListener('mouseleave', () => { tip.hidden = true; });
}

async function setDevice({ device = S.device, orientation = S.orientation, standalone = S.standalone }) {
  if (topSheet() && topSheet().tabId) {
    toast('Answer the page first');
    return;
  }
  const reload = device !== S.device || standalone !== S.standalone;
  Object.assign(S, { device, orientation, standalone });
  keyboard.hide();
  drawHome();
  $('clock').textContent = '';
  tick();
  if (S.view === 'photos') drawPhotos();
  await render();
  if (S.view === 'settings') drawSettings();
  if (S.view === 'connect') drawConnect();
  if (S.view === 'photos') drawPhotos();
  if (!$('tablist').hidden) showTabs();
  await call('relayout', { device, orientation, standalone, reload });
  await publishNow();
}

/**
 * Send keystrokes to the page again. Pressing anything on the phone's own interface quietly
 * moves Chromium's keyboard target away from the page. This never brings the window forward.
 */
function focusPage() {
  const tab = activeTab();
  if (!tab || leaving) return;
  if (document.activeElement === tab.view) tab.view.blur();
  tab.view.focus();
}

// ------------------------------------------------------------ requests from the main process

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** What a finger at this screen position touches, and how to send it pointer events. */
function finger({ x, y }) {
  const s = $('screen').getBoundingClientRect();
  const point = (p) => ({ clientX: s.x + p.x * S.scale, clientY: s.y + p.y * S.scale });
  const start = point({ x, y });
  const el = document.elementFromPoint(start.clientX, start.clientY);
  if (!el) throw new Error('There is nothing on the phone at that position.');
  const send = (type, p = { x, y }) => {
    const Kind = type.startsWith('pointer') ? PointerEvent : MouseEvent;
    return el.dispatchEvent(new Kind(type, { bubbles: true, cancelable: true, composed: true, view: window, button: 0, buttons: /up|click/.test(type) ? 0 : 1, pointerId: 1, pointerType: 'touch', isPrimary: true, ...point(p) }));
  };
  return { el, send };
}

const nextFrame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

const rpc = {
  ask,
  dismiss: ({ id }) => { const s = S.sheets.find((x) => x.id === id); if (s) s.close(null); },
  toast: ({ text }) => toast(text),
  setDevice,
  openApp: ({ app }) => openApp(app),
  newTab: async () => { const t = newTab(); await t.ready; return { tabId: t.id }; },
  ensureTab: async ({ newTab: fresh }) => {
    const t = fresh ? newTab() : ensureTab();
    if (S.view !== 'browser' || !$('tablist').hidden) await openApp('browser');
    await t.ready;
    await publishNow();
    return { tabId: t.id };
  },
  closeAllTabs: async () => {
    for (const s of [...S.sheets]) s.close(null);
    for (const t of S.tabs.splice(0)) t.view.remove();
    S.activeTab = null;
    await goHome();
    await publishNow();
  },
  pageLoading: ({ tabId }) => {
    const t = S.tabs.find((x) => x.id === tabId);
    if (!t) return;
    t.going = true;
    t.loading = true;
    t.error = null;
    render();
  },
  // The attempt is over. If nothing was shown (a download, say), the start page comes back.
  pageSettled: ({ tabId }) => { const t = S.tabs.find((x) => x.id === tabId); if (t) { t.going = false; render(); } },
  pageError: ({ tabId, ...e }) => { const t = S.tabs.find((x) => x.id === tabId); if (t) showError(t, e); },
  head: ({ tabId, cover, theme, hasViewport }) => {
    const t = S.tabs.find((x) => x.id === tabId);
    if (!t) return;
    t.head = { cover, theme, hasViewport };
    if (tabId === S.activeTab) return render();
    return undefined;
  },
  focus: ({ tabId, ...f }) => {
    if (tabId !== S.activeTab || S.view !== 'browser') return;
    if (f.editable && f.touched) keyboard.show('page', f);
    else if (!f.editable) keyboard.hideSoon('page');
  },
  settings: async (next) => {
    const resized = S.settings.size !== next.size || S.settings.darkMode !== next.darkMode;
    S.settings = next;
    if (S.view === 'settings') drawSettings();
    if (!next.keyboard) keyboard.hide();
    if (resized) await render();
    else drawTools();
  },
  camera: (view) => camera.setView(view),
  rest: ({ on }) => camera.rest(on),
  decode: ({ image }) => camera.decodeImage(image),
  scan: () => camera.scanEverything(),
  agent: ({ text }) => {
    lively(false);
    const b = document.querySelector('#tools .ai');
    if (!b || paused) return;
    b.classList.add('busy');
    b.setAttribute('aria-label', `AI: ${text}`);
    clearTimeout(busyTimer);
    busyTimer = setTimeout(drawTools, 2500);
  },
  ripple,
  clean: async () => {
    $('ripples').replaceChildren();
    $('toast').classList.remove('on');
    const tip = $('tip');
    if (tip) tip.hidden = true;
    await nextFrame();
  },
  screenRect: () => { const r = $('screen').getBoundingClientRect(); return { x: r.x, y: r.y, scale: S.scale }; },
  frameRect: () => { const r = $('device').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; },
  pageRect: () => {
    const s = $('screen').getBoundingClientRect();
    const t = activeTab();
    const r = (t ? t.view : $('pages')).getBoundingClientRect();
    return { x: (r.x - s.x) / S.scale, y: (r.y - s.y) / S.scale, w: r.width / S.scale, h: r.height / S.scale };
  },
  hit: ({ x, y }) => {
    const s = $('screen').getBoundingClientRect();
    const windowX = s.x + x * S.scale;
    const windowY = s.y + y * S.scale;
    const el = document.elementFromPoint(windowX, windowY);
    if (el && el.tagName === 'WEBVIEW') {
      const r = el.getBoundingClientRect();
      return { guest: true, x: (windowX - r.x) / S.scale, y: (windowY - r.y) / S.scale };
    }
    return { shell: true, windowX, windowY, human: !!(el && el.closest('[data-human]')), covered: !!(el && el.closest('#keyboard')) };
  },
  place,
  resized: async ({ size }) => {
    $('corner').classList.remove('on');
    S.settings = { ...S.settings, size };
    await render();
    returnFocus();
  },
  focusPage,
  keyboardTop: () => {
    if (!keyboard.open) return { y: S.layout.H };
    return { y: Math.floor(($('keyboard').getBoundingClientRect().y - $('screen').getBoundingClientRect().y) / S.scale) };
  },
  leaveField: () => { if (document.activeElement && document.activeElement.tagName === 'INPUT') document.activeElement.blur(); },
  pressAt: async ({ x, y, hold }) => {
    const { el, send } = finger({ x, y });
    const target = el.closest('button, input') || el;
    send('pointerdown');
    // Buttons that must not take focus, such as the keyboard's keys, cancel this event.
    if (send('mousedown')) {
      if (target.matches('button, input')) target.focus({ preventScroll: true });
      else if (document.activeElement) document.activeElement.blur();
    }
    await pause(hold);
    send('pointerup');
    send('mouseup');
    if (!target.isConnected) throw new Error('That disappeared while it was being pressed. Read the screen and try again.');
    if (target !== el && typeof target.click === 'function') target.click();
    else if (typeof el.click === 'function') el.click();
    else send('click');
  },
  dragAt: async ({ from, to, time }) => {
    const { send } = finger(from);
    send('pointerdown');
    for (let i = 1; i <= 12; i++) {
      await pause(time / 12);
      send('pointermove', { x: from.x + ((to.x - from.x) * i) / 12, y: from.y + ((to.y - from.y) * i) / 12 });
    }
    send('pointerup', to);
  },
  shellField: () => ({ focused: !!document.activeElement && document.activeElement.tagName === 'INPUT' }),
  shellType: ({ text, clear, enter, key }) => {
    const el = document.activeElement;
    if (!el || el.tagName !== 'INPUT') throw new Error('No field is selected on the phone.');
    if (clear) el.value = '';
    if (text) document.execCommand('insertText', false, text);
    const name = key || (enter ? 'enter' : '');
    if (name === 'backspace') document.execCommand('delete');
    else if (name === 'space') document.execCommand('insertText', false, ' ');
    else if (name) el.dispatchEvent(new KeyboardEvent('keydown', { key: { enter: 'Enter', escape: 'Escape', tab: 'Tab' }[name] || name, bubbles: true }));
  },
  scrollShell: ({ x, y, dx, dy }) => {
    const s = $('screen').getBoundingClientRect();
    let el = document.elementFromPoint(s.x + x * S.scale, s.y + y * S.scale);
    for (; el && el.id !== 'screen'; el = el.parentElement) {
      const cs = getComputedStyle(el);
      if (/auto|scroll/.test(cs.overflowY + cs.overflowX) && (el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1)) {
        el.scrollBy(dx, dy);
        return true;
      }
    }
    return false;
  },
  shortcut: ({ name }) => {
    lively(true);
    return name === 'home' ? goHome() : goBack();
  },
  button: ({ name }) => {
    if (name === 'home') return goHome();
    if (name === 'back') return goBack();
    if (name === 'hide_keyboard') return keyboard.hide();
    if (name === 'close_tab') return S.activeTab ? closeTab(S.activeTab) : undefined;
    if (S.view !== 'browser') throw new Error('Open the browser first.');
    return nav(name);
  },
};

/**
 * Leave the page holding the keyboard focus whenever it is showing. If the phone's own controls
 * kept it, the next press on the page would move the focus in the middle of the press, and
 * Chromium then forgets that the press ever ended.
 */
function returnFocus() {
  const tab = activeTab();
  const typing = document.activeElement && document.activeElement.tagName === 'INPUT';
  if (S.view === 'browser' && tab && !blank(tab) && !tab.error && $('tablist').hidden && !topSheet() && !typing) focusPage();
}

/**
 * Make buttons work the moment they are pressed. Windows can lose the release of the mouse when
 * the keyboard focus moves between the web page and the phone in the middle of a press, and then
 * the browser never reports a click.
 */
function actOnPress() {
  let handled = false;
  let timer = 0;
  const leaveFocusSoon = (ms) => {
    clearTimeout(timer);
    timer = setTimeout(returnFocus, ms);
  };
  // Every press sends exactly one pointerdown, even when the mousedown or the release goes missing.
  document.addEventListener('pointerdown', (e) => {
    if (!e.isTrusted || e.button !== 0) return; // an agent's presses are complete by themselves
    lively(true);
    handled = false;
    // After a lost release the event can name the previous button, so go by position instead.
    const under = document.elementFromPoint(e.clientX, e.clientY);
    const button = under && under.closest('button');
    if (under && under.closest('#corner')) {
      e.preventDefault();
      grabCorner();
      return;
    }
    if (under && under.matches('#finder:not(.through)')) {
      camera.grab();
      return;
    }
    if (!button) {
      // The browser may not get as far as putting the cursor in the field by itself.
      const field = under && (under.closest('input') || (under.closest('.pill') && under.closest('.pill').querySelector('input')));
      // Once now and once more after the window has finished moving the focus over.
      if (field) for (const ms of [0, 80]) setTimeout(() => { if (document.activeElement !== field) field.focus(); }, ms);
      // The phone's body, the clear edge around it and the strip's background move the phone. So does
      // the camera picture, because moving the phone is how its camera looks around.
      else if (!under || under.matches('html, body, #device, .key, #tools, .grip, #tools hr, #finder.through')) call('startMove');
      return;
    }
    if (button.disabled) return;
    handled = true;
    button.click();
    leaveFocusSoon(0); // the button has done its work, so there is no need to wait for the release
  }, true);
  document.addEventListener('mouseup', (e) => { if (e.isTrusted) leaveFocusSoon(30); }, true);
  // The browser's own click for the same press must not count twice.
  document.addEventListener('click', (e) => {
    if (!e.isTrusted || !handled || e.detail === 0) return; // detail 0 is the Enter or Space key
    handled = false;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
}

// ------------------------------------------------------------ start

const keyboard = createKeyboard({
  el: $('keyboard'),
  h,
  svg,
  enabled: () => S.settings.keyboard,
  changed: publish,
  // Slide the page up so the field being typed in stays above the keyboard.
  pan: (amount) => { $('pages').style.transform = amount ? `translateY(${-amount}px)` : ''; },
  sendText: (text) => { focusPage(); return call('type', { tabId: S.activeTab, text }); },
  sendKey: (key) => { focusPage(); return call('key', { tabId: S.activeTab, key }); },
  shellKey: (key, text) => { try { rpc.shellType(text ? { text } : { key }); } catch { /* the field closed */ } },
});

const camera = createCamera({
  el: $('camera'),
  h,
  svg,
  call,
  toast,
  open: (url) => {
    launched = 'browser';
    toast(`Opening ${url.replace(/^https?:\/\//, '').split('/')[0]}`);
    go(url);
  },
  taken: (photo) => { if (S.picking) S.picking(photo.name); },
  picking: () => !!S.picking,
  openPhotos: () => openApp('photos'),
  scale: () => S.scale,
});

async function start() {
  info = await call('init');
  for (const d of info.devices) S.devices[d.id] = d;
  S.settings = info.settings;
  S.device = info.settings.device;
  S.orientation = info.settings.orientation;
  $('signals').innerHTML = icon('signal', 17) + icon('wifi', 17) + icon('battery', 24);
  $('homebar').addEventListener('click', goHome);
  $('navbar').append(
    h('button', { 'aria-label': 'Back button', onclick: goBack }, svg('tri', 18)),
    h('button', { 'aria-label': 'Home button', onclick: goHome }, svg('circle', 18)),
    h('button', { 'aria-label': 'Tabs button', onclick: () => { openApp('browser'); showTabs(); } }, svg('square', 18)),
  );
  window.addEventListener('click', () => call('clicked'));
  actOnPress();
  buildTools();
  drawHome();
  tick();
  setInterval(tick, 1000);
  window.host.serve(async (method, args) => {
    if (!Object.hasOwn(rpc, method)) throw new Error(`Unknown request ${method}`);
    return rpc[method](args || {});
  });
  await render();
  tips();
  await publishNow();
  await call('ready');
  if (info.sample) camera.makeSamples();
}
start();
