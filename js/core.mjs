const LINEAR_BARRIER_PATTERNS = ["straight", "sinus", "chessboard", "zigzag"];
export const LINEAR_PATTERNS_WITH_HEIGHT = Object.freeze(["sinus", "zigzag"]);

export function getLinearPatternHeight({ barrierPattern, patternHeightPx }) {
  if (!LINEAR_PATTERNS_WITH_HEIGHT.includes(barrierPattern)) {
    return null;
  }
  if (!Number.isInteger(patternHeightPx) || patternHeightPx < 0) {
    throw new RangeError("Pattern height must be a non-negative whole number of pixels.");
  }
  return patternHeightPx;
}

export function createCompositeCacheKey({
  frameIds,
  dimensions,
  mode,
  movement,
  barrierPattern,
  radialGeometry,
  slicePx,
  patternHeightPx,
  radialCycles,
}) {
  return JSON.stringify({
    frameIds,
    dimensions,
    mode,
    movement,
    barrierPattern,
    radialGeometry,
    slicePx,
    patternHeightPx,
    radialCycles,
  });
}

export function createComposite({
  frames,
  width,
  height,
  mode = "linear",
  movement = "horizontal",
  barrierPattern = "straight",
  slicePx = 1,
  patternHeightPx = null,
  radialCycles = 48,
  radialGeometry = "spiral",
}) {
  if (!Array.isArray(frames) || frames.length < 2 || frames.length > 4) {
    throw new RangeError("Choose between two and four source frames.");
  }
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new RangeError("Canvas dimensions must be positive whole pixels.");
  }
  if (mode !== "linear" && mode !== "radial") {
    throw new RangeError("Unsupported composite pattern.");
  }
  if (mode === "linear" && movement !== "horizontal" && movement !== "vertical") {
    throw new RangeError("Choose horizontal or vertical movement.");
  }
  if (mode === "linear" && !LINEAR_BARRIER_PATTERNS.includes(barrierPattern)) {
    throw new RangeError("Choose a supported linear barrier pattern.");
  }
  if (mode === "linear" && (!Number.isInteger(slicePx) || slicePx < 1)) {
    throw new RangeError("Slice width must be a positive whole number of pixels.");
  }
  if (mode === "radial" && width !== height) {
    throw new RangeError("Radial movement requires a square output canvas.");
  }
  if (mode === "radial" && (!Number.isInteger(radialCycles) || radialCycles < 1)) {
    throw new RangeError("Radial cycle count must be a positive whole number.");
  }
  if (mode === "radial" && !isRadialGeometry(radialGeometry)) {
    throw new RangeError("Choose Spiral or Multiple rings for radial movement.");
  }

  const expectedLength = width * height * 4;
  if (frames.some((frame) => !frame?.data || frame.data.length !== expectedLength)) {
    throw new RangeError("All source frames must match the output canvas dimensions.");
  }

  const data = new Uint8ClampedArray(expectedLength);
  const frameCount = frames.length;
  const acrossLength = movement === "horizontal" ? height : width;
  const barrierDisplacements = mode === "linear"
    ? getLinearPatternDisplacements({ acrossLength, slicePx, frameCount, barrierPattern, patternHeightPx })
    : null;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let frameIndex;
      if (mode === "radial") {
        const deltaX = x + 0.5 - width / 2;
        const deltaY = y + 0.5 - height / 2;
        const radialPosition = Math.hypot(deltaX, deltaY) / (width / Math.SQRT2);
        frameIndex = radialFrameIndex(
          Math.atan2(deltaY, deltaX),
          radialPosition,
          frameCount,
          radialCycles,
          radialGeometry,
        );
      } else {
        const alongCoordinate = movement === "horizontal" ? x : y;
        const acrossCoordinate = movement === "horizontal" ? y : x;
        frameIndex = linearFrameIndex(
          alongCoordinate,
          barrierDisplacements[acrossCoordinate],
          slicePx,
          frameCount,
        );
      }
      const pixelOffset = (y * width + x) * 4;
      const source = frames[frameIndex].data;
      data[pixelOffset] = source[pixelOffset];
      data[pixelOffset + 1] = source[pixelOffset + 1];
      data[pixelOffset + 2] = source[pixelOffset + 2];
      data[pixelOffset + 3] = source[pixelOffset + 3];
    }
  }

  return { width, height, data };
}

