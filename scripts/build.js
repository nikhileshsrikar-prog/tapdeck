'use strict';
// Bundles the app into out/app and the agent tools into out/agent.
const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');
const QRCode = require('qrcode');

const root = path.join(__dirname, '..');
const pkg = require('../package.json');
const at = (...p) => path.join(root, ...p);
const app = at('out', 'app');
const agent = at('out', 'agent');

async function build() {
  fs.rmSync(app, { recursive: true, force: true });
  fs.rmSync(agent, { recursive: true, force: true });
  for (const d of [path.join(app, 'shell'), path.join(app, 'lab'), agent]) fs.mkdirSync(d, { recursive: true });
  const common = { bundle: true, logLevel: 'warning', legalComments: 'none', charset: 'utf8', metafile: true, define: { TAPDECK_VERSION: JSON.stringify(pkg.version) } };
  const node = { ...common, platform: 'node', format: 'cjs', target: 'node22', external: ['electron'] };
  const web = { ...common, platform: 'browser', format: 'iife', target: 'chrome130' };
  const results = await Promise.all([
    esbuild.build({ ...node, entryPoints: [at('src/main/main.js')], outfile: path.join(app, 'main.js') }),
    esbuild.build({ ...node, entryPoints: [at('src/guest/preload.js')], outfile: path.join(app, 'guest-preload.js') }),
    esbuild.build({ ...node, entryPoints: [at('src/shell/preload.js')], outfile: path.join(app, 'shell/preload.js') }),
    esbuild.build({ ...web, entryPoints: [at('src/shell/shell.js')], outfile: path.join(app, 'shell/shell.js'), define: { ...common.define, 'process.versions.chrome': '"0"' } }),
    esbuild.build({ ...node, entryPoints: [at('src/agent/mcp.js')], outfile: path.join(agent, 'mcp.js') }),
    esbuild.build({ ...node, entryPoints: [at('src/agent/cli.js')], outfile: path.join(agent, 'cli.js') }),
  ]);
  for (const f of ['index.html', 'shell.css']) fs.copyFileSync(at('src/shell', f), path.join(app, 'shell', f));
  fs.copyFileSync(at('node_modules/zxing-wasm/dist/reader/zxing_reader.wasm'), path.join(app, 'shell/zxing_reader.wasm'));
  for (const f of fs.readdirSync(at('src/lab'))) fs.copyFileSync(at('src/lab', f), path.join(app, 'lab', f));
  const code = (text) => QRCode.toString(text, { type: 'svg', margin: 3, errorCorrectionLevel: 'M' });
  fs.writeFileSync(path.join(app, 'lab/qr-link.svg'), await code('https://example.com/from-a-qr-code'));
  fs.writeFileSync(path.join(app, 'lab/qr-text.svg'), await code('Hello from the Test Lab'));
  if (fs.existsSync(at('build/icon.png'))) fs.copyFileSync(at('build/icon.png'), path.join(app, 'icon.png'));
  fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: pkg.name, productName: pkg.productName, version: pkg.version, description: pkg.description, author: pkg.author, license: pkg.license, main: 'main.js' }, null, 2));

  fs.writeFileSync(at('THIRD-PARTY-NOTICES.txt'), notices(results));

  // The launchers run the scripts with the app's own engine, so people do not need Node.
  fs.writeFileSync(path.join(agent, 'tapdeck.cmd'), ['@echo off', 'setlocal', 'set ELECTRON_RUN_AS_NODE=1', '"%~dp0..\\..\\Tapdeck.exe" "%~dp0cli.js" %*', 'exit /b %ERRORLEVEL%', ''].join('\r\n'));
  // Git Bash on Windows needs the second one: it cannot pass arguments with spaces to a .cmd file
  // that is itself in a folder with spaces.
  fs.writeFileSync(path.join(agent, 'tapdeck'), [
    '#!/bin/sh',
    'here="$(cd "$(dirname "$0")" && pwd)"',
    'script="$here/cli.js"',
    'if [ -f "$here/../../Tapdeck.exe" ]; then',
    '  exe="$here/../../Tapdeck.exe"',
    '  script="$(cygpath -w "$script" 2>/dev/null || wslpath -w "$script" 2>/dev/null || echo "$script")"',
    '  export MSYS2_ARG_CONV_EXCL="*" # leave arguments such as /about alone',
    'elif [ -x "$here/../../MacOS/Tapdeck" ]; then exe="$here/../../MacOS/Tapdeck"',
    'else exe="$here/../../tapdeck"; fi',
    'ELECTRON_RUN_AS_NODE=1 exec "$exe" "$script" "$@"',
    '',
  ].join('\n'), { mode: 0o755 });
}

/** The licence text of every library that ended up inside the bundles. */
function notices(results) {
  const names = new Set(['zxing-wasm']);
  for (const r of results) {
    for (const input of Object.keys(r.metafile.inputs)) {
      const m = /.*node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(input);
      if (m) names.add(m[1]);
    }
  }
  return [...names].sort().map((name) => {
    const dir = at('node_modules', name);
    const file = fs.readdirSync(dir).find((f) => /^(licen[cs]e|copying)/i.test(f));
    const { version, license } = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    return `${name} ${version} (${license})\n\n${file ? fs.readFileSync(path.join(dir, file), 'utf8').trim() : 'See the package for its licence text.'}\n`;
  }).concat(`ZXing-C++ (Apache-2.0)\nhttps://github.com/zxing-cpp/zxing-cpp\nCompiled into the QR code reader that comes with zxing-wasm. Copyright the ZXing authors and the ZXing-C++ authors.\n\n${fs.readFileSync(at('licenses/Apache-2.0.txt'), 'utf8').trim()}\n`)
    .join(`\n${'-'.repeat(70)}\n\n`);
}

module.exports = { build };
if (require.main === module) build().catch((e) => { console.error(e); process.exit(1); });
