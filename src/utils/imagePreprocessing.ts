/**
 * Client-side Image Preprocessing Pipeline for Document & Handwriting OCR
 * Fixes low-light / shadowed phone photos and faint handwritten text via:
 * 1. Smart resolution normalization (downscale oversized, gently upscale tiny crops)
 * 2. Local paper-background estimation & shadow / uneven illumination correction
 * 3. Adaptive gamma brightening for underexposed images
 * 4. Percentile histogram contrast stretching
 * 5. Thresholded 3x3 unsharp-mask stroke sharpening
 * 6. Dual output: contrast-enhanced color image (for Vision LLM) + high-contrast grayscale (for Tesseract.js)
 */

export interface ImagePreprocessResult {
  enhancedColorDataUrl: string;
  ocrGrayscaleDataUrl: string | null;
  applied: boolean;
  tesseractText?: string;
  tesseractConfidence?: number;
  metrics?: {
    originalWidth: number;
    originalHeight: number;
    processedWidth: number;
    processedHeight: number;
    meanBrightnessBefore: number;
    meanBrightnessAfter: number;
    gammaApplied: number;
  };
}

const clampByte = (v: number): number => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));

function isProcessableImageSource(src: string): boolean {
  if (!src || typeof src !== 'string') return false;
  const trimmed = src.trim();
  if (trimmed.startsWith('data:image/svg+xml')) return false;
  if (trimmed.startsWith('data:application/pdf')) return false;
  if (trimmed.startsWith('data:image/')) return true;
  if (/^https?:\/\//i.test(trimmed) && !/\.pdf(\?|$)/i.test(trimmed)) return true;
  return false;
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (!src.startsWith('data:')) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Không thể tải ảnh để tiền xử lý.'));
    img.src = src;
  });
}

function percentileFromHistogram(hist: Uint32Array, totalCount: number, fraction: number): number {
  const target = totalCount * fraction;
  let acc = 0;
  for (let i = 0; i < 256; i++) {
    acc += hist[i];
    if (acc >= target) return i;
  }
  return 255;
}

/**
 * Estimates local paper illumination using a downsampled block 85th-percentile map
 * smoothed with a 3x3 box filter, so dark ink strokes don't pull down paper brightness.
 */
function buildBackgroundIlluminationMap(
  lum: Float32Array,
  width: number,
  height: number
): { grid: Float32Array; gw: number; gh: number } {
  const step = Math.max(8, Math.round(Math.min(width, height) / 48));
  const gw = Math.max(8, Math.ceil(width / step));
  const gh = Math.max(8, Math.ceil(height / step));
  let grid = new Float32Array(gw * gh);

  for (let by = 0; by < gh; by++) {
    const y0 = by * step;
    const y1 = Math.min(height, y0 + step);
    for (let bx = 0; bx < gw; bx++) {
      const x0 = bx * step;
      const x1 = Math.min(width, x0 + step);

      // Sample pixels within block (stride 2 when block is large for speed)
      const stride = step > 16 ? 2 : 1;
      const samples: number[] = [];
      for (let y = y0; y < y1; y += stride) {
        const rowOffset = y * width;
        for (let x = x0; x < x1; x += stride) {
          samples.push(lum[rowOffset + x]);
        }
      }
      if (samples.length === 0) {
        grid[by * gw + bx] = 200;
      } else {
        samples.sort((a, b) => a - b);
        const idx = Math.min(samples.length - 1, Math.floor(samples.length * 0.85));
        grid[by * gw + bx] = samples[idx];
      }
    }
  }

  // Smooth grid twice with 3x3 separable-like pass to eliminate block seams
  for (let pass = 0; pass < 2; pass++) {
    const next = new Float32Array(gw * gh);
    for (let by = 0; by < gh; by++) {
      for (let bx = 0; bx < gw; bx++) {
        let sum = 0;
        let count = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = by + dy;
          if (ny < 0 || ny >= gh) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const nx = bx + dx;
            if (nx < 0 || nx >= gw) continue;
            sum += grid[ny * gw + nx];
            count++;
          }
        }
        next[by * gw + bx] = sum / count;
      }
    }
    grid = next;
  }

  return { grid, gw, gh };
}

function sampleBilinearGrid(
  grid: Float32Array,
  gw: number,
  gh: number,
  x: number,
  y: number,
  width: number,
  height: number
): number {
  const gx = (x / Math.max(1, width - 1)) * (gw - 1);
  const gy = (y / Math.max(1, height - 1)) * (gh - 1);
  const x0 = Math.floor(gx);
  const y0 = Math.floor(gy);
  const x1 = Math.min(gw - 1, x0 + 1);
  const y1 = Math.min(gh - 1, y0 + 1);
  const fx = gx - x0;
  const fy = gy - y0;

  const v00 = grid[y0 * gw + x0];
  const v10 = grid[y0 * gw + x1];
  const v01 = grid[y1 * gw + x0];
  const v11 = grid[y1 * gw + x1];

  const top = v00 + (v10 - v00) * fx;
  const bottom = v01 + (v11 - v01) * fx;
  return top + (bottom - top) * fy;
}

