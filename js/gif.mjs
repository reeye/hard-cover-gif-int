const MAX_GIF_FRAMES = 120;
const MAX_DECODED_PIXELS = 24_000_000;
const MAX_GIF_DIMENSION = 4096;

export function getDefaultGifFrameIndices(frameCount) {
  if (!Number.isInteger(frameCount) || frameCount < 0) {
    throw new RangeError("GIF frame count must be a non-negative whole number.");
  }
  if (frameCount <= 2) {
    return Array.from({ length: frameCount }, (_, index) => index);
  }
  return [0, Math.round(frameCount / 3), Math.round((2 * frameCount) / 3)];
}

export function decodeGif(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const reader = new GifReader(bytes);
  const signature = String.fromCharCode(...reader.readBytes(6));
  if (signature !== "GIF87a" && signature !== "GIF89a") {
    throw new TypeError("This file is not a readable GIF image.");
  }

  const width = reader.readUint16();
  const height = reader.readUint16();
  if (width < 1 || height < 1 || width > MAX_GIF_DIMENSION || height > MAX_GIF_DIMENSION || width * height > MAX_DECODED_PIXELS) {
    throw new RangeError("GIF dimensions are too large to process safely in this browser.");
  }
  const screenFlags = reader.readByte();
  const backgroundIndex = reader.readByte();
  reader.readByte(); // Pixel aspect ratio is not needed for the square-pixel canvas.

  const globalPalette = (screenFlags & 0x80) !== 0
    ? reader.readBytes(3 * (1 << ((screenFlags & 0x07) + 1)))
    : null;
  const canvas = new Uint8ClampedArray(width * height * 4);
  const frames = [];
  let graphicControl = defaultGraphicControl();
  let previousFrame = null;
  let hasTrailer = false;

  while (reader.remaining > 0) {
    const marker = reader.readByte();
    if (marker === 0x3b) {
      hasTrailer = true;
      break;
    }
    if (marker === 0x21) {
      const label = reader.readByte();
      if (label === 0xf9) {
        graphicControl = readGraphicControl(reader);
      } else {
        reader.skipSubBlocks();
      }
      continue;
    }
    if (marker !== 0x2c) {
      throw new TypeError("GIF contains an unknown data block.");
    }

    const left = reader.readUint16();
    const top = reader.readUint16();
    const frameWidth = reader.readUint16();
    const frameHeight = reader.readUint16();
    const imageFlags = reader.readByte();
    if (frameWidth < 1 || frameHeight < 1 || frameWidth > MAX_GIF_DIMENSION || frameHeight > MAX_GIF_DIMENSION || frameWidth * frameHeight > MAX_DECODED_PIXELS) {
      throw new RangeError("GIF frame dimensions are too large to process safely in this browser.");
    }

    const localPalette = (imageFlags & 0x80) !== 0
      ? reader.readBytes(3 * (1 << ((imageFlags & 0x07) + 1)))
      : null;
    const palette = localPalette ?? globalPalette;
    if (!palette) {
      throw new TypeError("GIF frame has no color table.");
    }

    const minimumCodeSize = reader.readByte();
    const compressedData = reader.readSubBlocks();
    const indexes = decodeLzw(compressedData, minimumCodeSize, frameWidth * frameHeight);

    if (frames.length >= MAX_GIF_FRAMES || width * height * (frames.length + 1) > MAX_DECODED_PIXELS) {
      throw new RangeError("This GIF has too many frames to process safely in this browser.");
    }

    if (previousFrame) {
      applyDisposal(canvas, previousFrame, width, height, globalPalette, backgroundIndex);
    } else {
      fillInitialBackground(canvas, globalPalette, backgroundIndex, graphicControl);
    }

    const restoreSnapshot = graphicControl.disposal === 3 ? new Uint8ClampedArray(canvas) : null;
    drawGifFrame({
      canvas,
      canvasWidth: width,
      canvasHeight: height,
      left,
      top,
      frameWidth,
      frameHeight,
      indexes,
      palette,
      interlaced: (imageFlags & 0x40) !== 0,
      graphicControl,
    });

    frames.push({
      data: new Uint8ClampedArray(canvas),
      delayMs: graphicControl.delayMs,
      left,
      top,
      width: frameWidth,
      height: frameHeight,
    });
    previousFrame = {
      disposal: graphicControl.disposal,
      rect: { left, top, width: frameWidth, height: frameHeight },
      restoreSnapshot,
      transparent: graphicControl.transparent,
      transparentIndex: graphicControl.transparentIndex,
    };
    graphicControl = defaultGraphicControl();
  }

  if (!hasTrailer || frames.length === 0) {
    throw new TypeError("GIF is incomplete or contains no image frames.");
  }
  return { width, height, frames };
}

