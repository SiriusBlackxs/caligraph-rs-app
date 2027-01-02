import type { LocalEngineId } from './recognitionEngines';

/**
 * Raw RGBA pixel buffer produced on the main thread from handwritten strokes
 * and transferred to the OCR worker without base64, Blob, fetch, or OffscreenCanvas.
 */
export interface OcrPixelImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
  /** Optional ink ratio computed by a prior validatePixelImage() pass to skip duplicate full-buffer scans. */
  inkRatio?: number;
}

export interface EncodeVisionOptions {
  /** Backend executing the model; CPU WASM uses a tighter image-token ceiling for lower prefill latency. */
  device?: 'webgpu' | 'wasm';
  /** Skip full-buffer validatePixelImage() when the caller already validated the exact RGBA buffer. */
  prevalidatedInkRatio?: number;
}

export interface VisionCanvasLayout {
  outW: number;
  outH: number;
  scale: number;
  offsetX: number;
  offsetY: number;
  strokeWidth: number;
  patchGrid: number;
}

export interface PixelValidationResult {
  valid: boolean;
  reason?: string;
  inkRatio: number;
  inkPixels: number;
  totalPixels: number;
}

export interface TextellerVisionEncoded {
  kind: 'texteller';
  width: number;
  height: number;
  pixelValues: Float32Array;
  pixelDims: [1, 1, number, number];
  inkRatio: number;
}

export interface LfmVisionEncoded {
  kind: 'lfm';
  width: number;
  height: number;
  pixelValues: Float32Array;
  pixelDims: [1, number, number];
  pixelAttentionMask: BigInt64Array;
  pixelAttentionMaskDims: [1, number];
  spatialShapes: BigInt64Array;
  spatialShapesDims: [1, 2];
  numImageTokens: number;
  inkRatio: number;
}

export interface Qwen35VisionEncoded {
  kind: 'qwen35' | 'lighton4b';
  width: number;
  height: number;
  pixelValues: Float32Array;
  pixelDims: [number, number];
  imageGridThw: BigInt64Array;
  imageGridThwDims: [1, 3];
  numImageTokens: number;
  inkRatio: number;
}

export interface PpOcrVisionEncoded {
  kind: 'ppocr';
  width: number;
  height: number;
  pixelValues: Float32Array;
  pixelDims: [1, 3, number, number];
  inkRatio: number;
}

export type VisionEncodedInputs =
  | PpOcrVisionEncoded
  | LfmVisionEncoded
  | Qwen35VisionEncoded
  | TextellerVisionEncoded;

// Model vision specifications verified against official Hugging Face preprocessor_config.json
export const LFM_VISION_SPEC = {
  patchSize: 16,
  downsampleFactor: 2,
  factor: 32, // patchSize * downsampleFactor
  tileSize: 512,
  maxNumPatches: 1024, // (512 / 16)^2
  minImageTokens: 64,
  maxImageTokens: 96, // crisp on words/lines while avoiding slow prefills on single-threaded WASM
  mean: [0.5, 0.5, 0.5] as const,
  std: [0.5, 0.5, 0.5] as const,
  imageToken: '<image>',
  imageStartToken: '<|image_start|>',
  imageEndToken: '<|image_end|>',
} as const;

export const QWEN35_VISION_SPEC = {
  patchSize: 16,
  spatialMergeSize: 2,
  temporalPatchSize: 2,
  factor: 32, // patchSize * spatialMergeSize
  minImageTokens: 64, // 256x256 = 65,536 px (official shortest_edge)
  maxImageTokens: 128, // crisp on Italian accents, cursive, and formulas
  mean: [0.5, 0.5, 0.5] as const,
  std: [0.5, 0.5, 0.5] as const,
  imageToken: '<|image_pad|>',
} as const;

export const TEXTELLER_VISION_SPEC = {
  size: 448,
  channels: 1,
  mean: 0.9545467,
  std: 0.15394445,
} as const;

// Verified directly against monkt/paddleocr-onnx languages/latin/rec.onnx inputMetadata
// (actual graph expects height=48, dynamic width aligned to 8, despite config.json mentioning 32).
export const PPOCR_VISION_SPEC = {
  height: 48,
  minWidth: 64,
  maxWidth: 1280,
  widthAlign: 8,
  mean: [0.5, 0.5, 0.5] as const,
  std: [0.5, 0.5, 0.5] as const,
} as const;

const INK_LUMINANCE_THRESHOLD = 235;
const MAX_ASPECT_RATIO = 16;

function clampByte(v: number): number {
  if (v <= 0) return 0;
  if (v >= 255) return 255;
  return v;
}

/**
 * Validates that an RGBA pixel buffer is structurally intact and contains
 * actual handwritten ink (rejects empty/all-white or corrupted canvases).
 */