/**
 * Enhances low-light, blurry, or low-contrast document photos before OCR.
 * Falls back transparently to the original source if browser Canvas/CORS is unavailable.
 */
export async function preprocessImageForOcr(imageSource: string): Promise<ImagePreprocessResult> {
  if (typeof window === 'undefined' || typeof document === 'undefined' || !isProcessableImageSource(imageSource)) {
    return {
      enhancedColorDataUrl: imageSource,
      ocrGrayscaleDataUrl: null,
      applied: false,
    };
  }

  try {
    const img = await loadImageElement(imageSource);
    const origW = img.naturalWidth || img.width;
    const origH = img.naturalHeight || img.height;

    if (!origW || !origH) {
      return {
        enhancedColorDataUrl: imageSource,
        ocrGrayscaleDataUrl: null,
        applied: false,
      };
    }

    // Optimal OCR dimensions: cap max side at 1600px, gently upscale tiny crops (< 960px) up to 1.8x
    const maxDim = Math.max(origW, origH);
    let scale = 1;
    if (maxDim > 1600) {
      scale = 1600 / maxDim;
    } else if (maxDim < 960) {
      scale = Math.min(1.8, 1200 / maxDim);
    }

    const width = Math.max(1, Math.round(origW * scale));
    const height = Math.max(1, Math.round(origH * scale));
    const pixelCount = width * height;

    const colorCanvas = document.createElement('canvas');
    colorCanvas.width = width;
    colorCanvas.height = height;
    const colorCtx = colorCanvas.getContext('2d', { willReadFrequently: true });
    if (!colorCtx) {
      return {
        enhancedColorDataUrl: imageSource,
        ocrGrayscaleDataUrl: null,
        applied: false,
      };
    }

    colorCtx.imageSmoothingEnabled = true;
    colorCtx.imageSmoothingQuality = 'high';
    colorCtx.drawImage(img, 0, 0, width, height);

    const imageData = colorCtx.getImageData(0, 0, width, height);
    const data = imageData.data;

    // 1. Compute luminance + ink-aware luma + pre-stats
    const origLum = new Float32Array(pixelCount);
    const inkLum = new Float32Array(pixelCount);
    const histBefore = new Uint32Array(256);
    let sumLumBefore = 0;

    for (let i = 0; i < pixelCount; i++) {
      const idx = i * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];

      const y = 0.299 * r + 0.587 * g + 0.114 * b;
      const minRgb = Math.min(r, g, b);
      // Ink-aware luminance emphasizes blue/red/black pen strokes against light paper
      const inkY = 0.25 * r + 0.45 * g + 0.30 * minRgb;

      origLum[i] = y;
      inkLum[i] = inkY;
      const q = clampByte(y);
      histBefore[q]++;
      sumLumBefore += y;
    }

    const meanBefore = sumLumBefore / pixelCount;
    const p98Before = percentileFromHistogram(histBefore, pixelCount, 0.98);
    const isUnderexposed = meanBefore < 130 || p98Before < 185;

    // 2. Local background illumination estimation (fixes shadows & uneven lamp/phone lighting)
    const { grid: bgGrid, gw, gh } = buildBackgroundIlluminationMap(origLum, width, height);
    const normStrength = isUnderexposed ? 0.72 : 0.48;
    const gammaApplied =
      meanBefore < 95 ? 0.62 : meanBefore < 125 ? 0.74 : p98Before < 190 ? 0.84 : 1.0;

    const correctedLum = new Float32Array(pixelCount);
    const correctedInkLum = new Float32Array(pixelCount);
    const histCorrected = new Uint32Array(256);

    for (let y = 0; y < height; y++) {
      const rowOffset = y * width;
      for (let x = 0; x < width; x++) {
        const i = rowOffset + x;
        const localBg = Math.max(36, sampleBilinearGrid(bgGrid, gw, gh, x, y, width, height));
        const ratio = Math.min(2.8, Math.max(0.85, 242 / localBg));

        let l = origLum[i] * (1 - normStrength + normStrength * ratio);
        let il = inkLum[i] * (1 - normStrength + normStrength * ratio);

        if (gammaApplied < 1.0) {
          l = 255 * Math.pow(Math.min(255, Math.max(0, l)) / 255, gammaApplied);
          il = 255 * Math.pow(Math.min(255, Math.max(0, il)) / 255, gammaApplied);
        }

        correctedLum[i] = l;
        correctedInkLum[i] = il;
        histCorrected[clampByte(l)]++;
      }
    }

    // 3. Percentile contrast stretching ([p2, p98] -> [6, 250])
    const p2 = percentileFromHistogram(histCorrected, pixelCount, 0.02);
    const p98 = percentileFromHistogram(histCorrected, pixelCount, 0.98);
    const span = p98 - p2;

    const stretchedLum = new Float32Array(pixelCount);
    const stretchedInk = new Float32Array(pixelCount);
    if (span >= 18) {
      const scaleFactor = 244 / span;
      for (let i = 0; i < pixelCount; i++) {
        stretchedLum[i] = Math.min(255, Math.max(0, 6 + (correctedLum[i] - p2) * scaleFactor));
        stretchedInk[i] = Math.min(255, Math.max(0, 6 + (correctedInkLum[i] - p2) * scaleFactor));
      }
    } else {
      stretchedLum.set(correctedLum);
      stretchedInk.set(correctedInkLum);
    }

    // 4. Thresholded 3x3 Unsharp Mask sharpening (boosts faint handwritten strokes without amplifying noise)
    const sharpLum = new Float32Array(pixelCount);
    const sharpInk = new Float32Array(pixelCount);
    sharpLum.set(stretchedLum);
    sharpInk.set(stretchedInk);

    const sharpenAmount = 0.58;
    const sharpenThreshold = 3.0;

    for (let y = 1; y < height - 1; y++) {
      const row = y * width;
      const prevRow = (y - 1) * width;
      const nextRow = (y + 1) * width;
      for (let x = 1; x < width - 1; x++) {
        const i = row + x;
        const blurL =
          (stretchedLum[prevRow + x - 1] +
            stretchedLum[prevRow + x] * 2 +
            stretchedLum[prevRow + x + 1] +
            stretchedLum[row + x - 1] * 2 +
            stretchedLum[i] * 4 +
            stretchedLum[row + x + 1] * 2 +
            stretchedLum[nextRow + x - 1] +
            stretchedLum[nextRow + x] * 2 +
            stretchedLum[nextRow + x + 1]) /
          16;

        const diffL = stretchedLum[i] - blurL;
        if (Math.abs(diffL) > sharpenThreshold) {
          sharpLum[i] = Math.min(255, Math.max(0, stretchedLum[i] + diffL * sharpenAmount));
        }

        const blurI =
          (stretchedInk[prevRow + x - 1] +
            stretchedInk[prevRow + x] * 2 +
            stretchedInk[prevRow + x + 1] +
            stretchedInk[row + x - 1] * 2 +
            stretchedInk[i] * 4 +
            stretchedInk[row + x + 1] * 2 +
            stretchedInk[nextRow + x - 1] +
            stretchedInk[nextRow + x] * 2 +
            stretchedInk[nextRow + x + 1]) /
          16;

        const diffI = stretchedInk[i] - blurI;
        if (Math.abs(diffI) > sharpenThreshold) {
          sharpInk[i] = Math.min(255, Math.max(0, stretchedInk[i] + diffI * (sharpenAmount + 0.12)));
        }
      }
    }

    // 5. Write Enhanced Color Output (for Vision LLM) + High-Contrast Grayscale Output (for Tesseract)
    const grayCanvas = document.createElement('canvas');
    grayCanvas.width = width;
    grayCanvas.height = height;
    const grayCtx = grayCanvas.getContext('2d');
    const grayImageData = grayCtx ? grayCtx.createImageData(width, height) : null;
    const grayData = grayImageData?.data;

    let sumLumAfter = 0;
    for (let i = 0; i < pixelCount; i++) {
      const idx = i * 4;
      const baseY = Math.max(10, origLum[i]);
      const targetY = sharpLum[i];
      const gain = Math.min(3.2, targetY / baseY);

      // Gentle highlight clean-up near paper white while keeping pen/stamp colors crisp
      let r = data[idx] * gain;
      let g = data[idx + 1] * gain;
      let b = data[idx + 2] * gain;

      if (targetY > 210) {
        const paperBlend = Math.min(0.45, ((targetY - 210) / 45) * 0.45);
        r = r * (1 - paperBlend) + targetY * paperBlend;
        g = g * (1 - paperBlend) + targetY * paperBlend;
        b = b * (1 - paperBlend) + targetY * paperBlend;
      }

      data[idx] = clampByte(r);
      data[idx + 1] = clampByte(g);
      data[idx + 2] = clampByte(b);
      data[idx + 3] = 255;
      sumLumAfter += targetY;

      if (grayData) {
        // Gentle S-curve contrast boost on grayscale for cleaner Tesseract recognition
        const normalized = sharpInk[i] / 255;
        const curved =
          normalized < 0.5
            ? 0.5 * Math.pow(normalized * 2, 1.18)
            : 1 - 0.5 * Math.pow((1 - normalized) * 2, 1.18);
        const gVal = clampByte(curved * 255);
        grayData[idx] = gVal;
        grayData[idx + 1] = gVal;
        grayData[idx + 2] = gVal;
        grayData[idx + 3] = 255;
      }
    }

    colorCtx.putImageData(imageData, 0, 0);
    const enhancedColorDataUrl = colorCanvas.toDataURL('image/jpeg', 0.9);

    let ocrGrayscaleDataUrl: string | null = null;
    if (grayCtx && grayImageData) {
      grayCtx.putImageData(grayImageData, 0, 0);
      ocrGrayscaleDataUrl = grayCanvas.toDataURL('image/png');
    }

    return {
      enhancedColorDataUrl,
      ocrGrayscaleDataUrl,
      applied: true,
      metrics: {
        originalWidth: origW,
        originalHeight: origH,
        processedWidth: width,
        processedHeight: height,
        meanBrightnessBefore: Math.round(meanBefore),
        meanBrightnessAfter: Math.round(sumLumAfter / pixelCount),
        gammaApplied,
      },
    };
  } catch (err) {
    console.warn('Image preprocessing fallback to original:', err);
    return {
      enhancedColorDataUrl: imageSource,
      ocrGrayscaleDataUrl: null,
      applied: false,
    };
  }
}

