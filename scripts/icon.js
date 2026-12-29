'use strict';
// Draws build/icon.png. Run with Electron when the design changes: npx electron scripts/icon.js
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
<rect x="16" y="16" width="480" height="480" rx="112" fill="#16423c"/>
<rect x="150" y="76" width="212" height="360" rx="44" fill="#0c1f1c" stroke="#e9f2ee" stroke-width="16"/>
<rect x="222" y="104" width="68" height="18" rx="9" fill="#e9f2ee"/>
<circle cx="256" cy="272" r="66" fill="none" stroke="#f4b13d" stroke-width="14" opacity=".55"/>
<circle cx="256" cy="272" r="36" fill="#f4b13d"/>
<rect x="216" y="402" width="80" height="9" rx="4.500" fill="#e9f2ee"/></svg>`;

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 512, height: 512, show: false, transparent: true, frame: false, webPreferences: { offscreen: true } });
  await win.loadURL(`data:text/html,${encodeURIComponent(`<body style="margin:0;overflow:hidden">${svg}`)}`);
  await new Promise((r) => setTimeout(r, 400));
  const image = await win.webContents.capturePage();
  fs.mkdirSync(path.join(__dirname, '..', 'build'), { recursive: true });
  fs.writeFileSync(path.join(__dirname, '..', 'build', 'icon.png'), image.resize({ width: 512, height: 512, quality: 'best' }).toPNG());
  app.exit(0);
});
