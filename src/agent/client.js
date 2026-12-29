'use strict';
// Finds the running phone, starts it if it is closed, and sends it commands.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { HOME, CONTROL_FILE } = require('./paths');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readControl() {
  try {
    return JSON.parse(fs.readFileSync(CONTROL_FILE, 'utf8'));
  } catch {
    return null;
  }
}

function request(control, method, pathname, body, timeout) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request(
      {
        host: '127.0.0.1',
        port: control.port,
        method,
        path: pathname,
        agent: false,
        headers: { authorization: `Bearer ${control.token}`, ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}) },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('error', reject);
        res.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          } catch {
            reject(new Error('The phone sent an answer that could not be read.'));
          }
        });
      },
    );
    req.setTimeout(timeout, () => req.destroy(new Error(`The phone did not answer within ${Math.round(timeout / 1000)} seconds.`)));
    req.on('error', reject);
    req.end(data || undefined);
  });
}

async function alive(control) {
  if (!control) return false;
  try {
    const r = await request(control, 'GET', '/health', undefined, 2500);
    return r.app === 'tapdeck' && r.authorised === true;
  } catch {
    return false;
  }
}

function launch() {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  let exe = process.env.TAPDECK_EXE || process.execPath;
  const args = ['--background'];
  if (process.env.TAPDECK_APP) args.unshift(process.env.TAPDECK_APP);
  else if (!process.versions.electron && !process.env.TAPDECK_EXE) {
    throw new Error('Tapdeck is not open. Start the Tapdeck app and try again.');
  } else if (process.platform === 'darwin' && /Helper/.test(exe)) {
    exe = exe.replace(/\/Contents\/Frameworks\/.*$/, '/Contents/MacOS/Tapdeck');
  }
  const child = spawn(exe, args, { detached: true, stdio: 'ignore', env, cwd: path.dirname(exe) });
  child.on('error', () => {});
  child.unref();
}

/** Get a working connection, opening the phone when needed. */
async function connect() {
  let control = readControl();
  if (await alive(control)) return control;
  fs.mkdirSync(HOME, { recursive: true });
  launch();
  const end = Date.now() + 45000;
  while (Date.now() < end) {
    await sleep(300);
    control = readControl();
    if (await alive(control)) return control;
  }
  throw new Error('Tapdeck did not start within 45 seconds. Open it by hand and try again.');
}

async function send(name, args = {}) {
  const control = await connect();
  const result = await request(control, 'POST', `/v1/${encodeURIComponent(name)}`, args, 240000);
  if (!result.ok) throw new Error(result.error || 'The phone refused the command.');
  return result;
}

module.exports = { send, connect, readControl, alive };
