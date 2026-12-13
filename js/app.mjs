import {
  createComposite,
  createCompositeCacheKey,
  createLinearOverlay,
  createRadialOverlay,
  getAspectRatioCanvasDimensions,
  getContainLayout,
  getCoverLayout,
  getLinearGeometry,
  getLinearPatternHeight,
  getLinearSliceSize,
  LINEAR_PATTERNS_WITH_HEIGHT,
} from "./core.mjs";
import { decodeGif, getDefaultGifFrameIndices } from "./gif.mjs";
import {
  addPngResolution,
  fitsOnA4,
  getPixelsPerMeter,
  getPrintDimensions,
} from "./png.mjs";

const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_STILL_PIXELS = 20_000_000;
const MAX_OUTPUT_PIXELS = 2_560_000;
const MAX_OVERLAY_PIXELS = 8_000_000;
const MIN_OUTPUT_SIDE = 256;
const MAX_OUTPUT_SIDE = 1600;
const DEFAULT_CANVAS_SIDE = 800;
const FIXED_PRINT_WIDTH_MM = 150;
const DEFAULT_PATTERN_HEIGHT_PX = 40;
const THUMBNAIL_WIDTH = 140;
const THUMBNAIL_HEIGHT = 100;

const elements = {
  sourceFiles: document.querySelector("#source-files"),
  dropZone: document.querySelector("#drop-zone"),
  sourceMessage: document.querySelector("#source-message"),
  frameList: document.querySelector("#frame-list"),
  selectionSummary: document.querySelector("#selection-summary"),
  loadExampleButton: document.querySelector("#load-example"),
  sourcePreview: document.querySelector("#source-preview"),
  sourcePreviewPlaceholder: document.querySelector("#source-preview-placeholder"),
  sourcePreviewToggle: document.querySelector("#source-preview-toggle"),
  movement: document.querySelector("#movement"),
  barrierPatternField: document.querySelector("#barrier-pattern-field"),
  barrierPatternLabel: document.querySelector("#barrier-pattern-label"),
  barrierPattern: document.querySelector("#barrier-pattern"),
  movementDistanceSettings: document.querySelector("#movement-distance-settings"),
  movementCycles: document.querySelector("#movement-cycles"),
  sliceSettings: document.querySelector("#slice-settings"),
  sliceWidth: document.querySelector("#slice-width"),
  patternHeightSettings: document.querySelector("#pattern-height-settings"),
  patternHeight: document.querySelector("#pattern-height"),
  radialSettings: document.querySelector("#radial-settings"),
  radialCycles: document.querySelector("#radial-cycles"),
  patternHelp: document.querySelector("#pattern-help"),
  generateMessage: document.querySelector("#generate-message"),
  generateButton: document.querySelector("#generate-button"),
  results: document.querySelector("#results"),
  previewTitle: document.querySelector("#preview-title"),
  previewCanvas: document.querySelector("#preview-canvas"),
  previewPlaceholder: document.querySelector("#preview-placeholder"),
  previewHint: document.querySelector("#preview-hint"),
  generatedDetails: document.querySelector("#generated-details"),
  outputSummary: document.querySelector("#output-summary"),
  downloadComposite: document.querySelector("#download-composite"),
  downloadOverlay: document.querySelector("#download-overlay"),
  printFitWarning: document.querySelector("#print-fit-warning"),
  printWidthInstructions: document.querySelector("#print-width-instructions"),
  downloadMessage: document.querySelector("#download-message"),
};

const state = {
  frames: [],
  selectedIds: [],
  nextFrameId: 1,
  compositePreview: null,
  canvasDimensions: { width: DEFAULT_CANVAS_SIDE, height: 600 },
  generated: null,
  generating: false,
  generateError: "",
  gifSourceCanvas: null,
  linearAspectRatio: 0.75,
  previousMovement: "horizontal",
  linearPattern: "straight",
  radialGeometry: "spiral",
  drag: null,
  sourceAnimationRequest: 0,
  sourceAnimationFrameIndex: 0,
  sourceAnimationStartedAt: 0,
  sourcePreviewPaused: false,
};

function setMessage(element, message, kind = "") {
  element.textContent = message;
  if (kind) {
    element.dataset.kind = kind;
  } else {
    delete element.dataset.kind;
  }
}

function selectedFrames() {
  return state.selectedIds
    .map((id) => state.frames.find((frame) => frame.id === id))
    .filter(Boolean);
}

function setFrameIds(frames) {
  return frames.map((frame) => ({ ...frame, id: `frame-${state.nextFrameId++}` }));
}

function getFrameKind(file) {
  const name = file.name.toLowerCase();
  const type = file.type.toLowerCase();
  const allowedTypes = ["image/png", "image/jpeg", "image/webp", "image/gif", "application/octet-stream"];
  if (type && !allowedTypes.includes(type)) {
    throw new TypeError(`“${file.name}” is not a PNG, JPEG, WebP, or GIF image.`);
  }
  if (type === "image/gif" || name.endsWith(".gif")) {
    return "gif";
  }
  if (type === "image/png" || type === "image/jpeg" || type === "image/webp"
    || /\.(png|jpe?g|webp)$/i.test(name)) {
    return "still";
  }
  throw new TypeError(`“${file.name}” is not a PNG, JPEG, WebP, or GIF image.`);
}

