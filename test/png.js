'use strict';
const zlib = require('zlib');

/** Width and height from a PNG's header. */
const nativePng = (buf) => {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('Not a PNG');
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
};

/** A function that returns the [r, g, b] of any pixel. Decodes only when first used. */
const pixels = (buf) => {
  let rows = null;
  const { width, height } = nativePng(buf);
  const channels = buf[25] === 6 ? 4 : 3;
  const decode = () => {
    const parts = [];
    for (let p = 8; p < buf.length;) {
      const size = buf.readUInt32BE(p);
      if (buf.toString('latin1', p + 4, p + 8) === 'IDAT') parts.push(buf.subarray(p + 8, p + 8 + size));
      p += size + 12;
    }
    const raw = zlib.inflateSync(Buffer.concat(parts));
    const line = width * channels;
    rows = Buffer.alloc(line * height);
    for (let y = 0; y < height; y++) {
      const filter = raw[y * (line + 1)];
      for (let i = 0; i < line; i++) {
        const v = raw[y * (line + 1) + 1 + i];
        const a = i >= channels ? rows[y * line + i - channels] : 0;
        const b = y ? rows[(y - 1) * line + i] : 0;
        const c = y && i >= channels ? rows[(y - 1) * line + i - channels] : 0;
        let add = 0;
        if (filter === 1) add = a;
        else if (filter === 2) add = b;
        else if (filter === 3) add = (a + b) >> 1;
        else if (filter === 4) {
          const p = a + b - c;
          const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
          add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        }
        rows[y * line + i] = v + add;
      }
    }
  };
  return (x, y) => {
    if (!rows) decode();
    const at = (Math.round(y) * width + Math.round(x)) * channels;
    return [...rows.subarray(at, at + 3)];
  };
};

module.exports = { nativePng, pixels };
