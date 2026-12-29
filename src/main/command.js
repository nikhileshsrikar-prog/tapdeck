'use strict';
// Makes "tapdeck" work as a plain command in any terminal, so nobody has to know where the app is.
// Windows already looks for commands in the user's own WindowsApps folder, so two tiny launchers
// there are enough. They are rewritten every time the app opens, in case it was moved.

const fs = require('fs');
const path = require('path');

const MARK = 'Tapdeck launcher';

function commandFolder() {
  if (process.env.TAPDECK_COMMAND_DIR) return process.env.TAPDECK_COMMAND_DIR; // used by the tests
  if (process.platform !== 'win32' || !process.env.LOCALAPPDATA) return null;
  const dir = path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WindowsApps');
  const known = (process.env.PATH || process.env.Path || '').split(';').some((p) => path.resolve(p || '.').toLowerCase() === dir.toLowerCase());
  return known && fs.existsSync(dir) ? dir : null;
}

/** Create the command. Returns true when typing "tapdeck" will work. */
function installCommand({ cli, bash }) {
  const dir = commandFolder();
  if (!dir) return false;
  const files = {
    'tapdeck.cmd': `@echo off\r\nrem ${MARK}\r\ncall "${cli}" %*\r\nexit /b %ERRORLEVEL%\r\n`,
    tapdeck: `#!/bin/sh\n# ${MARK}\nexec "${bash}" "$@"\n`,
  };
  try {
    for (const [name, text] of Object.entries(files)) {
      const file = path.join(dir, name);
      const old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
      if (old === text) continue;
      if (old !== null && !old.includes(MARK)) return false; // someone else's command; leave it alone
      fs.writeFileSync(file, text, { mode: 0o755 });
    }
    return true;
  } catch {
    return false;
  }
}

module.exports = { installCommand };