async function loadFiles(fileList) {
  const files = Array.from(fileList);
  if (files.length === 0) {
    return;
  }
  if (files.some((file) => file.size > MAX_FILE_BYTES)) {
    throw new RangeError("Each image must be smaller than 50 MB.");
  }

  const kinds = files.map(getFrameKind);
  let newFrames;
  let selectedIds;
  if (kinds.includes("gif")) {
    if (files.length !== 1 || kinds[0] !== "gif") {
      throw new TypeError("Choose one animated GIF at a time, or choose still images by themselves.");
    }
    const decoded = decodeGif(new Uint8Array(await files[0].arrayBuffer()));
    if (decoded.frames.length < 2) {
      throw new RangeError("This GIF has fewer than two frames. Choose a GIF with at least two frames.");
    }
    newFrames = setFrameIds(decoded.frames.map((gifFrame, index) => {
      const frame = {
        kind: "gif",
        displayName: `${files[0].name} · frame ${index + 1}`,
        fileName: files[0].name,
        width: decoded.width,
        height: decoded.height,
        data: gifFrame.data,
        delayMs: gifFrame.delayMs,
      };
      frame.thumbnail = createThumbnail(frame);
      return frame;
    }));
    selectedIds = getDefaultGifFrameIndices(newFrames.length).map((index) => newFrames[index].id);
    setMessage(elements.sourceMessage, `Read ${newFrames.length} frames from ${files[0].name}. Choose and order 2–4 below.`, "success");
  } else {
    if (files.length < 2 || files.length > 4) {
      throw new RangeError("Choose between two and four still images at a time.");
    }
    newFrames = [];
    for (const file of files) {
      const image = await loadStillImage(file);
      const width = image.naturalWidth;
      const height = image.naturalHeight;
      if (width * height > MAX_STILL_PIXELS) {
        throw new RangeError(`“${file.name}” is too large to process safely in this browser.`);
      }
      const frame = {
        kind: "still",
        displayName: file.name,
        fileName: file.name,
        source: image,
        width,
        height,
      };
      frame.thumbnail = createThumbnail(frame);
      newFrames.push(frame);
    }
    newFrames = setFrameIds(newFrames);
    selectedIds = newFrames.map((frame) => frame.id);
    setMessage(elements.sourceMessage, `Loaded ${newFrames.length} still images. Set their order below.`, "success");
  }

  // Replace the current set only after every file in the new selection decoded successfully.
  state.frames = newFrames;
  state.selectedIds = selectedIds;
  initializeCanvasAspectFromSelection();
  releaseGifSourceCanvas();
  invalidateGenerated();
  renderFrameList();
}

function initializeCanvasAspectFromSelection() {
  const firstFrame = selectedFrames()[0];
  if (!firstFrame) {
    return;
  }

  const dimensions = getAspectRatioCanvasDimensions({
    sourceWidth: firstFrame.width,
    sourceHeight: firstFrame.height,
    preferredSide: DEFAULT_CANVAS_SIDE,
    minSide: MIN_OUTPUT_SIDE,
    maxSide: MAX_OUTPUT_SIDE,
  });
  state.linearAspectRatio = dimensions.height / dimensions.width;
  state.canvasDimensions = elements.movement.value === "radial"
    ? { width: dimensions.width, height: dimensions.width }
    : dimensions;
}

function loadStillImage(file) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    const url = URL.createObjectURL(file);
    image.onload = () => {
      URL.revokeObjectURL(url);
      if (image.naturalWidth < 1 || image.naturalHeight < 1) {
        reject(new TypeError(`“${file.name}” does not contain a readable image.`));
      } else {
        resolve(image);
      }
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new TypeError(`Could not read “${file.name}”. Try another image.`));
    };
    image.src = url;
  });
}

function createThumbnail(frame) {
  const canvas = document.createElement("canvas");
  canvas.width = THUMBNAIL_WIDTH;
  canvas.height = THUMBNAIL_HEIGHT;
  const context = canvas.getContext("2d", { alpha: false });
  context.fillStyle = "#e5e9ed";
  context.fillRect(0, 0, canvas.width, canvas.height);
  const layout = getCoverLayout({
    sourceWidth: frame.width,
    sourceHeight: frame.height,
    targetWidth: canvas.width,
    targetHeight: canvas.height,
  });

  if (frame.kind === "still") {
    context.drawImage(frame.source, layout.offsetX, layout.offsetY, layout.drawWidth, layout.drawHeight);
  } else {
    const pixels = context.createImageData(canvas.width, canvas.height);
    for (let y = 0; y < canvas.height; y += 1) {
      const sourceY = Math.min(frame.height - 1, Math.max(0, Math.floor(((y + 0.5 - layout.offsetY) / layout.drawHeight) * frame.height)));
      for (let x = 0; x < canvas.width; x += 1) {
        const sourceX = Math.min(frame.width - 1, Math.max(0, Math.floor(((x + 0.5 - layout.offsetX) / layout.drawWidth) * frame.width)));
        const sourceOffset = (sourceY * frame.width + sourceX) * 4;
        const targetOffset = (y * canvas.width + x) * 4;
        pixels.data.set(frame.data.subarray(sourceOffset, sourceOffset + 4), targetOffset);
      }
    }
    context.putImageData(pixels, 0, 0);
  }
  canvas.className = "frame-thumbnail";
  canvas.setAttribute("aria-hidden", "true");
  return canvas;
}

function releaseGifSourceCanvas() {
  if (!state.gifSourceCanvas) {
    return;
  }
  state.gifSourceCanvas.width = 0;
  state.gifSourceCanvas.height = 0;
  state.gifSourceCanvas = null;
}

function drawableFor(frame) {
  if (frame.kind === "still") {
    return frame.source;
  }
  if (!state.gifSourceCanvas) {
    state.gifSourceCanvas = document.createElement("canvas");
  }
  if (state.gifSourceCanvas.width !== frame.width || state.gifSourceCanvas.height !== frame.height) {
    state.gifSourceCanvas.width = frame.width;
    state.gifSourceCanvas.height = frame.height;
  }
  const context = state.gifSourceCanvas.getContext("2d");
  context.putImageData(new ImageData(frame.data, frame.width, frame.height), 0, 0);
  return state.gifSourceCanvas;
}

