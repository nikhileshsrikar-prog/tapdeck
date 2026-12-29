'use strict';
// Functions that run inside a web page. Each one is sent as source text, so it must be
// self-contained: no imports and no references to anything outside its own body.

/** List what is on the page, with a position and a short ref for everything tappable. */
function snapshot({ prefix = 'e', all = false, limit = 220, rootSelector = null }) {
  const KEY = Symbol.for('tapdeck.refs');
  if (!window[KEY]) Object.defineProperty(window, KEY, { value: { next: 1, byRef: new Map(), byEl: new WeakMap() }, enumerable: false });
  const store = window[KEY];
  const vv = window.visualViewport || { scale: 1, offsetLeft: 0, offsetTop: 0, width: innerWidth, height: innerHeight };
  const viewW = vv.width * vv.scale;
  const viewH = vv.height * vv.scale;
  const root = rootSelector ? document.querySelector(rootSelector) : document.body;
  const out = [];
  let above = 0;
  let below = 0;
  let dropped = 0;
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const ROLES = /^(button|link|tab|checkbox|radio|switch|menuitem|menuitemcheckbox|menuitemradio|option|combobox|textbox|searchbox|slider|spinbutton)$/;
  const inputRole = { checkbox: 'checkbox', radio: 'radio', range: 'slider', submit: 'button', button: 'button', reset: 'button', image: 'button', file: 'file picker' };

  const roleOf = (el, cs) => {
    const explicit = el.getAttribute('role');
    if (explicit && ROLES.test(explicit)) return explicit;
    const tag = el.tagName;
    if (tag === 'A' && el.hasAttribute('href')) return 'link';
    if (tag === 'BUTTON' || tag === 'SUMMARY') return 'button';
    if (tag === 'INPUT') return el.type === 'hidden' ? null : inputRole[el.type] || 'text field';
    if (tag === 'TEXTAREA') return 'text field';
    if (tag === 'SELECT') return 'dropdown';
    if (tag === 'VIDEO' || tag === 'AUDIO') return tag.toLowerCase();
    if (el.isContentEditable && !(el.parentElement && el.parentElement.isContentEditable)) return 'text field';
    if (el.hasAttribute('onclick')) return 'tappable';
    if (cs.cursor === 'pointer' && (!el.parentElement || getComputedStyle(el.parentElement).cursor !== 'pointer')) return 'tappable';
    return null;
  };

  const nameOf = (el) => {
    const by = el.getAttribute('aria-labelledby');
    if (by) {
      const t = clean(by.split(/\s+/).map((id) => (document.getElementById(id) || {}).textContent || '').join(' '));
      if (t) return t;
    }
    const aria = clean(el.getAttribute('aria-label'));
    if (aria) return aria;
    if (el.labels && el.labels.length) {
      const t = clean([...el.labels].map((l) => l.innerText).join(' '));
      if (t) return t;
    }
    if (el.tagName === 'INPUT' && /^(submit|button|reset)$/.test(el.type)) return clean(el.value) || el.type;
    if (!/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName)) {
      const t = clean(el.innerText);
      if (t) return t;
    }
    const img = el.querySelector && el.querySelector('img[alt],svg[aria-label],[title]');
    return clean(el.getAttribute('alt') || el.getAttribute('placeholder') || el.getAttribute('title') || (img && (img.getAttribute('alt') || img.getAttribute('aria-label') || img.getAttribute('title'))) || el.getAttribute('name') || '');
  };

  const add = (el, role, name, r) => {
    const x = (r.left - vv.offsetLeft) * vv.scale;
    const y = (r.top - vv.offsetTop) * vv.scale;
    const w = r.width * vv.scale;
    const h = r.height * vv.scale;
    const inView = x + w > 0 && x < viewW && y + h > 0 && y < viewH;
    if (!inView && !all) {
      if (y >= viewH) below++;
      else above++;
      return;
    }
    if (out.length >= limit) {
      dropped++;
      return;
    }
    const item = { role, name: name.slice(0, 160), x: Math.round(x + w / 2), y: Math.round(y + h / 2), w: Math.round(w), h: Math.round(h), inView };
    if (role !== 'text' && role !== 'heading' && role !== 'image') {
      let ref = store.byEl.get(el);
      if (!ref) {
        ref = prefix + store.next++;
        store.byEl.set(el, ref);
        store.byRef.set(ref, new WeakRef(el));
      }
      item.ref = ref;
      if (el.disabled || el.getAttribute('aria-disabled') === 'true') item.disabled = true;
      if (el.checked === true || el.getAttribute('aria-checked') === 'true') item.checked = true;
      if (el.getAttribute('aria-selected') === 'true') item.selected = true;
      if (el.getAttribute('aria-expanded')) item.expanded = el.getAttribute('aria-expanded') === 'true';
      if (el.tagName === 'SELECT') item.value = clean([...el.selectedOptions].map((o) => o.text).join(', '));
      else if ((el.tagName === 'INPUT' && !/^(checkbox|radio|submit|button|reset|file|image)$/.test(el.type)) || el.tagName === 'TEXTAREA') {
        item.value = el.type === 'password' ? '•'.repeat(el.value.length) : el.value.slice(0, 200);
        if (el.placeholder && item.name !== el.placeholder) item.hint = el.placeholder;
      }
      if (el === document.activeElement) item.focused = true;
    }
    out.push(item);
  };

  const walk = (el, insideControl) => {
    if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|HEAD)$/.test(el.tagName) || el.getAttribute('aria-hidden') === 'true') return;
    const cs = getComputedStyle(el);
    if (cs.display === 'none') return;
    const r = el.getBoundingClientRect();
    const visible = cs.visibility !== 'hidden' && Number(cs.opacity) > 0.02 && r.width > 1 && r.height > 1;
    let control = insideControl;
    if (visible) {
      const role = roleOf(el, cs);
      if (role) {
        add(el, role, nameOf(el), r);
        control = true;
      } else if (!insideControl) {
        if (/^H[1-6]$/.test(el.tagName)) {
          add(el, 'heading', clean(el.innerText), r);
          control = true;
        } else if (el.tagName === 'IMG' && clean(el.alt)) add(el, 'image', clean(el.alt), r);
        else {
          const own = clean([...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.nodeValue).join(' '));
          if (own) add(el, 'text', clean(own), r);
        }
      }
    }
    if (el.tagName === 'SELECT') return;
    for (const c of el.children) walk(c, control);
    if (el.shadowRoot) for (const c of el.shadowRoot.children) walk(c, control);
  };
  if (root) walk(root, false);
  const frames = [...document.querySelectorAll('iframe')].map((f) => {
    const r = f.getBoundingClientRect();
    return { x: (r.left + f.clientLeft - vv.offsetLeft) * vv.scale, y: (r.top + f.clientTop - vv.offsetTop) * vv.scale, w: r.width, h: r.height };
  });
  return { items: out, above, below, dropped, frames, title: document.title, scrollY: Math.round(scrollY), pageH: document.documentElement.scrollHeight, viewH: Math.round(viewH) };
}

