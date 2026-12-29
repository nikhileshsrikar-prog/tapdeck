'use strict';
// Runs before every page in the phone's browser. It replaces the few things that would
// otherwise escape to the desktop (dialogs, pickers, the webcam) with the phone's own versions.

const { contextBridge, ipcRenderer } = require('electron');

const config = ipcRenderer.sendSync('guest:config');
const cameraListeners = new Set();
ipcRenderer.on('guest:camera-update', (_e, view) => cameraListeners.forEach((fn) => fn(view)));

const bridge = {
  // Blocks the page until the person or agent answers, exactly like a real dialog.
  dialog: (type, message, value) => ipcRenderer.sendSync('guest:dialog', { type, message, value }),
  camera: (request) => ipcRenderer.invoke('guest:camera', request),
  onCamera: (fn) => { cameraListeners.add(fn); },
  share: (data) => ipcRenderer.invoke('guest:share', data),
  detect: (image) => ipcRenderer.invoke('guest:detect', image),
  toast: (text) => ipcRenderer.send('guest:toast', text),
};

if (config) contextBridge.executeInMainWorld({ func: installPhone, args: [bridge, config] });

// This function is serialised and runs in the page itself, so it can only use its arguments.
function installPhone(bridge, config) {
  const put = (target, name, value) => Object.defineProperty(target, name, { value, configurable: true, writable: true, enumerable: true });
  const getter = (target, name, get) => Object.defineProperty(target, name, { get, configurable: true, enumerable: true });
  const text = (v) => (v === undefined ? '' : String(v));

  put(window, 'alert', function alert(message) { bridge.dialog('alert', text(message), ''); });
  put(window, 'confirm', function confirm(message) { return bridge.dialog('confirm', text(message), '') === true; });
  put(window, 'prompt', function prompt(message, value) {
    const answer = bridge.dialog('prompt', text(message), text(value));
    return typeof answer === 'string' ? answer : null;
  });
  put(window, 'print', function print() { bridge.toast('The page asked to print'); });

  const nav = Navigator.prototype;
  getter(nav, 'vendor', () => config.vendor);
  if (config.ios) {
    try { delete window.chrome; } catch { /* already gone */ }
    delete nav.userAgentData;
    delete nav.vibrate;
    delete nav.getBattery;
    delete nav.connection;
    delete window.BarcodeDetector;
    // Safari only offers notifications to web apps added to the Home Screen.
    if (!config.standalone) delete window.Notification;
    getter(nav, 'standalone', () => config.standalone);
  }
  if (config.standalone) {
    const real = window.matchMedia.bind(window);
    put(window, 'matchMedia', function matchMedia(query) {
      const mode = /\(\s*display-mode\s*:\s*([a-z-]+)\s*\)/.exec(query);
      return mode ? real(mode[1] === 'standalone' ? 'all' : 'not all') : real(query);
    });
  }

  put(nav, 'share', async function share(data) {
    if (!data || !(data.url || data.text || data.title || (data.files && data.files.length))) throw new TypeError('No known share data fields supplied.');
    const url = data.url === undefined ? '' : new URL(data.url, location.href).href;
    const ok = await bridge.share({ title: text(data.title), text: text(data.text), url, files: data.files ? data.files.length : 0 });
    if (!ok) throw new DOMException('Share canceled', 'AbortError');
  });
  put(nav, 'canShare', function canShare(data) { return !!data && !!(data.url || data.text || data.title || data.files); });

  if (!config.ios && window.isSecureContext) {
    const FORMATS = ['aztec', 'code_128', 'code_39', 'code_93', 'codabar', 'data_matrix', 'ean_13', 'ean_8', 'itf', 'pdf417', 'qr_code', 'upc_a', 'upc_e'];
    put(window, 'BarcodeDetector', class BarcodeDetector {
      constructor(options = {}) { this.formats = options.formats || FORMATS; }
      static async getSupportedFormats() { return FORMATS.slice(); }
      async detect(source) {
        const w = source.videoWidth || source.naturalWidth || source.displayWidth || source.width;
        const h = source.videoHeight || source.naturalHeight || source.displayHeight || source.height;
        if (!w || !h) return [];
        const k = Math.min(1, 1600 / Math.max(w, h));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(w * k);
        canvas.height = Math.round(h * k);
        const g = canvas.getContext('2d');
        if (source instanceof ImageData) g.putImageData(source, 0, 0);
        else g.drawImage(source, 0, 0, canvas.width, canvas.height);
        const codes = await bridge.detect(canvas.toDataURL('image/png'));
        return codes.filter((c) => this.formats.includes(c.format)).map((c) => {
          const corners = c.points.map((p) => ({ x: p.x / k, y: p.y / k }));
          const xs = corners.map((p) => p.x);
          const ys = corners.map((p) => p.y);
          const box = new DOMRectReadOnly(Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
          return { rawValue: c.text, format: c.format, boundingBox: box, cornerPoints: corners };
        });
      }
    });
  }

  if (!navigator.mediaDevices) return; // not a secure page: a real phone has no camera here either
  const media = MediaDevices.prototype;
  const realGetUserMedia = media.getUserMedia;
  const live = new Set();
  let granted = false;
  bridge.onCamera((view) => live.forEach((cam) => cam.update(view)));
  const pick = (c, name, fallback) => {
    const v = c && typeof c === 'object' ? c[name] : undefined;
    if (v === undefined || v === null) return fallback;
    if (typeof v !== 'object') return v;
    const best = v.exact ?? v.ideal ?? v.max ?? v.min;
    return Array.isArray(best) ? best[0] : best ?? fallback;
  };

  async function openCamera(constraints, first) {
    const facing = pick(constraints, 'facingMode', pick(constraints, 'deviceId', '') === 'tapdeck-back' ? 'environment' : 'user');
    const back = facing === 'environment';
    // Phone cameras hand back an upright picture when the phone is upright.
    let w = Number(pick(constraints, 'width', 1280)) || 1280;
    let h = Number(pick(constraints, 'height', 720)) || 720;
    const portrait = window.innerHeight >= window.innerWidth;
    if (portrait ? w > h : h > w) [w, h] = [h, w];
    const shrink = Math.min(1, 1920 / Math.max(w, h));
    w = Math.max(2, Math.round(w * shrink));
    h = Math.max(2, Math.round(h * shrink));

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const g = canvas.getContext('2d', { alpha: false });
    let view = first;
    let picture = null; // the image being filmed, when it is not the laptop
    let key = '';
    let closed = false;
    const screens = new Map(); // every monitor being filmed, by its id
    const opening = new Set();
    let fresh = true; // there is something new to draw
    let drawnAt = 0;
    const stopScreens = () => {
      for (const s of screens.values()) s.srcObject.getTracks().forEach((t) => t.stop());
      screens.clear();
    };
    const laptop = () => back && view.kind === 'laptop';
    let rate = 8;
    let movedAt = performance.now();
    const openScreen = async (id, again) => {
      if ((screens.has(id) && !again) || opening.has(id)) return;
      opening.add(id);
      try {
        const stream = await realGetUserMedia.call(navigator.mediaDevices, {
          video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: id, maxWidth: 2560, maxHeight: 1600, maxFrameRate: rate } },
        });
        const video = document.createElement('video');
        video.muted = true;
        video.srcObject = stream;
        await video.play();
        if (closed || !laptop()) stream.getTracks().forEach((t) => t.stop());
        else {
          const old = screens.get(id);
          screens.set(id, video);
          if (old) old.srcObject.getTracks().forEach((t) => t.stop());
          const next = () => {
            if (closed || screens.get(id) !== video) return;
            fresh = true;
            video.requestVideoFrameCallback(next);
          };
          video.requestVideoFrameCallback(next);
          fresh = true;
        }
      } finally {
        opening.delete(id);
      }
    };
    const near = (t) => t.x < 0.9 && t.y < 1.1 && t.x + t.w > -0.9 && t.y + t.h > -1.1;

    const load = async () => {
      if (laptop()) {
        key = 'laptop';
        // The monitor next door is opened early, so crossing over to it shows no gap.
        for (const t of view.tiles || []) if (t.sourceId !== view.sourceId && near(t)) openScreen(t.sourceId).catch(() => {});
        await openScreen(view.sourceId);
        return;
      }
      const want = `image:${back ? view.imageId : 'front'}`;
      if (want === key) return;
      key = want;
      const img = new Image();
      img.src = back ? view.image : view.front;
      await img.decode();
      stopScreens();
      picture = img;
    };

    const draw = () => {
      g.fillStyle = '#101012';
      g.fillRect(0, 0, w, h);
      if (laptop() && view.tiles) {
        // Looking through the phone: every monitor in its true place, as one space.
        for (const t of view.tiles) {
          const s = screens.get(t.sourceId);
          const x = w / 2 + t.x * h;
          const y = h / 2 + t.y * h;
          if (s && s.videoWidth && x < w && y < h && x + t.w * h > 0 && y + t.h * h > 0) g.drawImage(s, x, y, t.w * h, t.h * h);
        }
      } else if (laptop()) {
        const s = screens.get(view.sourceId);
        if (!s || !s.videoWidth) return;
        const sw = s.videoWidth;
        const sh = s.videoHeight;
        // h is the slice of laptop height the camera sees; the width follows from its shape.
        const ch = view.h * sh;
        const cw = (ch * w) / h;
        const clamp = (c, part, full) => (part >= full ? full / 2 : Math.min(full - part / 2, Math.max(part / 2, c)));
        const k = w / cw;
        g.drawImage(s, w / 2 - clamp(view.cx * sw, cw, sw) * k, h / 2 - clamp(view.cy * sh, ch, sh) * k, sw * k, sh * k);
      } else if (picture) {
        const sw = picture.naturalWidth;
        const sh = picture.naturalHeight;
        const k = back ? Math.min(w / sw, h / sh) * 0.9 : Math.max(w / sw, h / sh);
        g.drawImage(picture, (w - sw * k) / 2, (h - sh * k) / 2, sw * k, sh * k);
      }
    };

    await load();
    draw();
    const stream = canvas.captureStream(15);
    const track = stream.getVideoTracks()[0];
    // Draw only what is new, with one picture a second at the least so the page sees a live camera.
    const timer = setInterval(() => {
      const now = performance.now();
      // Filming the screen is heavy, so it is slowed down once the phone lies still. The old picture
      // stays until the new one is there, and moving the phone redraws it at every position anyway.
      const want = now - movedAt < 3000 ? 8 : 3;
      if (want !== rate && laptop()) {
        rate = want;
        for (const id of screens.keys()) openScreen(id, true).catch(() => {});
      }
      if (!fresh && now - drawnAt < 1000) return;
      fresh = false;
      drawnAt = now;
      draw();
    }, 66);
    const cam = {
      update(next) {
        if (next.cx !== view.cx || next.cy !== view.cy) movedAt = performance.now();
        view = next;
        fresh = true;
        load().then(() => { fresh = true; }, () => {});
      },
    };
    live.add(cam);
    const stop = track.stop.bind(track);
    const id = back ? 'tapdeck-back' : 'tapdeck-front';
    put(track, 'stop', () => {
      clearInterval(timer);
      live.delete(cam);
      closed = true;
      stopScreens();
      stop();
    });
    getter(track, 'label', () => (back ? 'Back Camera' : 'Front Camera'));
    const settings = track.getSettings.bind(track);
    put(track, 'getSettings', () => ({ ...settings(), width: w, height: h, aspectRatio: w / h, frameRate: 15, facingMode: back ? 'environment' : 'user', deviceId: id }));
    put(track, 'getCapabilities', () => ({ width: { min: 1, max: 1920 }, height: { min: 1, max: 1920 }, facingMode: [back ? 'environment' : 'user'], deviceId: id, frameRate: { min: 1, max: 15 } }));
    put(track, 'applyConstraints', async () => {});
    return track;
  }

  function openMicrophone() {
    // A silent track: the phone never listens to the real room.
    const ctx = new AudioContext();
    const out = ctx.createMediaStreamDestination();
    const quiet = ctx.createGain();
    quiet.gain.value = 0;
    const tone = ctx.createOscillator();
    tone.connect(quiet).connect(out);
    tone.start();
    return out.stream.getAudioTracks()[0];
  }

  put(media, 'getUserMedia', async function getUserMedia(constraints) {
    const wants = constraints || {};
    if (!wants.video && !wants.audio) throw new TypeError("Failed to execute 'getUserMedia' on 'MediaDevices': At least one of audio and video must be requested");
    const view = await bridge.camera({ video: !!wants.video, audio: !!wants.audio });
    if (!view.ok) throw new DOMException(view.message || 'Permission denied', view.error || 'NotAllowedError');
    granted = true;
    const tracks = [];
    if (wants.video) tracks.push(await openCamera(wants.video, view));
    if (wants.audio) tracks.push(openMicrophone());
    return new MediaStream(tracks);
  });
  const device = (kind, deviceId, label) => ({ kind, deviceId: granted ? deviceId : '', groupId: granted ? 'tapdeck' : '', label: granted ? label : '', toJSON() { return { kind, deviceId, label }; } });
  put(media, 'enumerateDevices', async function enumerateDevices() {
    return [device('videoinput', 'tapdeck-front', 'Front Camera'), device('videoinput', 'tapdeck-back', 'Back Camera'), device('audioinput', 'tapdeck-mic', 'Microphone')];
  });
  if (config.phone) delete media.getDisplayMedia; // phones cannot share their screen from a web page
}