function defaultGraphicControl() {
  return { disposal: 0, delayMs: 0, transparent: false, transparentIndex: 0 };
}

function readGraphicControl(reader) {
  const blockSize = reader.readByte();
  if (blockSize < 4) {
    throw new TypeError("GIF contains an invalid graphics control block.");
  }
  const flags = reader.readByte();
  const delayMs = reader.readUint16() * 10;
  const transparentIndex = reader.readByte();
  reader.skip(blockSize - 4);
  reader.readByte(); // Block terminator.
  return {
    disposal: (flags >> 2) & 0x07,
    delayMs,
    transparent: (flags & 0x01) !== 0,
    transparentIndex,
  };
}

function fillInitialBackground(canvas, palette, backgroundIndex, graphicControl) {
  if (!palette || (graphicControl.transparent && graphicControl.transparentIndex === backgroundIndex)) {
    return;
  }
  const paletteOffset = backgroundIndex * 3;
  if (paletteOffset + 2 >= palette.length) {
    return;
  }
  const red = palette[paletteOffset];
  const green = palette[paletteOffset + 1];
  const blue = palette[paletteOffset + 2];
  for (let offset = 0; offset < canvas.length; offset += 4) {
    canvas[offset] = red;
    canvas[offset + 1] = green;
    canvas[offset + 2] = blue;
    canvas[offset + 3] = 255;
  }
}

function applyDisposal(canvas, previousFrame, canvasWidth, canvasHeight, globalPalette, backgroundIndex) {
  if (previousFrame.disposal === 3 && previousFrame.restoreSnapshot) {
    canvas.set(previousFrame.restoreSnapshot);
    return;
  }
  if (previousFrame.disposal !== 2) {
    return;
  }

  const clearToTransparent = previousFrame.transparent && previousFrame.transparentIndex === backgroundIndex;
  const colorOffset = backgroundIndex * 3;
  const hasBackground = globalPalette && colorOffset + 2 < globalPalette.length && !clearToTransparent;
  const rect = previousFrame.rect;
  const right = Math.min(canvasWidth, rect.left + rect.width);
  const bottom = Math.min(canvasHeight, rect.top + rect.height);
  for (let y = Math.max(0, rect.top); y < bottom; y += 1) {
    for (let x = Math.max(0, rect.left); x < right; x += 1) {
      const offset = (y * canvasWidth + x) * 4;
      canvas[offset] = hasBackground ? globalPalette[colorOffset] : 0;
      canvas[offset + 1] = hasBackground ? globalPalette[colorOffset + 1] : 0;
      canvas[offset + 2] = hasBackground ? globalPalette[colorOffset + 2] : 0;
      canvas[offset + 3] = hasBackground ? 255 : 0;
    }
  }
}

function drawGifFrame({ canvas, canvasWidth, canvasHeight, left, top, frameWidth, frameHeight, indexes, palette, interlaced, graphicControl }) {
  const rows = interlaced ? interlacedRows(frameHeight) : Array.from({ length: frameHeight }, (_, index) => index);
  for (let sequenceRow = 0; sequenceRow < frameHeight; sequenceRow += 1) {
    const frameY = rows[sequenceRow];
    const canvasY = top + frameY;
    if (canvasY < 0 || canvasY >= canvasHeight) {
      continue;
    }
    for (let x = 0; x < frameWidth; x += 1) {
      const colorIndex = indexes[sequenceRow * frameWidth + x];
      if (graphicControl.transparent && colorIndex === graphicControl.transparentIndex) {
        continue;
      }
      const paletteOffset = colorIndex * 3;
      if (paletteOffset + 2 >= palette.length) {
        throw new TypeError("GIF frame references a color that is missing from its color table.");
      }
      const canvasX = left + x;
      if (canvasX < 0 || canvasX >= canvasWidth) {
        continue;
      }
      const outputOffset = (canvasY * canvasWidth + canvasX) * 4;
      canvas[outputOffset] = palette[paletteOffset];
      canvas[outputOffset + 1] = palette[paletteOffset + 1];
      canvas[outputOffset + 2] = palette[paletteOffset + 2];
      canvas[outputOffset + 3] = 255;
    }
  }
}

