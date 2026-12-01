/**
 * 台帳専用カメラスキャナー（Phase A）
 * - 撮影前の軽量 native 検出で追従枠を出す
 * - 一時未検出は stale ホールド（成功扱いしない）
 * - 検出負荷に応じて間隔を自動調整
 * - カメラ終了・裏遷移でループ停止
 * - ?scannerDebug=1 のときだけ計測オーバーレイ
 */
(function (global) {
  "use strict";

  const DEFAULT_ASPECT = 0.8129;
  const STALE_MS = 450;
  const SMOOTH = 0.38;
  const INTERVAL_MIN = 70;
  const INTERVAL_MAX = 220;
  const INTERVAL_START = 100;

  let running = false;
  let wantRun = false;
  let rafId = 0;
  let video = null;
  let overlayRoot = null;
  let trackSvg = null;
  let trackPoly = null;
  let debugEl = null;
  let aspect = DEFAULT_ASPECT;
  let intervalMs = INTERVAL_START;
  let lastTickAt = 0;
  let detecting = false;
  let smoothCorners = null;
  let lastLive = null; // { corners, t, meta }
  let status = "searching"; // searching | live | stale
  let stats = {
    detects: 0,
    hits: 0,
    misses: 0,
    lastDetectMs: 0,
    avgDetectMs: 0,
    effFps: 0,
    intervalMs: INTERVAL_START,
    status: "searching"
  };
  let detectTimes = [];
  let onUpdate = null;
  let visibilityHandler = null;
  let pagehideHandler = null;

  function nowMs() {
    return (typeof performance !== "undefined" && performance.now) ? performance.now() : Date.now();
  }

  function isDebugEnabled() {
    try {
      if (/(?:^|[?&])scannerDebug=1(?:&|$)/.test(String(location.search || ""))) return true;
      if (localStorage.getItem("lg_scanner_debug") === "1") return true;
    } catch {}
    return false;
  }

  function lerpCorners(a, b, t) {
    if (!a || !b || a.length !== 4 || b.length !== 4) return b || a;
    const out = [];
    for (let i = 0; i < 4; i++) {
      out.push([
        a[i][0] + (b[i][0] - a[i][0]) * t,
        a[i][1] + (b[i][1] - a[i][1]) * t
      ]);
    }
    return out;
  }

  function ensureOverlay() {
    if (!overlayRoot) return;
    let svg = overlayRoot.querySelector("#paper-scan-track");
    if (!svg) {
      svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("id", "paper-scan-track");
      svg.setAttribute("class", "paper-scan-track");
      svg.setAttribute("aria-hidden", "true");
      const poly = document.createElementNS("http://www.w3.org/2000/svg", "polygon");
      poly.setAttribute("class", "paper-scan-track-poly");
      svg.appendChild(poly);
      overlayRoot.appendChild(svg);
    }
    trackSvg = svg;
    trackPoly = svg.querySelector("polygon");
    if (isDebugEnabled()) {
      if (!debugEl) {
        debugEl = document.createElement("div");
        debugEl.id = "paper-scan-debug";
        debugEl.className = "paper-scan-debug";
        overlayRoot.appendChild(debugEl);
      }
    } else if (debugEl) {
      try { debugEl.remove(); } catch {}
      debugEl = null;
    }
  }

  function layoutTrackToVideo() {
    if (!video || !trackSvg || !overlayRoot || !video.videoWidth) return null;
    const wrap = overlayRoot;
    const rect = wrap.getBoundingClientRect();
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const scale = Math.min(rect.width / vw, rect.height / vh);
    const dispW = vw * scale;
    const dispH = vh * scale;
    const offX = (rect.width - dispW) / 2;
    const offY = (rect.height - dispH) / 2;
    trackSvg.style.left = `${offX}px`;
    trackSvg.style.top = `${offY}px`;
    trackSvg.style.width = `${dispW}px`;
    trackSvg.style.height = `${dispH}px`;
    trackSvg.setAttribute("viewBox", `0 0 ${vw} ${vh}`);
    return { vw, vh, scale, offX, offY, dispW, dispH };
  }

  function paintFrame(corners, kind) {
    ensureOverlay();
    layoutTrackToVideo();
    if (!trackSvg || !trackPoly) return;
    if (!corners || corners.length !== 4) {
      trackSvg.style.display = "none";
      trackSvg.classList.remove("is-live", "is-stale");
      return;
    }
    const pts = corners.map(p => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");
    trackPoly.setAttribute("points", pts);
    trackSvg.style.display = "block";
    trackSvg.classList.toggle("is-live", kind === "live");
    trackSvg.classList.toggle("is-stale", kind === "stale");
  }

  function updateDebug() {
    stats.status = status;
    stats.intervalMs = Math.round(intervalMs);
    if (detectTimes.length) {
      const sum = detectTimes.reduce((a, b) => a + b, 0);
      stats.avgDetectMs = Math.round(sum / detectTimes.length);
    }
    if (debugEl) {
      debugEl.textContent = [
        `PhaseA`,
        `status=${status}`,
        `detect=${stats.lastDetectMs}ms avg=${stats.avgDetectMs}ms`,
        `interval=${stats.intervalMs}ms ~${(1000 / Math.max(stats.intervalMs, 1)).toFixed(1)}hz`,
        `eff=${stats.effFps.toFixed(1)}fps`,
        `hit=${stats.hits}/${stats.detects}`
      ].join(" · ");
    }
    if (typeof onUpdate === "function") {
      try {
        onUpdate({
          status,
          live: status === "live",
          stale: status === "stale",
          corners: smoothCorners,
          stats: { ...stats }
        });
      } catch {}
    }
  }

  function adaptInterval(detectMs) {
    if (detectMs > 90) intervalMs = Math.min(INTERVAL_MAX, intervalMs + 20);
    else if (detectMs > 60) intervalMs = Math.min(INTERVAL_MAX, intervalMs + 8);
    else if (detectMs < 35) intervalMs = Math.max(INTERVAL_MIN, intervalMs - 8);
    else if (detectMs < 50) intervalMs = Math.max(INTERVAL_MIN, intervalMs - 3);
  }

  function applyDetectResult(res) {
    const t = nowMs();
    stats.detects += 1;
    stats.lastDetectMs = res && res.elapsedMs != null ? res.elapsedMs : 0;
    detectTimes.push(stats.lastDetectMs);
    if (detectTimes.length > 30) detectTimes.shift();
    adaptInterval(stats.lastDetectMs);

    if (res && res.ok && res.corners && res.corners.length === 4) {
      stats.hits += 1;
      lastLive = {
        corners: res.corners,
        t,
        meta: {
          method: res.method,
          areaRatio: res.areaRatio,
          score: res.score
        }
      };
      smoothCorners = smoothCorners
        ? lerpCorners(smoothCorners, res.corners, SMOOTH)
        : res.corners.map(p => [p[0], p[1]]);
      status = "live";
      paintFrame(smoothCorners, "live");
    } else {
      stats.misses += 1;
      if (lastLive && (t - lastLive.t) < STALE_MS) {
        // 表示だけホールド。status は stale（成功扱いしない）
        status = "stale";
        paintFrame(smoothCorners || lastLive.corners, "stale");
      } else {
        lastLive = null;
        smoothCorners = null;
        status = "searching";
        paintFrame(null, "searching");
      }
    }
    updateDebug();
  }

  function runDetect() {
    if (!running || !wantRun || detecting || !video) return;
    if (document.visibilityState === "hidden") return;
    if (!video.videoWidth || video.readyState < 2) return;
    const detect = global.PaperWarp && typeof global.PaperWarp.detectNativeFrame === "function"
      ? global.PaperWarp.detectNativeFrame
      : null;
    if (!detect) return;
    detecting = true;
    const t0 = nowMs();
    try {
      const res = detect(video, { aspect, maxEdge: 480 });
      applyDetectResult(res || { ok: false, elapsedMs: Math.round(nowMs() - t0) });
    } catch (e) {
      applyDetectResult({ ok: false, elapsedMs: Math.round(nowMs() - t0), reason: "error" });
    } finally {
      detecting = false;
      lastTickAt = nowMs();
    }
  }

  function loop(ts) {
    if (!running) return;
    rafId = requestAnimationFrame(loop);
    if (!wantRun) return;
    if (document.visibilityState === "hidden") return;
    const t = typeof ts === "number" ? ts : nowMs();
    if (t - lastTickAt < intervalMs) {
      // stale 期限切れの見た目更新だけ
      if (status === "stale" && lastLive && (nowMs() - lastLive.t) >= STALE_MS) {
        lastLive = null;
        smoothCorners = null;
        status = "searching";
        paintFrame(null, "searching");
        updateDebug();
      } else if (status === "live" && smoothCorners) {
        layoutTrackToVideo();
      }
      return;
    }
    const before = nowMs();
    runDetect();
    const dt = Math.max(1, nowMs() - before);
    // 実効 fps は検出実行ベース
    stats.effFps = 1000 / Math.max(intervalMs, dt);
  }

  function bindLifecycle() {
    if (!visibilityHandler) {
      visibilityHandler = () => {
        if (document.visibilityState === "hidden") {
          pauseLoop();
        } else if (wantRun) {
          resumeLoop();
        }
      };
      document.addEventListener("visibilitychange", visibilityHandler);
    }
    if (!pagehideHandler) {
      pagehideHandler = () => stop();
      window.addEventListener("pagehide", pagehideHandler);
    }
  }

  function unbindLifecycle() {
    if (visibilityHandler) {
      document.removeEventListener("visibilitychange", visibilityHandler);
      visibilityHandler = null;
    }
    if (pagehideHandler) {
      window.removeEventListener("pagehide", pagehideHandler);
      pagehideHandler = null;
    }
  }

  function pauseLoop() {
    running = false;
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    detecting = false;
  }

  function resumeLoop() {
    if (!wantRun || !video) return;
    if (running) return;
    running = true;
    lastTickAt = 0;
    rafId = requestAnimationFrame(loop);
  }

  function clearOverlay() {
    if (trackSvg) {
      trackSvg.style.display = "none";
      trackSvg.classList.remove("is-live", "is-stale");
    }
    if (debugEl) {
      try { debugEl.remove(); } catch {}
      debugEl = null;
    }
  }

  /**
   * @param {object} opts
   * @param {HTMLVideoElement} opts.video
   * @param {HTMLElement} opts.overlayRoot  video-wrap
   * @param {number} [opts.aspect]
   * @param {function} [opts.onUpdate]
   */
  function start(opts) {
    stop();
    video = opts && opts.video;
    overlayRoot = opts && opts.overlayRoot;
    aspect = Number(opts && opts.aspect) || DEFAULT_ASPECT;
    onUpdate = opts && opts.onUpdate;
    if (!video || !overlayRoot) return false;
    wantRun = true;
    intervalMs = INTERVAL_START;
    smoothCorners = null;
    lastLive = null;
    status = "searching";
    stats = {
      detects: 0,
      hits: 0,
      misses: 0,
      lastDetectMs: 0,
      avgDetectMs: 0,
      effFps: 0,
      intervalMs: INTERVAL_START,
      status: "searching"
    };
    detectTimes = [];
    ensureOverlay();
    paintFrame(null, "searching");
    bindLifecycle();
    if (document.visibilityState !== "hidden") resumeLoop();
    updateDebug();
    return true;
  }

  function stop() {
    wantRun = false;
    pauseLoop();
    unbindLifecycle();
    clearOverlay();
    video = null;
    overlayRoot = null;
    trackSvg = null;
    trackPoly = null;
    smoothCorners = null;
    lastLive = null;
    status = "searching";
    onUpdate = null;
    detecting = false;
  }

  function isRunning() {
    return !!(wantRun && running);
  }

  function getStats() {
    return { ...stats, status, staleMs: STALE_MS };
  }

  function getSnapshot() {
    return {
      status,
      live: status === "live",
      stale: status === "stale",
      corners: status === "live" ? (smoothCorners || (lastLive && lastLive.corners) || null) : null,
      heldCorners: (status === "live" || status === "stale")
        ? (smoothCorners || (lastLive && lastLive.corners) || null)
        : null
    };
  }

  global.PaperScanner = {
    start,
    stop,
    isRunning,
    getStats,
    getSnapshot
  };
})(typeof window !== "undefined" ? window : globalThis);
