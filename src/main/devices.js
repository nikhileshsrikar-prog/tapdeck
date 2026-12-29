'use strict';
// The four devices and the exact screen layout of each one.
// All numbers are CSS points (what a web page measures), not hardware pixels.

const CHROME_MAJOR = (process.versions.chrome || '140').split('.')[0];

const IOS_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';

const DEVICES = {
  android: {
    id: 'android',
    name: 'Android',
    about: 'phone with a round camera hole',
    os: 'android',
    cutout: 'punch',
    width: 412,
    height: 915,
    dpr: 2.625,
    radius: 38,
    bezel: 11,
    ua: `Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME_MAJOR}.0.0.0 Mobile Safari/537.36`,
    platform: 'Linux armv81',
    vendor: 'Google Inc.',
    uaMetadata: {
      brands: [
        { brand: 'Chromium', version: CHROME_MAJOR },
        { brand: 'Google Chrome', version: CHROME_MAJOR },
        { brand: 'Not_A Brand', version: '24' },
      ],
      fullVersion: `${CHROME_MAJOR}.0.0.0`,
      platform: 'Android',
      platformVersion: '15.0.0',
      architecture: '',
      model: 'Pixel 8',
      mobile: true,
    },
    keyboard: { portrait: 262, landscape: 178 },
    minTap: 48,
  },
  ios: {
    id: 'ios',
    name: 'iOS',
    about: 'phone with a pill-shaped camera cutout',
    os: 'ios',
    cutout: 'island',
    width: 393,
    height: 852,
    dpr: 3,
    radius: 55,
    bezel: 11,
    ua: IOS_UA,
    platform: 'iPhone',
    vendor: 'Apple Computer, Inc.',
    keyboard: { portrait: 302, landscape: 190 },
    minTap: 44,
  },
  'ios-notch': {
    id: 'ios-notch',
    name: 'iOS (notch)',
    about: 'phone with a notch',
    os: 'ios',
    cutout: 'notch',
    width: 390,
    height: 844,
    dpr: 3,
    radius: 47,
    bezel: 12,
    ua: IOS_UA,
    platform: 'iPhone',
    vendor: 'Apple Computer, Inc.',
    keyboard: { portrait: 302, landscape: 190 },
    minTap: 44,
  },
  tablet: {
    id: 'tablet',
    name: 'Tablet',
    about: 'tablet of about 11 inches',
    os: 'ipados',
    cutout: 'none',
    width: 820,
    height: 1180,
    dpr: 2,
    radius: 25,
    bezel: 24,
    // Tablet Safari asks for desktop sites by default, so it reports itself as a Mac.
    ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15',
    platform: 'MacIntel',
    vendor: 'Apple Computer, Inc.',
    keyboard: { portrait: 330, landscape: 400 },
    minTap: 44,
  },
};

const ORDER = ['android', 'ios', 'ios-notch', 'tablet'];

// Other words an agent or person might use, mapped to a device id. These are only understood
// when typed; the app itself never shows them.
const ALIASES = {
  'android-phone': 'android', pixel: 'android', galaxy: 'android', samsung: 'android', phone: 'ios',
  iphone: 'ios', 'ios-island': 'ios', island: 'ios', 'dynamic-island': 'ios', 'iphone-14-pro': 'ios', 'iphone-15': 'ios', 'iphone-15-pro': 'ios', 'iphone-16': 'ios', 'iphone-17': 'ios',
  notch: 'ios-notch', 'iphone-notch': 'ios-notch', 'iphone-12': 'ios-notch', 'iphone-13': 'ios-notch', 'iphone-14': 'ios-notch',
  ipad: 'tablet', 'ipad-air': 'tablet', 'android-tablet': 'tablet', 'ios-tablet': 'tablet',
};

function resolveDevice(name) {
  if (!name) return null;
  const key = String(name).trim().toLowerCase().replace(/[\s_]+/g, '-');
  if (DEVICES[key]) return DEVICES[key];
  return ALIASES[key] ? DEVICES[ALIASES[key]] : null;
}