export function getLinearSliceSize({ slicePx }) {
  if (!Number.isInteger(slicePx) || slicePx < 1) {
    throw new RangeError("Slice width must be a positive whole number of pixels.");
  }
  return { slicePx };
}

function getLinearTravelPx({ frameCount, slicePx, movementCycles }) {
  if (!Number.isInteger(frameCount) || frameCount < 2 || frameCount > 4) {
    throw new RangeError("Choose between two and four source frames.");
  }
  if (!Number.isInteger(slicePx) || slicePx < 1) {
    throw new RangeError("Slice width must be a positive whole number of pixels.");
  }
  if (!Number.isSafeInteger(movementCycles) || movementCycles < 1) {
    throw new RangeError("Movement distance must be a positive whole number of frame cycles.");
  }

  const travelPx = frameCount * slicePx * movementCycles;
  if (!Number.isSafeInteger(travelPx)) {
    throw new RangeError("Chosen movement distance is too large to represent safely.");
  }
  return travelPx;
}

export function getLinearOverlayGeometry({
  width,
  height,
  movement = "horizontal",
  frameCount = 2,
  slicePx = 1,
  movementCycles = 1,
}) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new RangeError("Canvas dimensions must be positive whole pixels.");
  }
  if (movement !== "horizontal" && movement !== "vertical") {
    throw new RangeError("Choose horizontal or vertical movement.");
  }

  const travelPx = getLinearTravelPx({ frameCount, slicePx, movementCycles });
  const travelDimension = movement === "horizontal" ? width : height;
  const baseOverlayDimension = Math.round(travelDimension * 1.5);
  const baseLeadingExtension = Math.floor((baseOverlayDimension - travelDimension) / 2);
  const baseTrailingExtension = baseOverlayDimension - travelDimension - baseLeadingExtension;
  const movementExtension = Math.ceil(travelPx);
  const leadingExtension = Math.max(baseLeadingExtension, movementExtension);
  const trailingExtension = Math.max(baseTrailingExtension, movementExtension);
  return {
    overlayWidth: movement === "horizontal" ? width + leadingExtension + trailingExtension : width,
    overlayHeight: movement === "vertical" ? height + leadingExtension + trailingExtension : height,
    alignmentOffset: leadingExtension,
  };
}

export function getLinearMovementRange({ alignmentOffset, frameCount, slicePx, movementCycles = 1 }) {
  if (!Number.isInteger(alignmentOffset) || alignmentOffset < 0) {
    throw new RangeError("Overlay margin must be a non-negative whole number of pixels.");
  }
  const travelPx = getLinearTravelPx({ frameCount, slicePx, movementCycles });
  if (travelPx > alignmentOffset) {
    throw new RangeError(
      `The ${travelPx}-pixel movement exceeds the ${alignmentOffset}-pixel centered overlay margin. Reduce the slice width or movement cycles, or choose fewer frames.`,
    );
  }

  return {
    travelPx,
    translationStart: -alignmentOffset,
    translationEnd: -alignmentOffset + travelPx,
  };
}

export function getLinearGeometry({ width, height, frameCount, slicePx, movementCycles = 1, movement = "horizontal" }) {
  const geometry = getLinearOverlayGeometry({ width, height, frameCount, slicePx, movementCycles, movement });
  const movementRange = getLinearMovementRange({
    alignmentOffset: geometry.alignmentOffset,
    frameCount,
    slicePx,
    movementCycles,
  });
  return { ...geometry, ...movementRange };
}

export function createLinearOverlay({
  width,
  height,
  frameCount,
  slicePx,
  movementCycles = 1,
  movement = "horizontal",
  barrierPattern = "straight",
  patternHeightPx = null,
}) {
  if (!LINEAR_BARRIER_PATTERNS.includes(barrierPattern)) {
    throw new RangeError("Choose a supported linear barrier pattern.");
  }

  const geometry = getLinearGeometry({ width, height, frameCount, slicePx, movementCycles, movement });
  const { overlayWidth, overlayHeight, alignmentOffset } = geometry;
  const data = new Uint8ClampedArray(overlayWidth * overlayHeight * 4);
  const acrossLength = movement === "horizontal" ? height : width;
  const barrierDisplacements = getLinearPatternDisplacements({
    acrossLength,
    slicePx,
    frameCount,
    barrierPattern,
    patternHeightPx,
  });

  for (let y = 0; y < overlayHeight; y += 1) {
    for (let x = 0; x < overlayWidth; x += 1) {
      const alongCoordinate = movement === "horizontal" ? x : y;
      const acrossCoordinate = movement === "horizontal" ? y : x;
      const frameIndex = linearFrameIndex(
        alongCoordinate - alignmentOffset,
        barrierDisplacements[acrossCoordinate],
        slicePx,
        frameCount,
      );
      const pixelOffset = (y * overlayWidth + x) * 4;
      if (frameIndex !== 0) {
        data[pixelOffset + 3] = 255;
      }
    }
  }

  return {
    ...geometry,
    width: overlayWidth,
    height: overlayHeight,
    data,
  };
}