/**
 * Runs Tesseract.js (Vietnamese + English) on the high-contrast preprocessed grayscale image
 * with a strict timeout so offline/CDN issues never block Gemma Vision OCR.
 */
export async function runTesseractOcrWithTimeout(
  imageDataUrl: string,
  timeoutMs = 8000
): Promise<{ text: string; confidence?: number }> {
  if (!imageDataUrl || typeof window === 'undefined') {
    return { text: '' };
  }

  try {
    const tesseractPromise = (async () => {
      const Tesseract = await import('tesseract.js');
      const result = await Tesseract.recognize(imageDataUrl, 'vie+eng', {
        errorHandler: () => {},
        logger: () => {},
      });
      const text = result?.data?.text?.trim() || '';
      const confidence =
        typeof result?.data?.confidence === 'number' ? result.data.confidence : undefined;
      return { text, confidence };
    })();

    const timeoutPromise = new Promise<{ text: string; confidence?: number }>((resolve) => {
      setTimeout(() => resolve({ text: '' }), timeoutMs);
    });

    return await Promise.race([tesseractPromise, timeoutPromise]);
  } catch (err) {
    console.warn('Tesseract OCR skipped/fallback:', err);
    return { text: '' };
  }
}

/**
 * Full client-side OCR preparation pipeline:
 * 1) Contrast/shadow/sharpness preprocessing
 * 2) Optional Tesseract.js rough text pass on high-contrast grayscale image
 */