/** Find one element by ref, CSS selector or visible text, bring it into view and say where to tap. */
function locate({ ref, selector, text, scroll = true, editable = false, rootSelector = null }) {
  const KEY = Symbol.for('tapdeck.refs');
  if (!window[KEY]) Object.defineProperty(window, KEY, { value: { next: 1, byRef: new Map(), byEl: new WeakMap() }, enumerable: false });
  const store = window[KEY];
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const describe = (el) => {
    if (!el) return 'nothing';
    const label = clean(el.getAttribute('aria-label') || el.innerText || el.getAttribute('placeholder') || '').slice(0, 60);
    return `<${el.tagName.toLowerCase()}${el.id ? ` id="${el.id}"` : ''}${el.classList.length ? ` class="${[...el.classList].slice(0, 3).join(' ')}"` : ''}>${label ? ` "${label}"` : ''}`;
  };
  const visible = (el) => {
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return cs.visibility !== 'hidden' && cs.display !== 'none' && r.width > 0 && r.height > 0;
  };
  const everything = [];
  const collect = (node) => {
    for (const el of node.querySelectorAll('*')) {
      everything.push(el);
      if (el.shadowRoot) collect(el.shadowRoot);
    }
  };
  let el = null;
  let matches = 1;
  if (ref) {
    const weak = store.byRef.get(ref);
    el = weak && weak.deref();
    if (!el || !el.isConnected) return { error: `Ref ${ref} is no longer on the page. Read the screen again to get fresh refs.` };
  } else {
    const root = rootSelector ? document.querySelector(rootSelector) : document;
    collect(root);
    let list;
    if (selector) {
      try {
        list = everything.filter((e) => e.matches(selector));
      } catch {
        return { error: `"${selector}" is not a valid CSS selector.` };
      }
    } else {
      const want = clean(text).toLowerCase();
      const EDIT = 'input:not([type=hidden]):not([type=submit]):not([type=button]),textarea,select,[contenteditable=""],[contenteditable=true]';
      const CONTROL = 'a[href],button,summary,input:not([type=hidden]),select,textarea,label,[role=button],[role=link],[role=tab],[role=checkbox],[role=switch],[role=menuitem],[role=option],[onclick]';
      const names = (e) => [
        e.getAttribute('aria-label'),
        ...(e.labels ? [...e.labels].map((l) => l.innerText) : []),
        e.getAttribute('placeholder'),
        /^(INPUT)$/.test(e.tagName) && /^(submit|button|reset)$/.test(e.type) ? e.value : '',
        /^(INPUT|SELECT|TEXTAREA)$/.test(e.tagName) ? e.name : e.innerText,
        e.getAttribute('title'),
        e.getAttribute('alt'),
      ].map((s) => clean(s).toLowerCase()).filter(Boolean);
      const shown = everything.filter(visible);
      const pick = (pool, test) => pool.filter((e) => names(e).some(test));
      const controls = shown.filter((e) => e.matches(editable ? EDIT : CONTROL));
      const same = (n) => n === want;
      const has = (n) => n.includes(want);
      list = pick(controls, same);
      if (!list.length) list = pick(controls, has);
      if (!list.length && !editable) {
        list = pick(shown, same);
        if (!list.length) list = pick(shown, has);
        // Keep only the innermost matches; an outer wrapper has the same text as its child.
        list = list.filter((e) => !list.some((o) => o !== e && e.contains(o)));
      }
    }
    list = list.filter(visible);
    matches = list.length;
    if (!matches) return { error: `Could not find ${selector ? `an element matching "${selector}"` : `${editable ? 'a text field called' : ''} "${text}"`.trim()} on the page.`, notFound: true };
    const inView = (e) => {
      const r = e.getBoundingClientRect();
      return r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
    };
    el = list.find(inView) || list[0];
  }
  const vv = window.visualViewport || { scale: 1, offsetLeft: 0, offsetTop: 0, width: innerWidth, height: innerHeight };
  const box = () => {
    const r = [...el.getClientRects()].find((q) => q.width > 0 && q.height > 0) || el.getBoundingClientRect();
    return r;
  };
  const point = (r) => ({
    x: (Math.max(r.left, vv.offsetLeft) + Math.min(r.right, vv.offsetLeft + vv.width)) / 2,
    y: (Math.max(r.top, vv.offsetTop) + Math.min(r.bottom, vv.offsetTop + vv.height)) / 2,
  });
  const hits = (p) => {
    let top = document.elementFromPoint(p.x, p.y);
    while (top && top.shadowRoot && top.shadowRoot.elementFromPoint(p.x, p.y) && top.shadowRoot.elementFromPoint(p.x, p.y) !== top) top = top.shadowRoot.elementFromPoint(p.x, p.y);
    const label = top && top.closest && top.closest('label');
    const ok = top && (top === el || el.contains(top) || top.contains(el) || (label && label.control === el) || (el.labels && [...el.labels].some((l) => l.contains(top))));
    return { ok, top };
  };
  let r = box();
  let p = point(r);
  const outside = (q) => q.bottom <= vv.offsetTop + 4 || q.top >= vv.offsetTop + vv.height - 4 || q.right <= 0 || q.left >= innerWidth;
  let scrolled = false;
  if (scroll && (outside(r) || !hits(p).ok)) {
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    scrolled = true;
    r = box();
    p = point(r);
  }
  const h = hits(p);
  store.last = new WeakRef(el);
  return {
    x: (p.x - vv.offsetLeft) * vv.scale,
    y: (p.y - vv.offsetTop) * vv.scale,
    w: r.width * vv.scale,
    h: r.height * vv.scale,
    what: describe(el),
    matches,
    scrolled,
    disabled: !!el.disabled,
    offscreen: outside(r),
    coveredBy: h.ok ? null : describe(h.top),
    tag: el.tagName,
    type: el.type || '',
  };
}