function getLinearPatternDisplacements({ acrossLength, slicePx, frameCount, barrierPattern, patternHeightPx = null }) {
  const cyclePx = frameCount * slicePx;
  const waveHeightPx = getLinearPatternHeight({
    barrierPattern,
    patternHeightPx: patternHeightPx ?? cyclePx,
  }) ?? cyclePx;
  const waveAmplitudePx = waveHeightPx / 2;
  // Sinus and zigzag offsets use one complete wave across the perpendicular axis.
  return Array.from({ length: acrossLength }, (_, acrossCoordinate) => {
    const acrossPosition = acrossCoordinate + 0.5;
    if (barrierPattern === "sinus") {
      return waveAmplitudePx * Math.sin((2 * Math.PI * acrossPosition) / acrossLength);
    }
    if (barrierPattern === "chessboard") {
      // Shift one slice per perpendicular cell so the composite forms square, staggered frame cells.
      return Math.floor(acrossPosition / slicePx) * slicePx;
    }
    if (barrierPattern === "zigzag") {
      const cyclePosition = (acrossPosition / acrossLength) % 1;
      const triangle = 1 - 4 * Math.abs(cyclePosition - 0.5);
      return waveAmplitudePx * triangle;
    }
    return 0;
  });
}

function linearFrameIndex(alongCoordinate, barrierDisplacement, slicePx, frameCount) {
  const scaledSlice = (alongCoordinate - barrierDisplacement) / slicePx;
  const sliceIndex = Math.floor(scaledSlice + Number.EPSILON * Math.max(1, Math.abs(scaledSlice)));
  return ((sliceIndex % frameCount) + frameCount) % frameCount;
}

export function getCoverLayout({ sourceWidth, sourceHeight, targetWidth, targetHeight }) {
  if ([sourceWidth, sourceHeight, targetWidth, targetHeight].some((value) => !Number.isFinite(value) || value <= 0)) {
    throw new RangeError("Source and output dimensions must be positive numbers.");
  }

  const scale = Math.max(targetWidth / sourceWidth, targetHeight / sourceHeight);
  const drawWidth = sourceWidth * scale;
  const drawHeight = sourceHeight * scale;
  const horizontalOverflow = Math.max(0, drawWidth - targetWidth);
  const verticalOverflow = Math.max(0, drawHeight - targetHeight);

  return {
    drawWidth,
    drawHeight,
    offsetX: -horizontalOverflow / 2,
    offsetY: -verticalOverflow / 2,
  };
}

export function getAspectRatioCanvasDimensions({
  sourceWidth,
  sourceHeight,
  preferredSide = 800,
  minSide = 256,
  maxSide = 1600,
}) {
  if ([sourceWidth, sourceHeight, preferredSide, minSide, maxSide]
    .some((value) => !Number.isFinite(value) || value <= 0)
    || !Number.isInteger(preferredSide)
    || !Number.isInteger(minSide)
    || !Number.isInteger(maxSide)
    || minSide > maxSide) {
    throw new RangeError("Source and canvas dimensions must be positive whole pixels.");
  }

  const minimumAspect = minSide / maxSide;
  const maximumAspect = maxSide / minSide;
  const sourceAspect = sourceWidth / sourceHeight;
  const aspect = Math.min(maximumAspect, Math.max(minimumAspect, sourceAspect));
  const minimumLongSide = minSide * Math.max(aspect, 1 / aspect);
  const longSide = Math.min(maxSide, Math.max(preferredSide, minimumLongSide));

  if (aspect >= 1) {
    const width = Math.round(longSide);
    return { width, height: Math.max(minSide, Math.round(width / aspect)) };
  }

  const height = Math.round(longSide);
  return { width: Math.max(minSide, Math.round(height * aspect)), height };
}

