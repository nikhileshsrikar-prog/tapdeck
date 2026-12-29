// The on-screen keyboard. It covers the page like a real one, so an agent can notice
// when a button ends up hidden behind it.

const LETTERS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'];
const SYMBOLS = ['1234567890', '-/:;()$&@"', ".,?!'#%+="];
const ACTIONS = { go: 'go', search: 'search', send: 'send', next: 'next', done: 'done' };

export function createKeyboard({ el, h, svg, enabled, changed, pan, sendText, sendKey, shellKey }) {
  let owner = null; // 'page' or 'shell'
  let field = {};
  let shift = false;
  let symbols = false;
  let geometry = { height: 0, nav: 0, H: 0, pageTop: 0, home: 0, edge: 0 };
  let timer = 0;
  const api = { open: false };

  // Send keys one after another so fast tapping never swaps letters.
  let queue = Promise.resolve();
  const press = (text, key) => {
    if (owner === 'shell') shellKey(key, text);
    else queue = queue.then(() => (key ? sendKey(key) : sendText(text))).catch(() => {});
    if (shift && text) {
      shift = false;
      draw();
    }
  };
  // Keep focus in the field being typed into.
  el.addEventListener('mousedown', (e) => e.preventDefault());

  const key = (label, onclick, cls = '', name = '') => h('button', { class: cls, tabindex: '-1', 'aria-label': name || null, onclick }, label);

  function draw() {
    const numeric = /^(numeric|decimal|tel)$/.test(field.inputMode) || /^(number|tel)$/.test(field.type);
    const action = field.multiline ? 'return' : ACTIONS[field.enterKeyHint] || (field.type === 'search' ? 'search' : field.type === 'url' || field.form ? 'go' : 'return');
    const enter = () => key(action, () => press('', 'enter'), 'go wide', `Keyboard ${action}`);
    const erase = () => key(svg('erase', 21), () => press('', 'backspace'), 'fn wide', 'Backspace');
    const rows = [];
    if (numeric) {
      for (const r of ['123', '456', '789']) rows.push([...r].map((c) => key(c, () => press(c))));
      const extra = field.type === 'tel' || field.inputMode === 'tel' ? '+' : '.';
      rows.push([key(extra, () => press(extra)), key('0', () => press('0')), erase(), enter()]);
    } else {
      const set = symbols ? SYMBOLS : LETTERS;
      const show = (c) => (shift && !symbols ? c.toUpperCase() : c);
      const row = (s) => [...s].map((c) => key(show(c), () => press(show(c))));
      rows.push(row(set[0]), row(set[1]));
      const left = symbols ? [] : [key(svg('shift', 20), () => { shift = !shift; draw(); }, `fn wide${shift ? ' on' : ''}`, 'Shift')];
      rows.push([...left, ...row(set[2]), erase()]);
      const quick = field.type === 'email' ? ['@', '.'] : field.type === 'url' ? ['/', '.'] : [','];
      rows.push([key(symbols ? 'abc' : '123', () => { symbols = !symbols; draw(); }, 'fn wide', symbols ? 'Letters' : 'Numbers and symbols'), ...quick.map((c) => key(c, () => press(c))), key('space', () => press(' '), 'space', 'Space'), enter()]);
    }
    el.replaceChildren(...rows.map((r) => h('div', { class: `krow${numeric ? ' pad' : ''}` }, r)));
    place();
  }

  function place() {
    if (!api.open) {
      pan(0);
      return;
    }
    el.style.height = `${geometry.height}px`;
    el.style.bottom = `${geometry.nav}px`;
    el.style.right = `${geometry.side || 0}px`;
    el.style.paddingLeft = el.style.paddingRight = `${geometry.edge + 4}px`;
    el.style.paddingBottom = `${geometry.home + 6}px`;
    if (owner !== 'page' || field.main === false) {
      pan(0);
      return;
    }
    const visibleBottom = geometry.H - geometry.nav - geometry.height;
    const fieldBottom = geometry.pageTop + field.bottom + 16;
    const most = Math.max(0, geometry.pageTop + field.top - geometry.pageTop - 8);
    pan(Math.round(Math.min(Math.max(0, fieldBottom - visibleBottom), most)));
  }

  api.layout = (L, d) => {
    const portrait = L.portrait;
    geometry = { height: d.keyboard[portrait ? 'portrait' : 'landscape'], nav: L.bars.nav, side: L.bars.side, H: L.H, pageTop: L.page.y, home: d.os === 'android' ? 0 : L.safe.bottom, edge: L.safe.left };
    place();
  };
  api.show = (who, f) => {
    clearTimeout(timer);
    if (!enabled()) return;
    const same = api.open && owner === who && field.type === f.type && field.inputMode === f.inputMode;
    owner = who;
    field = { inputMode: '', ...f };
    if (!same) {
      shift = false;
      symbols = false;
    }
    api.open = true;
    el.hidden = false;
    draw();
    changed();
  };
  api.hide = () => {
    clearTimeout(timer);
    if (!api.open) return;
    api.open = false;
    owner = null;
    el.hidden = true;
    pan(0);
    changed();
  };
  // Focus often hops from one field to the next; wait a moment before closing.
  api.hideSoon = (who) => {
    if (owner !== who) return;
    clearTimeout(timer);
    timer = setTimeout(() => { if (owner === who) api.hide(); }, 120);
  };
  return api;
}