/** What a tap at this point lands on, in plain words. */
function describePoint({ x, y }) {
  const vv = window.visualViewport || { scale: 1, offsetLeft: 0, offsetTop: 0 };
  const el = document.elementFromPoint(x / vv.scale + vv.offsetLeft, y / vv.scale + vv.offsetTop);
  if (!el) return 'an empty area';
  const near = el.closest('a,button,input,select,textarea,label,summary,[role]') || el;
  const label = (near.getAttribute('aria-label') || near.innerText || near.getAttribute('placeholder') || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  return `<${near.tagName.toLowerCase()}${near.id ? ` id="${near.id}"` : ''}>${label ? ` "${label}"` : ''}`;
}

/** Set the value of whatever field has focus. mode: 'clear' empties it, 'set' writes a value directly. */
function editFocused({ mode, value }) {
  let el = document.activeElement;
  while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
  if (!el || el === document.body) return { ok: false };
  const direct = el.tagName === 'INPUT' && /^(date|time|month|week|datetime-local|color|range)$/.test(el.type);
  if (mode === 'inspect') return { ok: el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName), direct, tag: el.tagName, type: el.type || '' };
  if (el.isContentEditable) {
    getSelection().selectAllChildren(el);
    document.execCommand('delete');
    return { ok: true };
  }
  if (mode === 'clear' && !direct && el.select) {
    el.select();
    if (el.value) document.execCommand('delete');
    return { ok: el.value === '' };
  }
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, mode === 'set' ? value : '');
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return { ok: mode !== 'set' || el.value === value, value: el.value };
}