// ---- Things the phone's own interface needs to know about the page ----

window.addEventListener('click', () => ipcRenderer.send('guest:clicked'), true);

const EDITABLE = /^(text|search|email|url|tel|password|number|)$/;
const PICKER = /^(date|time|month|week|datetime-local|color)$/;
const target = (e) => (e.composedPath && e.composedPath()[0]) || e.target;
const isField = (el) => el && el.nodeType === 1 && (el.isContentEditable || el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && EDITABLE.test(el.type))) && !el.readOnly && !el.disabled;

const reportField = (el) => {
  const r = el.getBoundingClientRect();
  ipcRenderer.send('guest:focus', {
    editable: true,
    type: el.type || 'text',
    inputMode: el.inputMode || '',
    enterKeyHint: el.enterKeyHint || '',
    form: !!el.form,
    multiline: el.tagName === 'TEXTAREA' || el.isContentEditable,
    top: r.top,
    bottom: r.bottom,
    main: window === window.top,
    // Phones only open the keyboard when a person's touch caused the focus.
    touched: navigator.userActivation ? navigator.userActivation.isActive : true,
  });
};
window.addEventListener('focusin', (e) => { const el = target(e); if (isField(el)) reportField(el); }, true);
window.addEventListener('click', (e) => { const el = target(e); if (isField(el)) reportField(el); }, true);
window.addEventListener('focusout', () => ipcRenderer.send('guest:focus', { editable: false }), true);

