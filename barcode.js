/* Setbook barcode reader: EAN-13, EAN-8 and UPC-A, the codes on food packaging.
   Uses the browser's BarcodeDetector where there is one (Chrome, Edge); everywhere
   else (Firefox, Safari) it reads the bars itself from scan lines across the image.

   SetbookBarcode.fromFile(file)   -> Promise<string|null>   a photo or picked image
   SetbookBarcode.fromVideo(video) -> Promise<string|null>   one live camera frame
*/
(function () {
  'use strict';

  // Bar/space widths of each digit, in modules. Left "L" digits and right "R" digits share
  // the same widths (R just starts with a bar); "G" digits are the L widths reversed.
  const L = ['3211', '2221', '2122', '1411', '1132', '1231', '1114', '1312', '1213', '3112'].map((s) => [...s].map(Number));
  const G = L.map((p) => p.slice().reverse());
  // Which left digits are G-coded gives the hidden 13th digit
  const PARITY = { LLLLLL: 0, LLGLGG: 1, LLGGLG: 2, LLGGGL: 3, LGLLGG: 4, LGGLLG: 5, LGGGLL: 6, LGLGLG: 7, LGLGGL: 8, LGGLGL: 9 };
  const MAX_DIGIT_ERR = 1.6; // summed difference from the ideal widths, in modules

  function matchDigit(runs, i, mod, sets) {
    const w0 = runs[i], w1 = runs[i + 1], w2 = runs[i + 2], w3 = runs[i + 3];
    const s = w0 + w1 + w2 + w3;
    if (s < mod * 7 * 0.6 || s > mod * 7 * 1.5) return null; // wrong scale: not a digit here
    const m = [w0 * 7 / s, w1 * 7 / s, w2 * 7 / s, w3 * 7 / s];
    let best = null;
    for (const [tag, pats] of sets) {
      for (let d = 0; d < 10; d++) {
        const p = pats[d];
        const e = Math.abs(m[0] - p[0]) + Math.abs(m[1] - p[1]) + Math.abs(m[2] - p[2]) + Math.abs(m[3] - p[3]);
        if (!best || e < best.e) best = { d, tag, e };
      }
    }
    return best && best.e <= MAX_DIGIT_ERR ? best : null;
  }

  const guardOk = (runs, i, n, mod) => {
    for (let k = 0; k < n; k++) if (runs[i + k] < mod * 0.4 || runs[i + k] > mod * 2) return false;
    return true;
  };
  const sumRuns = (runs, i, n) => { let s = 0; for (let k = 0; k < n; k++) s += runs[i + k]; return s; };

  function ean13Check(d) {
    let s = 0;
    for (let k = 0; k < 12; k++) s += d[k] * (k % 2 ? 3 : 1);
    return (10 - (s % 10)) % 10 === d[12];
  }
  function ean8Check(d) {
    let s = 0;
    for (let k = 0; k < 7; k++) s += d[k] * (k % 2 ? 1 : 3);
    return (10 - (s % 10)) % 10 === d[7];
  }

  // runs[i] is a bar. Try to read a whole EAN-13 starting there.
  function tryEan13(runs, i) {
    if (i + 59 > runs.length) return null;
    const mod = sumRuns(runs, i, 59) / 95;
    if (i > 0 && runs[i - 1] < mod * 3) return null; // needs a light gap before the code
    if (!guardOk(runs, i, 3, mod) || !guardOk(runs, i + 27, 5, mod) || !guardOk(runs, i + 56, 3, mod)) return null;
    const digits = [];
    let parity = '';
    for (let k = 0; k < 6; k++) {
      const m = matchDigit(runs, i + 3 + k * 4, mod, [['L', L], ['G', G]]);
      if (!m) return null;
      digits.push(m.d); parity += m.tag;
    }
    for (let k = 0; k < 6; k++) {
      const m = matchDigit(runs, i + 32 + k * 4, mod, [['R', L]]);
      if (!m) return null;
      digits.push(m.d);
    }
    const first = PARITY[parity];
    if (first === undefined) return null;
    const all = [first, ...digits];
    return ean13Check(all) ? all.join('') : null;
  }

  function tryEan8(runs, i) {
    if (i + 43 > runs.length) return null;
    const mod = sumRuns(runs, i, 43) / 67;
    if (i > 0 && runs[i - 1] < mod * 3) return null;
    if (!guardOk(runs, i, 3, mod) || !guardOk(runs, i + 19, 5, mod) || !guardOk(runs, i + 40, 3, mod)) return null;
    const digits = [];
    for (let k = 0; k < 4; k++) { const m = matchDigit(runs, i + 3 + k * 4, mod, [['L', L]]); if (!m) return null; digits.push(m.d); }
    for (let k = 0; k < 4; k++) { const m = matchDigit(runs, i + 24 + k * 4, mod, [['R', L]]); if (!m) return null; digits.push(m.d); }
    return ean8Check(digits) ? digits.join('') : null;
  }

  // One line of brightness values -> codes found on it. Tried with a wide and a narrow
  // threshold window: wide suits big barcodes, narrow suits small ones in a big photo.
  function readLine(px, out) {
    const n = px.length;
    const pre = new Float64Array(n + 1);
    for (let k = 0; k < n; k++) pre[k + 1] = pre[k] + px[k];
    let lo = 255, hi = 0;
    for (let k = 0; k < n; k++) { if (px[k] < lo) lo = px[k]; if (px[k] > hi) hi = px[k]; }
    if (hi - lo < 40) return; // flat line: nothing printed here
    const before = out.length;
    readWith(px, pre, Math.max(8, Math.round(n / 14)), (hi - lo) * 0.04, out);
    if (out.length === before) readWith(px, pre, 12, (hi - lo) * 0.02, out);
  }
  function readWith(px, pre, win, margin, out) {
    const n = px.length;
    const dark = new Uint8Array(n);
    for (let k = 0; k < n; k++) {
      const a = Math.max(0, k - win), b = Math.min(n, k + win + 1);
      dark[k] = px[k] < (pre[b] - pre[a]) / (b - a) - margin ? 1 : 0;
    }
    // Run lengths; runs[0] is light
    const runs = [];
    let cur = 0, len = 0;
    for (let k = 0; k < n; k++) {
      if (dark[k] === cur) len++;
      else { runs.push(len); cur = dark[k]; len = 1; }
    }
    runs.push(len);
    for (let i = 1; i < runs.length; i += 2) { // odd indexes are bars
      const c = tryEan13(runs, i) || tryEan8(runs, i);
      if (c) out.push(c);
    }
  }

  // Scan lines at several angles across a grey image, read both ways. Each sample averages
  // three parallel lines (1-2-1) to smooth noise along the bars.
  const ANGLES = [0, 90, 30, -30, 60, -60];
  function scanGray(gray, w, h, lines, angles = ANGLES) {
    const found = [];
    const at = (x, y) => {
      const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
      const i = y0 * w + x0;
      return (gray[i] * (1 - fx) + gray[i + 1] * fx) * (1 - fy) + (gray[i + w] * (1 - fx) + gray[i + w + 1] * fx) * fy;
    };
    const R = Math.hypot(w, h) / 2, cx = w / 2, cy = h / 2;
    for (const deg of angles) {
      const a = (deg * Math.PI) / 180, dx = Math.cos(a), dy = Math.sin(a), nx = -dy, ny = dx;
      for (let r = 1; r <= lines; r++) {
        const t = -R + (2 * R * r) / (lines + 1);
        const px = [];
        for (let u = -R; u <= R; u += 1) {
          const x = cx + nx * t + dx * u, y = cy + ny * t + dy * u;
          if (x < 2 || y < 2 || x > w - 3 || y > h - 3) { if (px.length) break; continue; }
          px.push((at(x - nx, y - ny) + 2 * at(x, y) + at(x + nx, y + ny)) / 4);
        }
        if (px.length < 120) continue;
        readLine(px, found);
        readLine(px.slice().reverse(), found); // upside down
      }
    }
    return found;
  }

  function vote(codes) {
    const count = new Map();
    for (const c of codes) count.set(c, (count.get(c) || 0) + 1);
    let best = null, n = 0;
    for (const [c, k] of count) if (k > n) { best = c; n = k; }
    return best ? { code: best, hits: n } : null;
  }

  function grayFrom(src, sw, sh, maxSide) {
    const scale = maxSide / Math.max(sw, sh);
    const w = Math.max(1, Math.round(sw * scale)), h = Math.max(1, Math.round(sh * scale));
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(src, 0, 0, w, h);
    const d = ctx.getImageData(0, 0, w, h).data;
    const gray = new Uint8ClampedArray(w * h);
    for (let k = 0, j = 0; k < gray.length; k++, j += 4) gray[k] = (d[j] * 299 + d[j + 1] * 587 + d[j + 2] * 114) / 1000;
    return { gray, w, h };
  }

  // A 12-digit UPC-A reads as EAN-13 with a leading 0; Open Food Facts knows both.
  const clean = (v) => (/^\d{8,14}$/.test(v) ? v : null);

  async function nativeDetect(src) {
    if (!('BarcodeDetector' in window)) return null;
    try {
      const det = new window.BarcodeDetector({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e'] });
      const codes = await det.detect(src);
      const c = codes.map((x) => clean(x.rawValue)).find(Boolean);
      return c || null;
    } catch (e) { return null; }
  }

  async function loadImage(file) {
    if ('createImageBitmap' in window) {
      try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch (e) { /* fall through */ }
      try { return await createImageBitmap(file); } catch (e) { /* fall through */ }
    }
    throw new Error('unreadable');
  }

  async function fromFile(file) {
    const img = await loadImage(file);
    try {
      const native = await nativeDetect(img);
      if (native) return native;
      const sw = img.width, sh = img.height;
      // A few sizes: blurry barcodes read better scaled down, small ones need full detail (or a bit more)
      const big = Math.max(sw, sh);
      const sides = [...new Set([Math.min(big, 1200), Math.min(big, 800), Math.min(big * 1.6, 2600)])];
      for (const side of sides) {
        const { gray, w, h } = grayFrom(img, sw, sh, side);
        const v = vote(scanGray(gray, w, h, 48));
        if (v) return v.code;
      }
      return null;
    } finally {
      if (img.close) img.close();
    }
  }

  // Live camera: one frame. The caller asks for the same code twice in a row before trusting it.
  async function fromVideo(video) {
    if (!video.videoWidth) return null;
    const native = await nativeDetect(video);
    if (native) return native;
    const { gray, w, h } = grayFrom(video, video.videoWidth, video.videoHeight, 800);
    const v = vote(scanGray(gray, w, h, 20, [0, 90, 25, -25]));
    return v ? v.code : null;
  }

  window.SetbookBarcode = { fromFile, fromVideo, _scanGray: scanGray };
})();
