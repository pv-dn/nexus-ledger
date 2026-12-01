/**
 * 台帳票の撮影後補正（第1段階・試験用）
 * - 縮小画像で四隅検出
 * - 元画像で透視変換
 * - 端末内のみ（外部送信なし）
 * - OpenCVなしの軽量自前実装（A1）。後で engine 差し替え可能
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

  /** Sobel 風エッジ → 二値 */
  function edgeBinary(gray, w, h) {
    const mag = new Float32Array(w * h);
    let sum = 0;
    let n = 0;
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        const gx =
          -gray[i - w - 1] - 2 * gray[i - 1] - gray[i + w - 1] +
          gray[i - w + 1] + 2 * gray[i + 1] + gray[i + w + 1];
        const gy =
          -gray[i - w - 1] - 2 * gray[i - w] - gray[i - w + 1] +
          gray[i + w - 1] + 2 * gray[i + w] + gray[i + w + 1];
        const m = Math.sqrt(gx * gx + gy * gy);
        mag[i] = m;
        sum += m;
        n += 1;
      }
    }
    const mean = n ? sum / n : 0;
    const thr = Math.max(28, mean * 1.35);
    const bin = new Uint8Array(w * h);
    for (let i = 0; i < mag.length; i++) bin[i] = mag[i] >= thr ? 1 : 0;
    // 軽い膨張（切れ目をつなぐ）
    const dil = new Uint8Array(w * h);
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        if (bin[i] || bin[i - 1] || bin[i + 1] || bin[i - w] || bin[i + w]) dil[i] = 1;
      }
    }
    return dil;
  }

  function findContours(bin, w, h) {
    const visited = new Uint8Array(w * h);
    const contours = [];
    const dirs = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];

    function neighborsOn(x, y) {
      for (let k = 0; k < 8; k++) {
        const nx = x + dirs[k][0];
        const ny = y + dirs[k][1];
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        if (bin[ny * w + nx]) return true;
      }
      return false;
    }

    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        if (!bin[i] || visited[i]) continue;
        if (neighborsOn(x, y) === false) continue;
        // 外周っぽい点からトレース（簡易）
        const pts = [];
        let cx = x;
        let cy = y;
        let guard = 0;
        let dir = 0;
        do {
          const idx = cy * w + cx;
          if (!visited[idx]) {
            visited[idx] = 1;
            pts.push([cx, cy]);
          } else {
            visited[idx] = 1;
          }
          let stepped = false;
          for (let k = 0; k < 8; k++) {
            const nd = (dir + k) % 8;
            const nx = cx + dirs[nd][0];
            const ny = cy + dirs[nd][1];
            if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
            if (!bin[ny * w + nx]) continue;
            cx = nx;
            cy = ny;
            dir = (nd + 6) % 8;
            stepped = true;
            break;
          }
          if (!stepped) break;
          guard += 1;
        } while (guard < w * h && !(cx === x && cy === y && pts.length > 20));

        if (pts.length >= 40) contours.push(pts);
        // 塗りつぶし風に近傍も訪問済みに
        for (const [px, py] of pts) {
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              const nx = px + dx;
              const ny = py + dy;
              if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
              visited[ny * w + nx] = 1;
            }
          }
        }
      }
    }
    return contours;
  }

  function perimeter(pts) {
    let p = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      p += Math.hypot(a[0] - b[0], a[1] - b[1]);
    }
    return p;
  }

  function douglasPeucker(pts, epsilon) {
    if (pts.length < 3) return pts.slice();
    let maxD = 0;
    let idx = 0;
    const first = pts[0];
    const last = pts[pts.length - 1];
    const vx = last[0] - first[0];
    const vy = last[1] - first[1];
    const vlen = Math.hypot(vx, vy) || 1;
    for (let i = 1; i < pts.length - 1; i++) {
      const dx = pts[i][0] - first[0];
      const dy = pts[i][1] - first[1];
      const d = Math.abs(vx * dy - vy * dx) / vlen;
      if (d > maxD) {
        maxD = d;
        idx = i;
      }
    }
    if (maxD > epsilon) {
      const left = douglasPeucker(pts.slice(0, idx + 1), epsilon);
      const right = douglasPeucker(pts.slice(idx), epsilon);
      return left.slice(0, -1).concat(right);
    }
    return [first, last];
  }

  function approxQuad(pts) {
    const peri = perimeter(pts);
    let best = null;
    for (const epsFactor of [0.02, 0.03, 0.045, 0.06, 0.08]) {
      const approx = douglasPeucker(pts.concat([pts[0]]), peri * epsFactor);
      const ring = approx[approx.length - 1][0] === approx[0][0] && approx[approx.length - 1][1] === approx[0][1]
        ? approx.slice(0, -1)
        : approx;
      if (ring.length === 4) {
        best = ring;
        break;
      }
      if (ring.length > 4 && (!best || ring.length < best.length)) best = ring;
    }
    if (!best) return null;
    if (best.length === 4) return best;
    // 頂点が多すぎるときは、重心から遠い4点を角候補に
    if (best.length > 4) {
      let cx = 0;
      let cy = 0;
      for (const p of best) {
        cx += p[0];
        cy += p[1];
      }
      cx /= best.length;
      cy /= best.length;
      const ranked = best
        .map(p => ({ p, d: Math.hypot(p[0] - cx, p[1] - cy) }))
        .sort((a, b) => b.d - a.d)
        .slice(0, 8)
        .map(x => x.p);
      // 角度で4象限に振り分け
      const quads = [[], [], [], []];
      for (const p of ranked) {
        const ang = Math.atan2(p[1] - cy, p[0] - cx);
        const slot = ang < -Math.PI / 2 ? 0 : ang < 0 ? 1 : ang < Math.PI / 2 ? 2 : 3;
        quads[slot].push(p);
      }
      const pick = quads.map(arr => arr.sort((a, b) => Math.hypot(b[0] - cx, b[1] - cy) - Math.hypot(a[0] - cx, a[1] - cy))[0]).filter(Boolean);
      if (pick.length === 4) return pick;
    }
    return null;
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

  function scoreQuad(pts, frameW, frameH, targetAspect) {
    if (!isConvexQuad(pts)) return { score: 0, reason: "not_convex" };
    const area = polygonArea(pts);
    const frameArea = frameW * frameH;
    const areaRatio = area / frameArea;
    if (areaRatio < 0.12) return { score: 0, reason: "too_small" };
    if (areaRatio > 0.98) return { score: 0, reason: "too_large" };
    const { aspect } = quadAspect(pts);
    const aspectErr = Math.abs(aspect - targetAspect) / targetAspect;
    if (aspectErr > 0.55) return { score: 0, reason: "bad_aspect" };
    // 端に張り付きすぎ（欠け疑い）
    const margin = Math.min(frameW, frameH) * 0.01;
    let edgeTouch = 0;
    for (const p of pts) {
      if (p[0] <= margin || p[1] <= margin || p[0] >= frameW - 1 - margin || p[1] >= frameH - 1 - margin) edgeTouch += 1;
    }
    if (edgeTouch >= 3) return { score: 0, reason: "clipped" };

    let score = 40;
    score += Math.min(35, areaRatio * 50);
    score += Math.max(0, 25 - aspectErr * 50);
    score -= edgeTouch * 6;
    return { score, reason: "ok", areaRatio, aspect, aspectErr };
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

    const ok = bestRowScore >= 0.18 && bestColScore >= 0.12;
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
        return "紙の端が切れています。四隅がすべて見えるように少し引いて撮ってください。";
      case "bad_aspect":
      case "structure_mismatch":
        return "台帳票以外の四角（机や下敷き）を拾った可能性があります。紙全体がはっきり写るように撮ってください。";
      case "not_convex":
      case "no_quad":
        return "紙の輪郭を見つけられませんでした。背景をすっきりさせ、真上から四隅が見えるように撮ってください。";
      default:
        return "紙を検出できませんでした。四隅が見えるように、できるだけ真上から撮ってください。";
    }
  }

  /**
   * @param {string} dataUrl
   * @param {object} opts
   * @param {number} [opts.aspect]
   * @param {object} [opts.form] PAPER_FORM 相当
   * @param {number} [opts.detectMaxEdge]
   * @param {number} [opts.outMaxEdge] 補正後の長辺上限（OCR相性用）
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
    const outMaxEdge = Number(opts && opts.outMaxEdge) || 1600;

    let img;
    try {
      img = await loadImage(dataUrl);
    } catch (e) {
      return {
        ok: false,
        reason: "load_failed",
        hint: "画像を読み込めませんでした。もう一度撮影してください。",
        engine: "native",
        elapsedMs: Math.round(nowMs() - t0)
      };
    }

    const det = toGrayImageData(img, detectMaxEdge);
    const blurred = boxBlurGray(det.gray, det.w, det.h, 2);
    const bin = edgeBinary(blurred, det.w, det.h);
    const contours = findContours(bin, det.w, det.h);

    let best = null;
    for (const c of contours) {
      const quad = approxQuad(c);
      if (!quad) continue;
      const ordered = orderCorners(quad);
      const scored = scoreQuad(ordered, det.w, det.h, aspect);
      if (scored.score <= 0) continue;
      if (!best || scored.score > best.score) {
        best = { cornersDet: ordered, ...scored };
      }
    }

    if (!best) {
      return {
        ok: false,
        reason: "no_quad",
        hint: hintForReason("no_quad"),
        engine: "native",
        sourceUrl: dataUrl,
        elapsedMs: Math.round(nowMs() - t0)
      };
    }

    // 検出座標 → 元画像座標
    const inv = 1 / det.scale;
    const corners = best.cornersDet.map(p => [p[0] * inv, p[1] * inv]);

    // 出力サイズ：検出した紙の平均辺から、長辺 outMaxEdge まで
    const { width: dw, height: dh } = quadAspect(best.cornersDet);
    const srcW = dw * inv;
    const srcH = dh * inv;
    let outW;
    let outH;
    if (srcW >= srcH) {
      outW = Math.min(outMaxEdge, Math.max(900, Math.round(srcW)));
      outH = Math.round(outW / aspect);
    } else {
      outH = Math.min(outMaxEdge, Math.max(1100, Math.round(srcH)));
      outW = Math.round(outH * aspect);
    }
    outW = clamp(outW, 700, outMaxEdge);
    outH = Math.round(outW / aspect);

    let warped;
    try {
      warped = warpPerspective(img, corners, outW, outH);
    } catch (e) {
      return {
        ok: false,
        reason: "warp_failed",
        hint: "補正に失敗しました。もう一度撮ってください。",
        engine: "native",
        sourceUrl: dataUrl,
        corners,
        elapsedMs: Math.round(nowMs() - t0)
      };
    }

    const structure = validateLedgerStructure(warped, form);
    const annotated = await annotateCorners(dataUrl, corners, "#FF9100");
    const warpedUrl = warped.toDataURL("image/jpeg", 0.92);
    const elapsedMs = Math.round(nowMs() - t0);

    if (!structure.ok) {
      return {
        ok: false,
        reason: structure.reason,
        hint: hintForReason(structure.reason),
        engine: "native",
        sourceUrl: dataUrl,
        annotatedUrl: annotated,
        warpedUrl,
        corners,
        meta: {
          detectScore: best.score,
          areaRatio: best.areaRatio,
          aspect: best.aspect,
          structure,
          outW,
          outH,
          elapsedMs
        },
        elapsedMs
      };
    }

    return {
      ok: true,
      dataUrl: warpedUrl,
      engine: "native",
      sourceUrl: dataUrl,
      annotatedUrl: annotated,
      warpedUrl,
      corners,
      meta: {
        detectScore: best.score,
        areaRatio: best.areaRatio,
        aspect: best.aspect,
        structure,
        outW,
        outH,
        elapsedMs
      },
      elapsedMs
    };
  }

  global.PaperWarp = {
    detectAndWarp,
    hintForReason,
    annotateCorners
  };
})(typeof window !== "undefined" ? window : globalThis);