/** Choose an option, by its text or value, in the dropdown that locate() just found. */
function chooseOption({ option }) {
  const store = window[Symbol.for('tapdeck.refs')];
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const el = store && store.last && store.last.deref();
  if (!el || el.tagName !== 'SELECT') return { ok: false };
  const want = clean(option);
  const opts = [...el.options];
  const hit = opts.find((o) => clean(o.text) === want || clean(o.value) === want) || opts.find((o) => clean(o.text).includes(want));
  if (!hit) return { ok: false, options: opts.map((o) => o.text.trim()) };
  hit.selected = true;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return { ok: true, chosen: hit.text.trim() };
}

/** Focus the field that locate() just found, without touching it. */
function focusLast() {
  const store = window[Symbol.for('tapdeck.refs')];
  const el = store && store.last && store.last.deref();
  if (el) el.focus();
}

/** Look for the mistakes that break pages on phones. */
function audit({ ios, phone, minTap, insets }) {
  const found = [];
  const report = (level, rule, message, elements = []) => found.push({ level, rule, message, elements: elements.slice(0, 6), count: elements.length });
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const describe = (el) => {
    const label = clean(el.getAttribute('aria-label') || el.innerText || el.getAttribute('placeholder') || el.getAttribute('alt') || el.getAttribute('src') || '').slice(0, 50);
    return `<${el.tagName.toLowerCase()}${el.id ? ` id="${el.id}"` : ''}${el.classList.length ? ` class="${[...el.classList].slice(0, 2).join(' ')}"` : ''}>${label ? ` "${label}"` : ''}`;
  };
  const size = (r) => `${Math.round(r.width)}x${Math.round(r.height)}`;
  const all = [...document.body.querySelectorAll('*')].slice(0, 8000);
  const shown = [];
  for (const el of all) {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    shown.push({ el, cs, r });
  }
  const meta = document.querySelector('meta[name=viewport]');
  const content = meta ? meta.content.toLowerCase() : '';
  if (!meta) report('problem', 'viewport', 'There is no <meta name="viewport"> tag, so phones lay the page out about 980 wide and shrink it. Add content="width=device-width, initial-scale=1".');
  else if (!/width\s*=\s*device-width/.test(content)) report('problem', 'viewport', `The viewport tag does not use width=device-width (it is "${meta.content}").`);
  if (/user-scalable\s*=\s*(no|0)|maximum-scale\s*=\s*1(\.0*)?\s*(,|$)/.test(content)) report('warning', 'zoom-blocked', 'The viewport tag stops people zooming in.');

  const vw = document.documentElement.clientWidth;
  const sw = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth);
  const clipped = (el) => {
    for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
      if (/auto|scroll|hidden|clip/.test(getComputedStyle(p).overflowX)) return true;
    }
    return false;
  };
  const rootHides = /hidden|clip/.test(getComputedStyle(document.documentElement).overflowX + getComputedStyle(document.body).overflowX);
  if (sw > vw + 1) {
    const wide = shown.filter(({ el, cs, r }) => r.right + scrollX > vw + 1 && cs.position !== 'fixed' && !clipped(el));
    const outer = wide.filter(({ el }) => !wide.some((o) => o.el !== el && o.el.contains(el) && o.r.right >= el.getBoundingClientRect().right - 1 && o.el.children.length === 1));
    report(rootHides ? 'warning' : 'problem', 'sideways-scroll', `The page is ${sw - vw} wider than the screen (${sw} vs ${vw})${rootHides ? ', and the extra part is cut off' : ', so it scrolls sideways'}.`, outer.map(({ el, r }) => `${describe(el)} reaches ${Math.round(r.right + scrollX)}`));
  }

  if (ios && phone) {
    const small = shown.filter(({ el, cs }) => el.matches('input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=submit]):not([type=button]):not([type=file]):not([type=color]),textarea,select') && parseFloat(cs.fontSize) < 16);
    if (small.length) report('problem', 'input-zoom', 'Safari on iOS zooms the page when these fields are tapped, because their text is under 16px.', small.map(({ el, cs }) => `${describe(el)} is ${cs.fontSize}`));
  }

  const controls = shown.filter(({ el, cs }) => {
    if (!el.matches('a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=tab],[role=switch],[role=checkbox]') || el.disabled) return false;
    if (cs.pointerEvents === 'none') return false;
    // Links inside a sentence are exempt, as they are in the accessibility guidelines.
    if (el.tagName === 'A' && cs.display === 'inline' && el.parentElement && clean(el.parentElement.innerText).length > clean(el.innerText).length + 3) return false;
    return true;
  });
  // An inline link or label reports only its line of text, but everything inside it is tappable.
  const whole = (node) => {
    const parts = [node, ...node.querySelectorAll('*')].slice(0, 60).map((n) => n.getBoundingClientRect()).filter((b) => b.width > 0 && b.height > 0);
    return { width: Math.max(...parts.map((b) => b.right)) - Math.min(...parts.map((b) => b.left)), height: Math.max(...parts.map((b) => b.bottom)) - Math.min(...parts.map((b) => b.top)) };
  };
  const reach = ({ el }) => {
    // Tapping the label of a checkbox or radio button works as well as tapping the box itself.
    const labels = el.matches('input[type=checkbox],input[type=radio]') && el.labels ? [...el.labels] : [];
    const boxes = [el, ...labels].map(whole);
    return { width: Math.max(...boxes.map((b) => b.width)), height: Math.max(...boxes.map((b) => b.height)) };
  };
  const tiny = [];
  const smallish = [];
  for (const c of controls) {
    const s = reach(c);
    if (s.width < 24 || s.height < 24) tiny.push(`${describe(c.el)} is ${size(s)}`);
    else if (s.height < minTap - 8 || s.width < minTap - 8) smallish.push(`${describe(c.el)} is ${size(s)}`);
  }
  if (tiny.length) report('problem', 'tap-target', 'These are too small to tap reliably (under 24x24).', tiny);
  if (smallish.length) report('warning', 'tap-target', `These are smaller than the recommended ${minTap}x${minTap}.`, smallish);

  const tinyText = shown.filter(({ el, cs }) => parseFloat(cs.fontSize) < 11 && [...el.childNodes].some((n) => n.nodeType === 3 && n.nodeValue.trim()));
  if (tinyText.length) report('warning', 'small-text', 'This text is under 11px.', tinyText.map(({ el, cs }) => `${describe(el)} is ${cs.fontSize}`));

  const broken = [...document.images].filter((i) => i.complete && i.naturalWidth === 0 && (i.currentSrc || i.getAttribute('src')));
  if (broken.length) report('problem', 'broken-image', 'These images did not load.', broken.map(describe));

  const cut = controls.filter(({ el, cs }) => el.matches('button,a,[role=button]') && el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0 && cs.overflowX !== 'visible' && cs.textOverflow !== 'ellipsis');
  if (cut.length) report('warning', 'cut-off-label', 'The label does not fit inside these buttons.', cut.map(({ el }) => describe(el)));

  if (insets.top || insets.bottom || insets.left || insets.right) {
    const H = innerHeight;
    const W = innerWidth;
    const pinned = (el) => {
      for (let p = el; p && p !== document.body; p = p.parentElement) if (/fixed|sticky/.test(getComputedStyle(p).position)) return true;
      return false;
    };
    const blocked = controls.filter(({ el, r }) => {
      const cy = r.top + r.height / 2;
      const cx = r.left + r.width / 2;
      const atTop = scrollY === 0 || pinned(el);
      return (insets.top && atTop && cy > 0 && cy < insets.top) || (insets.bottom && pinned(el) && cy > H - insets.bottom && cy < H) || (cx > 0 && cx < insets.left) || (cx > W - insets.right && cx < W);
    });
    if (blocked.length) report('problem', 'safe-area', 'These sit under the camera cutout, status bar or home bar. Pad them with env(safe-area-inset-*).', blocked.map(({ el, r }) => `${describe(el)} at ${Math.round(r.left)},${Math.round(r.top)}`));
  }

  if (ios && phone) {
    let uses = 0;
    let modern = 0;
    for (const sheet of document.styleSheets) {
      try {
        const css = [...sheet.cssRules].slice(0, 5000).map((r) => r.cssText).join('\n');
        uses += (css.match(/[\s:(]100vh\b/g) || []).length;
        modern += (css.match(/100(dvh|svh)\b/g) || []).length;
      } catch {
        // Stylesheets from other sites cannot be read.
      }
    }
    if (uses && !modern) report('warning', '100vh', `The CSS uses 100vh ${uses === 1 ? 'once' : `${uses} times`}. In Safari on iOS that is taller than the visible area, so the bottom gets hidden behind the toolbar. Use 100dvh or 100svh.`);
  }
  return { found, title: document.title, url: location.href, width: vw, checked: shown.length };
}

module.exports = { snapshot, locate, describePoint, editFocused, chooseOption, focusLast, audit };