function drawSourceFrame(frame, context, width, height) {
  const source = drawableFor(frame);
  const layout = getContainLayout({
    sourceWidth: frame.width,
    sourceHeight: frame.height,
    targetWidth: width,
    targetHeight: height,
  });
  context.clearRect(0, 0, width, height);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(source, layout.offsetX, layout.offsetY, layout.drawWidth, layout.drawHeight);
}

function getOutputDimensions() {
  const { width, height } = state.canvasDimensions;
  if (!Number.isInteger(width) || !Number.isInteger(height)
    || width < MIN_OUTPUT_SIDE || height < MIN_OUTPUT_SIDE
    || width > MAX_OUTPUT_SIDE || height > MAX_OUTPUT_SIDE) {
    throw new RangeError(`Output dimensions must be whole pixels between ${MIN_OUTPUT_SIDE} and ${MAX_OUTPUT_SIDE}.`);
  }
  if (width * height > MAX_OUTPUT_PIXELS) {
    throw new RangeError("The selected source image creates an output that is too large to process safely.");
  }
  return { width, height };
}

function getGenerationSettings(frameCount) {
  if (frameCount < 2 || frameCount > 4) {
    throw new RangeError("Choose between two and four source frames.");
  }

  const dimensions = getOutputDimensions();
  const printWidthMm = FIXED_PRINT_WIDTH_MM;

  const movement = elements.movement.value;
  if (!["horizontal", "vertical", "radial"].includes(movement)) {
    throw new RangeError("Choose horizontal, vertical, or radial movement.");
  }
  const mode = movement === "radial" ? "radial" : "linear";
  const barrierPattern = elements.barrierPattern.value;
  const radialGeometry = mode === "radial" ? barrierPattern : "spiral";
  let slicePx = 0;
  let patternHeightPx = DEFAULT_PATTERN_HEIGHT_PX;
  let movementCycles = 1;
  let radialCycles = 48;
  if (mode === "linear") {
    if (!["straight", "sinus", "chessboard", "zigzag"].includes(barrierPattern)) {
      throw new RangeError("Choose a supported linear barrier pattern.");
    }
    slicePx = getLinearSliceSize({ slicePx: Number(elements.sliceWidth.value) }).slicePx;
    if (slicePx > MAX_OUTPUT_SIDE) {
      throw new RangeError(`Slice width cannot exceed ${MAX_OUTPUT_SIDE} pixels.`);
    }
    movementCycles = Number(elements.movementCycles.value);
    if (!Number.isSafeInteger(movementCycles) || movementCycles < 1) {
      throw new RangeError("Choose a positive whole number of overlay movement cycles.");
    }
    patternHeightPx = getLinearPatternHeight({
      barrierPattern,
      patternHeightPx: Number(elements.patternHeight.value),
    }) ?? DEFAULT_PATTERN_HEIGHT_PX;
    if (patternHeightPx > MAX_OUTPUT_SIDE) {
      throw new RangeError(`Pattern height cannot exceed ${MAX_OUTPUT_SIDE} pixels.`);
    }
  } else if (mode === "radial") {
    if (!["spiral", "multiple-rings"].includes(radialGeometry)) {
      throw new RangeError("Choose Spiral or Multiple rings for radial movement.");
    }
    radialCycles = Number(elements.radialCycles.value);
    if (!Number.isInteger(radialCycles) || radialCycles < 8 || radialCycles > 128) {
      throw new RangeError("Choose between 8 and 128 radial cycles.");
    }
  } else {
    throw new RangeError("Choose a supported barrier pattern.");
  }

  return {
    dimensions,
    printWidthMm,
    mode,
    movement,
    barrierPattern,
    radialGeometry,
    slicePx,
    patternHeightPx,
    movementCycles,
    radialCycles,
  };
}

function stopSourceAnimation() {
  if (state.sourceAnimationRequest) {
    window.cancelAnimationFrame(state.sourceAnimationRequest);
    state.sourceAnimationRequest = 0;
  }
}

function getSourceFrameDelay(frame) {
  return frame.kind === "gif" && frame.delayMs > 0
    ? Math.max(100, frame.delayMs)
    : 650;
}

function drawSourcePreviewFrame(frame) {
  const { width, height } = getOutputDimensions();
  if (elements.sourcePreview.width !== width || elements.sourcePreview.height !== height) {
    elements.sourcePreview.width = width;
    elements.sourcePreview.height = height;
  }
  drawSourceFrame(frame, elements.sourcePreview.getContext("2d"), width, height);
}

function animateSourcePreview(now) {
  const frames = selectedFrames();
  if (state.sourcePreviewPaused || frames.length < 2) {
    state.sourceAnimationRequest = 0;
    return;
  }

  if (now - state.sourceAnimationStartedAt >= getSourceFrameDelay(frames[state.sourceAnimationFrameIndex])) {
    state.sourceAnimationFrameIndex = (state.sourceAnimationFrameIndex + 1) % frames.length;
    state.sourceAnimationStartedAt = now;
    drawSourcePreviewFrame(frames[state.sourceAnimationFrameIndex]);
  }
  state.sourceAnimationRequest = window.requestAnimationFrame(animateSourcePreview);
}

