'use strict';
// One browser tab inside the phone. Everything here talks to the page through the
// Chrome DevTools Protocol, so touches and keys are real input events, not simulated clicks.

const { nativeImage } = require('electron');
const { DEVICES } = require('./devices');
const { createCanvas, paste, toImage } = require('./images');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const KEYS = {
  enter: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  tab: { key: 'Tab', code: 'Tab', vk: 9 },
  backspace: { key: 'Backspace', code: 'Backspace', vk: 8 },
  delete: { key: 'Delete', code: 'Delete', vk: 46 },
  escape: { key: 'Escape', code: 'Escape', vk: 27 },
  space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
  up: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  down: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  left: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
  right: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
  end: { key: 'End', code: 'End', vk: 35 },
};

const NETWORKS = {
  online: { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 },
  '4g': { offline: false, latency: 60, downloadThroughput: (9 * 1024 * 1024) / 8, uploadThroughput: (3 * 1024 * 1024) / 8 },
  'slow-4g': { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 },
  '3g': { offline: false, latency: 400, downloadThroughput: (400 * 1024) / 8, uploadThroughput: (400 * 1024) / 8 },
  offline: { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 },
};

const LOG_LIMIT = 300;

class Guest {
  constructor(wc, tabId, onEvent) {
    this.wc = wc;
    this.tabId = tabId;
    this.onEvent = onEvent;
    this.logs = [];
    this.requests = new Map();
    this.dialogs = 0; // how many alert/confirm/prompt boxes are blocking the page
    this.viewport = {};
    this.focus = null;
    this.lastError = null;
  }

  async attach() {
    const d = this.wc.debugger;
    if (!d.isAttached()) d.attach('1.3');
    d.on('message', (_e, method, params) => this.onMessage(method, params));
    await Promise.all([
      this.cdp('Page.enable'),
      this.cdp('Runtime.enable'),
      this.cdp('DOM.enable'),
      this.cdp('Log.enable'),
      this.cdp('Network.enable', { maxTotalBufferSize: 1024 * 1024, maxResourceBufferSize: 256 * 1024 }),
    ]);
    await this.cdp('Page.setInterceptFileChooserDialog', { enabled: true });
    await this.cdp('Emulation.setFocusEmulationEnabled', { enabled: true });
  }

  cdp(method, params = {}, timeout = 15000) {
    if (this.wc.isDestroyed()) return Promise.reject(new Error('That tab is closed.'));
    let timer;
    return Promise.race([
      this.wc.debugger.sendCommand(method, params),
      new Promise((_r, reject) => {
        timer = setTimeout(() => reject(new Error(`The page did not respond to ${method} within ${timeout / 1000}s.`)), timeout);
      }),
    ]).finally(() => clearTimeout(timer));
  }

  log(kind, text, extra = {}) {
    const last = this.logs[this.logs.length - 1];
    if (last && last.kind === kind && last.text === text) {
      last.count = (last.count || 1) + 1;
      return;
    }
    this.logs.push({ kind, text: String(text).slice(0, 1500), time: Date.now(), ...extra });
    if (this.logs.length > LOG_LIMIT) this.logs.shift();
  }