function interlacedRows(height) {
  const rows = [];
  for (const [start, step] of [[0, 8], [4, 8], [2, 4], [1, 2]]) {
    for (let row = start; row < height; row += step) {
      rows.push(row);
    }
  }
  return rows;
}

function decodeLzw(bytes, minimumCodeSize, expectedLength) {
  if (!Number.isInteger(minimumCodeSize) || minimumCodeSize < 2 || minimumCodeSize > 8) {
    throw new TypeError("GIF frame has an invalid LZW code size.");
  }
  const clearCode = 1 << minimumCodeSize;
  const endCode = clearCode + 1;
  const output = new Uint8Array(expectedLength);
  const dictionary = new Array(4096);
  let codeSize;
  let nextCode;
  let bitOffset = 0;
  let outputLength = 0;
  let previous = null;

  function resetDictionary() {
    for (let code = 0; code < clearCode; code += 1) {
      dictionary[code] = Uint8Array.of(code);
    }
    for (let code = clearCode; code < dictionary.length; code += 1) {
      dictionary[code] = null;
    }
    codeSize = minimumCodeSize + 1;
    nextCode = endCode + 1;
    previous = null;
  }

  function readCode() {
    if (bitOffset + codeSize > bytes.length * 8) {
      return null;
    }
    let code = 0;
    for (let bit = 0; bit < codeSize; bit += 1) {
      const absoluteBit = bitOffset + bit;
      code |= ((bytes[absoluteBit >> 3] >> (absoluteBit & 7)) & 1) << bit;
    }
    bitOffset += codeSize;
    return code;
  }

  resetDictionary();
  while (true) {
    const code = readCode();
    if (code === null) {
      break;
    }
    if (code === clearCode) {
      resetDictionary();
      continue;
    }
    if (code === endCode) {
      break;
    }

    let entry;
    if (code < nextCode && dictionary[code]) {
      entry = dictionary[code];
    } else if (code === nextCode && previous) {
      entry = appendIndex(previous, previous[0]);
    } else {
      throw new TypeError("GIF frame contains invalid LZW data.");
    }
    if (outputLength + entry.length > expectedLength) {
      throw new TypeError("GIF frame contains more pixels than its dimensions allow.");
    }
    output.set(entry, outputLength);
    outputLength += entry.length;

    if (previous && nextCode < 4096) {
      dictionary[nextCode] = appendIndex(previous, entry[0]);
      nextCode += 1;
      if (nextCode === (1 << codeSize) && codeSize < 12) {
        codeSize += 1;
      }
    }
    previous = entry;
  }

  if (outputLength !== expectedLength) {
    throw new TypeError("GIF frame data is incomplete.");
  }
  return output;
}

function appendIndex(sequence, index) {
  const next = new Uint8Array(sequence.length + 1);
  next.set(sequence);
  next[sequence.length] = index;
  return next;
}

class GifReader {
  constructor(bytes) {
    this.bytes = bytes;
    this.offset = 0;
  }

  get remaining() {
    return this.bytes.length - this.offset;
  }

  readByte() {
    if (this.offset >= this.bytes.length) {
      throw new TypeError("GIF ended before its image data was complete.");
    }
    return this.bytes[this.offset++];
  }

  readUint16() {
    return this.readByte() | (this.readByte() << 8);
  }

  readBytes(length) {
    if (!Number.isInteger(length) || length < 0 || this.offset + length > this.bytes.length) {
      throw new TypeError("GIF contains an incomplete data block.");
    }
    const data = this.bytes.subarray(this.offset, this.offset + length);
    this.offset += length;
    return data;
  }

  skip(length) {
    this.readBytes(length);
  }

  readSubBlocks() {
    const blocks = [];
    let totalLength = 0;
    while (true) {
      const length = this.readByte();
      if (length === 0) {
        break;
      }
      const block = this.readBytes(length);
      blocks.push(block);
      totalLength += length;
    }
    const combined = new Uint8Array(totalLength);
    let offset = 0;
    for (const block of blocks) {
      combined.set(block, offset);
      offset += block.length;
    }
    return combined;
  }

  skipSubBlocks() {
    while (true) {
      const length = this.readByte();
      if (length === 0) {
        return;
      }
      this.skip(length);
    }
  }
}