function renderSourcePreview() {
  stopSourceAnimation();
  const frames = selectedFrames();
  const hasFrames = frames.length > 0;
  elements.sourcePreviewToggle.disabled = frames.length < 2;
  elements.sourcePreviewToggle.textContent = state.sourcePreviewPaused || frames.length < 2
    ? "Play preview"
    : "Pause preview";

  if (!hasFrames) {
    elements.sourcePreview.hidden = true;
    elements.sourcePreviewPlaceholder.textContent = "Select at least two frames to preview them in a loop.";
    elements.sourcePreviewPlaceholder.hidden = false;
    return;
  }

  try {
    state.sourceAnimationFrameIndex = 0;
    state.sourceAnimationStartedAt = performance.now();
    drawSourcePreviewFrame(frames[0]);
    elements.sourcePreview.hidden = false;
    elements.sourcePreviewPlaceholder.hidden = true;
    elements.sourcePreview.setAttribute(
      "aria-label",
      frames.length > 1
        ? `Looping preview of ${frames.length} selected frames in their chosen order.`
        : `Preview of ${frames[0].displayName}. Select another frame to make a loop.`,
    );
    if (!state.sourcePreviewPaused && frames.length > 1) {
      state.sourceAnimationRequest = window.requestAnimationFrame(animateSourcePreview);
    }
  } catch (error) {
    elements.sourcePreview.hidden = true;
    elements.sourcePreviewPlaceholder.textContent = error.message || "The selected-frame preview is unavailable.";
    elements.sourcePreviewPlaceholder.hidden = false;
  }
}

function renderFrameList() {
  const selected = selectedFrames();
  const cards = state.frames.map((frame) => {
    const selectedIndex = state.selectedIds.indexOf(frame.id);
    const card = document.createElement("article");
    card.className = `frame-card${selectedIndex >= 0 ? " is-selected" : ""}`;

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = selectedIndex >= 0;
    checkbox.setAttribute("aria-label", `Use ${frame.displayName}`);
    checkbox.addEventListener("change", () => toggleFrame(frame.id, checkbox.checked));

    const details = document.createElement("div");
    details.className = "frame-details";
    const name = document.createElement("span");
    name.className = "frame-name";
    name.textContent = frame.displayName;
    const order = document.createElement("span");
    order.className = "frame-order";
    order.textContent = selectedIndex >= 0 ? `Selected · ${selectedIndex + 1}` : "Not selected";
    details.append(name, order);

    card.append(checkbox, frame.thumbnail, details);
    if (selectedIndex >= 0) {
      const actions = document.createElement("div");
      actions.className = "frame-actions";
      const up = document.createElement("button");
      up.type = "button";
      up.className = "mini-button";
      up.textContent = "↑ Earlier";
      up.disabled = selectedIndex === 0;
      up.setAttribute("aria-label", `Move ${frame.displayName} earlier`);
      up.addEventListener("click", () => moveFrame(frame.id, -1));
      const down = document.createElement("button");
      down.type = "button";
      down.className = "mini-button";
      down.textContent = "↓ Later";
      down.disabled = selectedIndex === selected.length - 1;
      down.setAttribute("aria-label", `Move ${frame.displayName} later`);
      down.addEventListener("click", () => moveFrame(frame.id, 1));
      actions.append(up, down);
      card.append(actions);
    }
    return card;
  });
  elements.frameList.replaceChildren(...cards);

  const count = selected.length;
  elements.selectionSummary.hidden = count === 0;
  elements.selectionSummary.textContent = count > 0
    ? `${count} selected · ${state.frames.length} available. Use the arrows to change the frame order.`
    : "";
  updateGenerateButton();
  renderSourcePreview();
}

function toggleFrame(id, shouldSelect) {
  if (shouldSelect && state.selectedIds.length >= 4) {
    setMessage(elements.sourceMessage, "Choose no more than four frames.", "error");
    renderFrameList();
    return;
  }
  state.selectedIds = shouldSelect
    ? [...state.selectedIds, id]
    : state.selectedIds.filter((selectedId) => selectedId !== id);
  initializeCanvasAspectFromSelection();
  invalidateGenerated();
  renderFrameList();
}

function moveFrame(id, direction) {
  const index = state.selectedIds.indexOf(id);
  const destination = index + direction;
  if (index < 0 || destination < 0 || destination >= state.selectedIds.length) {
    return;
  }
  const next = [...state.selectedIds];
  [next[index], next[destination]] = [next[destination], next[index]];
  state.selectedIds = next;
  initializeCanvasAspectFromSelection();
  invalidateGenerated();
  renderFrameList();
}

function updateGenerateButton() {
  const ready = state.selectedIds.length >= 2 && state.selectedIds.length <= 4 && !state.generating;
  elements.generateButton.disabled = !ready;
  if (state.generating) {
    setMessage(elements.generateMessage, "Generating the composite and overlay…");
  } else if (state.selectedIds.length < 2) {
    setMessage(elements.generateMessage, "Select at least two frames to generate the output.");
  } else if (state.selectedIds.length > 4) {
    setMessage(elements.generateMessage, "Choose no more than four frames.", "error");
  } else if (state.generateError) {
    setMessage(elements.generateMessage, state.generateError, "error");
  } else {
    setMessage(elements.generateMessage, "Your frame order and output settings are ready.", "success");
  }
}

function invalidateGenerated() {
  state.drag = null;
  state.generated = null;
  state.compositePreview = null;
  state.generateError = "";
  elements.generatedDetails.hidden = true;
  elements.printFitWarning.hidden = true;
  setMessage(elements.printFitWarning, "");
  setMessage(elements.downloadMessage, "");
  renderCompositePreview();
  updateGenerateButton();
}