// Dropdowns and date fields would open desktop pop-ups, so the phone shows its own picker.
const pickable = (el) => el && el.nodeType === 1 && !el.disabled && ((el.tagName === 'SELECT' && el.size < 2 && !el.multiple) || (el.tagName === 'INPUT' && PICKER.test(el.type) && !el.readOnly));
window.addEventListener('mousedown', (e) => { if (pickable(target(e))) { e.preventDefault(); target(e).focus(); } }, true);
window.addEventListener('click', async (e) => {
  const el = target(e);
  if (!pickable(el)) return;
  e.preventDefault();
  const done = () => {
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  if (el.tagName === 'SELECT') {
    const options = [...el.options].map((o) => ({ text: o.text.trim(), disabled: o.disabled, selected: o.selected }));
    const index = await ipcRenderer.invoke('guest:pick', { kind: 'select', options });
    if (typeof index === 'number' && el.options[index] && index !== el.selectedIndex) {
      el.selectedIndex = index;
      done();
    }
  } else {
    const value = await ipcRenderer.invoke('guest:pick', { kind: el.type, value: el.value, min: el.min, max: el.max });
    if (typeof value === 'string' && value !== el.value) {
      el.value = value;
      done();
    }
  }
}, true);

if (window === window.top) {
  let last = '';
  const readHead = () => {
    const viewport = document.querySelector('meta[name="viewport" i]');
    const themes = [...document.querySelectorAll('meta[name="theme-color" i]')];
    const theme = themes.find((m) => !m.media || window.matchMedia(m.media).matches);
    const content = viewport ? viewport.content : '';
    const info = { hasViewport: !!viewport, cover: /viewport-fit\s*=\s*cover/i.test(content), theme: theme ? theme.content : '' };
    const next = JSON.stringify(info);
    if (next === last) return;
    last = next;
    ipcRenderer.send('guest:head', info);
  };
  const start = () => {
    readHead();
    if (document.head) new MutationObserver(readHead).observe(document.head, { childList: true, subtree: true, attributes: true, attributeFilter: ['content', 'media'] });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
}
