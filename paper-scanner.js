/**
 * 台帳専用カメラスキャナー（Phase A+）
 * - 探索（全画面）と追跡（直前四隅ROI）のハイブリッド
 * - 一時未検出は stale（成功扱いしない）／アンカーは一定時間保持して再追跡
 * - 検出負荷に応じて間隔を自動調整
 * - カメラ終了・裏遷移でループ停止
 * - ?scannerDebug=1 のときだけ計測オーバーレイ
 */
(function (global) {
  "use strict";

  const DEFAULT_ASPECT = 0.8129;
  /** 表示ホールド（成功扱いにはしない） */
  const STALE_MS = 2400;
  /** 連続ミスでアンカー破棄→再探索（手持ちブレで枠が消えないよう長め） */
  const TRACK_LOST_MS = 3600;
  const SMOOTH = 0.28;
  /** 探索ロスト後も最後の枠を薄く残す（厳密ロック不要の安心感） */
  const GHOST_MS = 5000;
  // ライブ映像を優先: 検出は低頻度・低解像度（端末負荷で自動でさらに間引く）
  const INTERVAL_MIN = 160;
  const INTERVAL_MAX = 480;
  const INTERVAL_START = 220;
  /** 追跡中でも定期的に全画面探索して再アンカー */
  const REANCHOR_EVERY = 14;
  const TRACK_MAX_EDGE = 320;
  const SEARCH_MAX_EDGE = 400;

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
  let trackAnchor = null; // { corners, since }
  let ghostCorners = null; // ロスト直後の薄い枠
  let ghostUntil = 0;
  let trackMode = false;
  let framesSinceReanchor = 0;
  let missSince = 0;
  let status = "searching"; // searching | live | stale
  let stats = {
    detects: 0,
    hits: 0,
    misses: 0,
    tracks: 0,
    searches: 0,
    lastDetectMs: 0,
    avgDetectMs: 0,
    detectFps: 0,
    previewFps: 0,
    effFps: 0,
    intervalMs: INTERVAL_START,
    status: "searching",
    mode: "search"
  };
  let detectTimes = [];
  let previewFrameCount = 0;
  let detectFrameCount = 0;
  let fpsWindowStart = 0;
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
    stats.mode = trackMode ? "track" : "search";
    if (detectTimes.length) {
      const sum = detectTimes.reduce((a, b) => a + b, 0);
      stats.avgDetectMs = Math.round(sum / detectTimes.length);
    }
    if (debugEl) {
      debugEl.textContent = [
        `status=${status}`,
        `mode=${stats.mode}`,
        `prev=${stats.previewFps}fps`,
        `det=${stats.detectFps}fps ${stats.lastDetectMs}ms`,
        `avg=${stats.avgDetectMs}ms int=${stats.intervalMs}ms`,
        `hit=${stats.hits}/${stats.detects}`,
        `trk=${stats.tracks} src=${stats.searches}`
      ].join(" · ");
    }
    if (typeof onUpdate === "function") {
      try {
        onUpdate({
          status,
          live: status === "live",
          stale: status === "stale",
          trackMode,
          corners: smoothCorners,
          meta: (lastLive && lastLive.meta) || null,
          stats: { ...stats }
        });
      } catch {}
    }
  }

  function adaptInterval(detectMs) {
    // 重い端末では検出を大きく間引き、映像の滑らかさを優先
    if (detectMs > 120) intervalMs = Math.min(INTERVAL_MAX, intervalMs + 40);
    else if (detectMs > 80) intervalMs = Math.min(INTERVAL_MAX, intervalMs + 24);
    else if (detectMs > 55) intervalMs = Math.min(INTERVAL_MAX, intervalMs + 12);
    else if (detectMs < 25) intervalMs = Math.max(INTERVAL_MIN, intervalMs - 8);
    else if (detectMs < 40) intervalMs = Math.max(INTERVAL_MIN, intervalMs - 4);
  }

  function tickFpsCounters(kind) {
    const t = nowMs();
    if (!fpsWindowStart) fpsWindowStart = t;
    if (kind === "preview") previewFrameCount += 1;
    if (kind === "detect") detectFrameCount += 1;
    const elapsed = t - fpsWindowStart;
    if (elapsed >= 1000) {
      stats.previewFps = Math.round((previewFrameCount * 1000) / elapsed);
      stats.detectFps = Math.round((detectFrameCount * 1000) / elapsed);
      previewFrameCount = 0;
      detectFrameCount = 0;
      fpsWindowStart = t;
    }
  }

  function applyDetectResult(res) {
    const t = nowMs();
    stats.detects += 1;
    stats.lastDetectMs = res && res.elapsedMs != null ? res.elapsedMs : 0;
    detectTimes.push(stats.lastDetectMs);
    if (detectTimes.length > 30) detectTimes.shift();
    adaptInterval(stats.lastDetectMs);
    if (res && res.mode === "track") stats.tracks += 1;
    else stats.searches += 1;

    if (res && res.ok && res.corners && res.corners.length === 4) {
      stats.hits += 1;
      missSince = 0;
      trackMode = true;
      framesSinceReanchor += 1;
      ghostCorners = null;
      ghostUntil = 0;
      lastLive = {
        corners: res.corners,
        t,
        meta: {
          method: res.method,
          areaRatio: res.areaRatio,
          score: res.score,
          fillQuality: res.fillQuality || null,
          frame: res.frame || null
        }
      };
      trackAnchor = { corners: res.corners, since: trackAnchor ? trackAnchor.since : t };
      smoothCorners = smoothCorners
        ? lerpCorners(smoothCorners, res.corners, SMOOTH)
        : res.corners.map(p => [p[0], p[1]]);
      status = "live";
      paintFrame(smoothCorners, "live");
    } else {
      stats.misses += 1;
      if (!missSince) missSince = t;
      const missFor = t - missSince;
      const holdCorners = smoothCorners || (trackAnchor && trackAnchor.corners) || (lastLive && lastLive.corners);
      if (holdCorners && missFor < TRACK_LOST_MS) {
        // アンカーは残して次フレームも追跡。表示は stale（成功扱いしない）
        trackMode = true;
        status = "stale";
        paintFrame(holdCorners, "stale");
      } else {
        if (holdCorners) {
          ghostCorners = holdCorners.map(p => [p[0], p[1]]);
          ghostUntil = t + GHOST_MS;
        }
        trackMode = false;
        trackAnchor = null;
        lastLive = null;
        smoothCorners = null;
        missSince = 0;
        framesSinceReanchor = 0;
        status = "searching";
        if (ghostCorners && nowMs() < ghostUntil) paintFrame(ghostCorners, "stale");
        else {
          ghostCorners = null;
          paintFrame(null, "searching");
        }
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
      const prior = (trackAnchor && trackAnchor.corners)
        || (lastLive && lastLive.corners)
        || smoothCorners
        || null;
      const forceSearch = !trackMode || !prior || framesSinceReanchor >= REANCHOR_EVERY;
      let res;
      if (!forceSearch) {
        res = detect(video, {
          aspect,
          maxEdge: TRACK_MAX_EDGE,
          mode: "track",
          priorCorners: prior
        });
        // 追跡失敗時のみ探索（同フレーム二重検出は負荷が高いので条件付き）
        if (!res || !res.ok) {
          res = detect(video, { aspect, maxEdge: SEARCH_MAX_EDGE, mode: "search" });
          framesSinceReanchor = 0;
        }
      } else {
        res = detect(video, {
          aspect,
          maxEdge: SEARCH_MAX_EDGE,
          mode: "search",
          priorCorners: prior || undefined
        });
        framesSinceReanchor = 0;
      }
      tickFpsCounters("detect");
      applyDetectResult(res || { ok: false, elapsedMs: Math.round(nowMs() - t0) });
    } catch (e) {
      tickFpsCounters("detect");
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
    tickFpsCounters("preview");
    const t = typeof ts === "number" ? ts : nowMs();
    // 枠の追従表示は毎フレーム更新（検出より軽量）
    if (status === "stale" || status === "live") {
      if (missSince && (nowMs() - missSince) >= TRACK_LOST_MS) {
        const hold = smoothCorners || (trackAnchor && trackAnchor.corners) || (lastLive && lastLive.corners);
        if (hold) {
          ghostCorners = hold.map(p => [p[0], p[1]]);
          ghostUntil = nowMs() + GHOST_MS;
        }
        trackMode = false;
        trackAnchor = null;
        lastLive = null;
        smoothCorners = null;
        missSince = 0;
        status = "searching";
        if (ghostCorners) paintFrame(ghostCorners, "stale");
        else paintFrame(null, "searching");
        updateDebug();
      } else if (smoothCorners || (trackAnchor && trackAnchor.corners)) {
        layoutTrackToVideo();
      }
    } else if (status === "searching" && ghostCorners && nowMs() < ghostUntil) {
      layoutTrackToVideo();
    } else if (status === "searching" && ghostCorners && nowMs() >= ghostUntil) {
      ghostCorners = null;
      paintFrame(null, "searching");
    }
    if (detecting) return;
    if (t - lastTickAt < intervalMs) return;
    const before = nowMs();
    runDetect();
    const dt = Math.max(1, nowMs() - before);
    stats.effFps = 1000 / Math.max(intervalMs, dt);
  }

  function bindLifecycle() {
    if (!visibilityHandler) {
      visibilityHandler = () => {
        if (document.visibilityState === "hidden") pauseLoop();
        else if (wantRun) resumeLoop();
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
    trackAnchor = null;
    ghostCorners = null;
    ghostUntil = 0;
    trackMode = false;
    framesSinceReanchor = 0;
    missSince = 0;
    status = "searching";
    stats = {
      detects: 0,
      hits: 0,
      misses: 0,
      tracks: 0,
      searches: 0,
      lastDetectMs: 0,
      avgDetectMs: 0,
      detectFps: 0,
      previewFps: 0,
      effFps: 0,
      intervalMs: INTERVAL_START,
      status: "searching",
      mode: "search"
    };
    detectTimes = [];
    previewFrameCount = 0;
    detectFrameCount = 0;
    fpsWindowStart = 0;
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
    trackAnchor = null;
    ghostCorners = null;
    ghostUntil = 0;
    trackMode = false;
    status = "searching";
    onUpdate = null;
    detecting = false;
  }

  function isRunning() {
    return !!(wantRun && running);
  }

  function getStats() {
    return { ...stats, status, staleMs: STALE_MS, trackLostMs: TRACK_LOST_MS };
  }

  function getSnapshot() {
    const held = smoothCorners
      || (trackAnchor && trackAnchor.corners)
      || (lastLive && lastLive.corners)
      || ghostCorners
      || null;
    return {
      status,
      live: status === "live",
      stale: status === "stale",
      trackMode,
      corners: status === "live" ? held : null,
      // 撮影直後の補正シード用（成功扱いではないが最後に掴んだ位置）
      heldCorners: held,
      meta: (lastLive && lastLive.meta) || null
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
