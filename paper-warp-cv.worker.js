/* OpenCV 検出専用 Worker（試験）。OCR用の透視変換はメイン側の元画像で行う */
/* eslint-disable no-restricted-globals */
let cvReady = null;
let cvRef = null;

function loadCv() {
  if (cvReady) return cvReady;
  cvReady = new Promise((resolve, reject) => {
    const t0 = Date.now();
    const beat = setInterval(() => {
      self.postMessage({ type: "progress", message: "opencv-init", elapsedMs: Date.now() - t0 });
    }, 3000);
    try {
      self.postMessage({ type: "progress", message: "importScripts-start" });
      importScripts("./vendor/opencv/opencv.js");
      self.postMessage({ type: "progress", message: "importScripts-done", elapsedMs: Date.now() - t0 });
    } catch (e) {
      clearInterval(beat);
      reject(e);
      return;
    }
    const boot = async () => {
      try {
        let cv = self.cv;
        if (cv && typeof cv.then === "function") {
          self.postMessage({ type: "progress", message: "await-cv-promise" });
          cv = await cv;
        }
        if (!cv || !cv.Mat) throw new Error("OpenCV Mat missing in worker");
        cvRef = cv;
        clearInterval(beat);
        resolve(cv);
      } catch (e) {
        clearInterval(beat);
        reject(e);
      }
    };
    boot();
  });
  return cvReady;
}

function orderCorners(quad) {
  const pts = quad.map(p => ({ x: p[0], y: p[1] }));
  pts.sort((a, b) => a.y - b.y || a.x - b.x);
  const top = pts.slice(0, 2).sort((a, b) => a.x - b.x);
  const bottom = pts.slice(2).sort((a, b) => a.x - b.x);
  return [
    [top[0].x, top[0].y],
    [top[1].x, top[1].y],
    [bottom[1].x, bottom[1].y],
    [bottom[0].x, bottom[0].y]
  ];
}

function expandTableToPaperCorners(tableOrdered, bodyTop, frameW, frameH) {
  // 簡易: 上方向に bodyTop/(1-bodyTop) 分伸ばす（平行射影近似。傾きが大きいと粗い）
  const tl = tableOrdered[0];
  const tr = tableOrdered[1];
  const br = tableOrdered[2];
  const bl = tableOrdered[3];
  const topMid = [(tl[0] + tr[0]) / 2, (tl[1] + tr[1]) / 2];
  const botMid = [(bl[0] + br[0]) / 2, (bl[1] + br[1]) / 2];
  const vx = topMid[0] - botMid[0];
  const vy = topMid[1] - botMid[1];
  const tableH = Math.hypot(vx, vy) || 1;
  const fullH = tableH / Math.max(0.05, 1 - bodyTop);
  const up = fullH - tableH;
  const ux = (vx / tableH) * up;
  const uy = (vy / tableH) * up;
  const paper = [
    [tl[0] + ux, tl[1] + uy],
    [tr[0] + ux, tr[1] + uy],
    br,
    bl
  ];
  const pad = Math.min(frameW, frameH) * 0.02;
  for (const p of paper) {
    if (p[0] < -pad || p[1] < -pad || p[0] > frameW + pad || p[1] > frameH + pad) {
      return null;
    }
  }
  return orderCorners(paper);
}

function detectContours(cv, src) {
  const out = [];
  const gray = new cv.Mat();
  const blur = new cv.Mat();
  const edges = new cv.Mat();
  const contours = new cv.MatVector();
  const hierarchy = new cv.Mat();
  try {
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
    try {
      const clahe = new cv.CLAHE(2.5, new cv.Size(8, 8));
      clahe.apply(gray, gray);
      clahe.delete();
    } catch (_) {}
    cv.GaussianBlur(gray, blur, new cv.Size(5, 5), 0);
    cv.Canny(blur, edges, 40, 120);
    const kernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3));
    cv.dilate(edges, edges, kernel);
    kernel.delete();
    cv.findContours(edges, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
    const frameArea = src.cols * src.rows;
    for (let i = 0; i < contours.size(); i++) {
      const cnt = contours.get(i);
      const area = cv.contourArea(cnt);
      if (area < frameArea * 0.1 || area > frameArea * 0.99) {
        cnt.delete();
        continue;
      }
      const peri = cv.arcLength(cnt, true);
      const approx = new cv.Mat();
      cv.approxPolyDP(cnt, approx, 0.025 * peri, true);
      if (approx.rows === 4 && cv.isContourConvex(approx)) {
        const buf = approx.data32S;
        const pts = [];
        for (let r = 0; r < 4; r++) pts.push([buf[r * 2], buf[r * 2 + 1]]);
        out.push({ method: "opencv-contour", cornersDet: orderCorners(pts) });
      }
      approx.delete();
      cnt.delete();
    }
  } finally {
    gray.delete(); blur.delete(); edges.delete(); contours.delete(); hierarchy.delete();
  }
  return out;
}