function updateBarrierPatternOptions(movement) {
  const patterns = movement === "radial"
    ? [
      { value: "spiral", label: "Spiral" },
      { value: "multiple-rings", label: "Multiple rings" },
    ]
    : [
      { value: "straight", label: "Straight line" },
      { value: "sinus", label: "Sinus curve" },
      { value: "chessboard", label: "Chessboard" },
      { value: "zigzag", label: "Zigzag" },
    ];
  const selectedPattern = movement === "radial" ? state.radialGeometry : state.linearPattern;
  elements.barrierPattern.replaceChildren(...patterns.map(({ value, label }) => {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    return option;
  }));
  elements.barrierPattern.value = selectedPattern;
  elements.barrierPatternLabel.textContent = movement === "radial" ? "Radial geometry" : "Barrier pattern";
}

function updateMovementControls() {
  const movement = elements.movement.value;
  const radial = movement === "radial";
  if (radial && state.previousMovement !== "radial") {
    state.linearAspectRatio = state.canvasDimensions.height / state.canvasDimensions.width;
    state.canvasDimensions = {
      width: state.canvasDimensions.width,
      height: state.canvasDimensions.width,
    };
  } else if (!radial && state.previousMovement === "radial") {
    const width = state.canvasDimensions.width;
    const height = Math.round(width * state.linearAspectRatio);
    state.canvasDimensions = {
      width,
      height: Math.min(MAX_OUTPUT_SIDE, Math.max(MIN_OUTPUT_SIDE, height)),
    };
  }
  state.previousMovement = movement;
  updateBarrierPatternOptions(movement);
  elements.barrierPatternField.hidden = false;
  elements.sliceSettings.hidden = radial;
  elements.movementDistanceSettings.hidden = radial;
  elements.patternHeightSettings.hidden = radial || !LINEAR_PATTERNS_WITH_HEIGHT.includes(state.linearPattern);
  elements.radialSettings.hidden = !radial;
  if (radial) {
    const patternName = state.radialGeometry === "multiple-rings" ? "Multiple rings" : "Spiral";
    elements.patternHelp.textContent = `${patternName} rotates around the fixed center. Radial cycles repeat the selected frames in their chosen order.`;
  } else {
    const direction = movement === "horizontal" ? "horizontally" : "vertically";
    const patternName = {
      straight: "Straight line",
      sinus: "Sinus curve",
      chessboard: "Chessboard",
      zigzag: "Zigzag",
    }[state.linearPattern];
    elements.patternHelp.textContent = `The ${patternName} overlay travels ${direction}; barriers run perpendicular to movement. With n frames, each opening is one slice wide and each black barrier is (n − 1) slices wide.`;
  }
}

function createImageCanvas(imageData, width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d").putImageData(new ImageData(imageData, width, height), 0, 0);
  return canvas;
}

function getCompositePreviewKey(frames, settings) {
  return createCompositeCacheKey({
    frameIds: frames.map((frame) => frame.id),
    dimensions: settings.dimensions,
    mode: settings.mode,
    movement: settings.movement,
    barrierPattern: settings.barrierPattern,
    radialGeometry: settings.radialGeometry,
    slicePx: settings.slicePx,
    patternHeightPx: settings.patternHeightPx,
    radialCycles: settings.radialCycles,
  });
}

function createCompositePreview(frames, settings) {
  const { width, height } = settings.dimensions;
  const preparedFrames = [];
  for (const frame of frames) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    drawSourceFrame(frame, canvas.getContext("2d"), width, height);
    const image = canvas.getContext("2d").getImageData(0, 0, width, height);
    preparedFrames.push({ data: image.data });
  }

  const compositePixels = createComposite({
    frames: preparedFrames,
    width,
    height,
    mode: settings.mode,
    movement: settings.movement,
    barrierPattern: settings.barrierPattern,
    slicePx: settings.slicePx,
    patternHeightPx: settings.patternHeightPx,
    radialCycles: settings.radialCycles,
    radialGeometry: settings.radialGeometry,
  });
  return createImageCanvas(compositePixels.data, width, height);
}

function renderCompositePreview() {
  const frames = selectedFrames();
  const hasValidSelection = frames.length >= 2 && frames.length <= 4;
  elements.results.hidden = !hasValidSelection;
  elements.generatedDetails.hidden = true;
  elements.previewCanvas.classList.remove("is-draggable");
  elements.previewCanvas.hidden = true;
  elements.previewHint.hidden = true;
  elements.previewTitle.textContent = "Composite preview";
  elements.previewCanvas.setAttribute(
    "aria-label",
    "Static interlaced composite preview using the selected frames. No barrier overlay is shown.",
  );

  if (!hasValidSelection) {
    state.compositePreview = null;
    elements.previewCanvas.width = 0;
    elements.previewCanvas.height = 0;
    elements.previewPlaceholder.textContent = "Select at least two frames to see the interlaced composite preview.";
    elements.previewPlaceholder.hidden = false;
    return;
  }

  try {
    const settings = getGenerationSettings(frames.length);
    const key = getCompositePreviewKey(frames, settings);
    const compositeCanvas = createCompositePreview(frames, settings);
    state.compositePreview = { canvas: compositeCanvas, key, settings };
    elements.previewCanvas.width = settings.dimensions.width;
    elements.previewCanvas.height = settings.dimensions.height;
    elements.previewCanvas.getContext("2d").drawImage(compositeCanvas, 0, 0);
    elements.previewCanvas.hidden = false;
    elements.previewPlaceholder.hidden = true;
    elements.previewHint.textContent = "Interlaced composite · no overlay";
    elements.previewHint.hidden = false;
  } catch (error) {
    state.compositePreview = null;
    state.generateError = error.message || "Could not make the composite preview. Check your settings and try again.";
    elements.previewPlaceholder.textContent = `Preview unavailable: ${state.generateError}`;
    elements.previewPlaceholder.hidden = false;
  }
}

