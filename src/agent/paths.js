'use strict';
const os = require('os');
const path = require('path');

// Everything Tapdeck saves lives in one folder, so removing it leaves nothing behind.
const HOME = process.env.TAPDECK_HOME || path.join(os.homedir(), '.tapdeck');
const CONTROL_FILE = path.join(HOME, 'control.json');

/**
 * Where the agent-side scripts are, and how to run them without needing Node installed.
 * plain is true when "tapdeck" works as a command by itself.
 */
function describeConnection({ plain = false } = {}) {
  const packaged = !!process.resourcesPath && !process.defaultApp && !/node_modules/.test(process.execPath);
  const exe = process.execPath;
  const dir = packaged ? path.join(process.resourcesPath, 'agent') : path.join(__dirname, '..', 'agent');
  const mcp = path.join(dir, 'mcp.js');
  const win = process.platform === 'win32';
  const cli = path.join(dir, win ? 'tapdeck.cmd' : 'tapdeck');
  const bash = path.join(dir, 'tapdeck').replace(/\\/g, '/');
  const q = (s) => `"${s}"`;
  const how = plain ? 'tapdeck help' : win ? `In Bash:        ${q(bash)} help\nIn PowerShell:  & ${q(cli)} help` : `${q(cli)} help`;
  return {
    packaged,
    bash,
    cli,
    mcp,
    exe,
    message:
      `Tapdeck is open on this computer. It is a phone simulator that you can control yourself to test websites at iOS, Android and tablet sizes. ` +
      `Run this to see everything it can do:\n\n${how}\n\n` +
      `Then use it to test my site: open it, tap through it, take screenshots, and run the check command on all four devices.`,
    claude: `claude mcp add --scope user tapdeck --env ELECTRON_RUN_AS_NODE=1 -- ${q(exe)} ${q(mcp)}`,
    codex: `codex mcp add tapdeck --env ELECTRON_RUN_AS_NODE=1 -- ${q(exe)} ${q(mcp)}`,
    json: { mcpServers: { tapdeck: { command: exe, args: [mcp], env: { ELECTRON_RUN_AS_NODE: '1' } } } },
  };
}

module.exports = { HOME, CONTROL_FILE, describeConnection };
