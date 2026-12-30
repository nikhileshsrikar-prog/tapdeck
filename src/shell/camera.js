// The phone's camera and QR scanner. The picture is the laptop screen, or a picture an
// agent holds up to it.
import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';

let decoder = null;
/** Load the barcode reader from the app's own files, never from the internet. */
function loadDecoder() {
  if (!decoder) {
    decoder = window.host.call('decoder').then((bytes) => prepareZXingModule({ overrides: { wasmBinary: new Uint8Array(bytes).buffer }, fireImmediately: true }));
  }
  return decoder;
}
const FORMAT = { QRCode: 'qr_code', MicroQRCode: 'qr_code', Aztec: 'aztec', DataMatrix: 'data_matrix', PDF417: 'pdf417', Code128: 'code_128', Code39: 'code_39', Code93: 'code_93', Codabar: 'codabar', 'EAN-13': 'ean_13', EAN13: 'ean_13', 'EAN-8': 'ean_8', EAN8: 'ean_8', ITF: 'itf', 'UPC-A': 'upc_a', UPCA: 'upc_a', 'UPC-E': 'upc_e', UPCE: 'upc_e' };

async function decode(imageData, thorough) {
  await loadDecoder();
  const found = await readBarcodes(imageData, { tryHarder: thorough, tryRotate: thorough, tryInvert: thorough, tryDownscale: true, maxNumberOfSymbols: thorough ? 20 : 4 });
  return found.filter((r) => r.isValid !== false && r.text).map((r) => {
    const p = r.position;
    return { text: r.text, format: FORMAT[r.format] || String(r.format).toLowerCase(), points: [p.topLeft, p.topRight, p.bottomRight, p.bottomLeft].map(({ x, y }) => ({ x, y })) };
  });
}

// Filming the screen is the heaviest thing the phone does. Moving the phone is smooth either way,
// because the picture is redrawn at every new position. So once the phone lies still and people
// work elsewhere, a couple of pictures a second are enough.
const MOVING = 8;
const STILL = 2;
const STILL_AFTER = 3000;