async function generateAnimation({ scrollToResults = true } = {}) {
  if (state.generating) {
    return;
  }
  state.generating = true;
  updateGenerateButton();
  setMessage(elements.downloadMessage, "");
  try {
    const frames = selectedFrames();
    const settings = getGenerationSettings(frames.length);
    const {
      dimensions,
      printWidthMm,
      mode,
      movement,
      barrierPattern,
      radialGeometry,
      slicePx,
      patternHeightPx,
      movementCycles,
      radialCycles,
    } = settings;

    const linearGeometry = mode === "linear"
      ? getLinearGeometry({
        width: dimensions.width,
        height: dimensions.height,
        frameCount: frames.length,
        slicePx,
        movementCycles,
        movement,
      })
      : null;
    if (linearGeometry) {
      if (linearGeometry.overlayWidth * linearGeometry.overlayHeight > MAX_OVERLAY_PIXELS) {
        throw new RangeError("This movement distance creates an overlay that is too large. Reduce the cycles, slice width, or canvas size.");
      }
    }

    const compositeKey = getCompositePreviewKey(frames, settings);
    const compositeCanvas = state.compositePreview?.key === compositeKey
      ? state.compositePreview.canvas
      : createCompositePreview(frames, settings);

    let overlayPixels;
    let travelPx = 0;
    if (mode === "radial") {
      overlayPixels = createRadialOverlay({
        side: dimensions.width,
        frameCount: frames.length,
        radialCycles,
        radialGeometry,
      });
    } else {
      overlayPixels = createLinearOverlay({
        width: dimensions.width,
        height: dimensions.height,
        frameCount: frames.length,
        slicePx,
        movementCycles,
        movement,
        barrierPattern,
        patternHeightPx,
      });
      travelPx = overlayPixels.travelPx;
    }
    const overlayCanvas = createImageCanvas(overlayPixels.data, overlayPixels.width, overlayPixels.height);
    const pixelsPerMeter = getPixelsPerMeter(dimensions.width, printWidthMm);

    state.generated = {
      mode,
      movement,
      barrierPattern,
      radialGeometry,
      width: dimensions.width,
      height: dimensions.height,
      printWidthMm,
      pixelsPerMeter,
      slicePx,
      patternHeightPx,
      movementCycles,
      radialCycles,
      radialBandCount: mode === "radial" ? overlayPixels.bandCount : 0,
      travelPx,
      alignmentOffset: overlayPixels.alignmentOffset,
      compositeCanvas,
      overlayCanvas,
      overlayWidth: overlayPixels.width,
      overlayHeight: overlayPixels.height,
      translationStart: linearGeometry?.translationStart ?? 0,
      translationEnd: linearGeometry?.translationEnd ?? 0,
      translation: linearGeometry?.translationStart ?? 0,
      rotation: 0,
    };
    state.generateError = "";
    elements.previewCanvas.width = dimensions.width;
    elements.previewCanvas.height = dimensions.height;
    elements.printWidthInstructions.textContent = `${formatNumber(printWidthMm)} mm`;
    renderOutputSummary();
    renderPrintFitWarning();
    elements.results.hidden = false;
    elements.generatedDetails.hidden = false;
    elements.previewTitle.textContent = "Inspect the barrier-grid effect";
    elements.previewCanvas.setAttribute(
      "aria-label",
      "Barrier-grid effect preview. Drag the overlay across the composite to inspect it.",
    );
    elements.previewCanvas.classList.add("is-draggable");
    elements.previewCanvas.hidden = false;
    elements.previewHint.textContent = "Drag the overlay to explore";
    elements.previewHint.hidden = false;
    renderPreview();
    setMessage(elements.downloadMessage, "Preview ready. The overlay is stationary; drag it with a mouse or touch to explore.", "success");
    if (scrollToResults) {
      elements.results.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "start" });
    }
  } catch (error) {
    state.generateError = error.message || "Could not make the animation. Check your settings and try again.";
    setMessage(elements.generateMessage, state.generateError, "error");
  } finally {
    state.generating = false;
    updateGenerateButton();
  }
}

function formatNumber(value, digits = 2) {
  return Number(value.toFixed(digits)).toString();
}

function prefersReducedMotion() {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;
}

function renderOutputSummary() {
  const output = state.generated;
  const compositeSize = getPrintDimensions(output.width, output.height, output.pixelsPerMeter);
  const overlaySize = getPrintDimensions(output.overlayWidth, output.overlayHeight, output.pixelsPerMeter);
  const movementLabel = output.movement === "horizontal" ? "Horizontal movement" : "Vertical movement";
  const linearPatternLabel = {
    straight: "Straight line",
    sinus: "Sinus curve",
    chessboard: "Chessboard",
    zigzag: "Zigzag",
  }[output.barrierPattern];
  const linearHeight = LINEAR_PATTERNS_WITH_HEIGHT.includes(output.barrierPattern)
    ? ` · ${output.patternHeightPx} px height`
    : "";
  const patternLabel = output.mode === "radial"
    ? `Radial movement · ${output.radialGeometry === "multiple-rings" ? "Multiple rings" : "Spiral"} · ${output.radialCycles} cycles / ${output.radialBandCount} bands`
    : `${movementLabel} · ${linearPatternLabel}${linearHeight} · ${output.slicePx} px per slice · ${output.movementCycles} movement cycles (${output.travelPx} px)`;
  elements.outputSummary.textContent = `${patternLabel} · Composite ${output.width} × ${output.height} px (${formatNumber(compositeSize.widthMm)} × ${formatNumber(compositeSize.heightMm)} mm) · Overlay ${output.overlayWidth} × ${output.overlayHeight} px (${formatNumber(overlaySize.widthMm)} × ${formatNumber(overlaySize.heightMm)} mm)`;
}

