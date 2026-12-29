'use strict';
const { nativeImage } = require('electron');

/** An empty picture that others can be pasted onto. */
function createCanvas(width, height) {
  return { width, height, data: Buffer.alloc(width * height * 4, 255) };
}
function canvasFrom(image) {
  const { width, height } = image.getSize();
  return { width, height, data: Buffer.from(image.toBitmap()) };
}
/** Copy a picture onto the canvas. Rows outside from..to are left as they were. */
function paste(canvas, image, left, top, from = 0, to = canvas.height) {
  const { width, height } = image.getSize();
  const src = image.toBitmap();
  const w = Math.min(width, canvas.width - left);
  for (let y = 0; y < height; y++) {
    const row = y + top;
    if (row < Math.max(0, from) || row >= Math.min(canvas.height, to)) continue;
    src.copy(canvas.data, (row * canvas.width + left) * 4, y * width * 4, (y * width + w) * 4);
  }
}
const toImage = ({ data, width, height }) => nativeImage.createFromBitmap(data, { width, height });

module.exports = { createCanvas, canvasFrom, paste, toImage };
