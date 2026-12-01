/**
 * 台帳票の撮影後補正（試験用）
 * - 検出は縮小画像（OpenCV輪郭 / 罫線外枠 / A1明るい領域）
 * - OCR用は元画像の透視変換のみ（強い画質補正は掛けない）
 * - 端末内のみ。OpenCV.js は vendor 同梱・試験時だけ遅延読込
 */
(function (global) {
  "use strict";

  const DEFAULT_ASPECT = 0.8129; // PAPER_FORM.aspect と揃える

  function nowMs() {
    return (typeof performance !== "undefined" && performance.now) ? performance.now() : Date.now();
  }

  function loadImage(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("画像の読込に失敗しました"));
      img.src = url;
    });
  }

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  /** 解析用に縮小した ImageData を作る */
  function toGrayImageData(img, maxEdge) {
    const scale = Math.min(1, maxEdge / Math.max(img.width, img.height));
    const w = Math.max(32, Math.round(img.width * scale));
    const h = Math.max(32, Math.round(img.height * scale));
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, w, h);
    const id = ctx.getImageData(0, 0, w, h);
    const g = new Uint8ClampedArray(w * h);
    for (let i = 0, p = 0; i < id.data.length; i += 4, p++) {
      g[p] = (id.data[i] * 0.299 + id.data[i + 1] * 0.587 + id.data[i + 2] * 0.114) | 0;
    }
    return { w, h, gray: g, scale, canvas: c, ctx };
  }

  function boxBlurGray(src, w, h, radius) {
    const out = new Uint8ClampedArray(src.length);
    const tmp = new Float32Array(src.length);
    const r = Math.max(1, radius | 0);
    for (let y = 0; y < h; y++) {
      let sum = 0;
      const row = y * w;
      for (let x = -r; x <= r; x++) sum += src[row + clamp(x, 0, w - 1)];
      for (let x = 0; x < w; x++) {
        tmp[row + x] = sum / (r * 2 + 1);
        sum += src[row + clamp(x + r + 1, 0, w - 1)] - src[row + clamp(x - r, 0, w - 1)];
      }
    }
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let y = -r; y <= r; y++) sum += tmp[clamp(y, 0, h - 1) * w + x];
      for (let y = 0; y < h; y++) {
        out[y * w + x] = sum / (r * 2 + 1);
        sum += tmp[clamp(y + r + 1, 0, h - 1) * w + x] - tmp[clamp(y - r, 0, h - 1) * w + x];
      }
    }
    return out;
  }

  /** 明るい紙領域の最大連結成分から四隅を取る（A1・高速） */
  function findPaperQuadsFromBrightBlob(gray, w, h, opts) {
    let sum = 0;
    for (let i = 0; i < gray.length; i++) sum += gray[i];
    const mean = sum / Math.max(1, gray.length);
    const loose = !!(opts && opts.loose);
    // loose: 露出変動で紙の明るさが変わっても拾えるよう閾値を広げる
    const thresholds = loose
      ? [
          Math.min(245, Math.max(120, mean + 35)),
          Math.min(240, Math.max(120, mean + 20)),
          Math.min(235, Math.max(115, mean + 10)),
          Math.min(230, Math.max(110, mean)),
          Math.min(225, Math.max(100, mean - 10))
        ]
      : [
          Math.min(230, Math.max(150, mean + 20)),
          Math.min(235, Math.max(140, mean + 10)),
          Math.min(240, Math.max(130, mean))
        ];
    const minBlobArea = loose ? w * h * 0.05 : w * h * 0.08;
    const quads = [];
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];

    function dilate(src) {
      const out = new Uint8Array(src.length);
      for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
          const i = y * w + x;
          if (
            src[i] || src[i - 1] || src[i + 1] || src[i - w] || src[i + w] ||
            src[i - w - 1] || src[i - w + 1] || src[i + w - 1] || src[i + w + 1]
          ) out[i] = 1;
        }
      }
      return out;
    }
    function erode(src) {
      const out = new Uint8Array(src.length);
      for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
          const i = y * w + x;
          if (
            src[i] && src[i - 1] && src[i + 1] && src[i - w] && src[i + w]
          ) out[i] = 1;
        }
      }
      return out;
    }

    for (const thr of thresholds) {
      let mask = new Uint8Array(w * h);
      for (let i = 0; i < gray.length; i++) mask[i] = gray[i] >= thr ? 1 : 0;
      // 罫線で紙が細切れにならないようクロージング
      mask = erode(dilate(dilate(mask)));
      const seen = new Uint8Array(w * h);
      let bestPts = null;
      let bestArea = 0;

      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const start = y * w + x;
          if (!mask[start] || seen[start]) continue;
          const q = [start];
          seen[start] = 1;
          let qi = 0;
          let area = 0;
          let minX = x;
          let maxX = x;
          let minY = y;
          let maxY = y;
          const border = [];
          while (qi < q.length) {
            const i = q[qi++];
            const cx = i % w;
            const cy = (i / w) | 0;
            area += 1;
            if (cx < minX) minX = cx;
            if (cx > maxX) maxX = cx;
            if (cy < minY) minY = cy;
            if (cy > maxY) maxY = cy;
            let edge = false;
            for (const [dx, dy] of dirs) {
              const nx = cx + dx;
              const ny = cy + dy;
              if (nx < 0 || ny < 0 || nx >= w || ny >= h) {
                edge = true;
                continue;
              }
              const ni = ny * w + nx;
              if (!mask[ni]) {
                edge = true;
                continue;
              }
              if (!seen[ni]) {
                seen[ni] = 1;
                q.push(ni);
              }
            }
            if (edge) border.push([cx, cy]);
          }
          if (area > bestArea && area > minBlobArea) {
            bestArea = area;
            bestPts = { border, minX, maxX, minY, maxY, area };
          }
        }
      }
      if (!bestPts || bestPts.border.length < 20) continue;

      // 1) 軸平行AABB（正面・軽い傾きで安定）
      const aabb = [
        [bestPts.minX, bestPts.minY],
        [bestPts.maxX, bestPts.minY],
        [bestPts.maxX, bestPts.maxY],
        [bestPts.minX, bestPts.maxY]
      ];
      quads.push(aabb);

      // 2) 境界点の極値（斜め撮影向け）。縦横比がAABBより明らかに悪いときは後段スコアで落ちる
      let tl = bestPts.border[0];
      let tr = bestPts.border[0];
      let br = bestPts.border[0];
      let bl = bestPts.border[0];
      let minSum = tl[0] + tl[1];
      let maxSum = minSum;
      let minDiff = tl[0] - tl[1];
      let maxDiff = minDiff;
      for (const p of bestPts.border) {
        const s = p[0] + p[1];
        const d = p[0] - p[1];
        if (s < minSum) {
          minSum = s;
          tl = p;
        }
        if (s > maxSum) {
          maxSum = s;
          br = p;
        }
        if (d > maxDiff) {
          maxDiff = d;
          tr = p;
        }
        if (d < minDiff) {
          minDiff = d;
          bl = p;
        }
      }
      quads.push([tl, tr, br, bl]);
    }
    return quads;
  }

  /**
   * 罫線・印字（暗い画素）の外接四隅。白机＋白紙で bright-blob が広がりすぎる対策。
   * 紙の外枠に近い「中身の矩形」を取り、わずかに外へ余白を足す。
   */
  function findInkBoundsQuads(gray, w, h) {
    let sum = 0;
    for (let i = 0; i < gray.length; i++) sum += gray[i];
    const mean = sum / Math.max(1, gray.length);
    const thresholds = [
      Math.min(150, Math.max(70, mean * 0.62)),
      Math.min(165, Math.max(80, mean * 0.72)),
      Math.min(180, Math.max(90, mean * 0.82)),
      120,
      140
    ];
    const quads = [];
    const seenKey = {};
    for (const thr of thresholds) {
      let minX = w;
      let minY = h;
      let maxX = 0;
      let maxY = 0;
      let count = 0;
      // 端のノイズを避けつつ走査
      for (let y = 2; y < h - 2; y++) {
        const row = y * w;
        for (let x = 2; x < w - 2; x++) {
          if (gray[row + x] <= thr) {
            count += 1;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      const area = (maxX - minX + 1) * (maxY - minY + 1);
      if (count < w * h * 0.008 || count > w * h * 0.42) continue;
      if (area < w * h * 0.18 || area > w * h * 0.96) continue;
      const bw = maxX - minX;
      const bh = maxY - minY;
      if (bw < w * 0.25 || bh < h * 0.25) continue;
      // 罫線外接から紙端までごく少し外側へ（机を拾わない程度）
      const padX = Math.max(1, bw * 0.008);
      const padY = Math.max(1, bh * 0.008);
      const x0 = clamp(Math.floor(minX - padX), 0, w - 1);
      const y0 = clamp(Math.floor(minY - padY), 0, h - 1);
      const x1 = clamp(Math.ceil(maxX + padX), 0, w - 1);
      const y1 = clamp(Math.ceil(maxY + padY), 0, h - 1);
      const key = `${x0},${y0},${x1},${y1}`;
      if (seenKey[key]) continue;
      seenKey[key] = 1;
      quads.push([
        [x0, y0],
        [x1, y0],
        [x1, y1],
        [x0, y1]
      ]);
    }
    return quads;
  }

  /** 四隅を中心方向へ縮める（追跡枠の外側パッドを撮影後に持ち込みすぎない） */
  function insetCorners(corners, ratio) {
    if (!corners || corners.length !== 4) return corners;
    const r = Math.max(0, Math.min(0.2, Number(ratio) || 0));
    if (r <= 0) return corners.map(p => [p[0], p[1]]);
    let cx = 0;
    let cy = 0;
    for (const p of corners) {
      cx += p[0];
      cy += p[1];
    }
    cx /= 4;
    cy /= 4;
    const s = 1 - r;
    return corners.map(p => [cx + (p[0] - cx) * s, cy + (p[1] - cy) * s]);
  }

  /**
   * 補正後画像の「中身」が端まで詰まっているか。
   * 余白が大きい＝四隅が机を含んだゆるい検出。
   * 影ノイズだけで top=0 と誤認しないよう、行ごとのインク密度も見る。
   */
  function measureWarpedContentFill(canvas) {
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const w = canvas.width;
    const h = canvas.height;
    const id = ctx.getImageData(0, 0, w, h);
    const gray = new Uint8ClampedArray(w * h);
    let sum = 0;
    for (let i = 0, p = 0; i < id.data.length; i += 4, p++) {
      gray[p] = (id.data[i] * 0.299 + id.data[i + 1] * 0.587 + id.data[i + 2] * 0.114) | 0;
      sum += gray[p];
    }
    const mean = sum / Math.max(1, gray.length);
    const thr = Math.min(165, Math.max(90, mean * 0.78));
    let minX = w;
    let minY = h;
    let maxX = 0;
    let maxY = 0;
    let count = 0;
    const rowDark = new Float32Array(h);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let dark = 0;
      for (let x = 0; x < w; x++) {
        if (gray[row + x] <= thr) {
          count += 1;
          dark += 1;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
      rowDark[y] = dark / w;
    }
    if (count < w * h * 0.004) {
      return { ok: false, fillRatio: 0, reason: "no_ink", margins: { t: 1, b: 1, l: 1, r: 1 } };
    }
    // 連続してある程度インクがある帯の開始＝実質的な帳票上端（点ノイズ除外）
    const rowThr = 0.012;
    let contentTop = 0;
    let contentBottom = h - 1;
    for (let y = 0; y < h; y++) {
      let run = 0;
      for (let k = 0; k < Math.min(6, h - y); k++) {
        if (rowDark[y + k] >= rowThr) run += 1;
      }
      if (run >= 4) {
        contentTop = y;
        break;
      }
    }
    for (let y = h - 1; y >= 0; y--) {
      let run = 0;
      for (let k = 0; k < Math.min(6, y + 1); k++) {
        if (rowDark[y - k] >= rowThr) run += 1;
      }
      if (run >= 4) {
        contentBottom = y;
        break;
      }
    }
    const margins = {
      t: contentTop / h,
      b: (h - 1 - contentBottom) / h,
      l: minX / w,
      r: (w - 1 - maxX) / w
    };
    const fillRatio = ((maxX - minX + 1) * (contentBottom - contentTop + 1)) / (w * h);
    const maxMargin = Math.max(margins.t, margins.b, margins.l, margins.r);
    // PAPER_FORM は上端＝客先行前提。上余白が大きいと領域が全部ずれる
    // 近接アップでは下端のわずかな余白が出やすい。甘すぎる soft_pass にはしない
    const ok = fillRatio >= 0.78 && maxMargin <= 0.10 && margins.t <= 0.04 && margins.b <= 0.10;
    return {
      ok,
      fillRatio: Math.round(fillRatio * 1000) / 1000,
      maxMargin: Math.round(maxMargin * 1000) / 1000,
      margins,
      contentTop,
      contentBottom,
      reason: ok ? "fill_ok" : (margins.t > 0.035 ? "top_margin" : "loose_crop")
    };
  }

  /**
   * 補正後に帳票内容へ再クロップし、PAPER_FORM 原点を紙の外枠に合わせる。
   * 余白ゼロが目的ではなく、OCR領域の位置合わせが目的。
   */
  function trimWarpedToContent(canvas, targetAspect) {
    const fill = measureWarpedContentFill(canvas);
    if (!fill || fill.contentTop == null) return { canvas, fill, trimmed: false };
    const w = canvas.width;
    const h = canvas.height;
    const padX = Math.max(2, Math.round(w * 0.012));
    const padY = Math.max(2, Math.round(h * 0.012));
    // contentTop/Bottom は行密度ベース。左右はインク外接
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const id = ctx.getImageData(0, 0, w, h);
    let sum = 0;
    const gray = new Uint8ClampedArray(w * h);
    for (let i = 0, p = 0; i < id.data.length; i += 4, p++) {
      gray[p] = (id.data[i] * 0.299 + id.data[i + 1] * 0.587 + id.data[i + 2] * 0.114) | 0;
      sum += gray[p];
    }
    const mean = sum / Math.max(1, gray.length);
    const thr = Math.min(165, Math.max(90, mean * 0.78));
    let minX = w;
    let maxX = 0;
    for (let y = fill.contentTop; y <= fill.contentBottom; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        if (gray[row + x] <= thr) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
        }
      }
    }
    if (maxX <= minX) return { canvas, fill, trimmed: false };
    let x0 = clamp(minX - padX, 0, w - 1);
    let y0 = clamp(fill.contentTop - padY, 0, h - 1);
    let x1 = clamp(maxX + padX, 0, w - 1);
    let y1 = clamp(fill.contentBottom + padY, 0, h - 1);
    // 目標縦横比に合わせて不足方向を広げる（切りすぎで客先行を落とさない）
    const aspect = Number(targetAspect) || DEFAULT_ASPECT;
    let bw = x1 - x0 + 1;
    let bh = y1 - y0 + 1;
    const wantW = Math.round(bh * aspect);
    if (wantW > bw) {
      const extra = wantW - bw;
      x0 = clamp(x0 - Math.floor(extra / 2), 0, w - 1);
      x1 = clamp(x1 + Math.ceil(extra / 2), 0, w - 1);
      bw = x1 - x0 + 1;
    } else if (wantW < bw * 0.92) {
      const wantH = Math.round(bw / aspect);
      if (wantH > bh) {
        const extra = wantH - bh;
        y0 = clamp(y0 - Math.floor(extra / 2), 0, h - 1);
        y1 = clamp(y1 + Math.ceil(extra / 2), 0, h - 1);
        bh = y1 - y0 + 1;
      }
    }
    // ほぼ端まで埋まっているならそのまま
    if (x0 <= 2 && y0 <= 2 && x1 >= w - 3 && y1 >= h - 3) {
      return { canvas, fill, trimmed: false };
    }
    const out = document.createElement("canvas");
    out.width = Math.max(32, x1 - x0 + 1);
    out.height = Math.max(32, y1 - y0 + 1);
    out.getContext("2d").drawImage(canvas, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
    const fill2 = measureWarpedContentFill(out);
    return { canvas: out, fill: fill2, trimmed: true, crop: { x0, y0, x1, y1 } };
  }

  function orderCorners(quad) {
    // 左上, 右上, 右下, 左下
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

  function polygonArea(pts) {
    let a = 0;
    for (let i = 0; i < pts.length; i++) {
      const b = pts[(i + 1) % pts.length];
      a += pts[i][0] * b[1] - b[0] * pts[i][1];
    }
    return Math.abs(a) / 2;
  }

  function isConvexQuad(pts) {
    let sign = 0;
    for (let i = 0; i < 4; i++) {
      const x1 = pts[i][0];
      const y1 = pts[i][1];
      const x2 = pts[(i + 1) % 4][0];
      const y2 = pts[(i + 1) % 4][1];
      const x3 = pts[(i + 2) % 4][0];
      const y3 = pts[(i + 2) % 4][1];
      const z = (x2 - x1) * (y3 - y2) - (y2 - y1) * (x3 - x2);
      if (z === 0) continue;
      const s = z > 0 ? 1 : -1;
      if (!sign) sign = s;
      else if (sign !== s) return false;
    }
    return true;
  }

  function quadAspect(pts) {
    const w1 = Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]);
    const w2 = Math.hypot(pts[2][0] - pts[3][0], pts[2][1] - pts[3][1]);
    const h1 = Math.hypot(pts[3][0] - pts[0][0], pts[3][1] - pts[0][1]);
    const h2 = Math.hypot(pts[2][0] - pts[1][0], pts[2][1] - pts[1][1]);
    const ww = (w1 + w2) / 2;
    const hh = (h1 + h2) / 2;
    return { aspect: ww / Math.max(hh, 1), width: ww, height: hh };
  }

  /**
   * 縦長帳票をフレームに収めたときの理論上の最大面積比。
   * 横長カメラ(16:9) × 縦台帳(≈0.81) だと上限はおおよそ 0.45 前後。
   * 絶対閾値 0.55 だと「十分アップでも近づけ」と誤案内する。
   */
  function maxFeasiblePaperArea(frameW, frameH, docAspect) {
    const fw = Math.max(1, Number(frameW) || 1);
    const fh = Math.max(1, Number(frameH) || 1);
    const da = Math.max(0.2, Number(docAspect) || DEFAULT_ASPECT);
    const frameAspect = fw / fh;
    if (frameAspect >= da) {
      // 横長フレーム: 高さいっぱいまで寄ったときが最大
      return Math.min(1, da / frameAspect);
    }
    // 縦長フレーム: 幅いっぱい
    return Math.min(1, frameAspect / da);
  }

  /** 検出面積を、そのフレームで取りうる最大に対する充足率へ */
  function paperFillQuality(areaRatio, frameW, frameH, docAspect) {
    const maxA = maxFeasiblePaperArea(frameW, frameH, docAspect);
    const ar = Math.max(0, Number(areaRatio) || 0);
    const fillFrac = maxA > 1e-6 ? ar / maxA : 0;
    return {
      areaRatio: Math.round(ar * 1000) / 1000,
      maxFeasible: Math.round(maxA * 1000) / 1000,
      fillFrac: Math.round(fillFrac * 1000) / 1000,
      // 充足率ベース（単純な絶対閾値ではない）
      nearEnough: fillFrac >= 0.62,
      goodDistance: fillFrac >= 0.78,
      tooFar: fillFrac > 0 && fillFrac < 0.48
    };
  }

  function scoreQuad(pts, frameW, frameH, targetAspect, mode) {
    const loose = mode === "track";
    if (!isConvexQuad(pts)) return { score: 0, reason: "not_convex" };
    const area = polygonArea(pts);
    const frameArea = frameW * frameH;
    const areaRatio = area / frameArea;
    // 遠すぎのみ却下。画面いっぱい〜端すれすれは OCR 向けに許可（too_large は設けない）
    if (areaRatio < (loose ? 0.04 : 0.06)) return { score: 0, reason: "too_small" };
    const { aspect } = quadAspect(pts);
    const aspectErr = Math.abs(aspect - targetAspect) / targetAspect;
    if (aspectErr > (loose ? 0.65 : 0.52)) return { score: 0, reason: "bad_aspect" };
    // 端接触: 小さい紙の欠けだけ弾く。大きい紙が端に触れるのは近接の正常形
    const margin = Math.min(frameW, frameH) * 0.004;
    let edgeTouch = 0;
    for (const p of pts) {
      if (p[0] <= margin || p[1] <= margin || p[0] >= frameW - 1 - margin || p[1] >= frameH - 1 - margin) edgeTouch += 1;
    }
    const fillQ = paperFillQuality(areaRatio, frameW, frameH, targetAspect);
    // 絶対面積ではなく、理論最大に対する充足率で「小さい欠け」を判定
    if (edgeTouch >= 3 && fillQ.fillFrac < 0.85) return { score: 0, reason: "clipped" };

    let score = 28;
    // 撮影距離設計: 充足率が高いほど加点（横画面の絶対%上限ズレを避ける）
    score += Math.min(48, fillQ.fillFrac * 48);
    if (fillQ.goodDistance) score += 10;
    if (fillQ.fillFrac >= 0.90) score += 8;
    // 台帳票の縦横比に近いものを優先
    score += Math.max(0, 38 - aspectErr * 90);
    if (fillQ.fillFrac < 0.78) score -= edgeTouch * 10;
    else if (fillQ.fillFrac < 0.90) score -= edgeTouch * 3;
    // 遠すぎ候補は残すが順位を下げる（完全却下は area 下限のみ）
    if (fillQ.tooFar) score -= 25;
    else if (!fillQ.nearEnough) score -= 10;
    return { score, reason: "ok", areaRatio, aspect, aspectErr, fillQuality: fillQ };
  }

  /**
   * ピンボケ判定（Laplacian 分散の簡易版）。
   * 罫線のある上〜中帯を見て、ぼやけ成功を防ぐ。
   */
  function measureSharpness(canvas) {
    const w = canvas.width | 0;
    const h = canvas.height | 0;
    if (w < 40 || h < 40) {
      return { ok: false, variance: 0, reason: "blurry" };
    }
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const x0 = Math.floor(w * 0.06);
    const y0 = Math.floor(h * 0.05);
    const rw = Math.max(16, Math.floor(w * 0.88));
    const rh = Math.max(16, Math.floor(h * 0.42));
    let id;
    try {
      id = ctx.getImageData(x0, y0, rw, rh);
    } catch {
      return { ok: false, variance: 0, reason: "blurry" };
    }
    const step = Math.max(1, Math.floor(Math.min(rw, rh) / 120));
    const gray = [];
    for (let y = 0; y < rh; y += step) {
      for (let x = 0; x < rw; x += step) {
        const i = (y * rw + x) * 4;
        gray.push(id.data[i] * 0.299 + id.data[i + 1] * 0.587 + id.data[i + 2] * 0.114);
      }
    }
    const cols = Math.ceil(rw / step);
    const rows = Math.ceil(rh / step);
    let sum = 0;
    let sumSq = 0;
    let n = 0;
    for (let y = 1; y < rows - 1; y++) {
      for (let x = 1; x < cols - 1; x++) {
        const i = y * cols + x;
        const lap =
          -4 * gray[i] +
          gray[i - 1] +
          gray[i + 1] +
          gray[i - cols] +
          gray[i + cols];
        sum += lap;
        sumSq += lap * lap;
        n += 1;
      }
    }
    const mean = n ? sum / n : 0;
    const variance = n ? Math.max(0, sumSq / n - mean * mean) : 0;
    // 実機の合焦台帳はおおむね数十〜数百。極端なボケだけ落とす
    const ok = variance >= 18;
    return {
      ok,
      variance: Math.round(variance * 10) / 10,
      reason: ok ? "sharp_ok" : "blurry"
    };
  }

  /** 3x3 連立（ガウス消去）でホモグラフィ係数 */
  function getPerspectiveTransform(src, dst) {
    // src/dst: 4点 [x,y]
    const A = [];
    const b = [];
    for (let i = 0; i < 4; i++) {
      const x = src[i][0];
      const y = src[i][1];
      const u = dst[i][0];
      const v = dst[i][1];
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
      b.push(u);
      A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
      b.push(v);
    }
    // 8x8 を解く
    const M = A.map((row, i) => row.concat([b[i]]));
    const n = 8;
    for (let col = 0; col < n; col++) {
      let piv = col;
      for (let r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
      if (Math.abs(M[piv][col]) < 1e-8) return null;
      [M[col], M[piv]] = [M[piv], M[col]];
      const div = M[col][col];
      for (let c = col; c <= n; c++) M[col][c] /= div;
      for (let r = 0; r < n; r++) {
        if (r === col) continue;
        const f = M[r][col];
        for (let c = col; c <= n; c++) M[r][c] -= f * M[col][c];
      }
    }
    const h = M.map(row => row[n]);
    h.push(1);
    return h; // h0..h8
  }

  function applyHomography(h, x, y) {
    const d = h[6] * x + h[7] * y + h[8];
    return [
      (h[0] * x + h[1] * y + h[2]) / d,
      (h[3] * x + h[4] * y + h[5]) / d
    ];
  }

  function warpPerspective(img, srcCorners, outW, outH) {
    const dst = [
      [0, 0],
      [outW - 1, 0],
      [outW - 1, outH - 1],
      [0, outH - 1]
    ];
    // 出力→入力の逆変換を使う
    const h = getPerspectiveTransform(dst, srcCorners);
    if (!h) throw new Error("透視変換行列を作れませんでした");

    const c = document.createElement("canvas");
    c.width = outW;
    c.height = outH;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    // 元画像を一時キャンバスへ
    const srcC = document.createElement("canvas");
    srcC.width = img.width;
    srcC.height = img.height;
    const sctx = srcC.getContext("2d", { willReadFrequently: true });
    sctx.drawImage(img, 0, 0);
    const srcData = sctx.getImageData(0, 0, img.width, img.height);
    const out = ctx.createImageData(outW, outH);
    const sw = img.width;
    const sh = img.height;

    for (let y = 0; y < outH; y++) {
      for (let x = 0; x < outW; x++) {
        const [sx, sy] = applyHomography(h, x, y);
        const o = (y * outW + x) * 4;
        if (sx < 0 || sy < 0 || sx >= sw - 1 || sy >= sh - 1) {
          out.data[o] = out.data[o + 1] = out.data[o + 2] = 255;
          out.data[o + 3] = 255;
          continue;
        }
        const x0 = sx | 0;
        const y0 = sy | 0;
        const dx = sx - x0;
        const dy = sy - y0;
        const i00 = (y0 * sw + x0) * 4;
        const i10 = (y0 * sw + x0 + 1) * 4;
        const i01 = ((y0 + 1) * sw + x0) * 4;
        const i11 = ((y0 + 1) * sw + x0 + 1) * 4;
        for (let k = 0; k < 3; k++) {
          const v =
            srcData.data[i00 + k] * (1 - dx) * (1 - dy) +
            srcData.data[i10 + k] * dx * (1 - dy) +
            srcData.data[i01 + k] * (1 - dx) * dy +
            srcData.data[i11 + k] * dx * dy;
          out.data[o + k] = v | 0;
        }
        out.data[o + 3] = 255;
      }
    }
    ctx.putImageData(out, 0, 0);
    return c;
  }

  /**
   * 補正後が台帳票らしいか（罫線・ヘッダ位置の簡易確認）
   * PAPER_FORM: bodyTop≈0.102, 縦線 tensuX≈0.296
   */
  /**
   * PAPER_FORM の客先・グループ帯にインクがあるか。
   * 上余白ずれでヘッダが空のまま成功するのを防ぐ。
   */
  function validatePaperFormRegions(canvas, form) {
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const w = canvas.width;
    const h = canvas.height;
    const id = ctx.getImageData(0, 0, w, h);
    const sample = (rx, ry, rw, rh) => {
      const x0 = Math.max(0, Math.floor(rx * w));
      const y0 = Math.max(0, Math.floor(ry * h));
      const x1 = Math.min(w, Math.ceil((rx + rw) * w));
      const y1 = Math.min(h, Math.ceil((ry + rh) * h));
      let dark = 0;
      let total = 0;
      let sum = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = (y * w + x) * 4;
          const g = id.data[i] * 0.299 + id.data[i + 1] * 0.587 + id.data[i + 2] * 0.114;
          sum += g;
          total += 1;
          if (g < 150) dark += 1;
        }
      }
      const darkRatio = total ? dark / total : 0;
      const mean = total ? sum / total : 255;
      return {
        darkRatio: Math.round(darkRatio * 1000) / 1000,
        mean: Math.round(mean * 10) / 10,
        ok: darkRatio >= 0.01 && darkRatio <= 0.85 && mean < 230
      };
    };
    const g = form.group || { x: 0, y: 0, w: 0.296, h: 0.06 };
    const c = form.customer || { x: 0.296, y: 0, w: 0.704, h: 0.06 };
    const row0 = {
      x: form.itemNameX != null ? form.itemNameX : 0,
      y: form.bodyTop || 0.102,
      w: form.itemNameW != null ? form.itemNameW : 0.296,
      h: form.itemRowH || 0.045
    };
    const group = sample(g.x, g.y, g.w, g.h);
    const customer = sample(c.x, c.y, c.w, c.h);
    const firstRow = sample(row0.x, row0.y, row0.w, row0.h);
    const ok = group.ok && customer.ok && firstRow.ok;
    return {
      ok,
      group,
      customer,
      firstRow,
      reason: ok ? "regions_ok" : "regions_mismatch"
    };
  }

  function validateLedgerStructure(canvas, form) {
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const w = canvas.width;
    const h = canvas.height;
    const id = ctx.getImageData(0, 0, w, h);
    const grayAt = (x, y) => {
      const i = (clamp(y, 0, h - 1) * w + clamp(x, 0, w - 1)) * 4;
      return id.data[i] * 0.299 + id.data[i + 1] * 0.587 + id.data[i + 2] * 0.114;
    };

    // ヘッダ下の横線（bodyTop 付近）の暗さピーク
    const y0 = Math.round(h * (form.bodyTop || 0.102));
    let bestRowScore = 0;
    for (let dy = -Math.round(h * 0.03); dy <= Math.round(h * 0.03); dy++) {
      const y = y0 + dy;
      if (y < 2 || y >= h - 2) continue;
      let edge = 0;
      const step = Math.max(1, (w / 80) | 0);
      for (let x = 0; x < w; x += step) {
        const g1 = grayAt(x, y - 1);
        const g2 = grayAt(x, y + 1);
        if (Math.abs(g1 - g2) > 18) edge += 1;
      }
      const score = edge / (w / step);
      if (score > bestRowScore) bestRowScore = score;
    }

    // 品名|点数の縦線（tensuX 付近）
    const x0 = Math.round(w * (form.tensuX || 0.296));
    let bestColScore = 0;
    for (let dx = -Math.round(w * 0.04); dx <= Math.round(w * 0.04); dx++) {
      const x = x0 + dx;
      if (x < 2 || x >= w - 2) continue;
      let edge = 0;
      const step = Math.max(1, (h / 80) | 0);
      for (let y = Math.round(h * 0.08); y < h; y += step) {
        const g1 = grayAt(x - 1, y);
        const g2 = grayAt(x + 1, y);
        if (Math.abs(g1 - g2) > 18) edge += 1;
      }
      const score = edge / ((h * 0.92) / step);
      if (score > bestColScore) bestColScore = score;
    }

    // 両方高得点が理想だが、第1段階は片方でも台帳らしい線があれば通す
    const ok = (bestRowScore >= 0.10 && bestColScore >= 0.08) || bestRowScore >= 0.22 || bestColScore >= 0.18;
    return {
      ok,
      headerLineScore: Math.round(bestRowScore * 1000) / 1000,
      vLineScore: Math.round(bestColScore * 1000) / 1000,
      reason: ok ? "structure_ok" : "structure_mismatch"
    };
  }

  function annotateCorners(dataUrl, corners, color) {
    return loadImage(dataUrl).then(img => {
      const c = document.createElement("canvas");
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext("2d");
      ctx.drawImage(img, 0, 0);
      if (corners && corners.length) {
        ctx.strokeStyle = color || "#FF9100";
        ctx.lineWidth = Math.max(3, Math.round(Math.min(img.width, img.height) * 0.006));
        ctx.beginPath();
        ctx.moveTo(corners[0][0], corners[0][1]);
        for (let i = 1; i < corners.length; i++) ctx.lineTo(corners[i][0], corners[i][1]);
        ctx.closePath();
        ctx.stroke();
        for (let i = 0; i < corners.length; i++) {
          ctx.fillStyle = color || "#FF9100";
          ctx.beginPath();
          ctx.arc(corners[i][0], corners[i][1], ctx.lineWidth * 1.2, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = "#fff";
          ctx.font = `bold ${Math.max(14, ctx.lineWidth * 3)}px sans-serif`;
          ctx.fillText(String(i + 1), corners[i][0] + 6, corners[i][1] - 6);
        }
      }
      return c.toDataURL("image/jpeg", 0.85);
    });
  }

  function hintForReason(reason) {
    switch (reason) {
      case "too_small":
        return "紙が小さく写っています。もう少し近づいて、四隅が入るように撮ってください。";
      case "too_large":
      case "clipped":
      case "out_of_bounds":
        return "紙の端が切れています。四隅がすべて見える位置まで、少しだけ引いてください。";
      case "too_far":
        return "台帳がまだ小さく写っています。四隅が画面内に入る範囲で、もう一段近づいてください。";
      case "blurry":
        return "ピントが合っていないようです。台帳にピントが合ってから、近づいて撮ってください。";
      case "bad_aspect":
      case "structure_mismatch":
        return "台帳票以外の四角を拾った可能性があります。紙全体が入るように撮ってください。";
      case "loose_crop":
      case "top_margin":
        return "紙の外の余白が多く残っています。もう少し近づいて、台帳が大きく写るように撮ってください。";
      case "not_convex":
      case "no_quad":
        return "紙を自動で特定できませんでした。四隅が見える位置から、もう一度撮ってください。";
      case "opencv_load_failed":
        // OpenCVは補助。主メッセージは紙検出失敗として扱う
        return "紙を自動で特定できませんでした。四隅が入るように撮り直してください。";
      case "regions_mismatch":
        return "客先名などの位置が合いませんでした。紙全体が入るように撮り直してください。";
      case "orientation_uncertain":
        return "台帳の上下が特定できませんでした。もう一度、紙全体が入るように撮ってください。";
      default:
        return "紙を検出できませんでした。四隅が見えるように撮ってください。";
    }
  }

  /** 画像上の四隅 [tl,tr,br,bl] を、帳票の向きとして rot 度だけ回した対応に付け替える */
  function orientCorners(ordered, rot) {
    const pts = ordered.map(p => [p[0], p[1]]);
    const a = pts[0];
    const b = pts[1];
    const c = pts[2];
    const d = pts[3];
    const r = ((Number(rot) || 0) % 360 + 360) % 360;
    if (r === 90) return [d, a, b, c];
    if (r === 180) return [c, d, a, b];
    if (r === 270) return [b, c, d, a];
    return [a, b, c, d];
  }

  function edgeLen(a, b) {
    return Math.hypot(b[0] - a[0], b[1] - a[1]);
  }

  /** 四隅対応から見た帳票の width/height（正立なら PAPER_FORM.aspect に近い） */
  function documentEdgeAspect(corners) {
    const top = edgeLen(corners[0], corners[1]);
    const bottom = edgeLen(corners[3], corners[2]);
    const left = edgeLen(corners[0], corners[3]);
    const right = edgeLen(corners[1], corners[2]);
    const ww = (top + bottom) / 2;
    const hh = (left + right) / 2;
    return ww / Math.max(hh, 1e-6);
  }

  /**
   * 正立度の採点（手書き内容に依存しすぎない）。
   * 罫線配置・縦横比・PAPER_FORM領域のインクを使う。
   */
  function scoreUprightLayout(canvas, form, edgeAspect, targetAspect) {
    const structure = validateLedgerStructure(canvas, form);
    const regions = validatePaperFormRegions(canvas, {
      ...form,
      group: form.group || { x: 0, y: 0, w: 0.296, h: 0.06 },
      customer: form.customer || { x: 0.296, y: 0, w: 0.704, h: 0.06 },
      itemNameX: form.itemNameX,
      itemNameW: form.itemNameW,
      itemRowH: form.itemRowH
    });
    const fill = measureWarpedContentFill(canvas);
    const aspectErr = Math.abs(edgeAspect - targetAspect) / Math.max(targetAspect, 1e-6);
    const aspectFit = Math.max(0, 1 - aspectErr / 0.45);

    let score = 0;
    // 縦横比が合わない向きは強く減点（90度誤補正の文字つぶれ防止）
    score += aspectFit * 55;
    score += structure.headerLineScore * 42;
    score += structure.vLineScore * 30;
    // ヘッダ罫が上にある向きを優遇（180度誤正立の抑制）
    if (structure.headerLineScore >= 0.55 && structure.headerLineScore >= structure.vLineScore * 0.85) {
      score += 16;
    }
    if (structure.headerLineScore < 0.35) score -= 36;
    if (structure.ok) score += 12;
    // 両方そこそこある向きを優先（片方だけ突出は誤向きが多い）
    const bal = 1 - Math.min(1, Math.abs(structure.headerLineScore - structure.vLineScore) * 1.2);
    score += bal * 8;
    if (regions.ok) score += 28;
    // 罫線があれば暗画素が出る（空欄でも枠線がある）。手書き有無には依存しにくい
    score += Math.min(0.35, regions.group.darkRatio || 0) * 20;
    score += Math.min(0.35, regions.customer.darkRatio || 0) * 28;
    score += Math.min(0.35, regions.firstRow.darkRatio || 0) * 18;
    if (fill.ok) score += 8;
    if (fill.margins && fill.margins.t <= 0.04) score += 4;

    return {
      score: Math.round(score * 10) / 10,
      structure,
      regions,
      fill,
      aspectErr: Math.round(aspectErr * 1000) / 1000,
      aspectFit: Math.round(aspectFit * 1000) / 1000,
      edgeAspect: Math.round(edgeAspect * 1000) / 1000
    };
  }

  const ORIENT_MIN_SCORE = 48;
  const ORIENT_MIN_MARGIN = 7;

  const OPENCV_WORKER_URL = "./paper-warp-cv.worker.js";
  const OPENCV_INIT_TIMEOUT_MS = 10000;
  const OPENCV_DETECT_TIMEOUT_MS = 6000;
  let _cvWorker = null;
  let _cvWorkerReady = null;

  function resetOpenCvWorker(reason) {
    try {
      if (_cvWorker) _cvWorker.terminate();
    } catch {}
    _cvWorker = null;
    _cvWorkerReady = null;
    try {
      if (typeof console !== "undefined") console.warn("[PaperWarp] OpenCV worker reset", reason || "");
    } catch {}
  }

  /** 検出用のみ: 局所コントラスト（机と紙の明暗差が弱い写真向け）。OCR画像には使わない */
  function localContrastGray(gray, w, h) {
    const blur = boxBlurGray(gray, w, h, 18);
    const out = new Uint8ClampedArray(gray.length);
    for (let i = 0; i < gray.length; i++) {
      out[i] = clamp(128 + (gray[i] - blur[i]) * 2.2, 0, 255);
    }
    return out;
  }

  function collectNativeCandidates(blurred, w, h, methodPrefix, opts) {
    const prefix = methodPrefix || "native";
    const out = [];
    const bright = findPaperQuadsFromBrightBlob(blurred, w, h, opts);
    for (const q of bright) out.push({ method: `${prefix}-blob`, cornersDet: orderCorners(q) });
    const ink = findInkBoundsQuads(blurred, w, h);
    for (const q of ink) out.push({ method: `${prefix}-ink`, cornersDet: orderCorners(q) });
    return out;
  }

  function ensureOpenCv(timeoutMs) {
    const limit = Math.max(1000, Number(timeoutMs) || OPENCV_INIT_TIMEOUT_MS);
    if (_cvWorkerReady) {
      return Promise.race([
        _cvWorkerReady,
        new Promise((_, reject) => setTimeout(() => reject(new Error("OpenCV worker init timeout")), limit))
      ]);
    }
    _cvWorkerReady = new Promise((resolve, reject) => {
      try {
        const worker = new Worker(OPENCV_WORKER_URL);
        _cvWorker = worker;
        const timer = setTimeout(() => {
          reject(new Error("OpenCV worker init timeout"));
        }, limit);
        worker.onmessage = ev => {
          const msg = ev.data || {};
          if (msg.type === "progress") {
            try {
              if (typeof global.__paperWarpCvProgress === "function") {
                global.__paperWarpCvProgress(msg);
              }
            } catch {}
            return;
          }
          if (msg.type === "ready") {
            clearTimeout(timer);
            resolve({ worker, initMs: msg.elapsedMs });
          } else if (msg.type === "error") {
            clearTimeout(timer);
            reject(new Error(msg.message || "OpenCV worker error"));
          }
        };
        worker.onerror = err => {
          clearTimeout(timer);
          reject(err || new Error("OpenCV worker onerror"));
        };
        worker.postMessage({ type: "init" });
      } catch (e) {
        reject(e);
      }
    }).catch(err => {
      resetOpenCvWorker(String(err && err.message || err));
      throw err;
    });
    return _cvWorkerReady;
  }

  function detectWithOpenCvWorker(imageData, bodyTop, timeouts) {
    const initMs = (timeouts && timeouts.initMs) || OPENCV_INIT_TIMEOUT_MS;
    const detectMs = (timeouts && timeouts.detectMs) || OPENCV_DETECT_TIMEOUT_MS;
    return ensureOpenCv(initMs).then(({ worker }) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("OpenCV detect timeout")), detectMs);
      const onMsg = ev => {
        const msg = ev.data || {};
        if (msg.type === "detectResult") {
          clearTimeout(timer);
          worker.removeEventListener("message", onMsg);
          resolve(msg.candidates || []);
        } else if (msg.type === "error") {
          clearTimeout(timer);
          worker.removeEventListener("message", onMsg);
          reject(new Error(msg.message || "detect error"));
        }
      };
      worker.addEventListener("message", onMsg);
      const buffer = imageData.data.buffer.slice(0);
      worker.postMessage({
        type: "detect",
        width: imageData.width,
        height: imageData.height,
        buffer,
        bodyTop
      }, [buffer]);
    }));
  }

  function grayToImageData(gray, w, h) {
    const data = new Uint8ClampedArray(w * h * 4);
    for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
      data[p] = data[p + 1] = data[p + 2] = gray[i];
      data[p + 3] = 255;
    }
    return new ImageData(data, w, h);
  }

  function rankCandidates(cands, frameW, frameH, targetAspect, mode) {
    const ranked = [];
    const rejectNotes = [];
    for (const c of cands) {
      if (!c || !c.cornersDet || c.cornersDet.length !== 4) continue;
      const ordered = orderCorners(c.cornersDet);
      const scored = scoreQuad(ordered, frameW, frameH, targetAspect, mode);
      if (scored.score <= 0) {
        if (rejectNotes.length < 8) rejectNotes.push(`${c.method}:${scored.reason}`);
        continue;
      }
      // 罫線・インク外接を優先（白机で広がる bright-blob より実紙に近い）
      let bonus = 0;
      if (c.method && c.method.indexOf("ink") >= 0) bonus += 18;
      if (c.method && c.method.indexOf("grid") >= 0) bonus += 4;
      if (c.method && c.method.indexOf("contour") >= 0) bonus += 2;
      if (c.method && c.method.indexOf("prior-seed") >= 0) bonus -= 10;
      if (c.method && c.method.indexOf("blob") >= 0) bonus -= 8;
      ranked.push({ method: c.method, cornersDet: ordered, ...scored, score: scored.score + bonus });
    }
    // 面積アスペクト優先だと机込みの大きな矩形が勝つので、スコア（インク加点込み）優先
    ranked.sort((a, b) => b.score - a.score);
    return { ranked, best: ranked[0] || null, rejectNotes };
  }

  /** 候補四角形の内側で罫線外接に締め直す */
  function refineCornersToInk(gray, w, h, cornersDet) {
    if (!cornersDet || cornersDet.length !== 4) return null;
    const xs = cornersDet.map(p => p[0]);
    const ys = cornersDet.map(p => p[1]);
    const x0 = clamp(Math.floor(Math.min(...xs)), 0, w - 1);
    const y0 = clamp(Math.floor(Math.min(...ys)), 0, h - 1);
    const x1 = clamp(Math.ceil(Math.max(...xs)), 0, w - 1);
    const y1 = clamp(Math.ceil(Math.max(...ys)), 0, h - 1);
    const rw = Math.max(8, x1 - x0);
    const rh = Math.max(8, y1 - y0);
    const roi = new Uint8ClampedArray(rw * rh);
    for (let y = 0; y < rh; y++) {
      for (let x = 0; x < rw; x++) roi[y * rw + x] = gray[(y0 + y) * w + (x0 + x)];
    }
    const inkQuads = findInkBoundsQuads(roi, rw, rh);
    if (!inkQuads.length) return null;
    // 最大のインク外接を採用
    let bestQ = inkQuads[0];
    let bestA = 0;
    for (const q of inkQuads) {
      const a = Math.abs((q[2][0] - q[0][0]) * (q[2][1] - q[0][1]));
      if (a > bestA) {
        bestA = a;
        bestQ = q;
      }
    }
    const mapped = orderCorners(bestQ.map(p => [p[0] + x0, p[1] + y0]));
    return mapped;
  }

  function pickBestCandidate(cands, frameW, frameH, targetAspect, mode) {
    return rankCandidates(cands, frameW, frameH, targetAspect, mode);
  }

  function cornersInImage(corners, w, h) {
    const pad = Math.min(w, h) * 0.015;
    for (const p of corners) {
      if (p[0] < -pad || p[1] < -pad || p[0] > w + pad || p[1] > h + pad) return false;
    }
    return true;
  }

  /**
   * @param {string} dataUrl
   * @param {object} opts
   */
  async function detectAndWarp(dataUrl, opts) {
    const t0 = nowMs();
    const aspect = Number(opts && opts.aspect) || DEFAULT_ASPECT;
    const form = (opts && opts.form) || {
      bodyTop: 0.102,
      tensuX: 0.296,
      aspect
    };
    const detectMaxEdge = Number(opts && opts.detectMaxEdge) || 960;
    const outMaxEdge = Number(opts && opts.outMaxEdge) || 2800;
    const wantOpenCv = opts && opts.useOpenCv !== false;

    let img;
    try {
      img = await loadImage(dataUrl);
    } catch (e) {
      return {
        ok: false,
        reason: "load_failed",
        hint: "画像を読み込めませんでした。もう一度撮影してください。",
        engine: "none",
        elapsedMs: Math.round(nowMs() - t0)
      };
    }

    const det = toGrayImageData(img, detectMaxEdge);
    const blurred = boxBlurGray(det.gray, det.w, det.h, 1);
    const allCands = [];
    allCands.push(...collectNativeCandidates(blurred, det.w, det.h, "native"));
    // 机と紙の明暗差が弱い実紙向け（検出用の前処理のみ）
    try {
      const boosted = localContrastGray(blurred, det.w, det.h);
      allCands.push(...collectNativeCandidates(boosted, det.w, det.h, "native-lc", { loose: true }));
    } catch {}
    // リアルタイムで掴んでいた四隅を種に（外側パッドは少し縮めてから）
    const prior = opts && Array.isArray(opts.priorCorners) ? opts.priorCorners : null;
    if (prior && prior.length === 4) {
      try {
        const tightened = insetCorners(prior, 0.045);
        const scaled = tightened.map(p => [p[0] * det.scale, p[1] * det.scale]);
        allCands.push({ method: "prior-seed", cornersDet: orderCorners(scaled) });
        const xs = scaled.map(p => p[0]);
        const ys = scaled.map(p => p[1]);
        const pad = Math.max(det.w, det.h) * 0.12;
        const x0 = Math.max(0, Math.floor(Math.min(...xs) - pad));
        const y0 = Math.max(0, Math.floor(Math.min(...ys) - pad));
        const x1 = Math.min(det.w, Math.ceil(Math.max(...xs) + pad));
        const y1 = Math.min(det.h, Math.ceil(Math.max(...ys) + pad));
        const rw = Math.max(8, x1 - x0);
        const rh = Math.max(8, y1 - y0);
        if (rw * rh < det.w * det.h * 0.92) {
          const roiGray = new Uint8ClampedArray(rw * rh);
          for (let y = 0; y < rh; y++) {
            for (let x = 0; x < rw; x++) {
              roiGray[y * rw + x] = blurred[(y0 + y) * det.w + (x0 + x)];
            }
          }
          const roiBlur = boxBlurGray(roiGray, rw, rh, 1);
          const roiCands = collectNativeCandidates(roiBlur, rw, rh, "native-roi", { loose: true });
          try {
            const boostedRoi = localContrastGray(roiBlur, rw, rh);
            roiCands.push(...collectNativeCandidates(boostedRoi, rw, rh, "native-roi-lc", { loose: true }));
          } catch {}
          for (const c of roiCands) {
            if (!c.cornersDet) continue;
            allCands.push({
              method: c.method,
              cornersDet: c.cornersDet.map(p => [p[0] + x0, p[1] + y0])
            });
          }
        }
      } catch (e) {
        console.warn("[PaperWarp] priorCorners seed failed", e);
      }
    }

    let opencvError = "";
    let opencvUsed = false;
    // native 候補は既にある。OpenCVは短時間だけ試し、失敗・遅延では絶対に止めない
    if (wantOpenCv) {
      try {
        const boosted = localContrastGray(blurred, det.w, det.h);
        const idata = grayToImageData(boosted, det.w, det.h);
        const cvCands = await detectWithOpenCvWorker(idata, form.bodyTop || 0.102, {
          initMs: Number(opts && opts.openCvInitMs) || OPENCV_INIT_TIMEOUT_MS,
          detectMs: Number(opts && opts.openCvDetectMs) || OPENCV_DETECT_TIMEOUT_MS
        });
        opencvUsed = true;
        allCands.push(...(cvCands || []));
      } catch (e) {
        console.warn("[PaperWarp] OpenCV skipped; continue with native", e);
        opencvError = String(e && e.message || e);
        // 初期化失敗時は Worker を捨てて次回も引きずらない
        if (/timeout|load|init|onerror/i.test(opencvError)) {
          resetOpenCvWorker(opencvError);
        }
      }
    }

    const { ranked, best, rejectNotes } = rankCandidates(allCands, det.w, det.h, aspect);
    const engine = best && String(best.method || "").indexOf("opencv") === 0
      ? "opencv"
      : (best ? "native" : (opencvUsed ? "opencv+native" : "native"));

    if (!best) {
      // OpenCV失敗を主因にしない（native探索済みでも補助失敗メッセージになっていた）
      return {
        ok: false,
        reason: "no_quad",
        hint: hintForReason("no_quad"),
        engine,
        sourceUrl: dataUrl,
        debug: {
          candidateCount: allCands.length,
          rejectNotes,
          detectSize: { w: det.w, h: det.h },
          opencvError: opencvError || null,
          opencvUsed
        },
        elapsedMs: Math.round(nowMs() - t0)
      };
    }

    const inv = 1 / det.scale;
    // 上位を多めに試し、面積が大きい誤候補のあとにある正しい blob も拾う
    const tryList = ranked.slice(0, 12);
    let lastFail = null;
    const orientRots = [0, 90, 180, 270];

    // 出力は常に帳票の縦長比。ソース画素数をできるだけ落とさない（アップ撮影を活かす）
    function formOutputSize(cornersFull) {
      const top = edgeLen(cornersFull[0], cornersFull[1]);
      const left = edgeLen(cornersFull[0], cornersFull[3]);
      const longEdge = Math.max(top, left);
      // 近いほど longEdge が大きい → 高解像度のまま出力
      let outH = Math.min(outMaxEdge, Math.max(1200, Math.round(longEdge)));
      let outW = Math.round(outH * aspect);
      outW = clamp(outW, 800, outMaxEdge);
      outH = Math.round(outW / aspect);
      return { outW, outH };
    }

    for (const cand0 of tryList) {
      let cand = cand0;
      try {
        const refined = refineCornersToInk(blurred, det.w, det.h, cand0.cornersDet);
        if (refined) {
          const scored = scoreQuad(refined, det.w, det.h, aspect);
          if (scored.score > 0) {
            cand = {
              ...cand0,
              method: `${cand0.method}+inkrefine`,
              cornersDet: refined,
              ...scored,
              score: scored.score + 12
            };
          }
        }
      } catch {}

      const baseCorners = cand.cornersDet.map(p => [p[0] * inv, p[1] * inv]);
      if (!cornersInImage(baseCorners, img.width, img.height)) {
        lastFail = {
          ok: false,
          reason: "out_of_bounds",
          hint: hintForReason("out_of_bounds"),
          engine,
          method: cand.method,
          sourceUrl: dataUrl,
          corners: baseCorners,
          elapsedMs: Math.round(nowMs() - t0)
        };
        continue;
      }

      // 四隅対応を 0/90/180/270 で試し、帳票縦横比に近い向きだけ RAW から warp
      const orientAttempts = [];
      for (const rot of orientRots) {
        const corners = orientCorners(baseCorners, rot);
        if (!cornersInImage(corners, img.width, img.height)) continue;
        const edgeAspect = documentEdgeAspect(corners);
        const aspectErr = Math.abs(edgeAspect - aspect) / Math.max(aspect, 1e-6);
        // 縦横が明らかに逆の向きは warp せず捨てる（文字つぶれ防止）
        if (aspectErr > 0.38) {
          orientAttempts.push({
            rot,
            skipped: true,
            reason: "bad_edge_aspect",
            edgeAspect: Math.round(edgeAspect * 1000) / 1000,
            aspectErr: Math.round(aspectErr * 1000) / 1000,
            score: -1
          });
          continue;
        }

        const { outW, outH } = formOutputSize(corners);
        let warped;
        try {
          warped = warpPerspective(img, corners, outW, outH);
        } catch (e) {
          orientAttempts.push({ rot, skipped: true, reason: "warp_failed", score: -1 });
          continue;
        }

        let structure = null;
        let fill = measureWarpedContentFill(warped);
        let trimMeta = { trimmed: false };
        let outWw = outW;
        let outHh = outH;
        try {
          const trimmed = trimWarpedToContent(warped, aspect);
          if (trimmed && trimmed.canvas) {
            const st2 = validateLedgerStructure(trimmed.canvas, form);
            const f2 = trimmed.fill || measureWarpedContentFill(trimmed.canvas);
            const betterTop = (f2.margins?.t ?? 1) + 0.005 < (fill.margins?.t ?? 1);
            const acceptTrim = trimmed.trimmed && st2.ok && (f2.ok || betterTop);
            if (acceptTrim) {
              warped = trimmed.canvas;
              structure = st2;
              fill = f2;
              trimMeta = { trimmed: true, crop: trimmed.crop || null };
              outWw = warped.width;
              outHh = warped.height;
            }
          }
        } catch (e) {
          console.warn("[PaperWarp] trimWarpedToContent failed", e);
        }

        const scored = scoreUprightLayout(warped, form, edgeAspect, aspect);
        if (structure) scored.structure = structure;
        orientAttempts.push({
          rot,
          corners,
          warped,
          outW: outWw,
          outH: outHh,
          fill,
          trim: trimMeta,
          ...scored
        });
      }

      const scoredOrients = orientAttempts
        .filter(a => !a.skipped && typeof a.score === "number" && a.score >= 0)
        .slice()
        .sort((a, b) => {
          // PAPER_FORM 領域が合う向きを必ず優先（スコアだけの180度誤選を防ぐ）
          const ar = a.regions && a.regions.ok ? 1 : 0;
          const br = b.regions && b.regions.ok ? 1 : 0;
          if (ar !== br) return br - ar;
          const as = a.structure && a.structure.ok ? 1 : 0;
          const bs = b.structure && b.structure.ok ? 1 : 0;
          if (as !== bs) return bs - as;
          return b.score - a.score;
        });
      // 領域一致しない向きは成功候補にしない（誤った180度で regions 失敗して終わるのを防ぐ）
      const regionOkOrients = scoredOrients.filter(a => a.regions && a.regions.ok);
      const bestOrient = regionOkOrients[0] || null;
      const secondOrient = regionOkOrients[1] || null;
      const margin = bestOrient && secondOrient
        ? bestOrient.score - secondOrient.score
        : (bestOrient ? 99 : 0);

      const orientDebug = {
        attempts: orientAttempts.map(a => ({
          rot: a.rot,
          skipped: !!a.skipped,
          reason: a.reason || null,
          score: a.score,
          edgeAspect: a.edgeAspect,
          aspectErr: a.aspectErr,
          structureOk: !!(a.structure && a.structure.ok),
          regionsOk: !!(a.regions && a.regions.ok),
          fillOk: !!(a.fill && a.fill.ok)
        })),
        bestRot: bestOrient ? bestOrient.rot : null,
        bestScore: bestOrient ? bestOrient.score : null,
        secondScore: secondOrient ? secondOrient.score : null,
        margin: Math.round(margin * 10) / 10
      };

      if (!bestOrient || !bestOrient.warped) {
        lastFail = {
          ok: false,
          reason: "orientation_uncertain",
          hint: hintForReason("orientation_uncertain"),
          engine,
          method: cand.method,
          sourceUrl: dataUrl,
          corners: baseCorners,
          meta: { orientation: orientDebug, detectScore: cand.score },
          elapsedMs: Math.round(nowMs() - t0)
        };
        continue;
      }

      // 信頼性が低い / 候補差が小さいときは成功にしない
      if (bestOrient.score < ORIENT_MIN_SCORE || margin < ORIENT_MIN_MARGIN) {
        const annotatedLow = await annotateCorners(dataUrl, bestOrient.corners, "#FF9100");
        const warpedUrlLow = bestOrient.warped.toDataURL("image/jpeg", 0.92);
        lastFail = {
          ok: false,
          reason: "orientation_uncertain",
          hint: hintForReason("orientation_uncertain"),
          engine,
          method: `${cand.method}+orient${bestOrient.rot}`,
          sourceUrl: dataUrl,
          annotatedUrl: annotatedLow,
          warpedUrl: warpedUrlLow,
          corners: bestOrient.corners,
          meta: {
            method: cand.method,
            detectScore: cand.score,
            orientation: orientDebug,
            structure: bestOrient.structure,
            regions: bestOrient.regions,
            fill: bestOrient.fill,
            outW: bestOrient.outW,
            outH: bestOrient.outH
          },
          elapsedMs: Math.round(nowMs() - t0)
        };
        continue;
      }

      let warped = bestOrient.warped;
      let structure = bestOrient.structure;
      let fill = bestOrient.fill;
      let regions = bestOrient.regions;
      let trimMeta = bestOrient.trim || { trimmed: false };
      let outW = bestOrient.outW;
      let outH = bestOrient.outH;
      const corners = bestOrient.corners;

      // 遠すぎ判定は「フレーム内の理論最大占有」に対する充足率で行う
      // （横画面×縦台帳では絶対面積0.45前後がほぼ上限）
      const areaFromCorners = polygonArea(corners) / Math.max(1, img.width * img.height);
      const areaRatioFull = areaFromCorners || Number(cand.areaRatio) || 0;
      const fillQ = paperFillQuality(areaRatioFull, img.width, img.height, aspect);
      // 長辺画素でも保険: 十分大きいなら拒否しない
      const longPx = Math.max(
        edgeLen(corners[0], corners[1]),
        edgeLen(corners[0], corners[3])
      );
      const longFrac = longPx / Math.max(img.width, img.height);
      const rejectFar = fillQ.tooFar && longFrac < 0.72;
      if (rejectFar) {
        const annotatedFar = await annotateCorners(dataUrl, corners, "#FF9100");
        const warpedUrlFar = warped.toDataURL("image/jpeg", 0.92);
        lastFail = {
          ok: false,
          reason: "too_far",
          hint: hintForReason("too_far"),
          engine,
          method: `${cand.method}+orient${bestOrient.rot}`,
          sourceUrl: dataUrl,
          annotatedUrl: annotatedFar,
          warpedUrl: warpedUrlFar,
          corners,
          meta: {
            method: cand.method,
            detectScore: cand.score,
            areaRatio: areaRatioFull,
            fillQuality: fillQ,
            longFrac: Math.round(longFrac * 1000) / 1000,
            orientation: orientDebug,
            structure,
            regions,
            fill,
            outW,
            outH
          },
          elapsedMs: Math.round(nowMs() - t0)
        };
        continue;
      }

      const sharp = measureSharpness(warped);
      if (!sharp.ok) {
        const annotatedBlur = await annotateCorners(dataUrl, corners, "#FF9100");
        const warpedUrlBlur = warped.toDataURL("image/jpeg", 0.92);
        lastFail = {
          ok: false,
          reason: "blurry",
          hint: hintForReason("blurry"),
          engine,
          method: `${cand.method}+orient${bestOrient.rot}`,
          sourceUrl: dataUrl,
          annotatedUrl: annotatedBlur,
          warpedUrl: warpedUrlBlur,
          corners,
          meta: {
            method: cand.method,
            detectScore: cand.score,
            areaRatio: areaRatioFull,
            sharpness: sharp,
            orientation: orientDebug,
            structure,
            regions,
            fill,
            outW,
            outH
          },
          elapsedMs: Math.round(nowMs() - t0)
        };
        continue;
      }

      // 正立後に PAPER_FORM 領域一致を再確認
      if (!structure || !structure.ok) {
        const annotated = await annotateCorners(dataUrl, corners, "#FF9100");
        const warpedUrl = warped.toDataURL("image/jpeg", 0.92);
        lastFail = {
          ok: false,
          reason: (structure && structure.reason) || "structure_mismatch",
          hint: hintForReason((structure && structure.reason) || "structure_mismatch"),
          engine,
          method: `${cand.method}+orient${bestOrient.rot}`,
          sourceUrl: dataUrl,
          annotatedUrl: annotated,
          warpedUrl,
          corners,
          meta: {
            method: cand.method,
            detectScore: cand.score,
            orientation: orientDebug,
            structure,
            regions,
            fill,
            trim: trimMeta,
            outW,
            outH
          },
          elapsedMs: Math.round(nowMs() - t0)
        };
        continue;
      }
      if (!fill || !fill.ok) {
        const annotated = await annotateCorners(dataUrl, corners, "#FF9100");
        const warpedUrl = warped.toDataURL("image/jpeg", 0.92);
        lastFail = {
          ok: false,
          reason: (fill && fill.reason) || "loose_crop",
          hint: hintForReason((fill && fill.reason) || "loose_crop"),
          engine,
          method: `${cand.method}+orient${bestOrient.rot}`,
          sourceUrl: dataUrl,
          annotatedUrl: annotated,
          warpedUrl,
          corners,
          meta: {
            method: cand.method,
            detectScore: cand.score,
            orientation: orientDebug,
            structure,
            regions,
            fill,
            trim: trimMeta,
            outW,
            outH
          },
          elapsedMs: Math.round(nowMs() - t0)
        };
        continue;
      }
      if (!regions || !regions.ok) {
        const annotated = await annotateCorners(dataUrl, corners, "#FF9100");
        const warpedUrl = warped.toDataURL("image/jpeg", 0.92);
        lastFail = {
          ok: false,
          reason: "regions_mismatch",
          hint: hintForReason("regions_mismatch"),
          engine,
          method: `${cand.method}+orient${bestOrient.rot}`,
          sourceUrl: dataUrl,
          annotatedUrl: annotated,
          warpedUrl,
          corners,
          meta: {
            method: cand.method,
            detectScore: cand.score,
            orientation: orientDebug,
            structure,
            regions,
            fill,
            trim: trimMeta,
            outW,
            outH
          },
          elapsedMs: Math.round(nowMs() - t0)
        };
        continue;
      }

      const annotated = await annotateCorners(dataUrl, corners, "#FF9100");
      const warpedUrl = warped.toDataURL("image/jpeg", 0.92);
      const elapsedMs = Math.round(nowMs() - t0);
      const meta = {
        method: `${cand.method}+orient${bestOrient.rot}`,
        detectScore: cand.score,
        areaRatio: areaRatioFull || cand.areaRatio,
        aspect: cand.aspect,
        aspectErr: cand.aspectErr,
        sharpness: sharp,
        fillQuality: fillQ,
        longFrac: Math.round(longFrac * 1000) / 1000,
        orientation: orientDebug,
        structure,
        fill,
        regions,
        trim: trimMeta,
        outW,
        outH,
        pixelAspect: Math.round((outW / Math.max(outH, 1)) * 10000) / 10000,
        elapsedMs,
        candidateCount: allCands.length,
        rejectNotes: rejectNotes.slice(0, 6)
      };

      return {
        ok: true,
        dataUrl: warpedUrl,
        engine,
        method: meta.method,
        sourceUrl: dataUrl,
        annotatedUrl: annotated,
        warpedUrl,
        corners,
        meta,
        elapsedMs
      };
    }

    return lastFail || {
      ok: false,
      reason: "no_quad",
      hint: hintForReason("no_quad"),
      engine,
      sourceUrl: dataUrl,
      elapsedMs: Math.round(nowMs() - t0)
    };
  }

  function cornerTravelRatio(a, b, frameW, frameH) {
    if (!a || !b || a.length !== 4 || b.length !== 4) return 9;
    const diag = Math.hypot(frameW, frameH) || 1;
    let sum = 0;
    for (let i = 0; i < 4; i++) sum += Math.hypot(a[i][0] - b[i][0], a[i][1] - b[i][1]);
    return (sum / 4) / diag;
  }

  function detectOnBlurred(blurred, w, h, aspect, mode, prefix) {
    const loose = mode === "track";
    const allCands = [];
    allCands.push(...collectNativeCandidates(blurred, w, h, `${prefix}-blob`, { loose }));
    try {
      const boosted = localContrastGray(blurred, w, h);
      allCands.push(...collectNativeCandidates(boosted, w, h, `${prefix}-lc`, { loose: true }));
    } catch {}
    return pickBestCandidate(allCands, w, h, aspect, mode);
  }

  /**
   * リアルタイム用の軽量 native 検出（OpenCVなし）。
   * opts.mode: "search" | "track"
   * opts.priorCorners: 直前の四隅（映像座標）→ ROI追跡に使う
   */
  function detectNativeFrame(source, opts) {
    const t0 = nowMs();
    const aspect = Number(opts && opts.aspect) || DEFAULT_ASPECT;
    const mode = (opts && opts.mode) === "track" ? "track" : "search";
    const maxEdge = Math.max(160, Number(opts && opts.maxEdge) || (mode === "track" ? 420 : 480));
    let sw = 0;
    let sh = 0;
    if (source && source.videoWidth) {
      sw = source.videoWidth;
      sh = source.videoHeight;
    } else if (source && source.naturalWidth) {
      sw = source.naturalWidth;
      sh = source.naturalHeight;
    } else if (source && source.width) {
      sw = source.width;
      sh = source.height;
    }
    if (!sw || !sh) {
      return { ok: false, reason: "no_frame", elapsedMs: Math.round(nowMs() - t0), mode };
    }
    const scale = Math.min(1, maxEdge / Math.max(sw, sh));
    const w = Math.max(32, Math.round(sw * scale));
    const h = Math.max(32, Math.round(sh * scale));
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    try {
      ctx.drawImage(source, 0, 0, w, h);
    } catch (e) {
      return { ok: false, reason: "draw_failed", elapsedMs: Math.round(nowMs() - t0), mode };
    }
    const id = ctx.getImageData(0, 0, w, h);
    const gray = new Uint8ClampedArray(w * h);
    for (let i = 0, p = 0; i < id.data.length; i += 4, p++) {
      gray[p] = (id.data[i] * 0.299 + id.data[i + 1] * 0.587 + id.data[i + 2] * 0.114) | 0;
    }
    const blurred = boxBlurGray(gray, w, h, 1);
    const inv = 1 / scale;
    const prior = opts && Array.isArray(opts.priorCorners) ? opts.priorCorners : null;
    let best = null;
    let usedMethodPrefix = "native-search";

    // 追跡: 直前四隅まわりの ROI だけで再検出（AE変化に強く、速い）
    if (mode === "track" && prior && prior.length === 4) {
      const scaledPrior = prior.map(p => [p[0] * scale, p[1] * scale]);
      const xs = scaledPrior.map(p => p[0]);
      const ys = scaledPrior.map(p => p[1]);
      const pad = Math.max(w, h) * 0.2;
      const x0 = Math.max(0, Math.floor(Math.min(...xs) - pad));
      const y0 = Math.max(0, Math.floor(Math.min(...ys) - pad));
      const x1 = Math.min(w, Math.ceil(Math.max(...xs) + pad));
      const y1 = Math.min(h, Math.ceil(Math.max(...ys) + pad));
      const rw = Math.max(8, x1 - x0);
      const rh = Math.max(8, y1 - y0);
      const roiGray = new Uint8ClampedArray(rw * rh);
      for (let y = 0; y < rh; y++) {
        for (let x = 0; x < rw; x++) roiGray[y * rw + x] = blurred[(y0 + y) * w + (x0 + x)];
      }
      const roiBlur = boxBlurGray(roiGray, rw, rh, 1);
      const roiPick = detectOnBlurred(roiBlur, rw, rh, aspect, "track", "native-track");
      if (roiPick.best) {
        const mapped = {
          ...roiPick.best,
          cornersDet: roiPick.best.cornersDet.map(p => [p[0] + x0, p[1] + y0]),
          method: roiPick.best.method || "native-track"
        };
        const fullCorners = mapped.cornersDet.map(p => [p[0] * inv, p[1] * inv]);
        if (cornerTravelRatio(prior, fullCorners, sw, sh) <= 0.28) {
          best = mapped;
          usedMethodPrefix = "native-track";
        }
      }
      // 追跡失敗時は直前位置を種として全画面も見る
      if (!best) {
        const fullPick = detectOnBlurred(blurred, w, h, aspect, "track", "native-reacq");
        if (fullPick.best) {
          const fullCorners = fullPick.best.cornersDet.map(p => [p[0] * inv, p[1] * inv]);
          if (cornerTravelRatio(prior, fullCorners, sw, sh) <= 0.4) {
            best = fullPick.best;
            usedMethodPrefix = "native-reacq";
          }
        }
      }
    }

    if (!best) {
      const fullPick = detectOnBlurred(blurred, w, h, aspect, "search", "native-search");
      best = fullPick.best;
      usedMethodPrefix = "native-search";
    }

    if (!best) {
      return {
        ok: false,
        reason: "no_quad",
        frame: { w: sw, h: sh },
        elapsedMs: Math.round(nowMs() - t0),
        mode
      };
    }
    const corners = best.cornersDet.map(p => [p[0] * inv, p[1] * inv]);
    const fillQuality = paperFillQuality(best.areaRatio, sw, sh, aspect);
    return {
      ok: true,
      corners,
      method: best.method || usedMethodPrefix,
      areaRatio: best.areaRatio,
      aspect: best.aspect,
      score: best.score,
      fillQuality,
      frame: { w: sw, h: sh },
      elapsedMs: Math.round(nowMs() - t0),
      mode: usedMethodPrefix.indexOf("track") >= 0 ? "track" : "search"
    };
  }

  global.PaperWarp = {
    detectAndWarp,
    detectNativeFrame,
    ensureOpenCv,
    resetOpenCvWorker,
    hintForReason,
    annotateCorners,
    maxFeasiblePaperArea,
    paperFillQuality
  };
})(typeof window !== "undefined" ? window : globalThis);