  onMessage(method, p) {
    switch (method) {
      case 'Runtime.consoleAPICalled': {
        const text = (p.args || [])
          .map((a) => {
            if (a.value !== undefined) return typeof a.value === 'string' ? a.value : JSON.stringify(a.value);
            if (a.preview && a.preview.properties) {
              return `{${a.preview.properties.map((x) => `${x.name}: ${x.value}`).join(', ')}}`;
            }
            return a.description || a.type;
          })
          .join(' ');
        const frame = p.stackTrace && p.stackTrace.callFrames && p.stackTrace.callFrames[0];
        const kind = p.type === 'error' || p.type === 'assert' ? 'error' : p.type === 'warning' ? 'warning' : 'console';
        this.log(kind, text, frame && frame.url ? { where: `${frame.url}:${frame.lineNumber + 1}` } : {});
        break;
      }
      case 'Runtime.exceptionThrown': {
        const d = p.exceptionDetails;
        const text = (d.exception && d.exception.description) || d.text;
        this.log('error', `Uncaught: ${text}`, d.url ? { where: `${d.url}:${d.lineNumber + 1}` } : {});
        break;
      }
      case 'Log.entryAdded':
        if (p.entry.source !== 'network' && p.entry.level === 'error') this.log('error', p.entry.text, { where: p.entry.url });
        break;
      case 'Network.requestWillBeSent':
        this.requests.set(p.requestId, { url: p.request.url, method: p.request.method });
        if (this.requests.size > 500) this.requests.delete(this.requests.keys().next().value);
        break;
      case 'Network.responseReceived':
        if (p.response.status >= 400) {
          const r = this.requests.get(p.requestId) || {};
          this.log('network', `${r.method || 'GET'} ${p.response.url} returned ${p.response.status}`);
        }
        break;
      case 'Network.loadingFailed': {
        const r = this.requests.get(p.requestId);
        if (r && !p.canceled && p.errorText !== 'net::ERR_ABORTED') {
          this.log('network', `${r.method} ${r.url} failed: ${p.blockedReason || p.errorText}`);
        }
        this.requests.delete(p.requestId);
        break;
      }
      case 'Network.loadingFinished':
        this.requests.delete(p.requestId);
        break;
      case 'Page.fileChooserOpened':
        this.onEvent('file-chooser', { guest: this, backendNodeId: p.backendNodeId, multiple: p.mode === 'selectMultiple' });
        break;
      default:
    }
  }