export function validatePixelImage(img: OcrPixelImage | null | undefined): PixelValidationResult {
  if (!img || typeof img !== 'object') {
    return { valid: false, reason: 'Buffer immagine mancante.', inkRatio: 0, inkPixels: 0, totalPixels: 0 };
  }
  const { width, height, data } = img;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    return { valid: false, reason: 'Dimensioni immagine non valide.', inkRatio: 0, inkPixels: 0, totalPixels: 0 };
  }
  if (width > 4096 || height > 4096) {
    return { valid: false, reason: 'Immagine troppo grande per il riconoscimento locale.', inkRatio: 0, inkPixels: 0, totalPixels: 0 };
  }
  const totalPixels = width * height;
  const expectedLen = totalPixels * 4;
  if (!(data instanceof Uint8ClampedArray) || data.length !== expectedLen) {
    return {
      valid: false,
      reason: 'Formato pixel RGBA non valido.',
      inkRatio: 0,
      inkPixels: 0,
      totalPixels,
    };
  }

  let inkPixels = 0;
  for (let i = 0; i < expectedLen; i += 4) {
    const a = data[i + 3];
    if (a < 16) continue;
    const lum = 0.2989 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    if (lum < INK_LUMINANCE_THRESHOLD) {
      inkPixels++;
    }
  }
  const inkRatio = totalPixels > 0 ? inkPixels / totalPixels : 0;
  if (inkPixels === 0) {
    return {
      valid: false,
      reason: 'Nessun tratto visibile nell’immagine inviata al modello.',
      inkRatio: 0,
      inkPixels: 0,
      totalPixels,
    };
  }
  return { valid: true, inkRatio, inkPixels, totalPixels };
}

/**
 * Checks that every float in a tensor payload is finite (no NaN or Infinity).
 */
export function hasNonFiniteValues(values: Float32Array): boolean {
  for (let i = 0; i < values.length; i++) {
    if (!Number.isFinite(values[i])) {
      return true;
    }
  }
  return false;
}

/**
 * Computes an aspect-preserving target size divisible by `factor` whose area
 * stays within `[minPixels, maxPixels]`, matching Qwen2VL / LFM2.5-VL smart_resize
 * while keeping extreme aspect ratios bounded for fast browser vision encoding.
 */
export function computeFactorAlignedSize(
  srcWidth: number,
  srcHeight: number,
  factor: number,
  minPixels: number,
  maxPixels: number,
): [number, number] {
  const safeSrcW = Number.isFinite(srcWidth) && srcWidth > 0 ? srcWidth : factor;
  const safeSrcH = Number.isFinite(srcHeight) && srcHeight > 0 ? srcHeight : factor;
  let w = Math.max(factor, Math.round(safeSrcW));
  let h = Math.max(factor, Math.round(safeSrcH));

  const ratio = Math.max(w, h) / Math.min(w, h);
  if (ratio > MAX_ASPECT_RATIO) {
    if (w >= h) h = Math.max(factor, Math.round(w / MAX_ASPECT_RATIO));
    else w = Math.max(factor, Math.round(h / MAX_ASPECT_RATIO));
  }

  let wBar = Math.max(factor, Math.round(w / factor) * factor);
  let hBar = Math.max(factor, Math.round(h / factor) * factor);

  if (wBar * hBar > maxPixels) {
    const beta = Math.sqrt((h * w) / maxPixels);
    hBar = Math.max(factor, Math.floor(h / beta / factor) * factor);
    wBar = Math.max(factor, Math.floor(w / beta / factor) * factor);
  } else if (wBar * hBar < minPixels) {
    const beta = Math.sqrt(minPixels / (h * w));
    hBar = Math.max(factor, Math.ceil((h * beta) / factor) * factor);
    wBar = Math.max(factor, Math.ceil((w * beta) / factor) * factor);
  }

  // Guarantee area <= maxPixels even after rounding when minPixels is close or equal to maxPixels
  while (wBar * hBar > maxPixels && (wBar > factor || hBar > factor)) {
    if (wBar >= hBar && wBar > factor) wBar -= factor;
    else if (hBar > factor) hBar -= factor;
    else break;
  }

  return [wBar, hBar];
}

/**
 * Computes the OCR canvas layout for rendering handwritten strokes directly on the
 * model's true patch grid:
 * - LFM2.5-VL: 32px grid (16px patch x 2x downsample)
 * - Qwen3.5 / LightOnOCR-3: 32px grid (16px patch x 2x spatial merge)
 * - TexTeller 3: 448x448 square letterbox (preserves formula aspect ratio cleanly)
 */