export async function prepareDocumentForOcr(
  imageSource: string,
  enableTesseract = true
): Promise<ImagePreprocessResult> {
  const prep = await preprocessImageForOcr(imageSource);
  if (!prep.applied || !enableTesseract) {
    return prep;
  }

  const tesseractInput = prep.ocrGrayscaleDataUrl || prep.enhancedColorDataUrl;
  const tess = await runTesseractOcrWithTimeout(tesseractInput, 8000);
  return {
    ...prep,
    tesseractText: tess.text || undefined,
    tesseractConfidence: tess.confidence,
  };
}

/**
 * Ensures uploaded image data URLs stay well under Firestore's 1MB document limit
 * while keeping text crisp and readable for GVCN review and subsequent OCR.
 */
export async function compressImageForFirestore(
  dataUrl: string,
  maxBytes = 680_000
): Promise<string> {
  if (
    typeof window === 'undefined' ||
    typeof document === 'undefined' ||
    !dataUrl ||
    !dataUrl.startsWith('data:image/') ||
    dataUrl.startsWith('data:image/svg+xml') ||
    dataUrl.length <= maxBytes
  ) {
    return dataUrl;
  }

  try {
    const img = await loadImageElement(dataUrl);
    const origW = img.naturalWidth || img.width;
    const origH = img.naturalHeight || img.height;
    if (!origW || !origH) return dataUrl;

    const attempts: Array<{ maxDim: number; quality: number }> = [
      { maxDim: 1600, quality: 0.86 },
      { maxDim: 1400, quality: 0.78 },
      { maxDim: 1150, quality: 0.7 },
    ];

    for (const { maxDim, quality } of attempts) {
      const scale = Math.min(1, maxDim / Math.max(origW, origH));
      const w = Math.max(1, Math.round(origW * scale));
      const h = Math.max(1, Math.round(origH * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) break;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, w, h);
      const candidate = canvas.toDataURL('image/jpeg', quality);
      if (candidate.length <= maxBytes || quality === 0.7) {
        return candidate;
      }
    }
    return dataUrl;
  } catch {
    return dataUrl;
  }
}