function renderPrintFitWarning() {
  const output = state.generated;
  const images = [
    {
      name: "composite PNG",
      size: getPrintDimensions(output.width, output.height, output.pixelsPerMeter),
    },
    {
      name: "overlay PNG",
      size: getPrintDimensions(output.overlayWidth, output.overlayHeight, output.pixelsPerMeter),
    },
  ];
  const tooLarge = images.filter(({ size }) => !fitsOnA4(size.widthMm, size.heightMm));
  if (tooLarge.length === 0) {
    elements.printFitWarning.hidden = true;
    setMessage(elements.printFitWarning, "");
    return;
  }

  const imageNames = tooLarge.map(({ name, size }) => (
    `${name} (${formatNumber(size.widthMm)} × ${formatNumber(size.heightMm)} mm)`
  ));
  const subject = imageNames.length === 1
    ? `The ${imageNames[0]} does not fit`
    : `The ${imageNames.join(" and ")} do not fit`;
  setMessage(
    elements.printFitWarning,
    `${subject} on an A4 sheet in portrait or landscape at the intended print size. Both downloads remain available; use larger paper and print at actual size (100%), not fit-to-page.`,
    "warning",
  );
  elements.printFitWarning.hidden = false;
}

function renderPreview() {
  const output = state.generated;
  if (!output) {
    return;
  }
  const context = elements.previewCanvas.getContext("2d");
  context.clearRect(0, 0, output.width, output.height);
  context.drawImage(output.compositeCanvas, 0, 0);
  if (output.mode === "radial") {
    context.save();
    context.translate(output.width / 2, output.height / 2);
    context.rotate(output.rotation);
    context.drawImage(output.overlayCanvas, -output.overlayWidth / 2, -output.overlayHeight / 2);
    context.restore();
  } else if (output.movement === "horizontal") {
    context.drawImage(output.overlayCanvas, output.translation, 0);
  } else {
    context.drawImage(output.overlayCanvas, 0, output.translation);
  }
}

function pointerPosition(event) {
  const bounds = elements.previewCanvas.getBoundingClientRect();
  return {
    x: (event.clientX - bounds.left) * state.generated.width / bounds.width,
    y: (event.clientY - bounds.top) * state.generated.height / bounds.height,
  };
}

function startDrag(event) {
  if (!state.generated) {
    return;
  }
  event.preventDefault();
  const point = pointerPosition(event);
  const output = state.generated;
  state.drag = output.mode === "radial"
    ? {
      mode: "radial",
      lastAngle: Math.atan2(point.y - output.height / 2, point.x - output.width / 2),
    }
    : {
      mode: "linear",
      startCoordinate: output.movement === "horizontal" ? point.x : point.y,
      startTranslation: output.translation,
    };
  elements.previewCanvas.setPointerCapture(event.pointerId);
  setMessage(elements.downloadMessage, "Drag to move the overlay continuously; it will not snap to frame positions.", "success");
}

function moveDrag(event) {
  if (!state.drag || !state.generated) {
    return;
  }
  const output = state.generated;
  const point = pointerPosition(event);
  if (state.drag.mode === "radial") {
    const angle = Math.atan2(point.y - output.height / 2, point.x - output.width / 2);
    let delta = angle - state.drag.lastAngle;
    if (delta > Math.PI) delta -= Math.PI * 2;
    if (delta < -Math.PI) delta += Math.PI * 2;
    output.rotation += delta;
    state.drag.lastAngle = angle;
  } else {
    const coordinate = output.movement === "horizontal" ? point.x : point.y;
    const delta = coordinate - state.drag.startCoordinate;
    output.translation = Math.min(output.translationEnd, Math.max(output.translationStart, state.drag.startTranslation + delta));
  }
  renderPreview();
}

function endDrag() {
  state.drag = null;
}

async function downloadPng(canvas, fileName) {
  const output = state.generated;
  if (!output) {
    return;
  }
  try {
    const blob = await new Promise((resolve, reject) => {
      canvas.toBlob((result) => {
        if (result) resolve(result);
        else reject(new Error("The browser could not prepare this PNG."));
      }, "image/png");
    });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const scaledBytes = addPngResolution(bytes, output.pixelsPerMeter);
    const downloadBlob = new Blob([scaledBytes], { type: "image/png" });
    const url = URL.createObjectURL(downloadBlob);
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
    setMessage(elements.downloadMessage, `${fileName} is ready.`, "success");
  } catch (error) {
    setMessage(elements.downloadMessage, error.message || "Could not create the PNG download.", "error");
  }
}

function createExampleFrames() {
  const width = 600;
  const height = 400;
  return [190, 300, 410].map((boatX, index) => {
    const source = document.createElement("canvas");
    source.width = width;
    source.height = height;
    drawExampleScene(source.getContext("2d"), boatX);
    const frame = {
      kind: "still",
      displayName: `Example frame ${index + 1}`,
      fileName: `barrier-grid-example-${index + 1}.png`,
      source,
      width,
      height,
    };
    frame.thumbnail = createThumbnail(frame);
    return frame;
  });
}