export function computeVisionCanvasLayout(
  rawSpanX: number,
  rawSpanY: number,
  engineId?: LocalEngineId,
  maxWidth = 1024,
  maxHeight = 384,
  device?: 'webgpu' | 'wasm',
): VisionCanvasLayout {
  const safeSpanX = Math.max(rawSpanX, 1);
  const safeSpanY = Math.max(rawSpanY, 1);

  if (engineId === 'ppocr') {
    // Oversample 2x vertically (96px -> bilinearly downsampled to 48px) for crisp
    // anti-aliased Italian accents, i/j dots, and thin cursive stems.
    const outH = PPOCR_VISION_SPEC.height * 2;
    const padY = 14;
    const padX = 20;
    const maxCanvasW = PPOCR_VISION_SPEC.maxWidth * 2;
    const scale = Math.max(0.08, Math.min(3.0, (outH - padY * 2) / safeSpanY));
    const drawW = safeSpanX * scale;
    const rawOutW = Math.ceil((drawW + padX * 2) / 16) * 16;
    const outW = Math.max(PPOCR_VISION_SPEC.minWidth * 2, Math.min(maxCanvasW, rawOutW));
    const fitScale =
      drawW + padX * 2 > maxCanvasW
        ? Math.max(0.05, Math.min(scale, (maxCanvasW - padX * 2) / safeSpanX))
        : scale;
    const offsetX = Math.max(padX * 0.5, (outW - safeSpanX * fitScale) * 0.5);
    const offsetY = Math.max(0, (outH - safeSpanY * fitScale) * 0.5);
    const strokeWidth = Math.max(3.2, Math.min(6.0, safeSpanY * fitScale * 0.052));
    return { outW, outH, scale: fitScale, offsetX, offsetY, strokeWidth, patchGrid: 8 };
  }

  if (engineId === 'texteller') {
    const size = TEXTELLER_VISION_SPEC.size;
    const pad = 40;
    const usable = size - pad * 2;
    const scale = Math.max(0.05, Math.min(3.0, Math.min(usable / safeSpanX, usable / safeSpanY)));
    const drawW = safeSpanX * scale;
    const drawH = safeSpanY * scale;
    const offsetX = (size - drawW) * 0.5;
    const offsetY = (size - drawH) * 0.5;
    const strokeWidth = Math.max(2.6, Math.min(4.8, Math.max(3.0, drawH * 0.036)));
    return {
      outW: size,
      outH: size,
      scale,
      offsetX,
      offsetY,
      strokeWidth,
      patchGrid: 16,
    };
  }

  if (engineId === 'qwen35' || engineId === 'lighton4b') {
    const spec = QWEN35_VISION_SPEC;
    const grid = spec.factor;
    const f2 = grid * grid;
    const minPixels = spec.minImageTokens * f2;
    const aspect = safeSpanX / safeSpanY;
    const wasmCapTokens =
      aspect >= 2.5 ? spec.maxImageTokens : spec.minImageTokens;
    const maxPixels = (device === 'wasm' ? wasmCapTokens : spec.maxImageTokens) * f2;
    const spanX = Math.max(safeSpanX, 24);
    const spanY = Math.max(safeSpanY, 24);
    const padRatio = 0.22;
    const paddedW = spanX * (1 + padRatio * 2);
    const paddedH = spanY * (1 + padRatio * 2);
    const [outW, outH] = computeFactorAlignedSize(paddedW, paddedH, grid, minPixels, maxPixels);
    const padX = Math.max(16, Math.round(outW * 0.1));
    const padY = Math.max(14, Math.round(outH * 0.12));
    const scale = Math.max(
      0.05,
      Math.min(3.0, Math.min((outW - padX * 2) / safeSpanX, (outH - padY * 2) / safeSpanY)),
    );
    const offsetX = Math.max(0, (outW - safeSpanX * scale) * 0.5);
    const offsetY = Math.max(0, (outH - safeSpanY * scale) * 0.5);
    const strokeWidth = Math.max(2.2, Math.min(4.2, Math.max(2.6, safeSpanY * scale * 0.034)));
    return { outW, outH, scale, offsetX, offsetY, strokeWidth, patchGrid: grid };
  }

  const grid = LFM_VISION_SPEC.factor;
  const minPixels = LFM_VISION_SPEC.minImageTokens * grid * grid; // 65,536 px
  const spanX = Math.max(safeSpanX, 24);
  const spanY = Math.max(safeSpanY, 24);
  const aspect = spanX / spanY;

  const targetGlyphH = aspect >= 1.35 ? 140 : 180;
  const estScale = Math.max(0.32, Math.min(2.6, targetGlyphH / spanY));
  const estPadOut = Math.max(
    30,
    Math.min(56, Math.round(Math.min(spanX, spanY) * estScale * 0.3)),
  );
  const maxAllowedW = Math.max(160, Math.floor(maxWidth / grid) * grid);
  const maxAllowedH = Math.max(128, Math.floor(maxHeight / grid) * grid);

  const capScaleW = Math.max(0.01, (maxAllowedW - estPadOut * 2) / spanX);
  const capScaleH = Math.max(0.01, (maxAllowedH - estPadOut * 2) / spanY);
  const scale = Math.min(Math.max(0.28, Math.min(2.6, targetGlyphH / spanY)), capScaleW, capScaleH);

  const preferredPad = Math.max(
    30,
    Math.min(56, Math.round(Math.min(spanX * scale, spanY * scale) * 0.3)),
  );
  const maxPadW = Math.max(0, Math.floor((maxAllowedW - safeSpanX * scale) * 0.5));
  const maxPadH = Math.max(0, Math.floor((maxAllowedH - safeSpanY * scale) * 0.5));
  const padOut = Math.min(preferredPad, maxPadW, maxPadH);

  const align = (v: number, minV: number, maxV: number) =>
    Math.max(minV, Math.min(maxV, Math.ceil(v / grid) * grid));

  let outW = align(safeSpanX * scale + padOut * 2, 192, maxAllowedW);
  let outH = align(safeSpanY * scale + padOut * 2, 160, maxAllowedH);

  // Ensure LFM2.5-VL minimum area (65,536 px = 256x256 equivalent) so the
  // worker rarely needs to upscale small words after rendering.
  if (outW * outH < minPixels) {
    if (outW >= outH) {
      while (outW * outH < minPixels && outH < maxAllowedH) {
        outH += grid;
      }
      while (outW * outH < minPixels && outW < maxAllowedW) {
        outW += grid;
      }
    } else {
      while (outW * outH < minPixels && outW < maxAllowedW) {
        outW += grid;
      }
      while (outW * outH < minPixels && outH < maxAllowedH) {
        outH += grid;
      }
    }
  }

  const wasmAreaCap =
    aspect >= 2.5
      ? LFM_VISION_SPEC.maxImageTokens * grid * grid
      : minPixels;
  if (device === 'wasm' && outW * outH > wasmAreaCap) {
    const [clampedW, clampedH] = computeFactorAlignedSize(outW, outH, grid, minPixels, wasmAreaCap);
    const padX = Math.max(16, Math.round(clampedW * 0.1));
    const padY = Math.max(14, Math.round(clampedH * 0.12));
    const clampedScale = Math.max(
      0.05,
      Math.min(2.6, Math.min((clampedW - padX * 2) / safeSpanX, (clampedH - padY * 2) / safeSpanY)),
    );
    return {
      outW: clampedW,
      outH: clampedH,
      scale: clampedScale,
      offsetX: Math.max(0, (clampedW - safeSpanX * clampedScale) * 0.5),
      offsetY: Math.max(0, (clampedH - safeSpanY * clampedScale) * 0.5),
      strokeWidth: Math.max(2.2, Math.min(4.2, Math.max(2.6, safeSpanY * clampedScale * 0.032))),
      patchGrid: grid,
    };
  }

  const offsetX = Math.max(0, (outW - safeSpanX * scale) * 0.5);
  const offsetY = Math.max(0, (outH - safeSpanY * scale) * 0.5);
  const strokeWidth = Math.max(2.2, Math.min(4.2, Math.max(2.6, safeSpanY * scale * 0.032)));

  return { outW, outH, scale, offsetX, offsetY, strokeWidth, patchGrid: grid };
}

