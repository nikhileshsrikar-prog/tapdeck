'use strict';
// The local control server that agents talk to.
// It only listens on this computer, and every command needs the secret token saved in the
// user's own home folder. Web pages are refused outright, so a site cannot drive the phone.

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { CONTROL_FILE } = require('../agent/paths');

const TYPES = { '.html': 'text/html; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.js': 'text/javascript', '.css': 'text/css', '.txt': 'text/plain; charset=utf-8' };
const MAX_BODY = 5 * 1024 * 1024;

function startControl({ labDir, version, run }) {
  // A crash can leave the last run's file behind, with a token that no longer works.
  fs.rmSync(CONTROL_FILE, { force: true });
  const token = crypto.randomBytes(24).toString('hex');
  const expected = Buffer.from(`Bearer ${token}`);
  const authorised = (req) => {
    const given = Buffer.from(req.headers.authorization || '');
    return given.length === expected.length && crypto.timingSafeEqual(given, expected);
  };
  const json = (res, code, body) => {
    res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };

  let queue = Promise.resolve(); // one phone, one pair of hands: commands run in order

  const server = http.createServer((req, res) => {
    const host = (req.headers.host || '').replace(/:\d+$/, '');
    if (host !== '127.0.0.1' && host !== 'localhost') return json(res, 403, { ok: false, error: 'Local use only.' });
    const { pathname } = new URL(req.url, 'http://localhost');

    if (req.method === 'GET' && pathname.startsWith('/lab')) return lab(pathname, res);
    if (req.method === 'GET' && pathname === '/health') return json(res, 200, { ok: true, app: 'tapdeck', version, authorised: authorised(req) });

    if (req.method !== 'POST' || !pathname.startsWith('/v1/')) return json(res, 404, { ok: false, error: 'Not found' });
    if (req.headers.origin || req.headers['sec-fetch-site']) return json(res, 403, { ok: false, error: 'Web pages cannot control the phone.' });
    if (!authorised(req)) return json(res, 401, { ok: false, error: 'Wrong or missing token.' });

    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) req.destroy();
      else chunks.push(c);
    });
    req.on('end', () => {
      let args;
      try {
        args = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
      } catch {
        return json(res, 400, { ok: false, error: 'The request was not valid JSON.' });
      }
      const name = pathname.slice(4);
      const job = queue.then(() => run(name, args));
      queue = job.catch(() => {});
      return job.then((result) => json(res, 200, { ok: true, ...result }), (e) => json(res, 200, { ok: false, error: e.message }));
    });
    return undefined;
  });

  function lab(pathname, res) {
    if (pathname === '/lab') {
      res.writeHead(302, { location: '/lab/' });
      return res.end();
    }
    const name = pathname === '/lab/' ? 'index.html' : path.basename(pathname);
    const file = path.join(labDir, name);
    const type = TYPES[path.extname(file)];
    if (!type) return json(res, 404, { ok: false });
    let body;
    try {
      body = fs.readFileSync(file);
    } catch {
      return json(res, 404, { ok: false });
    }
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store', ...(name === 'sample.txt' ? { 'content-disposition': 'attachment; filename="sample.txt"' } : {}) });
    return res.end(body);
  }

  return new Promise((resolve, reject) => {
    const ready = () => {
      const { port } = server.address();
      resolve({
        port,
        announce() {
          fs.writeFileSync(CONTROL_FILE, JSON.stringify({ port, token, pid: process.pid, version }, null, 2), { mode: 0o600 });
        },
        stop() {
          server.close();
          try {
            if (JSON.parse(fs.readFileSync(CONTROL_FILE, 'utf8')).pid === process.pid) fs.unlinkSync(CONTROL_FILE);
          } catch {
            // Already gone.
          }
        },
      });
    };
    // Prefer a fixed port so the Test Lab address stays the same; use any free one if it is taken.
    server.once('error', (e) => {
      if (e.code !== 'EADDRINUSE' && e.code !== 'EACCES') return reject(e);
      server.once('error', reject);
      return server.listen(0, '127.0.0.1', ready);
    });
    server.listen(Number(process.env.TAPDECK_PORT) || 47321, '127.0.0.1', ready);
  });
}

module.exports = { startControl };
