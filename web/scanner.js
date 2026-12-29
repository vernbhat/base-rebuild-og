// Client-side Clash of Clans Screenshot -> 44x44 Base Scanner & Perspective Warper
// Supports click-to-upload, drag-and-drop, clipboard paste (Cmd+V), 4-corner homography calibration,
// sprite-template matching against local assets/gg/*.webp, confidence review, and live board underlay.
(function () {
  const GRID = 44;
  const CELL_PX = 16; // 44 * 16 = 704x704 warped top-down grid
  const WARP_SZ = GRID * CELL_PX;

  // --- 3x3 Homography (Gaussian elimination) ---
  function solveLinear(A, b) {
    const n = b.length;
    const M = A.map((r, i) => r.slice().concat([b[i]]));
    for (let i = 0; i < n; i++) {
      let maxR = i;
      for (let r = i + 1; r < n; r++) if (Math.abs(M[r][i]) > Math.abs(M[maxR][i])) maxR = r;
      const tmp = M[i]; M[i] = M[maxR]; M[maxR] = tmp;
      const piv = M[i][i];
      if (Math.abs(piv) < 1e-10) return null;
      for (let c = i; c <= n; c++) M[i][c] /= piv;
      for (let r = 0; r < n; r++) {
        if (r === i) continue;
        const f = M[r][i];
        for (let c = i; c <= n; c++) M[r][c] -= f * M[i][c];
      }
    }
    return M.map(r => r[n]);
  }

  // Maps src quad [{x,y} x4] -> dst quad [{x,y} x4]
  function computeHomography(src, dst) {
    const A = [], b = [];
    for (let i = 0; i < 4; i++) {
      const sx = src[i].x, sy = src[i].y;
      const dx = dst[i].x, dy = dst[i].y;
      A.push([sx, sy, 1, 0, 0, 0, -dx * sx, -dx * sy]); b.push(dx);
      A.push([0, 0, 0, sx, sy, 1, -dy * sx, -dy * sy]); b.push(dy);
    }
    const h = solveLinear(A, b);
    if (!h) return null;
    return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
  }

  function applyH(H, x, y) {
    const w = H[6] * x + H[7] * y + H[8];
    return { x: (H[0] * x + H[1] * y + H[2]) / w, y: (H[3] * x + H[4] * y + H[5]) / w };
  }

  // --- Template fingerprint builder from local assets/gg/*.webp (same-origin, zero CORS errors!) ---
  const templateCache = new Map(); // defId -> { sz, grid (8x8 RGB), avgR, avgG, avgB }
  let templatesReady = null;

  function samplePatchStats(imgData, w, h, x0, y0, pw, ph, bins = 6) {
    const out = new Float32Array(bins * bins * 3);
    const cnt = new Float32Array(bins * bins);
    let sumR = 0, sumG = 0, sumB = 0, total = 0;
    const xEnd = Math.min(w, Math.floor(x0 + pw));
    const yEnd = Math.min(h, Math.floor(y0 + ph));
    const xStart = Math.max(0, Math.floor(x0));
    const yStart = Math.max(0, Math.floor(y0));
    for (let y = yStart; y < yEnd; y++) {
      const by = Math.min(bins - 1, Math.floor(((y - y0) / Math.max(1, ph)) * bins));
      for (let x = xStart; x < xEnd; x++) {
        const idx = (y * w + x) * 4;
        const a = imgData[idx + 3];
        if (a < 40) continue;
        const bx = Math.min(bins - 1, Math.floor(((x - x0) / Math.max(1, pw)) * bins));
        const bi = by * bins + bx;
        const r = imgData[idx], g = imgData[idx + 1], b = imgData[idx + 2];
        out[bi * 3] += r; out[bi * 3 + 1] += g; out[bi * 3 + 2] += b;
        cnt[bi]++;
        sumR += r; sumG += g; sumB += b; total++;
      }
    }
    if (!total) return null;
    for (let i = 0; i < bins * bins; i++) {
      if (cnt[i] > 0) {
        out[i * 3] /= cnt[i]; out[i * 3 + 1] /= cnt[i]; out[i * 3 + 2] /= cnt[i];
      }
    }
    return { vec: out, cnt, r: sumR / total, g: sumG / total, b: sumB / total };
  }

  function loadImg(url) {
    return new Promise((res) => {
      const im = new Image();
      im.onload = () => res(im);
      im.onerror = () => res(null);
      im.src = url;
    });
  }

  async function ensureTemplates() {
    if (templatesReady) return templatesReady;
    templatesReady = (async () => {
      const DEFS = window.BUILDING_DEFS || {};
      const SPRITES = window.SPRITES || {};
      const off = document.createElement("canvas");
      const octx = off.getContext("2d", { willReadFrequently: true });
      const tasks = [];
      for (const [defId, d] of Object.entries(DEFS)) {
        if (!d || d.category === "wall" || d.category === "trap") continue;
        const list = SPRITES[defId];
        if (!list || !list.length) continue;
        const url = list[list.length - 1].url;
        if (!url.startsWith("assets/")) continue; // local only (guaranteed CORS-clean)
        tasks.push((async () => {
          const im = await loadImg(url);
          if (!im) return;
          const sz = d.size;
          // Project the upright isometric sprite into the EXACT same 45-degree top-down square frame
          // as warpToGridCanvas() so template patches actually match the warped screenshot!
          const tw = 36, th = 36;
          off.width = tw; off.height = th;
          octx.clearRect(0, 0, tw, th);
          octx.save();
          octx.translate(tw / 2, th / 2);
          octx.rotate(Math.PI / 4);
          octx.scale(0.86, 1.05);
          octx.drawImage(im, -tw / 2, -th / 2, tw, th);
          octx.restore();
          const data = octx.getImageData(0, 0, tw, th).data;
          const stats = samplePatchStats(data, tw, th, 0, 0, tw, th, 4);
          if (stats) templateCache.set(defId, { defId, sz, stats });
        })());
      }
      await Promise.all(tasks);
      return templateCache;
    })();
    return templatesReady;
  }

  // Color distance (HSV-weighted RGB for scenery-tolerant matching)
  function colorDist(r1, g1, b1, r2, g2, b2) {
    const dr = r1 - r2, dg = g1 - g2, db = b1 - b2;
    return Math.sqrt(dr * dr * 0.30 + dg * dg * 0.59 + db * db * 0.11);
  }

  // --- Warp screenshot into top-down 44x44 canvas using bilinear sampling + H ---
  function warpToGridCanvas(img, corners) {
    const srcC = document.createElement("canvas");
    // Cap working screenshot resolution for snappy 60fps interaction
    const maxDim = 1100;
    const sc = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
    srcC.width = Math.round(img.naturalWidth * sc);
    srcC.height = Math.round(img.naturalHeight * sc);
    const sctx = srcC.getContext("2d", { willReadFrequently: true });
    sctx.drawImage(img, 0, 0, srcC.width, srcC.height);
    const srcData = sctx.getImageData(0, 0, srcC.width, srcC.height).data;

    // corners: [Top(0,0), Right(44,0), Bottom(44,44), Left(0,44)] in normalized [0..1]
    const dstQuad = [
      { x: 0, y: 0 }, { x: WARP_SZ, y: 0 },
      { x: WARP_SZ, y: WARP_SZ }, { x: 0, y: WARP_SZ }
    ];
    const srcQuad = corners.map(c => ({ x: c.x * srcC.width, y: c.y * srcC.height }));
    const Hinv = computeHomography(dstQuad, srcQuad);
    if (!Hinv) return null;

    const outC = document.createElement("canvas");
    outC.width = WARP_SZ; outC.height = WARP_SZ;
    const octx = outC.getContext("2d", { willReadFrequently: true });
    const outImg = octx.createImageData(WARP_SZ, WARP_SZ);
    const out = outImg.data;
    const inFrame = new Uint8Array(WARP_SZ * WARP_SZ);
    const sw = srcC.width, sh = srcC.height;

    const isLandscape = img.naturalWidth / Math.max(1, img.naturalHeight) > 1.25;
    const hudTopY = Math.round(sh * 0.09);
    const hudBotY = Math.round(sh * (isLandscape ? 0.72 : 0.92));

    for (let y = 0; y < WARP_SZ; y++) {
      for (let x = 0; x < WARP_SZ; x++) {
        const p = applyH(Hinv, x, y);
        const ix = Math.round(p.x), iy = Math.round(p.y);
        const oi = (y * WARP_SZ + x) * 4;
        if (ix >= 0 && iy >= 0 && ix < sw && iy < sh) {
          const si = (iy * sw + ix) * 4;
          out[oi] = srcData[si]; out[oi + 1] = srcData[si + 1];
          out[oi + 2] = srcData[si + 2]; out[oi + 3] = 255;
          // Exclude top timer/loot HUD & bottom troop bar from building/wall scanning (still visible in underlay!)
          if (iy >= hudTopY && iy <= hudBotY) {
            inFrame[y * WARP_SZ + x] = 1;
          }
        } else {
          // Out-of-frame (trimmed screenshot part) stays transparent/masked so scanner skips it cleanly!
          out[oi] = 18; out[oi + 1] = 22; out[oi + 2] = 34; out[oi + 3] = 0;
        }
      }
    }
    octx.putImageData(outImg, 0, 0);
    return { canvas: outC, data: out, inFrame };
  }

  // --- Auto-Align: detect Clash of Clans 4:3 isometric wall/grid diamond (reconstructs trimmed corners!) ---
  function autoAlignCorners(img) {
    const W = 320;
    const H = Math.max(120, Math.round(W * (img.naturalHeight / img.naturalWidth)));
    const c = document.createElement("canvas");
    c.width = W; c.height = H;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, W, H);
    const px = ctx.getImageData(0, 0, W, H).data;

    // Grayscale buffer
    const gray = new Float32Array(W * H);
    for (let i = 0; i < W * H; i++) {
      gray[i] = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2];
    }

    // Ignore typical top loot/timer HUD (top 8%) and bottom troop bar (bottom 27% when landscape)
    const isLandscape = img.naturalWidth / img.naturalHeight > 1.25;
    const yMin = Math.floor(H * 0.08);
    const yMax = Math.floor(H * (isLandscape ? 0.72 : 0.90));
    const xMin = Math.floor(W * 0.02);
    const xMax = Math.floor(W * 0.98);

    // Classic Clash of Clans isometric slope: dy / dx = ±0.75 (normal angle ±36.87°)
    const k = 0.75;
    // Project edge pixels onto perpendicular axes:
    //   pPos = y - k * x  (lines sloping +k, i.e. TL & BR diamond edges)
    //   pNeg = y + k * x  (lines sloping -k, i.e. TR & BL diamond edges)
    const posVals = [], negVals = [];
    for (let y = yMin; y < yMax; y++) {
      for (let x = xMin; x < xMax; x++) {
        const idx = y * W + x;
        const gx = (gray[idx + 1] - gray[idx - 1]) * 0.5;
        const gy = (gray[idx + W] - gray[idx - W]) * 0.5;
        const mag = Math.hypot(gx, gy);
        if (mag < 26) continue;
        // Edge tangent angle is perpendicular to gradient (gx, gy)
        const absRatio = Math.abs(gx) / Math.max(1e-3, Math.abs(gy));
        // For edge slope ±0.75, |gx / gy| ≈ 0.75 (tolerance 0.56..0.98)
        if (absRatio < 0.56 || absRatio > 0.98) continue;
        // Opposite sign test separates +k vs -k lines cleanly
        if ((gx * gy) < 0) posVals.push(y - k * x);
        else negVals.push(y + k * x);
      }
    }
    if (posVals.length < 100 || negVals.length < 100) return null;
    posVals.sort((a, b) => a - b);
    negVals.sort((a, b) => a - b);
    const q = (arr, frac) => arr[Math.min(arr.length - 1, Math.max(0, Math.floor(arr.length * frac)))];

    // Robust outer quantiles trim stray background noise & reconstruct trimmed corners naturally!
    // In screen coords (y down): +k slopes down-right (TR & BL edges), -k slopes up-right (TL & BR edges).
    const cTR = q(posVals, 0.03);
    const cBL = q(posVals, 0.97);
    const cTL = q(negVals, 0.03);
    const cBR = q(negVals, 0.97);

    // Intersect the 4 diamond lines:
    //   y =  k*x + cP  and  y = -k*x + cN  =>  x = (cN - cP) / (2k),  y = (cN + cP) / 2
    const hit = (cP, cN) => ({
      x: ((cN - cP) / (2 * k)) / W,
      y: ((cN + cP) / 2) / H
    });
    const T = hit(cTR, cTL);
    const R = hit(cTR, cBR);
    const B = hit(cBL, cBR);
    const L = hit(cBL, cTL);

    // Sanity check: valid diamond orientation & reasonable span
    const spanX = R.x - L.x;
    const spanY = B.y - T.y;
    if (spanX < 0.35 || spanX > 1.55 || spanY < 0.35 || spanY > 1.65) return null;
    // Enforce exact Clash of Clans 4:3 symmetry (using horizontal span as primary anchor on landscape)
    const cx = (L.x + R.x) / 2;
    const cy = (L.y + R.y) / 2;
    const imgAspect = img.naturalWidth / Math.max(1, img.naturalHeight); // W / H
    const hwPx = ((R.x - L.x) / 2) * img.naturalWidth;
    const hhPx = hwPx * 0.75;
    const Tsym = { x: cx, y: cy - hhPx / img.naturalHeight };
    const Bsym = { x: cx, y: cy + hhPx / img.naturalHeight };
    const Lsym = { x: cx - hwPx / img.naturalWidth, y: cy };
    const Rsym = { x: cx + hwPx / img.naturalWidth, y: cy };
    void imgAspect;
    return [Tsym, Rsym, Bsym, Lsym];
  }

  // --- Detect buildings & walls inside warped 44x44 image ---
  async function scanWarpedBase(warped, opts = {}) {
    await ensureTemplates();
    const { sensitivity = 0.55, includeWalls = true, th = 19 } = opts;
    const DEFS = window.BUILDING_DEFS || {};
    const maxMap = (window.getMaxCountsForTH && window.getMaxCountsForTH(th)) || {};
    const data = warped.data;

    // 1. Compute per-tile RGB mean & internal luminance std (skipping trimmed out-of-frame pixels!)
    const inFrame = warped.inFrame;
    const tileInFrame = new Uint8Array(GRID * GRID);
    const tR = new Float32Array(GRID * GRID);
    const tG = new Float32Array(GRID * GRID);
    const tB = new Float32Array(GRID * GRID);
    const tStd = new Float32Array(GRID * GRID);
    const samplesR = [], samplesG = [], samplesB = [];

    for (let gy = 0; gy < GRID; gy++) {
      for (let gx = 0; gx < GRID; gx++) {
        let sr = 0, sg = 0, sb = 0, sl = 0, sl2 = 0, k = 0;
        const y0 = gy * CELL_PX + 2, x0 = gx * CELL_PX + 2;
        for (let dy = 0; dy < CELL_PX - 4; dy++) {
          const row = (y0 + dy) * WARP_SZ;
          for (let dx = 0; dx < CELL_PX - 4; dx++) {
            const pIdx = row + x0 + dx;
            if (inFrame && !inFrame[pIdx]) continue;
            const idx = pIdx * 4;
            const r = data[idx], g = data[idx + 1], b = data[idx + 2];
            const l = 0.3 * r + 0.59 * g + 0.11 * b;
            sr += r; sg += g; sb += b; sl += l; sl2 += l * l; k++;
          }
        }
        const i = gy * GRID + gx;
        if (k < 24) continue; // trimmed / out-of-frame tile — leave blank so user can add it later!
        tileInFrame[i] = 1;
        tR[i] = sr / k; tG[i] = sg / k; tB[i] = sb / k;
        const meanL = sl / k;
        tStd[i] = Math.sqrt(Math.max(0, sl2 / k - meanL * meanL));
        if (tStd[i] < 16) { samplesR.push(tR[i]); samplesG.push(tG[i]); samplesB.push(tB[i]); }
      }
    }
    const median = (arr, fb) => {
      if (!arr.length) return fb;
      const s = arr.slice().sort((a, b) => a - b);
      return s[s.length >> 1];
    };
    const bgR = median(samplesR, 40), bgG = median(samplesG, 55), bgB = median(samplesB, 42);

    // 2. Foreground occupancy score per tile (works across dark, green, volcano, gothic & Goofy Goblins sceneries!)
    const occScore = new Float32Array(GRID * GRID);
    const thr = 28 - sensitivity * 16; // higher sensitivity -> lower threshold
    const isFg = new Uint8Array(GRID * GRID);
    for (let i = 0; i < GRID * GRID; i++) {
      if (!tileInFrame[i]) continue;
      const cd = colorDist(tR[i], tG[i], tB[i], bgR, bgG, bgB);
      occScore[i] = cd * 0.72 + tStd[i] * 1.15;
      if (occScore[i] >= thr) isFg[i] = 1;
    }

    // 3. Multi-size template matching (4x4 -> 3x3 -> 2x2) with count caps
    const used = new Uint8Array(GRID * GRID);
    const placedCounts = {};
    const detections = []; // { defId, x, y, size, conf }

    const templates = Array.from(templateCache.values());
    const matchSlot = (gx, gy, sz, tpl) => {
      const st = samplePatchStats(
        data, WARP_SZ, WARP_SZ,
        gx * CELL_PX, gy * CELL_PX, sz * CELL_PX, sz * CELL_PX, 4
      );
      if (!st) return 0;
      const cd = colorDist(st.r, st.g, st.b, tpl.stats.r, tpl.stats.g, tpl.stats.b);
      let patchDiff = 0, pCnt = 0;
      for (let i = 0; i < 16; i++) {
        if (tpl.stats.cnt[i] <= 0) continue;
        patchDiff += colorDist(
          st.vec[i * 3], st.vec[i * 3 + 1], st.vec[i * 3 + 2],
          tpl.stats.vec[i * 3], tpl.stats.vec[i * 3 + 1], tpl.stats.vec[i * 3 + 2]
        );
        pCnt++;
      }
      const pAvg = pCnt ? patchDiff / pCnt : 120;
      return Math.max(0, 1 - (cd * 0.35 + pAvg * 0.65) / 145);
    };

    for (const sz of [4, 3, 2]) {
      const tpls = templates.filter(t => t.sz === sz && (maxMap[t.defId] ?? 99) > 0);
      if (!tpls.length) continue;
      // Score every dense foreground window of size sz x sz
      const windows = [];
      for (let y = 0; y <= GRID - sz; y++) {
        for (let x = 0; x <= GRID - sz; x++) {
          let fgCnt = 0;
          for (let dy = 0; dy < sz; dy++)
            for (let dx = 0; dx < sz; dx++)
              fgCnt += isFg[(y + dy) * GRID + (x + dx)];
          const frac = fgCnt / (sz * sz);
          if (frac < (sz === 4 ? 0.62 : 0.68)) continue;
          let bestT = null, bestS = -1;
          for (const t of tpls) {
            const s = matchSlot(x, y, sz, t);
            if (s > bestS) { bestS = s; bestT = t; }
          }
          if (bestT && bestS >= (0.36 - sensitivity * 0.10)) {
            windows.push({ x, y, sz, defId: bestT.defId, conf: bestS * (0.7 + 0.3 * frac) });
          }
        }
      }
      windows.sort((a, b) => b.conf - a.conf);
      for (const w of windows) {
        const cap = maxMap[w.defId] ?? 99;
        if ((placedCounts[w.defId] || 0) >= cap) continue;
        let overlap = false;
        for (let dy = 0; dy < w.sz && !overlap; dy++)
          for (let dx = 0; dx < w.sz && !overlap; dx++)
            if (used[(w.y + dy) * GRID + (w.x + dx)]) overlap = true;
        if (overlap) continue;
        for (let dy = 0; dy < w.sz; dy++)
          for (let dx = 0; dx < w.sz; dx++)
            used[(w.y + dy) * GRID + (w.x + dx)] = 1;
        placedCounts[w.defId] = (placedCounts[w.defId] || 0) + 1;
        detections.push({ defId: w.defId, x: w.x, y: w.y, size: w.sz, conf: w.conf });
      }
    }

    // 4. Connected 1x1 wall detector on remaining foreground tiles
    if (includeWalls) {
      const wallCap = maxMap["wall"] ?? 350;
      let wallsPlaced = 0;
      // Score remaining fg tiles that form linear/corner runs
      const wCands = [];
      for (let y = 0; y < GRID; y++) {
        for (let x = 0; x < GRID; x++) {
          const i = y * GRID + x;
          if (used[i] || !isFg[i]) continue;
          const n4 =
            (x > 0 && isFg[i - 1] && !used[i - 1] ? 1 : 0) +
            (x < GRID - 1 && isFg[i + 1] && !used[i + 1] ? 1 : 0) +
            (y > 0 && isFg[i - GRID] && !used[i - GRID] ? 1 : 0) +
            (y < GRID - 1 && isFg[i + GRID] && !used[i + GRID] ? 1 : 0);
          if (n4 >= 1) wCands.push({ x, y, score: occScore[i] + n4 * 14 });
        }
      }
      wCands.sort((a, b) => b.score - a.score);
      for (const wc of wCands) {
        if (wallsPlaced >= wallCap) break;
        used[wc.y * GRID + wc.x] = 1;
        detections.push({ defId: "wall", x: wc.x, y: wc.y, size: 1, conf: 0.65 });
        wallsPlaced++;
      }
    }

    return detections;
  }

  // --- UI wiring ---
  const modal = document.getElementById("modalScreenshot");
  if (!modal) return;
  const dropZone = document.getElementById("ssDropZone");
  const fileInput = document.getElementById("ssFileInput");
  const editorWrap = document.getElementById("ssEditorWrap");
  const ssCanvas = document.getElementById("ssCanvas");
  const sctx = ssCanvas.getContext("2d");
  const btnScan = document.getElementById("btnSsScan");
  const btnApply = document.getElementById("btnSsApply");
  const btnUnderlay = document.getElementById("btnSsUnderlay");
  const btnAutoAlign = document.getElementById("btnSsAutoAlign");
  const btnFromLR = document.getElementById("btnSsFromLR");
  const btnFromTB = document.getElementById("btnSsFromTB");
  const btnReset = document.getElementById("btnSsResetCorners");
  const btnChangeImg = document.getElementById("btnSsChangeImg");
  const btnToggleAdjust = document.getElementById("btnSsToggleAdjust");
  const advWrap = document.getElementById("ssAdvancedWrap");
  const sensInput = document.getElementById("ssSensitivity");
  const sensVal = document.getElementById("ssSensVal");
  const chkLock43 = document.getElementById("ssLock43");
  const chkWalls = document.getElementById("ssIncludeWalls");
  const chkKeepUnder = document.getElementById("ssKeepUnderlay");
  const summaryEl = document.getElementById("ssSummary");
  const statusEl = document.getElementById("ssStatus");

  let curImg = null;
  let corners = null; // [Top, Right, Bottom, Left] normalized 0..1
  let draggingCorner = -1;
  let lastDetections = [];
  let lastWarped = null;
  let showCorners = false;

  function resetModalState() {
    curImg = null;
    corners = null;
    draggingCorner = -1;
    lastDetections = [];
    lastWarped = null;
    showCorners = false;
    if (fileInput) fileInput.value = "";
    if (advWrap) advWrap.style.display = "none";
    if (btnToggleAdjust) btnToggleAdjust.textContent = "Adjust Corners";
    ssCanvas.style.cursor = "default";
    ssCanvas.width = 1;
    ssCanvas.height = 1;
    dropZone.style.display = "block";
    editorWrap.style.display = "none";
    summaryEl.innerHTML = "";
    statusEl.textContent = "";
    btnApply.disabled = true;
  }

  function openScreenshotModal() {
    const go = () => {
      resetModalState();
      modal.classList.add("open");
    };
    if (window.BASE_APP && window.BASE_APP.confirmUnsaved) {
      window.BASE_APP.confirmUnsaved("importing a screenshot", go);
    } else {
      go();
    }
  }

  function defaultCorners() {
    return [
      { x: 0.50, y: 0.08 }, // Top (0,0)
      { x: 0.88, y: 0.50 }, // Right (44,0)
      { x: 0.50, y: 0.92 }, // Bottom (44,44)
      { x: 0.12, y: 0.50 }  // Left (0,44)
    ];
  }

  // Mapping between normalized screenshot coords (0..1) and padded canvas coords (allows dragging trimmed corners outside image!)
  let viewTransform = { ox: 0, oy: 0, imgW: 1, imgH: 1 };

  function drawPreview() {
    if (!curImg) return;
    const maxW = 720, maxH = 440;
    // Compute padding margin if any reconstructed corner sits outside [0..1]
    let minX = 0, maxX = 1, minY = 0, maxY = 1;
    if (corners) {
      for (const c of corners) {
        if (c.x < minX) minX = c.x;
        if (c.x > maxX) maxX = c.x;
        if (c.y < minY) minY = c.y;
        if (c.y > maxY) maxY = c.y;
      }
      minX -= 0.04; maxX += 0.04; minY -= 0.05; maxY += 0.05;
    }
    const spanW = maxX - minX, spanH = maxY - minY;
    const sc = Math.min(maxW / (curImg.naturalWidth * spanW), maxH / (curImg.naturalHeight * spanH));
    const imgW = Math.round(curImg.naturalWidth * sc);
    const imgH = Math.round(curImg.naturalHeight * sc);
    const cw = Math.max(160, Math.round(imgW * spanW));
    const ch = Math.max(120, Math.round(imgH * spanH));
    const ox = Math.round(-minX * imgW);
    const oy = Math.round(-minY * imgH);
    viewTransform = { ox, oy, imgW, imgH };

    ssCanvas.width = cw;
    ssCanvas.height = ch;
    sctx.fillStyle = "#0b101d";
    sctx.fillRect(0, 0, cw, ch);
    sctx.drawImage(curImg, ox, oy, imgW, imgH);
    sctx.strokeStyle = "rgba(148,163,184,0.35)";
    sctx.lineWidth = 1;
    sctx.strokeRect(ox, oy, imgW, imgH);

    const toPx = (c) => ({ x: ox + c.x * imgW, y: oy + c.y * imgH });

    // Draw perspective 44x44 grid lines (extends smoothly into trimmed areas!)
    const srcQuad = [{ x: 0, y: 0 }, { x: GRID, y: 0 }, { x: GRID, y: GRID }, { x: 0, y: GRID }];
    const dstQuad = corners.map(toPx);
    const H = computeHomography(srcQuad, dstQuad);
    if (H) {
      sctx.save();
      sctx.strokeStyle = "rgba(56, 189, 248, 0.35)";
      sctx.lineWidth = 1;
      sctx.beginPath();
      for (let i = 0; i <= GRID; i += 4) {
        const a = applyH(H, i, 0), b = applyH(H, i, GRID);
        sctx.moveTo(a.x, a.y); sctx.lineTo(b.x, b.y);
        const c = applyH(H, 0, i), d = applyH(H, GRID, i);
        sctx.moveTo(c.x, c.y); sctx.lineTo(d.x, d.y);
      }
      sctx.stroke();

      // Outer bright cyan diamond border
      sctx.strokeStyle = "#38bdf8";
      sctx.lineWidth = 2;
      sctx.beginPath();
      sctx.moveTo(dstQuad[0].x, dstQuad[0].y);
      for (let i = 1; i < 4; i++) sctx.lineTo(dstQuad[i].x, dstQuad[i].y);
      sctx.closePath();
      sctx.stroke();

      // Review overlay of detected buildings & walls!
      for (const det of lastDetections) {
        const p0 = applyH(H, det.x, det.y);
        const p1 = applyH(H, det.x + det.size, det.y);
        const p2 = applyH(H, det.x + det.size, det.y + det.size);
        const p3 = applyH(H, det.x, det.y + det.size);
        const isWall = det.defId === "wall";
        sctx.fillStyle = isWall ? "rgba(168,85,247,0.34)" : det.conf >= 0.55 ? "rgba(16,185,129,0.30)" : "rgba(245,158,11,0.32)";
        sctx.strokeStyle = isWall ? "#c084fc" : det.conf >= 0.55 ? "#34d399" : "#fbbf24";
        sctx.lineWidth = isWall ? 0.8 : 1.5;
        sctx.beginPath();
        sctx.moveTo(p0.x, p0.y); sctx.lineTo(p1.x, p1.y);
        sctx.lineTo(p2.x, p2.y); sctx.lineTo(p3.x, p3.y);
        sctx.closePath();
        sctx.fill();
        sctx.stroke();
        if (!isWall && window.BUILDING_DEFS && window.BUILDING_DEFS[det.defId]) {
          const mx = (p0.x + p2.x) / 2, my = (p0.y + p2.y) / 2;
          sctx.fillStyle = "#fff";
          sctx.font = "700 9px sans-serif";
          sctx.textAlign = "center";
          sctx.textBaseline = "middle";
          sctx.fillText(window.BUILDING_DEFS[det.defId].abbr || "", mx, my);
        }
      }
      sctx.restore();
    }

    // Draggable corner handles (shown ONLY when Adjust Corners is expanded!)
    if (showCorners) {
      const labels = ["T", "R", "B", "L"];
      for (let i = 0; i < 4; i++) {
        const pt = toPx(corners[i]);
        const px = pt.x, py = pt.y;
        const outOfFrame = corners[i].x < 0 || corners[i].x > 1 || corners[i].y < 0 || corners[i].y > 1;
        sctx.fillStyle = outOfFrame ? "#f59e0b" : "#0ea5e9";
        sctx.strokeStyle = "#fff";
        sctx.lineWidth = 2;
        sctx.beginPath();
        sctx.arc(px, py, 10, 0, Math.PI * 2);
        sctx.fill();
        sctx.stroke();
        sctx.fillStyle = "#fff";
        sctx.font = "800 10px sans-serif";
        sctx.textAlign = "center";
        sctx.textBaseline = "middle";
        sctx.fillText(labels[i], px, py);
      }
    }
  }

  // Simple exact Clash of Clans 4:3 rhombus geometry helpers!
  function solveTBfromLR(cs, iw, ih) {
    const lx = cs[3].x * iw, ly = cs[3].y * ih;
    const rx = cs[1].x * iw, ry = cs[1].y * ih;
    const cx = (lx + rx) / 2, cy = (ly + ry) / 2;
    const hw = Math.max(20, Math.hypot(rx - lx, ry - ly) / 2);
    const hh = hw * 0.75; // exact CoC 4:3 ratio!
    // Perpendicular unit vector pointing down from L->R vector (handles slight screenshot tilt too!)
    const dx = rx - lx, dy = ry - ly;
    const len = Math.max(1e-6, Math.hypot(dx, dy));
    const nx = -dy / len, ny = dx / len;
    const sign = ny >= 0 ? 1 : -1;
    const ux = nx * sign, uy = ny * sign;
    return [
      { x: (cx - ux * hh) / iw, y: (cy - uy * hh) / ih }, // T
      cs[1],                                              // R
      { x: (cx + ux * hh) / iw, y: (cy + uy * hh) / ih }, // B
      cs[3]                                               // L
    ];
  }
  function solveLRfromTB(cs, iw, ih) {
    const tx = cs[0].x * iw, ty = cs[0].y * ih;
    const bx = cs[2].x * iw, by = cs[2].y * ih;
    const cx = (tx + bx) / 2, cy = (ty + by) / 2;
    const hh = Math.max(15, Math.hypot(bx - tx, by - ty) / 2);
    const hw = hh / 0.75; // exact CoC 4:3 ratio!
    const dx = bx - tx, dy = by - ty;
    const len = Math.max(1e-6, Math.hypot(dx, dy));
    const nx = dy / len, ny = -dx / len;
    const sign = nx >= 0 ? 1 : -1;
    const ux = nx * sign, uy = ny * sign;
    return [
      cs[0],                                              // T
      { x: (cx + ux * hw) / iw, y: (cy + uy * hw) / ih }, // R
      cs[2],                                              // B
      { x: (cx - ux * hw) / iw, y: (cy - uy * hw) / ih }  // L
    ];
  }

  async function fetchAutoAlign(img) {
    try {
      const tmpC = document.createElement("canvas");
      const sc = Math.min(1, 960 / Math.max(img.naturalWidth, img.naturalHeight));
      tmpC.width = Math.round(img.naturalWidth * sc);
      tmpC.height = Math.round(img.naturalHeight * sc);
      tmpC.getContext("2d").drawImage(img, 0, 0, tmpC.width, tmpC.height);
      const resp = await fetch("/api/align", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ image: tmpC.toDataURL("image/jpeg", 0.85) })
      });
      if (resp.ok) {
        const data = await resp.json();
        if (Array.isArray(data.corners) && data.corners.length === 4) {
          return { corners: data.corners, backend: true };
        }
      }
    } catch (_) {}
    const fb = autoAlignCorners(img);
    return fb ? { corners: fb, backend: false } : null;
  }

  function handleImage(fileOrBlob) {
    if (!fileOrBlob || !fileOrBlob.type.startsWith("image/")) return;
    const url = URL.createObjectURL(fileOrBlob);
    const im = new Image();
    im.onload = async () => {
      curImg = im;
      corners = solveTBfromLR(defaultCorners(), im.naturalWidth, im.naturalHeight);
      lastDetections = [];
      lastWarped = null;
      showCorners = false;
      if (advWrap) advWrap.style.display = "none";
      if (btnToggleAdjust) btnToggleAdjust.textContent = "Adjust Corners";
      ssCanvas.style.cursor = "default";
      dropZone.style.display = "none";
      editorWrap.style.display = "block";
      btnApply.disabled = true;
      summaryEl.innerHTML = "";
      statusEl.textContent = "Auto-detecting village grid & scanning buildings…";
      drawPreview();
      URL.revokeObjectURL(url);
      // Goofy Goblins-style one-shot flow: auto-align THEN immediately scan!
      const res = await fetchAutoAlign(im);
      if (curImg !== im) return;
      if (res && res.corners) {
        corners = res.corners;
        drawPreview();
      }
      await runScan();
    };
    im.src = url;
  }

  async function runScan() {
    if (!curImg || !corners) return [];
    statusEl.textContent = "Reading 44×44 layout with OpenCV…";
    if (btnScan) btnScan.disabled = true;
    btnApply.disabled = true;
    try {
      await new Promise(r => setTimeout(r, 20));
      lastWarped = warpToGridCanvas(curImg, corners);

      const tmpC = document.createElement("canvas");
      const sc = Math.min(1, 1280 / Math.max(curImg.naturalWidth, curImg.naturalHeight));
      tmpC.width = Math.round(curImg.naturalWidth * sc);
      tmpC.height = Math.round(curImg.naturalHeight * sc);
      tmpC.getContext("2d").drawImage(curImg, 0, 0, tmpC.width, tmpC.height);
      const imgDataUrl = tmpC.toDataURL("image/jpeg", 0.92);
      const sens = Number(sensInput.value) / 100;
      const thr = Math.max(0.38, Math.min(0.64, 0.68 - sens * 0.34));
      let resp;
      try {
        resp = await fetch("/api/scan", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            image: imgDataUrl,
            corners,
            threshold: thr,
            includeWalls: chkWalls.checked
          })
        });
      } catch (netErr) {
        statusEl.textContent = "Cannot reach local OpenCV /api/scan server — make sure web_server.py is running on port 8765 and hard-refresh (⌘⇧R).";
        return [];
      }
      if (!resp.ok) {
        let detail = `HTTP ${resp.status}`;
        try {
          const errJson = await resp.json();
          if (errJson && errJson.error) detail += `: ${errJson.error}`;
        } catch (_) {}
        statusEl.textContent = `OpenCV scan failed (${detail}). Restart web_server.py and try again.`;
        return [];
      }
      const data = await resp.json();
      lastDetections = (data.detections || []).map(d => ({
        defId: d.defId,
        x: d.x,
        y: d.y,
        size: d.size,
        conf: d.score,
        mode: d.mode
      }));

      const counts = {};
      let bCnt = 0, wCnt = 0;
      for (const d of lastDetections) {
        counts[d.defId] = (counts[d.defId] || 0) + 1;
        if (d.defId === "wall") wCnt++; else bCnt++;
      }
      const eng = data.engine ? ` (${data.engine})` : "";
      statusEl.textContent = lastDetections.length
        ? `Ready${eng}: ${bCnt} buildings${wCnt ? ` + ${wCnt} walls` : ""} detected. Click Replace Base on Board to load it.`
        : "0 buildings detected — click Adjust Corners to align the grid edges if the image is heavily cropped.";
      const DEFS = window.BUILDING_DEFS || {};
      summaryEl.innerHTML = Object.entries(counts)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 14)
        .map(([id, k]) => `<span class="ss-chip">${(DEFS[id] && DEFS[id].name) || id}: <strong>${k}</strong></span>`)
        .join("");
      btnApply.disabled = !lastDetections.length;
      drawPreview();
      return lastDetections;
    } catch (err) {
      console.error("Screenshot scan error:", err);
      statusEl.textContent = `Scan error: ${err && err.message ? err.message : err}`;
      return [];
    } finally {
      if (btnScan) btnScan.disabled = false;
    }
  }

  // Open/close triggers (always check unsaved changes + reset previous screenshot!)
  const openBtn = document.getElementById("btnImportImage");
  if (openBtn) openBtn.onclick = openScreenshotModal;
  const openBtn2 = document.getElementById("btnLoadModalScreenshot");
  if (openBtn2) openBtn2.onclick = () => {
    document.getElementById("modalLoad").classList.remove("open");
    openScreenshotModal();
  };
  if (btnChangeImg) btnChangeImg.onclick = () => { resetModalState(); };
  if (btnToggleAdjust) btnToggleAdjust.onclick = () => {
    showCorners = !showCorners;
    if (advWrap) advWrap.style.display = showCorners ? "block" : "none";
    btnToggleAdjust.textContent = showCorners ? "Hide Corners" : "Adjust Corners";
    ssCanvas.style.cursor = showCorners ? "crosshair" : "default";
    drawPreview();
  };

  dropZone.onclick = () => fileInput.click();
  fileInput.onchange = () => { if (fileInput.files[0]) handleImage(fileInput.files[0]); };
  dropZone.ondragover = (e) => { e.preventDefault(); dropZone.classList.add("dragover"); };
  dropZone.ondragleave = () => dropZone.classList.remove("dragover");
  dropZone.ondrop = (e) => {
    e.preventDefault();
    dropZone.classList.remove("dragover");
    if (e.dataTransfer.files[0]) handleImage(e.dataTransfer.files[0]);
  };
  // Clipboard paste (Cmd+V / Ctrl+V) when modal is open!
  window.addEventListener("paste", (e) => {
    if (!modal.classList.contains("open")) return;
    const items = (e.clipboardData && e.clipboardData.items) || [];
    for (const it of items) {
      if (it.type.startsWith("image/")) {
        handleImage(it.getAsFile());
        break;
      }
    }
  });

  // Corner handle dragging (only active when Adjust Corners is open!)
  ssCanvas.addEventListener("mousedown", (e) => {
    if (!corners || !showCorners) return;
    const rect = ssCanvas.getBoundingClientRect();
    const scaleX = ssCanvas.width / rect.width;
    const scaleY = ssCanvas.height / rect.height;
    const mx = ((e.clientX - rect.left) * scaleX - viewTransform.ox) / viewTransform.imgW;
    const my = ((e.clientY - rect.top) * scaleY - viewTransform.oy) / viewTransform.imgH;
    let best = -1, bd = 0.07;
    for (let i = 0; i < 4; i++) {
      const d = Math.hypot(mx - corners[i].x, my - corners[i].y);
      if (d < bd) { bd = d; best = i; }
    }
    draggingCorner = best;
  });
  window.addEventListener("mousemove", (e) => {
    if (draggingCorner < 0 || !corners) return;
    const rect = ssCanvas.getBoundingClientRect();
    const scaleX = ssCanvas.width / rect.width;
    const scaleY = ssCanvas.height / rect.height;
    const nx = ((e.clientX - rect.left) * scaleX - viewTransform.ox) / viewTransform.imgW;
    const ny = ((e.clientY - rect.top) * scaleY - viewTransform.oy) / viewTransform.imgH;
    corners[draggingCorner].x = Math.max(-0.45, Math.min(1.45, nx));
    corners[draggingCorner].y = Math.max(-0.45, Math.min(1.45, ny));
    // Live 4:3 opposite-corner solver! Drag L/R -> auto-calculates T/B; drag T/B -> auto-calculates L/R.
    if (chkLock43 && chkLock43.checked && curImg) {
      if (draggingCorner === 1 || draggingCorner === 3) {
        corners = solveTBfromLR(corners, curImg.naturalWidth, curImg.naturalHeight);
      } else {
        corners = solveLRfromTB(corners, curImg.naturalWidth, curImg.naturalHeight);
      }
    }
    lastDetections = [];
    drawPreview();
  });
  window.addEventListener("mouseup", () => { draggingCorner = -1; });

  sensInput.oninput = () => { sensVal.textContent = `${sensInput.value}%`; };
  if (btnAutoAlign) btnAutoAlign.onclick = async () => {
    if (!curImg) return;
    statusEl.textContent = "Running OpenCV Hough 4:3 auto-align…";
    const res = await fetchAutoAlign(curImg);
    if (res && res.corners) {
      corners = res.corners;
      lastDetections = [];
      const cropped = corners.filter(c => c.x < 0 || c.x > 1 || c.y < 0 || c.y > 1).length;
      statusEl.textContent = `${res.backend ? "OpenCV auto-aligned" : "Auto-aligned"} 4:3 diamond${cropped ? ` (${cropped} trimmed corner${cropped > 1 ? "s" : ""} in amber)` : ""}.`;
    } else {
      statusEl.textContent = "Could not auto-detect diagonal walls — place L+R (or T+B) and click T/B from L+R.";
    }
    drawPreview();
  };
  if (btnFromLR) btnFromLR.onclick = () => {
    if (!curImg || !corners) return;
    corners = solveTBfromLR(corners, curImg.naturalWidth, curImg.naturalHeight);
    lastDetections = [];
    statusEl.textContent = "Calculated exact Top (T) & Bottom (B) corners from Left + Right using 4:3 CoC geometry.";
    drawPreview();
  };
  if (btnFromTB) btnFromTB.onclick = () => {
    if (!curImg || !corners) return;
    corners = solveLRfromTB(corners, curImg.naturalWidth, curImg.naturalHeight);
    lastDetections = [];
    statusEl.textContent = "Calculated exact Left (L) & Right (R) corners from Top + Bottom using 4:3 CoC geometry.";
    drawPreview();
  };
  btnReset.onclick = () => {
    corners = curImg ? solveTBfromLR(defaultCorners(), curImg.naturalWidth, curImg.naturalHeight) : defaultCorners();
    lastDetections = [];
    drawPreview();
  };
  btnScan.onclick = runScan;
  if (chkWalls) chkWalls.onchange = () => { if (curImg) runScan(); };
  btnUnderlay.onclick = () => {
    if (!curImg || !corners) return;
    lastWarped = warpToGridCanvas(curImg, corners);
    if (lastWarped && window.BASE_APP) {
      window.BASE_APP.setUnderlay(lastWarped.canvas);
      modal.classList.remove("open");
    }
  };
  btnApply.onclick = async () => {
    if (!curImg || !corners) return;
    if (!window.BASE_APP || !window.BASE_APP.applyScannedItems) {
      statusEl.textContent = "Editor bridge not ready — please hard-refresh the page (⌘⇧R).";
      return;
    }
    btnApply.disabled = true;
    try {
      // Auto-run scan if user moved corners or clicked Replace directly!
      if (!lastDetections.length) {
        await runScan();
      }
      if (!lastDetections.length) {
        statusEl.textContent = "No buildings detected — raise Sensitivity or click Underlay Only to trace manually.";
        return;
      }
      if (chkKeepUnder.checked && lastWarped) {
        window.BASE_APP.setUnderlay(lastWarped.canvas);
      } else {
        window.BASE_APP.setUnderlay(null);
      }
      window.BASE_APP.applyScannedItems(lastDetections);
      modal.classList.remove("open");
    } catch (err) {
      console.error("Replace Base failed:", err);
      statusEl.textContent = `Could not replace base: ${err && err.message ? err.message : err}`;
    } finally {
      btnApply.disabled = false;
    }
  };
})();