/**
 * Pure-JS bilinear RGBA resizer that flattens alpha against pure white paper.
 * Eliminates any reliance on OffscreenCanvas, ImageData, or hidden ONNX ops inside workers.
 */
export function resizeRgbaToRgb(
  src: OcrPixelImage,
  targetW: number,
  targetH: number,
): Uint8Array {
  const { width: sw, height: sh, data } = src;
  const out = new Uint8Array(targetW * targetH * 3);

  // Fast exact-size path (alpha-composite onto white paper)
  if (sw === targetW && sh === targetH) {
    const totalPixels = sw * sh;
    for (let p = 0, s = 0, d = 0; p < totalPixels; p++, s += 4, d += 3) {
      const a = data[s + 3];
      if (a >= 255) {
        out[d] = data[s];
        out[d + 1] = data[s + 1];
        out[d + 2] = data[s + 2];
      } else {
        const af = a / 255;
        const white = 255 * (1 - af);
        out[d] = clampByte(Math.round(data[s] * af + white));
        out[d + 1] = clampByte(Math.round(data[s + 1] * af + white));
        out[d + 2] = clampByte(Math.round(data[s + 2] * af + white));
      }
    }
    return out;
  }

  // Bilinear sampling with half-pixel center alignment and hoisted alpha/opaque fast path
  const xRatio = sw / targetW;
  const yRatio = sh / targetH;
  const maxX = sw - 1;
  const maxY = sh - 1;
  const inv255 = 1 / 255;

  const x0Arr = new Int32Array(targetW);
  const x1Arr = new Int32Array(targetW);
  const wxArr = new Float32Array(targetW);
  for (let tx = 0; tx < targetW; tx++) {
    const sx = Math.max(0, Math.min(maxX, (tx + 0.5) * xRatio - 0.5));
    const x0 = Math.floor(sx);
    x0Arr[tx] = x0 * 4;
    x1Arr[tx] = Math.min(maxX, x0 + 1) * 4;
    wxArr[tx] = sx - x0;
  }

  for (let ty = 0; ty < targetH; ty++) {
    const sy = Math.max(0, Math.min(maxY, (ty + 0.5) * yRatio - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(maxY, y0 + 1);
    const wy = sy - y0;
    const wy0 = 1 - wy;
    const row0 = y0 * sw * 4;
    const row1 = y1 * sw * 4;
    let d = ty * targetW * 3;

    for (let tx = 0; tx < targetW; tx++, d += 3) {
      const xo0 = x0Arr[tx];
      const xo1 = x1Arr[tx];
      const wx = wxArr[tx];
      const wx0 = 1 - wx;

      const i00 = row0 + xo0;
      const i10 = row0 + xo1;
      const i01 = row1 + xo0;
      const i11 = row1 + xo1;

      const w00 = wx0 * wy0;
      const w10 = wx * wy0;
      const w01 = wx0 * wy;
      const w11 = wx * wy;

      const a00Byte = data[i00 + 3];
      const a10Byte = data[i10 + 3];
      const a01Byte = data[i01 + 3];
      const a11Byte = data[i11 + 3];

      if ((a00Byte & a10Byte & a01Byte & a11Byte) === 255) {
        out[d] = clampByte(Math.round(data[i00] * w00 + data[i10] * w10 + data[i01] * w01 + data[i11] * w11));
        out[d + 1] = clampByte(Math.round(data[i00 + 1] * w00 + data[i10 + 1] * w10 + data[i01 + 1] * w01 + data[i11 + 1] * w11));
        out[d + 2] = clampByte(Math.round(data[i00 + 2] * w00 + data[i10 + 2] * w10 + data[i01 + 2] * w01 + data[i11 + 2] * w11));
      } else {
        const a00 = a00Byte * inv255;
        const a10 = a10Byte * inv255;
        const a01 = a01Byte * inv255;
        const a11 = a11Byte * inv255;
        const wh00 = 255 * (1 - a00);
        const wh10 = 255 * (1 - a10);
        const wh01 = 255 * (1 - a01);
        const wh11 = 255 * (1 - a11);

        out[d] = clampByte(Math.round(
          (data[i00] * a00 + wh00) * w00 +
          (data[i10] * a10 + wh10) * w10 +
          (data[i01] * a01 + wh01) * w01 +
          (data[i11] * a11 + wh11) * w11,
        ));
        out[d + 1] = clampByte(Math.round(
          (data[i00 + 1] * a00 + wh00) * w00 +
          (data[i10 + 1] * a10 + wh10) * w10 +
          (data[i01 + 1] * a01 + wh01) * w01 +
          (data[i11 + 1] * a11 + wh11) * w11,
        ));
        out[d + 2] = clampByte(Math.round(
          (data[i00 + 2] * a00 + wh00) * w00 +
          (data[i10 + 2] * a10 + wh10) * w10 +
          (data[i01 + 2] * a01 + wh01) * w01 +
          (data[i11 + 2] * a11 + wh11) * w11,
        ));
      }
    }
  }

  return out;
}

/**
 * Pure-JS RGBA -> normalized RGB Float32 in CHW layout ([3, H, W]).
 */
function rgbBytesToNormalizedChw(
  rgb: Uint8Array,
  width: number,
  height: number,
  mean: readonly [number, number, number],
  std: readonly [number, number, number],
): Float32Array {
  const hw = width * height;
  const chw = new Float32Array(3 * hw);
  const inv255 = 1 / 255;
  const invStd0 = 1 / std[0];
  const invStd1 = 1 / std[1];
  const invStd2 = 1 / std[2];
  for (let i = 0, p = 0; p < hw; p++, i += 3) {
    chw[p] = (rgb[i] * inv255 - mean[0]) * invStd0;
    chw[hw + p] = (rgb[i + 1] * inv255 - mean[1]) * invStd1;
    chw[2 * hw + p] = (rgb[i + 2] * inv255 - mean[2]) * invStd2;
  }
  return chw;
}

/**
 * Encodes an RGBA stroke image into flattened temporal patches matching
 * Qwen2VLImageProcessorFast bit-for-bit:
 *   permute(0, 3, 6, 4, 7, 2, 1, 5, 8) -> [gh * gw, 3 * 2 * 16 * 16]
 */
function encodeTemporalPatchVisionInputs(
  img: OcrPixelImage,
  inkRatio: number,
  spec: typeof QWEN35_VISION_SPEC,
  errorLabel: string,
  maxImageTokensOverride?: number,
) {
  const {
    patchSize,
    spatialMergeSize: merge,
    temporalPatchSize: tp,
    factor,
    minImageTokens,
    mean,
    std,
  } = spec;
  const maxImageTokens =
    maxImageTokensOverride !== undefined
      ? Math.max(minImageTokens, Math.min(spec.maxImageTokens, maxImageTokensOverride))
      : spec.maxImageTokens;

  const f2 = factor * factor;
  const [targetW, targetH] = computeFactorAlignedSize(
    img.width,
    img.height,
    factor,
    minImageTokens * f2,
    maxImageTokens * f2,
  );
  const rgb = resizeRgbaToRgb(img, targetW, targetH);
  const chw = rgbBytesToNormalizedChw(rgb, targetW, targetH, mean, std);

  const gh = targetH / patchSize;
  const gw = targetW / patchSize;
  const hw = targetH * targetW;
  const patchDim = 3 * tp * patchSize * patchSize; // 1536
  const numPatches = gh * gw;
  const pixelValues = new Float32Array(numPatches * patchDim);

  let off = 0;
  const hmCount = gh / merge;
  const wmCount = gw / merge;
  for (let hm = 0; hm < hmCount; hm++) {
    for (let wm = 0; wm < wmCount; wm++) {
      for (let my = 0; my < merge; my++) {
        const yBase = (hm * merge + my) * patchSize;
        for (let mx = 0; mx < merge; mx++) {
          const xBase = (wm * merge + mx) * patchSize;
          for (let c = 0; c < 3; c++) {
            const cOff = c * hw;
            for (let t = 0; t < tp; t++) {
              for (let py = 0; py < patchSize; py++) {
                const rowOff = cOff + (yBase + py) * targetW + xBase;
                for (let px = 0; px < patchSize; px++) {
                  pixelValues[off++] = chw[rowOff + px];
                }
              }
            }
          }
        }
      }
    }
  }

  if (hasNonFiniteValues(pixelValues)) {
    throw new Error(`Valori non validi (NaN/Infinity) generati dalla codifica visione ${errorLabel}.`);
  }

  const numImageTokens = (gh * gw) / (merge * merge);
  return {
    width: targetW,
    height: targetH,
    pixelValues,
    pixelDims: [numPatches, patchDim] as [number, number],
    imageGridThw: BigInt64Array.from([1n, BigInt(gh), BigInt(gw)]),
    imageGridThwDims: [1, 3] as [1, 3],
    numImageTokens,
    inkRatio,
  };
}

export function encodeQwen35VisionInputs(
  img: OcrPixelImage,
  inkRatio: number,
  kind: 'qwen35' | 'lighton4b',
  device?: 'webgpu' | 'wasm',
): Qwen35VisionEncoded {
  const maxTokensOverride = device === 'wasm' ? 64 : undefined;
  return {
    kind,
    ...encodeTemporalPatchVisionInputs(
      img,
      inkRatio,
      QWEN35_VISION_SPEC,
      kind === 'lighton4b' ? 'LightOnOCR-3 4B' : 'Qwen3.5-2B',
      maxTokensOverride,
    ),
  };
}

/**
 * Encodes an RGBA stroke image into exact padded patches for LFM2.5-VL-450M-ONNX,
 * bypassing Lfm2VlImageProcessor's interpolate_4d() / TensorOpRegistry extra ONNX session.
 */
export function encodeLfmVisionInputs(
  img: OcrPixelImage,
  inkRatio: number,
  device?: 'webgpu' | 'wasm',
): LfmVisionEncoded {
  const {
    patchSize,
    downsampleFactor,
    factor,
    maxNumPatches,
    minImageTokens,
    mean,
    std,
  } = LFM_VISION_SPEC;
  const maxImageTokens = device === 'wasm' ? minImageTokens : LFM_VISION_SPEC.maxImageTokens;

  const f2 = factor * factor; // 1024
  const [targetW, targetH] = computeFactorAlignedSize(
    img.width,
    img.height,
    factor,
    minImageTokens * f2,
    maxImageTokens * f2,
  );
  const rgb = resizeRgbaToRgb(img, targetW, targetH);
  const chw = rgbBytesToNormalizedChw(rgb, targetW, targetH, mean, std);

  const ph = Math.floor(targetH / patchSize);
  const pw = Math.floor(targetW / patchSize);
  const activePatches = Math.max(1, Math.min(maxNumPatches, ph * pw));
  const patchDim = patchSize * patchSize * 3; // 768
  const hw = targetH * targetW;

  // LFM2.5-VL vision_encoder ONNX accepts dynamic max_num_patches, so sending only
  // active patches avoids running 12 SigLIP2 attention/MLP layers over zero-padding.
  const pixelValues = new Float32Array(activePatches * patchDim);
  const pixelAttentionMask = new BigInt64Array(activePatches);
  pixelAttentionMask.fill(1n);

  for (let py = 0; py < ph; py++) {
    for (let px = 0; px < pw; px++) {
      const patchIdx = py * pw + px;
      if (patchIdx >= activePatches) break;
      let off = patchIdx * patchDim;
      for (let dy = 0; dy < patchSize; dy++) {
        const row = (py * patchSize + dy) * targetW + px * patchSize;
        for (let dx = 0; dx < patchSize; dx++) {
          const p = row + dx;
          pixelValues[off++] = chw[p];
          pixelValues[off++] = chw[hw + p];
          pixelValues[off++] = chw[2 * hw + p];
        }
      }
    }
  }

  if (hasNonFiniteValues(pixelValues)) {
    throw new Error('Valori non validi (NaN/Infinity) generati dalla codifica visione LFM.');
  }

  const ds = (s: number) => Math.ceil(Math.floor(s / patchSize) / downsampleFactor);
  const numImageTokens = ds(targetH) * ds(targetW);

  return {
    kind: 'lfm',
    width: targetW,
    height: targetH,
    pixelValues,
    pixelDims: [1, activePatches, patchDim],
    pixelAttentionMask,
    pixelAttentionMaskDims: [1, activePatches],
    spatialShapes: BigInt64Array.from([BigInt(ph), BigInt(pw)]),
    spatialShapesDims: [1, 2],
    numImageTokens,
    inkRatio,
  };
}

/**
 * Encodes an RGBA stroke image into a single-channel normalized 448x448 float32 tensor
 * for TexTeller 3, matching ViTFeatureExtractor (mean=0.9545467, std=0.15394445).
 */
export function encodeTextellerVisionInputs(
  img: OcrPixelImage,
  inkRatio: number,
): TextellerVisionEncoded {
  const { size, mean, std } = TEXTELLER_VISION_SPEC;
  const inv255 = 1 / 255;
  const invStd = 1 / std;
  const rgb = resizeRgbaToRgb(img, size, size);
  const pixelValues = new Float32Array(size * size);

  for (let p = 0, s = 0; p < size * size; p++, s += 3) {
    // Match RawImage.grayscale() rounding exactly
    const gray = Math.round(0.2989 * rgb[s] + 0.587 * rgb[s + 1] + 0.114 * rgb[s + 2]);
    pixelValues[p] = (gray * inv255 - mean) * invStd;
  }

  if (hasNonFiniteValues(pixelValues)) {
    throw new Error('Valori non validi (NaN/Infinity) generati dalla codifica visione TexTeller.');
  }

  return {
    kind: 'texteller',
    width: size,
    height: size,
    pixelValues,
    pixelDims: [1, 1, size, size],
    inkRatio,
  };
}

/**
 * Encodes an RGBA stroke image into a [1, 3, 48, alignedW] float32 CHW tensor
 * normalized to [-1, 1] for PaddleOCR PP-OCRv5 Latin mobile recognition.
 * Preserves aspect ratio and right-pads unused columns with pure white (+1.0).
 */
export function encodePpOcrVisionInputs(
  img: OcrPixelImage,
  inkRatio: number,
): PpOcrVisionEncoded {
  const { height: targetH, minWidth, maxWidth, widthAlign, mean, std } = PPOCR_VISION_SPEC;
  const scaledW = Math.max(8, Math.round((img.width / img.height) * targetH));
  const contentW = Math.min(maxWidth, scaledW);
  const alignedW = Math.max(
    minWidth,
    Math.min(maxWidth, Math.ceil(contentW / widthAlign) * widthAlign),
  );
  const rgb = resizeRgbaToRgb(img, contentW, targetH);
  const chwContent = rgbBytesToNormalizedChw(rgb, contentW, targetH, mean, std);

  let pixelValues: Float32Array;
  if (contentW === alignedW) {
    pixelValues = chwContent;
  } else {
    pixelValues = new Float32Array(3 * targetH * alignedW);
    pixelValues.fill(1.0); // (255/255 - 0.5) / 0.5 = +1.0 white paper padding
    for (let c = 0; c < 3; c++) {
      const srcBase = c * targetH * contentW;
      const dstBase = c * targetH * alignedW;
      for (let y = 0; y < targetH; y++) {
        const srcRow = srcBase + y * contentW;
        const dstRow = dstBase + y * alignedW;
        pixelValues.set(chwContent.subarray(srcRow, srcRow + contentW), dstRow);
      }
    }
  }

  if (hasNonFiniteValues(pixelValues)) {
    throw new Error('Valori non validi (NaN/Infinity) generati dalla codifica visione PP-OCRv5.');
  }

  return {
    kind: 'ppocr',
    width: alignedW,
    height: targetH,
    pixelValues,
    pixelDims: [1, 3, targetH, alignedW],
    inkRatio,
  };
}

/**
 * Pure-JS vision encoder entry point for all local OCR engines.
 * Validates pixels, resizes cleanly without OffscreenCanvas or hidden ONNX ops,
 * normalizes, packs patches, and verifies finite values before model inference.
 */
export function encodeVisionInputs(
  engineId: LocalEngineId,
  img: OcrPixelImage,
  options?: EncodeVisionOptions,
): VisionEncodedInputs {
  const prevalidated = options?.prevalidatedInkRatio ?? img.inkRatio;
  let inkRatio: number;
  if (typeof prevalidated === 'number' && Number.isFinite(prevalidated) && prevalidated > 0) {
    // Skip only the full luminance scan — still enforce structural dimensions & buffer length
    if (
      !img ||
      !Number.isInteger(img.width) ||
      !Number.isInteger(img.height) ||
      img.width <= 0 ||
      img.height <= 0 ||
      img.width > 4096 ||
      img.height > 4096 ||
      !(img.data instanceof Uint8ClampedArray) ||
      img.data.length !== img.width * img.height * 4
    ) {
      throw new Error('Dimensioni o formato immagine non validi per la codifica visione.');
    }
    inkRatio = prevalidated;
  } else {
    const check = validatePixelImage(img);
    if (!check.valid) {
      throw new Error(check.reason ?? 'Immagine non valida per la codifica visione.');
    }
    inkRatio = check.inkRatio;
  }
  if (engineId === 'ppocr') {
    return encodePpOcrVisionInputs(img, inkRatio);
  }
  if (engineId === 'lfm') {
    return encodeLfmVisionInputs(img, inkRatio, options?.device);
  }
  if (engineId === 'qwen35' || engineId === 'lighton4b') {
    return encodeQwen35VisionInputs(img, inkRatio, engineId, options?.device);
  }
  return encodeTextellerVisionInputs(img, inkRatio);
}

/**
 * Expands the single image placeholder token in a chat template prompt into the exact
 * sequence expected by the VLM vision encoder's merged embeddings.
 */
export function expandImagePlaceholderTokens(
  engineId: 'lfm' | 'qwen35' | 'lighton4b',
  prompt: string,
  numImageTokens: number,
): string {
  const count = Math.max(1, Math.floor(numImageTokens));
  if (engineId === 'qwen35' || engineId === 'lighton4b') {
    const token = QWEN35_VISION_SPEC.imageToken;
    if (!prompt.includes(token)) {
      const label = engineId === 'lighton4b' ? 'LightOnOCR-3 4B' : 'Qwen3.5-2B';
      throw new Error(`Template prompt ${label} privo del token immagine.`);
    }
    return prompt.replaceAll(token, token.repeat(count));
  }
  const { imageToken, imageStartToken, imageEndToken } = LFM_VISION_SPEC;
  if (!prompt.includes(imageToken)) {
    throw new Error('Template prompt LFM privo del token immagine.');
  }
  return prompt.replaceAll(
    imageToken,
    `${imageStartToken}${imageToken.repeat(count)}${imageEndToken}`,
  );
}

export interface HorizontalChunkStroke {
  points: ReadonlyArray<{ x: number; y: number }>;
}

/**
 * Splits overly wide handwritten lines into overlapping horizontal strips when a
 * single-pass resize would crush vertical glyph height (erasing Italian accents,
 * i/j dots, and descenders) — especially on WASM where image tokens are tightly capped.
 * Formulas (TexTeller) are never split so 2D math structure stays intact.
 */
export function planHorizontalOcrChunks<T extends HorizontalChunkStroke>(
  strokes: readonly T[],
  engineId?: LocalEngineId,
  device?: 'webgpu' | 'wasm',
  maxWidth = 1024,
  maxHeight = 384,
): T[][] {
  if (strokes.length < 2 || engineId === 'texteller') {
    return [strokes.slice()];
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const xRanges: Array<{ x0: number; x1: number; stroke: T }> = [];

  for (const s of strokes) {
    if (s.points.length === 0) continue;
    let bx0 = Infinity;
    let by0 = Infinity;
    let bx1 = -Infinity;
    let by1 = -Infinity;
    for (const p of s.points) {
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
      if (p.x < bx0) bx0 = p.x;
      if (p.y < by0) by0 = p.y;
      if (p.x > bx1) bx1 = p.x;
      if (p.y > by1) by1 = p.y;
    }
    if (!Number.isFinite(bx0)) continue;
    minX = Math.min(minX, bx0);
    minY = Math.min(minY, by0);
    maxX = Math.max(maxX, bx1);
    maxY = Math.max(maxY, by1);
    xRanges.push({ x0: bx0, x1: bx1, stroke: s });
  }

  if (xRanges.length < 2 || !Number.isFinite(minX)) {
    return [strokes.slice()];
  }

  const spanX = Math.max(maxX - minX, 1);
  const spanY = Math.max(maxY - minY, 1);
  const aspect = spanX / spanY;
  const layout = computeVisionCanvasLayout(spanX, spanY, engineId, maxWidth, maxHeight, device);
  const renderedGlyphH = spanY * layout.scale;

  const isWasm = device === 'wasm';
  const isPpocr = engineId === 'ppocr';
  const minAspectToSplit = isPpocr ? 18 : isWasm ? 3.2 : 6.2;
  const minReadableGlyphPx = isPpocr ? 42 : isWasm ? 68 : 48;

  if (aspect < minAspectToSplit || renderedGlyphH >= minReadableGlyphPx) {
    return [strokes.slice()];
  }

  const targetAspectPerChunk = isPpocr ? 12 : isWasm ? 2.6 : 4.6;
  const numChunks = Math.min(4, Math.max(2, Math.ceil(aspect / targetAspectPerChunk)));
  const windowW = spanX / numChunks;
  const overlap = Math.min(Math.max(spanY * 0.55, 22), windowW * 0.22);

  const chunks: T[][] = [];
  let prevSig = '';

  for (let i = 0; i < numChunks; i++) {
    const winStart = minX + i * windowW - (i === 0 ? 0 : overlap * 0.5);
    const winEnd = minX + (i + 1) * windowW + (i === numChunks - 1 ? 0 : overlap * 0.5);
    const members: T[] = [];
    const sigParts: number[] = [];
    for (let j = 0; j < xRanges.length; j++) {
      const r = xRanges[j];
      if (r.x1 >= winStart && r.x0 <= winEnd) {
        members.push(r.stroke);
        sigParts.push(j);
      }
    }
    if (members.length === 0) continue;
    const sig = sigParts.join(',');
    if (sig === prevSig) continue;
    prevSig = sig;
    chunks.push(members);
  }

  return chunks.length >= 2 ? chunks : [strokes.slice()];
}

function normalizeOverlapToken(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/gi, '');
}

/**
 * Merges consecutive overlapping horizontal OCR chunk transcripts while
 * deduplicating repeated boundary words/phrases cleanly.
 */
export function stitchOverlappingOcrChunks(chunkTexts: readonly string[]): string {
  const cleaned = chunkTexts.map((t) => t.trim()).filter((t) => t.length > 0);
  if (cleaned.length === 0) return '';
  if (cleaned.length === 1) return cleaned[0];

  const mergedTokens = cleaned[0].split(/\s+/);

  for (let c = 1; c < cleaned.length; c++) {
    const nextTokens = cleaned[c].split(/\s+/);
    if (nextTokens.length === 0) continue;
    const maxK = Math.min(4, mergedTokens.length, nextTokens.length);
    let overlapK = 0;

    for (let k = maxK; k >= 1; k--) {
      let matched = true;
      for (let i = 0; i < k; i++) {
        const a = normalizeOverlapToken(mergedTokens[mergedTokens.length - k + i]);
        const b = normalizeOverlapToken(nextTokens[i]);
        if (!a || !b || a !== b) {
          matched = false;
          break;
        }
      }
      if (matched) {
        overlapK = k;
        break;
      }
    }

    for (let i = overlapK; i < nextTokens.length; i++) {
      mergedTokens.push(nextTokens[i]);
    }
  }

  return mergedTokens.join(' ').trim();
}