// Fixed bar sizes per device and orientation. The page height that remains matches what
// the real browser reports as window.innerHeight with its toolbars showing.
const BARS = {
  android: {
    portrait: { status: 40, top: 56, bottom: 0, nav: 48, side: 0 },
    landscape: { status: 24, top: 56, bottom: 0, nav: 0, side: 48 },
  },
  ios: {
    portrait: { status: 59, top: 0, bottom: 134, nav: 0, side: 0 },
    landscape: { status: 0, top: 50, bottom: 0, nav: 0, side: 0 },
  },
  'ios-notch': {
    portrait: { status: 47, top: 0, bottom: 133, nav: 0, side: 0 },
    landscape: { status: 0, top: 48, bottom: 0, nav: 0, side: 0 },
  },
  tablet: {
    portrait: { status: 24, top: 50, bottom: 0, nav: 0, side: 0 },
    landscape: { status: 24, top: 50, bottom: 0, nav: 0, side: 0 },
  },
};

const SAFE_AREA = {
  android: { portrait: { top: 0, bottom: 0, left: 0, right: 0 }, landscape: { top: 0, bottom: 0, left: 0, right: 0 } },
  ios: { portrait: { top: 59, bottom: 34, left: 0, right: 0 }, landscape: { top: 0, bottom: 21, left: 59, right: 59 } },
  'ios-notch': { portrait: { top: 47, bottom: 34, left: 0, right: 0 }, landscape: { top: 0, bottom: 21, left: 47, right: 47 } },
  tablet: { portrait: { top: 24, bottom: 20, left: 0, right: 0 }, landscape: { top: 24, bottom: 20, left: 0, right: 0 } },
};

const NO_INSETS = { top: 0, bottom: 0, left: 0, right: 0 };

/**
 * Work out where everything sits on the screen.
 * @param {string} deviceId
 * @param {'portrait'|'landscape'} orientation
 * @param {{standalone?: boolean, cover?: boolean}} [mode] standalone = installed web app with no
 *   browser bars; cover = the page asked for viewport-fit=cover.
 */
function layoutFor(deviceId, orientation, mode = {}) {
  const d = DEVICES[deviceId];
  const portrait = orientation !== 'landscape';
  const W = portrait ? d.width : d.height;
  const H = portrait ? d.height : d.width;
  const bars = BARS[deviceId][portrait ? 'portrait' : 'landscape'];
  const safe = SAFE_AREA[deviceId][portrait ? 'portrait' : 'landscape'];
  const { standalone, cover } = mode;
  let page;
  let insets = NO_INSETS;

  if (standalone && d.os !== 'android') {
    if (cover) {
      page = { x: 0, y: 0, w: W, h: H };
      insets = safe;
    } else {
      page = { x: safe.left, y: safe.top, w: W - safe.left - safe.right, h: H - safe.top - safe.bottom };
    }
  } else if (standalone) {
    page = { x: 0, y: bars.status, w: W - bars.side, h: H - bars.status - bars.nav };
  } else {
    const y = bars.status + bars.top;
    page = { x: 0, y, w: W - bars.side, h: H - y - bars.bottom - bars.nav };
    if (!portrait && (safe.left || safe.right)) {
      if (cover) insets = { top: 0, bottom: safe.bottom, left: safe.left, right: safe.right };
      else page = { ...page, x: safe.left, w: W - safe.left - safe.right };
    }
  }
  return { W, H, bars, safe, page, insets, portrait };
}

function publicDevices() {
  return ORDER.map((id) => {
    const { name, about, os, cutout, width, height, dpr, radius, bezel, keyboard } = DEVICES[id];
    return { id, name, about, os, cutout, width, height, dpr, radius, bezel, keyboard };
  });
}

module.exports = { DEVICES, ORDER, resolveDevice, layoutFor, publicDevices, CHROME_MAJOR };