function drawExampleScene(context, boatX) {
  const width = 600;
  const height = 400;
  const sky = context.createLinearGradient(0, 0, 0, 250);
  sky.addColorStop(0, "#dcebf1");
  sky.addColorStop(1, "#f6ead4");
  context.fillStyle = sky;
  context.fillRect(0, 0, width, height);

  context.fillStyle = "#e4b96c";
  context.beginPath();
  context.arc(485, 84, 37, 0, Math.PI * 2);
  context.fill();

  context.fillStyle = "#9fb5a7";
  context.beginPath();
  context.moveTo(0, 230);
  context.bezierCurveTo(120, 160, 205, 206, 300, 174);
  context.bezierCurveTo(395, 145, 495, 208, 600, 165);
  context.lineTo(600, 276);
  context.lineTo(0, 276);
  context.closePath();
  context.fill();

  context.fillStyle = "#71939b";
  context.fillRect(0, 248, width, height - 248);
  context.strokeStyle = "#c2d6cf";
  context.lineWidth = 2;
  for (let row = 0; row < 4; row += 1) {
    const y = 282 + row * 28;
    context.beginPath();
    context.moveTo(20 + (row % 2) * 32, y);
    context.bezierCurveTo(120, y - 9, 190, y + 9, 280, y);
    context.bezierCurveTo(380, y - 9, 450, y + 9, 580, y);
    context.stroke();
  }

  context.save();
  context.translate(boatX, 264);
  context.fillStyle = "#8e5148";
  context.beginPath();
  context.moveTo(-54, 0);
  context.lineTo(54, 0);
  context.lineTo(34, 30);
  context.lineTo(-34, 30);
  context.closePath();
  context.fill();

  context.strokeStyle = "#344b55";
  context.lineWidth = 4;
  context.beginPath();
  context.moveTo(0, -72);
  context.lineTo(0, 0);
  context.stroke();

  context.fillStyle = "#fbf8ee";
  context.beginPath();
  context.moveTo(-4, -66);
  context.lineTo(-4, -8);
  context.lineTo(-43, -8);
  context.closePath();
  context.fill();

  context.fillStyle = "#d4775c";
  context.beginPath();
  context.moveTo(5, -57);
  context.lineTo(5, -8);
  context.lineTo(42, -8);
  context.closePath();
  context.fill();

  context.restore();
}

function loadBuiltInExample() {
  state.frames = setFrameIds(createExampleFrames());
  state.selectedIds = state.frames.map((frame) => frame.id);
  state.linearPattern = "straight";
  state.radialGeometry = "spiral";
  state.previousMovement = "horizontal";
  elements.movement.value = "horizontal";
  elements.sliceWidth.value = "4";
  elements.movementCycles.value = "1";
  elements.patternHeight.value = String(DEFAULT_PATTERN_HEIGHT_PX);
  elements.radialCycles.value = "48";
  initializeCanvasAspectFromSelection();
  releaseGifSourceCanvas();
  updateMovementControls();
  setMessage(elements.sourceMessage, "Loaded three built-in example frames.", "success");
  invalidateGenerated();
  renderFrameList();
  void generateAnimation({ scrollToResults: true });
}

function refreshAfterSettingsChange({ generate = false } = {}) {
  invalidateGenerated();
  if (generate && selectedFrames().length >= 2 && selectedFrames().length <= 4) {
    void generateAnimation({ scrollToResults: false });
  }
}

async function onFileSelection(files) {
  if (Array.from(files).length > 0) {
    setMessage(elements.sourceMessage, "Reading images locally… your current selection stays in place until the new set is ready.");
  }
  try {
    await loadFiles(files);
  } catch (error) {
    setMessage(elements.sourceMessage, error.message || "Could not read those images. Your current selection is unchanged.", "error");
  }
}

elements.sourceFiles.addEventListener("change", (event) => {
  const files = Array.from(event.currentTarget.files ?? []);
  event.currentTarget.value = "";
  onFileSelection(files);
});

elements.dropZone.addEventListener("dragover", (event) => {
  event.preventDefault();
  elements.dropZone.classList.add("is-dragging");
});
elements.dropZone.addEventListener("dragleave", () => elements.dropZone.classList.remove("is-dragging"));
elements.dropZone.addEventListener("drop", (event) => {
  event.preventDefault();
  elements.dropZone.classList.remove("is-dragging");
  onFileSelection(event.dataTransfer?.files ?? []);
});

elements.loadExampleButton.addEventListener("click", loadBuiltInExample);
elements.sourcePreviewToggle.addEventListener("click", () => {
  state.sourcePreviewPaused = !state.sourcePreviewPaused;
  renderSourcePreview();
});
elements.movement.addEventListener("change", () => {
  updateMovementControls();
  renderSourcePreview();
  refreshAfterSettingsChange();
});
elements.barrierPattern.addEventListener("change", () => {
  if (elements.movement.value === "radial") {
    state.radialGeometry = elements.barrierPattern.value;
  } else {
    state.linearPattern = elements.barrierPattern.value;
  }
  updateMovementControls();
  refreshAfterSettingsChange({ generate: true });
});
for (const control of [elements.sliceWidth, elements.movementCycles, elements.patternHeight, elements.radialCycles]) {
  control.addEventListener("input", () => {
    refreshAfterSettingsChange();
  });
}

elements.generateButton.addEventListener("click", generateAnimation);
elements.previewCanvas.addEventListener("pointerdown", startDrag);
elements.previewCanvas.addEventListener("pointermove", moveDrag);
elements.previewCanvas.addEventListener("pointerup", endDrag);
elements.previewCanvas.addEventListener("pointercancel", endDrag);
elements.downloadComposite.addEventListener("click", () => {
  if (state.generated) downloadPng(state.generated.compositeCanvas, "hard-cover-composite.png");
});
elements.downloadOverlay.addEventListener("click", () => {
  if (state.generated) downloadPng(state.generated.overlayCanvas, "hard-cover-overlay.png");
});

state.sourcePreviewPaused = prefersReducedMotion();
updateMovementControls();
renderFrameList();
renderCompositePreview();