export function createCamera({ el, h, svg, call, toast, open, taken, picking, openPhotos, scale }) {
  const canvas = h('canvas', { id: 'finder' });
  const g = canvas.getContext('2d', { alpha: false });
  const top = h('div', { class: 'camtop' });
  const low = h('div', { class: 'camlow' });
  const aim = h('div', { class: 'aim' }, h('i'));
  const probe = document.createElement('canvas');
  const pg = probe.getContext('2d', { willReadFrequently: true });
  el.append(canvas, aim, top, low);

  let view = null; // what the main process says the camera is looking at
  let on = false;
  let mode = 'camera';
  let area = { x: 0, y: 0, w: 1, h: 1 };
  let last = null; // the most recent layout, to start again from after being minimized
  let movedAt = 0; // when the phone was last moved
  let source = null; // { el, w, h, key }
  let loading = null;
  let frame = 0;
  let found = null;
  let lastRoll = '';
  let first = ''; // where the phone was when the camera opened, to know when the hint has done its job

  // ---------- picture source

  // Every monitor being filmed. More than one while the phone lies across two of them.
  const screens = new Map();
  const opening = new Map();
  let round = 0; // goes up when the camera closes, so a screen that opens too late is let go again
  const stopStream = () => {
    round++;
    for (const s of screens.values()) s.stream.getTracks().forEach((t) => t.stop());
    screens.clear();
    opening.clear();
  };
  let rate = MOVING;
  const letGo = (s) => s.stream.getTracks().forEach((t) => t.stop());
  async function film(id) {
    const mine = round;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: id, maxWidth: 2560, maxHeight: 1600, maxFrameRate: rate } } });
    const video = document.createElement('video');
    video.muted = true;
    video.srcObject = stream;
    await video.play();
    const s = { key: id, stream, el: video, get w() { return video.videoWidth; }, get h() { return video.videoHeight; } };
    if (mine !== round) {
      letGo(s);
      throw new Error('the camera was closed');
    }
    // Draw when a new picture arrives instead of sixty times a second.
    const next = () => {
      if (screens.get(id) !== s) return;
      redraw();
      video.requestVideoFrameCallback(next);
    };
    screens.set(id, s);
    video.requestVideoFrameCallback(next);
    return s;
  }
  function openScreen(id) {
    if (screens.has(id)) return Promise.resolve(screens.get(id));
    if (!opening.has(id)) opening.set(id, film(id).finally(() => opening.delete(id)));
    return opening.get(id);
  }
  /** Film faster or slower. The old picture stays until the new one is there, so nothing blinks. */
  async function pace() {
    const want = performance.now() - movedAt < STILL_AFTER ? MOVING : STILL;
    if (want === rate || !on) return;
    rate = want;
    for (const [id, old] of [...screens]) {
      const s = await film(id).catch(() => null);
      if (!s) return;
      if (source === old) source = s;
      letGo(old);
    }
    redraw();
  }
  /** Close enough to the phone that it could be needed any moment. */
  const near = (t) => t.x < 0.9 && t.y < 1.1 && t.x + t.w > -0.9 && t.y + t.h > -1.1;
  async function openSource(v) {
    if (v.kind === 'laptop') {
      if (v.tiles) for (const t of v.tiles) if (near(t)) openScreen(t.sourceId).catch(() => {});
      source = await openScreen(v.sourceId);
    } else if (!source || source.key !== `image:${v.imageId}`) {
      const img = new Image();
      img.src = v.image;
      await img.decode();
      stopStream();
      source = { key: `image:${v.imageId}`, el: img, w: img.naturalWidth, h: img.naturalHeight };
    }
    return source;
  }
  function load() {
    if (!view) return Promise.resolve();
    const v = view;
    loading = (loading || Promise.resolve()).then(() => openSource(v)).catch((e) => { if (on) toast(`The camera could not start: ${e.message}`); });
    return loading;
  }

  // ---------- framing

  const clamp = (c, part, full) => (part >= full ? full / 2 : Math.min(full - part / 2, Math.max(part / 2, c)));
  const tileBox = (t, w, height) => ({ x: w / 2 + t.x * height, y: height / 2 + t.y * height, w: t.w * height, h: t.h * height });
  function framing(w, height) {
    if (!source || !source.w) return null;
    if (view.kind !== 'laptop') {
      const k = Math.min(w / source.w, height / source.h) * 0.9;
      return { k, x: (w - source.w * k) / 2, y: (height - source.h * k) / 2 };
    }
    const ch = view.h * source.h;
    const cw = (ch * w) / height;
    const cx = clamp(view.cx * source.w, cw, source.w);
    const cy = clamp(view.cy * source.h, ch, source.h);
    const k = w / cw;
    return { k, x: w / 2 - cx * k, y: height / 2 - cy * k };
  }
  function paint(ctx, w, height) {
    ctx.fillStyle = '#101012';
    ctx.fillRect(0, 0, w, height);
    if (view && view.kind === 'laptop' && view.tiles) {
      for (const t of view.tiles) {
        const s = screens.get(t.sourceId);
        const b = tileBox(t, w, height);
        if (s && s.w && b.x < w && b.y < height && b.x + b.w > 0 && b.y + b.h > 0) ctx.drawImage(s.el, b.x, b.y, b.w, b.h);
      }
      return;
    }
    const f = framing(w, height);
    if (f) ctx.drawImage(source.el, f.x, f.y, source.w * f.k, source.h * f.k);
  }
  let changed = 0; // counts every new picture, so codes are only looked for in new ones
  function redraw() {
    changed++;
    if (!on || frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (on) paint(g, canvas.width, canvas.height);
    });
  }

  // ---------- reading codes

  async function watch() {
    let looked = -1;
    while (on) {
      pace();
      if (source && source.w && !picking() && looked !== changed) {
        looked = changed;
        // No point in looking at more detail than the screen behind the phone has.
        const tall = Math.min(1000, Math.max(560, canvas.height));
        probe.width = Math.round((area.w / area.h) * tall);
        probe.height = tall;
        paint(pg, probe.width, probe.height);
        const codes = await decode(pg.getImageData(0, 0, probe.width, probe.height), false).catch(() => []);
        if (!on) return;
        const next = codes[0] ? codes[0].text : null;
        if (next !== found) {
          found = next;
          drawLow();
          // The QR scanner goes straight to a link. The camera only offers it, as on a real phone.
          if (found && isLink(found) && mode === 'scanner') {
            open(found);
            return;
          }
        }
      }
      await new Promise((r) => setTimeout(r, mode === 'scanner' || performance.now() - movedAt < 3000 ? 300 : 900));
    }
  }

  // ---------- controls

  const place = () => (view ? `${view.sourceId} ${view.cx} ${view.cy}` : '');
  const isLink = (t) => /^https?:\/\//i.test(t);
  function drawLow() {
    if (!view) return;
    const zoom = (value, label) => h('button', { class: 'chip', 'aria-pressed': String(Math.abs(view.zoom - value) < 0.02), 'aria-label': `Zoom ${label}`, onclick: () => call('setCamera', { zoom: value }) }, label);
    const whole = view.aspect ? (area.w / area.h) / view.aspect : 0.35;
    const laptop = view.kind === 'laptop';
    const code = found && !picking()
      ? h('button', { class: 'result', onclick: () => (isLink(found) ? open(found) : call('copy', { text: found }).then(() => toast('Copied'))) }, isLink(found) ? `Open ${found.replace(/^https?:\/\//, '')}` : `Copy "${found}"`)
      : mode === 'scanner' ? h('div', { class: 'chip' }, !laptop ? 'Looking for a code' : view.follow ? 'Move the phone over a QR code' : 'Drag to aim at a QR code on the laptop')
        : laptop && view.follow && place() === first ? h('div', { class: 'chip' }, 'Move the phone to look around') : null;
    low.replaceChildren(...[
      code,
      laptop ? h('div', { class: 'zooms' }, view.follow ? null : zoom(Math.round(whole * 100) / 100, 'All'), zoom(1, '1x'), zoom(2, '2x'), zoom(4, '4x')) : null,
      mode === 'camera' ? h('div', { class: 'shoot' },
        h('button', { class: 'roll', 'aria-label': 'Open Photos', onclick: openPhotos }, lastRoll ? h('img', { src: lastRoll, alt: '' }) : null),
        h('button', { class: 'shutter', 'aria-label': 'Take photo', onclick: shoot }, h('i')),
        h('span', { style: 'width:48px' })) : null,
    ].filter(Boolean));
  }
  function drawTop() {
    if (!view) return;
    const label = view.source === 'laptop' ? (view.screens > 1 ? `Laptop screen ${view.screenIndex + 1} of ${view.screens}` : 'Laptop screen') : view.source === 'qr' ? 'QR code' : 'Picture';
    canvas.classList.toggle('through', view.kind === 'laptop' && !!view.follow);
    top.replaceChildren(
      view.kind === 'laptop' && view.follow ? '' : h('button', { class: 'chip', 'aria-label': view.source === 'laptop' ? `${label}, switch screen` : `${label}, go back to the laptop screen`, onclick: () => (view.source === 'laptop' ? call('nextScreen') : call('setCamera', { source: 'laptop', follow: true })) }, svg('screen', 17), label),
      ...(view.kind === 'laptop' ? [h('button', { class: 'chip', 'aria-pressed': String(!!view.follow), 'aria-label': 'Look through the phone', onclick: () => call('setCamera', { follow: !view.follow }) }, svg('follow', 17), 'Look through')] : []),
    );
  }

  let shooting = false;
  async function shoot() {
    if (shooting) return;
    shooting = true;
    try {
      // Pressed while the camera is still starting: take the picture as soon as there is one.
      for (let i = 0; on && !(source && source.w) && i < 100; i++) await new Promise((r) => setTimeout(r, 50));
      if (!on) return;
      if (source && source.w) await capture();
      else toast('The camera did not start');
    } finally {
      shooting = false;
    }
  }
  async function capture() {
    const shot = document.createElement('canvas');
    const k = 1600 / Math.max(area.w, area.h);
    shot.width = Math.round(area.w * k);
    shot.height = Math.round(area.h * k);
    paint(shot.getContext('2d', { alpha: false }), shot.width, shot.height);
    const flash = h('div', { class: 'flash' });
    el.append(flash);
    flash.addEventListener('animationend', () => flash.remove());
    const photo = await call('savePhoto', { dataUrl: shot.toDataURL('image/jpeg', 0.9) });
    await refreshRoll();
    taken(photo);
  }
  async function refreshRoll() {
    const [first] = await call('photos');
    lastRoll = first ? first.thumb : '';
    if (on) drawLow();
  }

  // Drag the picture to look around the laptop screen; scroll to zoom.
  let drag = null;
  canvas.addEventListener('pointerdown', (e) => {
    // Only an agent's finger is handled here; a person's mouse goes through grab().
    if (e.isTrusted || !view || view.kind !== 'laptop' || view.follow || !source) return;
    drag = { x: e.clientX, y: e.clientY, cx: view.cx, cy: view.cy };
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag || !source) return;
    const shown = canvas.getBoundingClientRect();
    const perPixel = (view.h * source.h) / shown.height;
    call('setCamera', { cx: drag.cx - ((e.clientX - drag.x) * perPixel) / source.w, cy: drag.cy - ((e.clientY - drag.y) * perPixel) / source.h });
  });
  canvas.addEventListener('pointerup', () => { drag = null; });
  canvas.addEventListener('pointercancel', () => { drag = null; });
  canvas.addEventListener('wheel', (e) => { if (view && view.kind === 'laptop') call('setCamera', { zoom: view.zoom * (e.deltaY < 0 ? 1.12 : 1 / 1.12) }); }, { passive: true });

  // ---------- what the rest of the phone uses

  return {
    layout(L, current) {
      last = [L, current];
      const want = current === 'camera' || current === 'scanner';
      mode = current === 'scanner' ? 'scanner' : 'camera';
      if (want) {
        const bottom = Math.max(L.bars.nav, L.safe.bottom);
        area = { x: 0, y: 0, w: L.W, h: L.H };
        Object.assign(canvas.style, { left: '0', top: '0', width: `${L.W}px`, height: `${L.H}px` });
        // Exactly as many pixels as are really shown, however big or small the phone is drawn.
        const k = window.devicePixelRatio * scale();
        if (canvas.width !== Math.round(L.W * k) || canvas.height !== Math.round(L.H * k)) {
          canvas.width = Math.round(L.W * k);
          canvas.height = Math.round(L.H * k);
          redraw();
        }
        top.style.top = `${Math.max(L.bars.status, 12) + 8}px`;
        low.style.bottom = `${bottom + 18}px`;
        const side = Math.min(L.W, L.H) * (L.portrait ? 0.68 : 0.5);
        aim.hidden = mode !== 'scanner';
        Object.assign(aim.style, { width: `${side}px`, height: `${side}px`, left: `${(L.W - side) / 2}px`, top: `${(L.H - side) * 0.42}px` });
        drawTop();
        drawLow();
      }
      if (want === on) {
        if (on) call('cameraOpen', { open: true }).then((v) => this.setView(v));
        return;
      }
      on = want;
      if (on) {
        found = null;
        call('cameraOpen', { open: true }).then((v) => {
          view = v;
          first = place();
          this.setView(v);
        });
        refreshRoll();
        movedAt = performance.now();
        rate = MOVING;
        redraw();
        watch();
      } else {
        call('cameraOpen', { open: false });
        stopStream();
        source = null;
      }
    },
    async setView(v) {
      // While the phone is being moved this runs for every step, so only redraw what changed.
      const looks = (x) => (x ? [x.kind, x.source, x.follow, x.zoom, x.screenIndex, x.screens, x.imageId].join() + (place() === first) : '');
      const before = looks(view);
      const was = place();
      view = v;
      if (place() !== was) {
        movedAt = performance.now();
        pace();
      }
      redraw();
      if (!on) return;
      const same = looks(view) === before && low.childElementCount > 0;
      if (!same) {
        drawTop();
        drawLow();
      }
      await load();
      redraw();
      if (!same) drawLow();
    },
    /** A person takes hold of the picture. The main process follows the mouse and never loses it. */
    grab() {
      if (!view || view.kind !== 'laptop' || view.follow || !source) return;
      const shown = canvas.getBoundingClientRect().height;
      call('startPan', { cx: view.cx, cy: view.cy, perX: (view.h * source.h) / shown / source.w, perY: view.h / shown });
    },
    /** Stop filming while the phone is minimized, and carry on when it is back. */
    rest(resting) {
      if (!['camera', 'scanner'].includes(document.documentElement.dataset.view)) return;
      if (resting && on) {
        on = false;
        stopStream();
        source = null;
      } else if (!resting && !on && last) this.layout(...last);
    },
    decodeImage: async (url) => {
      const img = new Image();
      img.src = url;
      await img.decode();
      probe.width = img.naturalWidth;
      probe.height = img.naturalHeight;
      pg.drawImage(img, 0, 0);
      return decode(pg.getImageData(0, 0, probe.width, probe.height), true);
    },
    /** Read every code in the full picture, not only the part in the viewfinder. */
    async scanEverything() {
      const v = await call('cameraOpen', { open: true });
      const before = on;
      try {
        view = v;
        await load();
        if (!source || !source.w) throw new Error('The camera has no picture.');
        await new Promise((r) => setTimeout(r, 120));
        probe.width = source.w;
        probe.height = source.h;
        pg.drawImage(source.el, 0, 0, source.w, source.h);
        const { w, h: hh } = { w: source.w, h: source.h };
        const codes = await decode(pg.getImageData(0, 0, w, hh), true);
        // Where this monitor's picture sits in the viewfinder, to tell whether a code is in view.
        const tile = v.tiles && v.tiles.find((t) => t.sourceId === v.sourceId);
        const plain = v.kind === 'laptop' && !tile ? framing(area.w, area.h) : null;
        const f = tile ? tileBox(tile, area.w, area.h) : plain && { x: plain.x, y: plain.y, w: w * plain.k, h: hh * plain.k };
        return {
          kind: v.kind,
          screen: v.screenIndex + 1,
          screens: v.screens,
          codes: codes.map((c) => {
            const xs = c.points.map((p) => p.x);
            const ys = c.points.map((p) => p.y);
            const x = (Math.min(...xs) + Math.max(...xs)) / 2;
            const y = (Math.min(...ys) + Math.max(...ys)) / 2;
            const sx = f ? (x / w) * f.w + f.x : 0;
            const sy = f ? (y / hh) * f.h + f.y : 0;
            return { text: c.text, format: c.format, x: x / w, y: y / hh, h: (Math.max(...ys) - Math.min(...ys)) / hh, inView: before && !!f && sx > 0 && sy > 0 && sx < area.w && sy < area.h };
          }),
        };
      } finally {
        if (!on) {
          stopStream();
          source = null;
          await call('cameraOpen', { open: false });
        }
      }
    },
    /** A few pictures so the photo picker has something in it on the first run. */
    async makeSamples() {
      const scenes = [['#7db3d8', '#f2d6a2', '#3f7d58'], ['#2b2f55', '#e0785a', '#1d2036'], ['#cfd9df', '#8da0ab', '#4e626e']];
      for (const [sky, sun, land] of scenes) {
        const c = document.createElement('canvas');
        c.width = 900;
        c.height = 1200;
        const x = c.getContext('2d');
        x.fillStyle = sky;
        x.fillRect(0, 0, 900, 1200);
        x.fillStyle = sun;
        x.beginPath();
        x.arc(610, 380, 130, 0, 7);
        x.fill();
        x.fillStyle = land;
        x.beginPath();
        x.moveTo(0, 900);
        x.lineTo(280, 560);
        x.lineTo(520, 860);
        x.lineTo(700, 690);
        x.lineTo(900, 930);
        x.lineTo(900, 1200);
        x.lineTo(0, 1200);
        x.fill();
        await call('savePhoto', { dataUrl: c.toDataURL('image/jpeg', 0.85), label: 'sample' });
      }
    },
  };
}