function median(arr) {
  if (!arr.length) return 0;
  const a = arr.slice().sort((x, y) => x - y);
  const m = (a.length / 2) | 0;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

function detectGrid(cv, src, bodyTop) {
  const out = [];
  const gray = new cv.Mat();
  const blur = new cv.Mat();
  const edges = new cv.Mat();
  const lines = new cv.Mat();
  try {
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
    try {
      const clahe = new cv.CLAHE(3.0, new cv.Size(8, 8));
      clahe.apply(gray, gray);
      clahe.delete();
    } catch (_) {}
    cv.GaussianBlur(gray, blur, new cv.Size(3, 3), 0);
    cv.Canny(blur, edges, 50, 150);
    cv.HoughLinesP(edges, lines, 1, Math.PI / 180, 60, Math.min(src.cols, src.rows) * 0.18, 12);
    const horiz = [];
    const vert = [];
    const lb = lines.data32S;
    for (let i = 0; i < lines.rows; i++) {
      const o = i * 4;
      const x1 = lb[o];
      const y1 = lb[o + 1];
      const x2 = lb[o + 2];
      const y2 = lb[o + 3];
      const dx = x2 - x1;
      const dy = y2 - y1;
      const len = Math.hypot(dx, dy);
      if (len < 20) continue;
      const ang = Math.abs(Math.atan2(dy, dx));
      if (ang < Math.PI / 6 || ang > Math.PI - Math.PI / 6) horiz.push({ y: (y1 + y2) / 2, len });
      else if (Math.abs(ang - Math.PI / 2) < Math.PI / 6) vert.push({ x: (x1 + x2) / 2, len });
    }
    if (horiz.length >= 3 && vert.length >= 2) {
      horiz.sort((a, b) => a.y - b.y);
      vert.sort((a, b) => a.x - b.x);
      const yT = median(horiz.slice(0, Math.min(4, horiz.length)).map(l => l.y));
      const yB = median(horiz.slice(Math.max(0, horiz.length - 4)).map(l => l.y));
      const xL = median(vert.slice(0, Math.min(3, vert.length)).map(l => l.x));
      const xR = median(vert.slice(Math.max(0, vert.length - 3)).map(l => l.x));
      if (yB - yT > src.rows * 0.25 && xR - xL > src.cols * 0.25) {
        const table = orderCorners([[xL, yT], [xR, yT], [xR, yB], [xL, yB]]);
        out.push({ method: "opencv-grid-as-paper", cornersDet: table });
        const expanded = expandTableToPaperCorners(table, bodyTop, src.cols, src.rows);
        if (expanded) out.push({ method: "opencv-grid-expand", cornersDet: expanded });
      }
    }
  } finally {
    gray.delete(); blur.delete(); edges.delete(); lines.delete();
  }
  return out;
}

self.onmessage = async ev => {
  const msg = ev.data || {};
  try {
    if (msg.type === "init") {
      const t0 = Date.now();
      await loadCv();
      self.postMessage({ type: "ready", elapsedMs: Date.now() - t0 });
      return;
    }
    if (msg.type === "detect") {
      const cv = await loadCv();
      const { width, height, buffer, bodyTop } = msg;
      const src = cv.matFromImageData({
        data: new Uint8ClampedArray(buffer),
        width,
        height
      });
      const cands = [];
      try {
        cands.push(...detectContours(cv, src));
        cands.push(...detectGrid(cv, src, bodyTop || 0.102));
      } finally {
        src.delete();
      }
      self.postMessage({ type: "detectResult", candidates: cands });
    }
  } catch (e) {
    self.postMessage({ type: "error", message: String(e && e.message || e) });
  }
};
