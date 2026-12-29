'use strict';
// Command line for agents and people that would rather not set up MCP.
const fs = require('fs');
const { TOOLS, INSTRUCTIONS } = require('./tools');
const { send } = require('./client');

const dashed = (s) => s.replace(/_/g, '-');

function usage(tool) {
  const pos = tool.positional ? ` <${dashed(tool.positional)}>` : '';
  const opts = Object.entries(tool.properties).map(([k, p]) => {
    const kind = p.type === 'boolean' ? '' : p.type === 'object' ? ' X,Y' : p.enum ? ` ${p.enum.join('|')}` : p.type === 'number' ? ' N' : ' ...';
    return `      --${dashed(k)}${kind}\n          ${p.description}`;
  });
  return `  ${dashed(tool.name)}${pos}\n    ${tool.description}${opts.length ? `\n${opts.join('\n')}` : ''}`;
}

function help(name) {
  const one = name && TOOLS.find((t) => dashed(t.name) === dashed(name));
  if (one) return usage(one);
  const width = Math.max(...TOOLS.map((t) => t.name.length)) + 2;
  return `${INSTRUCTIONS}

Commands (run "help <command>" for its options):
${TOOLS.map((t) => `  ${dashed(t.name).padEnd(width)}${t.description.split(/(?<=\.) /)[0]}`).join('\n')}

Examples:
  open localhost:3000 --device ios
  read
  tap "Sign in"
  type "sam@example.com" --into Email
  swipe up
  screenshot                 prints the path of a PNG you can open
  check localhost:3000 --devices all
  camera --qr-text https://example.com
  eval --file check.js       runs a script from a file, which avoids quoting trouble
  device --orientation landscape

Add --json to any command for machine-readable output. The phone opens by itself if it is closed.`;
}

function parse(tool, argv) {
  // PowerShell removes quotes inside arguments, so scripts can also come from a file.
  if (tool.name === 'eval' && argv[0] === '--file') {
    if (!argv[1]) throw new Error('--file needs the path of a JavaScript file.');
    return { script: fs.readFileSync(argv[1], 'utf8') };
  }
  const args = {};
  const rest = [];
  const props = tool.properties;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--') || a.length === 2) {
      rest.push(a);
      continue;
    }
    const eq = a.indexOf('=');
    const raw = (eq > 0 ? a.slice(2, eq) : a.slice(2)).replace(/-/g, '_');
    const negative = raw.startsWith('no_') && props[raw.slice(3)];
    const key = negative ? raw.slice(3) : raw;
    const spec = props[key];
    if (!spec) throw new Error(`"${dashed(tool.name)}" has no option --${dashed(raw)}. Its options are: ${Object.keys(props).map((k) => `--${dashed(k)}`).join(', ') || 'none'}.`);
    if (spec.type === 'boolean') {
      const next = eq > 0 ? a.slice(eq + 1) : /^(true|false)$/.test(argv[i + 1] || '') ? argv[++i] : 'true';
      args[key] = negative ? false : next !== 'false';
      continue;
    }
    const value = eq > 0 ? a.slice(eq + 1) : argv[++i];
    if (value === undefined) throw new Error(`--${dashed(raw)} needs a value.`);
    args[key] = convert(spec, value, raw);
  }
  if (rest.length) {
    const p = tool.positional;
    if (!p) throw new Error(`"${dashed(tool.name)}" does not take "${rest[0]}". Run: help ${dashed(tool.name)}`);
    if (tool.name === 'tap' && rest.length === 1 && /^\d+(\.\d+)?,\d+(\.\d+)?$/.test(rest[0])) [args.x, args.y] = rest[0].split(',').map(Number);
    else if (tool.name === 'tap' && rest.length === 2 && rest.every((v) => /^\d+(\.\d+)?$/.test(v))) [args.x, args.y] = rest.map(Number);
    else if (tool.name === 'open' && ['home', 'browser', 'camera', 'scanner', 'photos', 'settings', 'testlab'].includes(rest[0])) args.app = rest[0];
    else if (props[p].type === 'array') args[p] = rest;
    else args[p] = rest.join(' ');
  }
  return args;
}

function convert(spec, value, name) {
  if (spec.type === 'number') {
    const n = Number(value);
    if (value === '' || !Number.isFinite(n)) throw new Error(`--${dashed(name)} needs a number, not "${value}".`);
    return n;
  }
  if (spec.type === 'array') return value.split(',').map((s) => s.trim()).filter(Boolean);
  if (spec.type === 'object') {
    const [x, y] = value.split(',').map(Number);
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error(`--${dashed(name)} needs a position like 200,400.`);
    return { x, y };
  }
  return value;
}

async function main() {
  const argv = process.argv.slice(2);
  const json = argv.includes('--json');
  const words = argv.filter((a) => a !== '--json');
  const name = (words.shift() || 'help').replace(/-/g, '_');
  if (['help', '__help', '_h'].includes(name)) return console.log(help(words[0]));
  if (['__version', 'version'].includes(name)) return console.log(TAPDECK_VERSION);
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) throw new Error(`There is no command "${dashed(name)}". Commands: ${TOOLS.map((t) => dashed(t.name)).join(', ')}.`);
  if (words.includes('--help')) return console.log(usage(tool));
  const result = await send(tool.name, parse(tool, words));
  if (json) return console.log(JSON.stringify({ text: result.text, images: (result.images || []).map((i) => i.file) }));
  return console.log(result.text);
}

main().then(() => { process.exitCode = 0; }, (e) => {
  console.error(e.message);
  process.exitCode = 1;
});