  /** Make the page believe it is running on the given device. */
  async applyDevice(deviceId, layout, settings) {
    const d = DEVICES[deviceId];
    const { page, insets, W, H, portrait } = layout;
    const ios = d.os !== 'android';
    const tablet = d.id === 'tablet';
    await this.cdp('Emulation.setDeviceMetricsOverride', {
      width: page.w,
      height: page.h,
      deviceScaleFactor: d.dpr,
      mobile: true,
      screenWidth: W,
      screenHeight: H,
      positionX: 0,
      positionY: 0,
      screenOrientation: portrait
        ? { type: 'portraitPrimary', angle: 0 }
        : { type: 'landscapePrimary', angle: 90 },
    });
    await Promise.all([
      this.cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }),
      this.cdp('Emulation.setEmitTouchEventsForMouse', { enabled: true, configuration: tablet ? 'desktop' : 'mobile' }),
      this.cdp('Emulation.setSafeAreaInsetsOverride', { insets }),
      this.cdp('Emulation.setUserAgentOverride', {
        userAgent: d.ua,
        platform: d.platform,
        acceptLanguage: settings.locale || 'en-US',
        ...(ios ? {} : { userAgentMetadata: d.uaMetadata }),
      }),
      this.cdp('Emulation.setEmulatedMedia', {
        features: [
          { name: 'prefers-color-scheme', value: settings.darkMode ? 'dark' : 'light' },
          { name: 'prefers-reduced-motion', value: settings.reducedMotion ? 'reduce' : '' },
        ],
      }),
      this.cdp('Network.emulateNetworkConditions', NETWORKS[settings.network] || NETWORKS.online),
      // Both of these reject if the same value is already set, which is harmless.
      this.cdp('Emulation.setLocaleOverride', settings.locale ? { locale: settings.locale } : {}).catch(() => {}),
      this.cdp('Emulation.setTimezoneOverride', { timezoneId: settings.timezone || '' }).catch(() => {}),
      settings.location
        ? this.cdp('Emulation.setGeolocationOverride', { ...settings.location, accuracy: 10 })
        : this.cdp('Emulation.clearGeolocationOverride'),
    ]);
  }

  /** Run JavaScript in the page and return its value. */
  async eval(expression, { timeout = 15000 } = {}) {
    const check = (r) => {
      if (!r.exceptionDetails) return r.result;
      const e = r.exceptionDetails;
      throw new Error((e.exception && (e.exception.description || String(e.exception.value))) || e.text);
    };
    // replMode allows a bare "await" but hands back promises unfinished, so finish them here.
    let result = check(await this.cdp('Runtime.evaluate', { expression, awaitPromise: true, userGesture: true, replMode: true }, timeout));
    if (result.subtype === 'promise') result = check(await this.cdp('Runtime.awaitPromise', { promiseObjectId: result.objectId }, timeout));
    if (result.unserializableValue) return result.unserializableValue;
    if (!result.objectId) return result.value;
    if (result.subtype === 'node' || result.type === 'function') return result.description;
    try {
      return check(await this.cdp('Runtime.callFunctionOn', { objectId: result.objectId, functionDeclaration: 'function () { return this; }', returnByValue: true }, timeout)).value;
    } catch {
      return result.description; // things like window cannot be copied out of the page
    } finally {
      this.cdp('Runtime.releaseObject', { objectId: result.objectId }).catch(() => {});
    }
  }

  call(fn, args) {
    return this.eval(`(${fn.toString()})(${JSON.stringify(args)})`);
  }

  async touch(type, points) {
    // While alert() is open the page thread is stopped and never acknowledges the event,
    // so do not wait for an answer that cannot come.
    const sent = this.cdp('Input.dispatchTouchEvent', { type, touchPoints: points });
    sent.catch(() => {});
    await Promise.race([sent, sleep(1200)]);
  }

  /** Touches are given in the page's own units, which differ from screen points on a zoomed page. */
  async zoom() {
    const k = await this.eval('visualViewport.scale');
    return k > 0 ? k : 1;
  }

  /** Wait until the page has been drawn, by when the phone has settled on a zoom level. */
  async drawn() {
    await Promise.race([
      this.eval('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))').catch(() => {}),
      sleep(600),
    ]);
  }

  async tap(px, py, { hold = 0, double = false } = {}) {
    const k = await this.zoom();
    const x = px / k;
    const y = py / k;
    for (let i = 0; i < (double ? 2 : 1); i++) {
      await this.touch('touchStart', [{ x, y }]);
      await sleep(hold || 40);
      await this.touch('touchEnd', []);
      if (double && i === 0) await sleep(80);
    }
  }

  async swipe(start, end, duration = 300) {
    const k = await this.zoom();
    const from = { x: start.x / k, y: start.y / k };
    const to = { x: end.x / k, y: end.y / k };
    const steps = Math.max(5, Math.round(duration / 16));
    await this.touch('touchStart', [from]);
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      await this.touch('touchMove', [{ x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t }]);
      await sleep(12);
    }
    await sleep(120); // rest before lifting, so the page stops where the finger stopped
    await this.touch('touchEnd', []);
  }

  async key(name) {
    const k = KEYS[name];
    if (!k) throw new Error(`Unknown key "${name}". Use one of: ${Object.keys(KEYS).join(', ')}.`);
    const base = { key: k.key, code: k.code, windowsVirtualKeyCode: k.vk };
    const down = this.cdp('Input.dispatchKeyEvent', { type: k.text ? 'keyDown' : 'rawKeyDown', ...base, ...(k.text ? { text: k.text } : {}) });
    down.catch(() => {});
    await Promise.race([down, sleep(1200)]);
    const up = this.cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    up.catch(() => {});
    await Promise.race([up, sleep(1200)]);
  }

  async type(text) {
    if (text.length > 400) {
      await this.cdp('Input.insertText', { text });
      return;
    }
    for (const ch of text) {
      if (this.dialogs) return;
      if (ch === '\n') await this.key('enter');
      else if (ch.length === 1 && ch >= ' ' && ch <= '~') {
        const upper = ch.toUpperCase();
        const base = { key: ch, windowsVirtualKeyCode: /[A-Z0-9 ]/.test(upper) ? upper.charCodeAt(0) : 0 };
        await this.cdp('Input.dispatchKeyEvent', { type: 'keyDown', text: ch, ...base });
        await this.cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
      } else await this.cdp('Input.insertText', { text: ch });
    }
  }

  /** Wait until the page has finished loading, or the time runs out. */
  async settle(timeout = 15000) {
    const end = Date.now() + timeout;
    let quiet = 0;
    while (Date.now() < end) {
      if (this.wc.isDestroyed() || this.dialogs) return true;
      quiet = this.wc.isLoadingMainFrame() || this.wc.isLoading() ? 0 : quiet + 1;
      if (quiet >= 3) return true;
      await sleep(30);
    }
    return false;
  }

  /** The visible part of the page, one pixel per point. */
  async captureView({ layout, monitorScale }) {
    const v = await this.eval('({x: scrollX + visualViewport.offsetLeft, y: scrollY + visualViewport.offsetTop, k: visualViewport.scale, dpr: devicePixelRatio})');
    const { w, h } = layout.page;
    // The page is really drawn at the monitor's scale, not the phone's. Asking for more pixels
    // than that returns garbage, so capture exactly what was drawn and shrink it smoothly.
    const shot = await this.cdp('Page.captureScreenshot', {
      format: 'png',
      clip: { x: v.x, y: v.y, width: w / v.k, height: h / v.k, scale: (monitorScale * v.k) / v.dpr },
      optimizeForSpeed: true,
    }, 30000);
    return nativeImage.createFromBuffer(Buffer.from(shot.data, 'base64')).resize({ width: w, height: h, quality: 'best' });
  }

  /** The whole page, scrolled through and stitched together. */
  async captureFull({ layout, monitorScale }) {
    const LIMIT = 9000;
    const { w, h } = layout.page;
    const page = await this.eval(`(() => {
      const pinned = [];
      for (const el of document.querySelectorAll('body *')) {
        if (!/fixed|sticky/.test(getComputedStyle(el).position)) continue;
        const r = el.getBoundingClientRect();
        pinned.push({ el, low: r.top + r.height / 2 > innerHeight / 2, was: el.style.visibility });
      }
      window[Symbol.for('tapdeck.pinned')] = { pinned, x: scrollX, y: scrollY };
      return { height: document.documentElement.scrollHeight, k: visualViewport.scale };
    })()`);
    const total = Math.max(h, Math.round(page.height * page.k));
    const canvas = createCanvas(w, Math.min(total, LIMIT));
    try {
      for (let top = 0; top < canvas.height; top += h) {
        const last = top + h >= total;
        // Fixed headers belong once at the top and fixed footers once at the bottom.
        const at = await this.eval(`(async () => {
          for (const p of window[Symbol.for('tapdeck.pinned')].pinned) p.el.style.visibility = (p.low ? ${last} : ${top === 0}) ? p.was : 'hidden';
          scrollTo({ left: 0, top: ${top / page.k}, behavior: 'instant' });
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          return scrollY;
        })()`);
        await sleep(60);
        paste(canvas, await this.captureView({ layout, monitorScale }), 0, Math.round(at * page.k));
      }
    } finally {
      await this.eval(`(() => {
        const key = Symbol.for('tapdeck.pinned');
        for (const p of window[key].pinned) p.el.style.visibility = p.was;
        scrollTo({ left: window[key].x, top: window[key].y, behavior: 'instant' });
        delete window[key];
      })()`).catch(() => {});
    }
    return { image: toImage(canvas), truncated: total > LIMIT };
  }

  async setFiles(backendNodeId, files) {
    await this.cdp('DOM.setFileInputFiles', { files, backendNodeId });
  }
}

module.exports = { Guest, KEYS, NETWORKS, sleep };