export function getContainLayout({ sourceWidth, sourceHeight, targetWidth, targetHeight }) {
  if ([sourceWidth, sourceHeight, targetWidth, targetHeight].some((value) => !Number.isFinite(value) || value <= 0)) {
    throw new RangeError("Source and output dimensions must be positive numbers.");
  }

  const scale = Math.min(targetWidth / sourceWidth, targetHeight / sourceHeight);
  const drawWidth = sourceWidth * scale;
  const drawHeight = sourceHeight * scale;

  return {
    drawWidth,
    drawHeight,
    offsetX: (targetWidth - drawWidth) / 2,
    offsetY: (targetHeight - drawHeight) / 2,
  };
}

export function radialFrameIndex(angleRadians, radialPosition, frameCount, radialCycles = 48, geometry = "spiral") {
  if (!Number.isFinite(angleRadians)) {
    throw new RangeError("Radial angle must be a finite number.");
  }
  if (!Number.isFinite(radialPosition) || radialPosition < 0 || radialPosition > 1) {
    throw new RangeError("Radial position must be between the center and the overlay edge.");
  }
  if (!Number.isInteger(frameCount) || frameCount < 2 || frameCount > 4) {
    throw new RangeError("Choose between two and four source frames.");
  }
  if (!Number.isInteger(radialCycles) || radialCycles < 1) {
    throw new RangeError("Radial cycle count must be a positive whole number.");
  }
  if (!isRadialGeometry(geometry)) {
    throw new RangeError("Choose Spiral or Multiple rings for radial movement.");
  }

  const fullTurn = Math.PI * 2;
  const remainder = angleRadians % fullTurn;
  const angle = remainder < 0 ? remainder + fullTurn : remainder;
  const bandCount = frameCount * radialCycles;
  const angularPosition = (angle / fullTurn) * bandCount;
  const radialOffset = radialPosition * bandCount;
  const epsilon = Number.EPSILON * Math.max(1, angularPosition, radialOffset);
  // Continuous radial phase traces a spiral; quantized radial phase makes separate concentric bands.
  const patternIndex = geometry === "spiral"
    ? Math.floor(angularPosition + radialOffset + epsilon)
    : Math.floor(angularPosition + epsilon) + Math.floor(radialOffset + epsilon);
  return ((patternIndex % frameCount) + frameCount) % frameCount;
}

export function getRadialGeometry({ side, frameCount, radialCycles = 48, geometry = "spiral" }) {
  if (!Number.isInteger(side) || side < 1) {
    throw new RangeError("Radial output must have a positive whole-pixel side length.");
  }
  if (!Number.isInteger(frameCount) || frameCount < 2 || frameCount > 4) {
    throw new RangeError("Choose between two and four source frames.");
  }
  if (!Number.isInteger(radialCycles) || radialCycles < 1) {
    throw new RangeError("Radial cycle count must be a positive whole number.");
  }
  if (!isRadialGeometry(geometry)) {
    throw new RangeError("Choose Spiral or Multiple rings for radial movement.");
  }

  const overlaySide = Math.ceil(side * Math.SQRT2);
  const bandCount = frameCount * radialCycles;
  return {
    geometry,
    overlaySide,
    alignmentOffset: (overlaySide - side) / 2,
    radius: side / Math.SQRT2,
    bandCount,
  };
}

export function createRadialOverlay({ side, frameCount, radialCycles = 48, radialGeometry = "spiral" }) {
  const layout = getRadialGeometry({ side, frameCount, radialCycles, geometry: radialGeometry });
  const { overlaySide, radius } = layout;
  const data = new Uint8ClampedArray(overlaySide * overlaySide * 4);
  const center = overlaySide / 2;
  const radiusSquared = radius * radius;

  for (let y = 0; y < overlaySide; y += 1) {
    for (let x = 0; x < overlaySide; x += 1) {
      const deltaX = x + 0.5 - center;
      const deltaY = y + 0.5 - center;
      if (deltaX * deltaX + deltaY * deltaY > radiusSquared) {
        continue;
      }

      const radialPosition = Math.hypot(deltaX, deltaY) / radius;
      const frameIndex = radialFrameIndex(
        Math.atan2(deltaY, deltaX),
        radialPosition,
        frameCount,
        radialCycles,
        radialGeometry,
      );
      if (frameIndex !== 0) {
        data[(y * overlaySide + x) * 4 + 3] = 255;
      }
    }
  }

  return { ...layout, width: overlaySide, height: overlaySide, data };
}

function isRadialGeometry(geometry) {
  return geometry === "spiral" || geometry === "multiple-rings";
}
