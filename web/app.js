(() => {
  const GRID = 44;
  const TILE_W = 28;
  const TILE_H = 21; // Exact 4:3 (0.75) isometric ratio matching Goofy Goblins / Clash of Clans
  const DEFS = window.BUILDING_DEFS;
  const FACING = window.LAYOUT_UTILS;
  const STORAGE_KEY = "goblin_builder_saves_v1";

  const SPELLS = {
    zap:      { name: "Zap",      radius: 3.5, color: "#38bdf8" },
    quake:    { name: "Quake",    radius: 4.7, color: "#f59e0b" },
    fireball: { name: "Fireball", radius: 6.0, color: "#ef4444" },
    freeze:   { name: "Freeze",   radius: 3.5, color: "#67e8f9" }
  };

  // --- State ---
  let nextId = 1;
  const state = {
    slug: null,
    name: "+204",
    th: 19,
    items: [], // { id, defId, x, y, mode?, angle? }
    selected: new Set(),
    tool: "select", // select | erase | wall | place
    placeDefId: null,
    showGrid: true,
    showRanges: false,
    showDeploy: false,
    scoutView: false,
    wallsOnly: false,
    trapsOnly: false,
    locked: false,
    showSprites: true,
    showPlaced: false,
    cycleFinder: { defId: null, idx: -1 },
    th19Variant: "archer", // archer (default pink) | barbarian | wizard | none
    craftedVariant: "hero-hunter", // hero-hunter | hot-candle | cake-a-pult
    levelOverrides: {}, // defId -> chosen sprite level index/lv
    symmetry: "off", // off | x | y | 4way
    heatmap: "off",  // off | dps | air | ground | splash | overlap | traps
    hmOpacity: 0.62,
    hmIncludeTraps: false,
    spellMode: null, // null | zap | quake | fireball | freeze
    aiTrapSuggestions: [], // [{ defId, x, y, reason, mode? }]
    showAiTeslas: false,
    aiTeslaMode: "fireball", // fireball | reroute | farm | flinger
    aiTeslaSeed: 0,
    aiTeslaSuggestions: [], // [{ x, y, tag }]
    aiTeslaDecoys: [],      // [{ x, y }] extra dummy 2x2 spots
    aiTrapMode: "bait", // dps | bait | normal
    aiGroundSeed: 0,
    aiAirSeed: 0,
    aiIdeaNote: "",
    showAiTraps: false,
    search: "",
    // camera
    camX: 0,
    camY: 0,
    zoom: 1,
    // interaction
    hoverTile: null, // {x, y} float
    hoverInt: null,  // {x, y} int
    dragging: null,  // { mode: 'pan'|'move'|'wall'|'erase'|'box', ... }
    spaceDown: false,
    undoStack: [],
    redoStack: [],
    isDirty: false,
  };

  // Precomputed 44x44 heatmap cache
  let heatmapDirty = true;
  let hmData = null; // { grid: Float32Array, air: Float32Array, ground: Float32Array, overlap: Int16Array, max: number, stats: {...} }

  // --- Sprite cache ---
  const SPRITES = window.SPRITES || {};
  const imgCache = new Map(); // url -> { img, box: [sx,sy,sw,sh] } | 'err'

  function computeTrimMetrics(img) {
    try {
      const w = img.naturalWidth, h = img.naturalHeight;
      if (!w || !h || w > 2400 || h > 2400) return { box: [0, 0, w, h], baseCxShift: 0 };
      const step = Math.max(1, Math.floor(Math.max(w, h) / 420));
      const off = document.createElement("canvas");
      off.width = w; off.height = h;
      const octx = off.getContext("2d", { willReadFrequently: true });
      octx.drawImage(img, 0, 0);
      const data = octx.getImageData(0, 0, w, h).data;
      let minX = w, minY = h, maxX = -1, maxY = -1;
      for (let y = 0; y < h; y += step) {
        const row = y * w;
        for (let x = 0; x < w; x += step) {
          if (data[(row + x) * 4 + 3] > 24) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      if (maxX >= minX && maxY >= minY) {
        const bw = maxX - minX + 1;
        const bh = maxY - minY + 1;
        const fcx = (minX + maxX) / 2;
        const baseY0 = Math.floor(minY + bh * 0.65);
        let bMinX = w, bMaxX = -1;
        for (let y = baseY0; y <= maxY; y += step) {
          const row = y * w;
          for (let x = minX; x <= maxX; x += step) {
            if (data[(row + x) * 4 + 3] > 24) {
              if (x < bMinX) bMinX = x;
              if (x > bMaxX) bMaxX = x;
            }
          }
        }
        let baseCxShift = 0;
        if (bMaxX >= bMinX && bw > 0) {
          baseCxShift = ((bMinX + bMaxX) / 2 - fcx) / bw;
          baseCxShift = Math.max(-0.08, Math.min(0.08, baseCxShift));
        }
        return { box: [minX, minY, bw, bh], baseCxShift };
      }
    } catch (_) {
      // Cross-origin fallback if tainted
    }
    return { box: [0, 0, img.naturalWidth, img.naturalHeight], baseCxShift: 0 };
  }

  // Calibrated directly from Goofy Goblins 4:3 grid screenshot (TILE_H/TILE_W = 0.75)
  const BUILDING_WIDTH_SCALE = {
    "town-hall":           0.90,
    "army-camp":           0.66,
    "workshop":            0.80,
    "hero-hall":           0.82,
    "hero-banner":         0.72,
    "clan-castle":         0.76,
    "squad-barracks":      0.76,
    "dark-barracks":       0.74,
    "barracks":            0.74,
    "pet-house":           0.76,
    "spell-factory":       0.74,
    "dark-spell-factory":  0.74,
    "blacksmith":          0.72,
    "laboratory":          0.76,
    "dark-elixir-storage": 0.78,
    "dark-elixir-drill":   0.62,
    "elixir-storage":      0.80,
    "elixir-collector":    0.62,
    "gold-storage":        0.74,
    "gold-mine":           0.74,
    "inferno-tower":       0.84,
    "hidden-tesla":        0.74,
    "spell-tower":         0.78,
    "monolith":            0.78,
    "guardian-shrine":     0.82,
    "multi-archer-tower":  0.82,
    "multi-gear-tower":    0.80,
    "super-wizard-tower":  0.82,
    "wizard-tower":        0.70,
    "firecracker-tower":   0.66,
    "spiky-tower":         0.68,
    "revenge-tower":       0.78,
    "ricochet-cannon":     0.80,
    "air-defense":         0.66,
    "crafting-station":    0.78,
    "builder-s-hut":       0.78,
    "b-o-b-s-hut":         0.78,
    "helper-hut":          0.74,
    "bomb-tower":          0.66,
    "mortar":              0.68,
    "x-bow":               0.78,
    "air-sweeper":         0.84,
    "firespitter":         0.94,
  };
  const TRAP_SCALE_MAP = {
    "air-bomb":         [1.55, 2.15],
    "seeking-air-mine": [1.55, 2.15],
    "bomb":             [0.84, 0.96],
    "spring-trap":      [1.06, 1.22],
    "skeleton-trap":    [0.92, 1.08],
    "tornado-trap":     [0.92, 1.04],
    "giant-bomb":       [0.86, 0.98],
    "giga-bomb":        [0.88, 1.02],
  };
  // No baked square screenshot pads left — Goofy Goblins sprites use clean transparent alpha
  const FIXED_PAD_IDS = new Set([]);

  // Exact Goofy Goblins universal sprite scale (measured across all 72 assets/gg/*.webp: ~122 px per tile!)
  const GG_PX_PER_TILE = 122.0;

  function computeSpriteDrawRect(defId, d, rec, pTop, pBot, pLeft, pRight) {
    const sprite = rec.img;
    const url = (sprite.getAttribute && sprite.getAttribute("src")) || sprite.src || "";
    const isGG = url.includes("assets/gg/");
    const footW = pRight.x - pLeft.x;
    const footH = pBot.y - pTop.y;
    const cx = (pLeft.x + pRight.x) / 2;
    const centerY = (pTop.y + pBot.y) / 2;

    if (isGG) {
      const nw = Math.max(1, sprite.naturalWidth);
      const nh = Math.max(1, sprite.naturalHeight);
      const extraScale = (defId === "crafting-station") ? 1.28 : 1.0;
      const k = (TILE_W * state.zoom * extraScale) / GG_PX_PER_TILE;
      const drawW = nw * k;
      const drawH = nh * k;
      // Traps center on their tile; air traps anchor their ground launcher box (bottom ~22%) on centerY so balloons float above!
      if (d.category === "trap") {
        const isAirTrap = defId === "air-bomb" || defId === "seeking-air-mine";
        const anchorFrac = isAirTrap ? 0.78 : 0.50;
        return {
          sx: 0, sy: 0, sw: nw, sh: nh,
          dx: cx - drawW / 2, dy: centerY - drawH * anchorFrac, dw: drawW, dh: drawH,
          footW, footH, cx, centerY, isGG: true
        };
      }
      // Per-building [xOffsetFrac, bottomOffsetFrac] nudges calibrated directly onto their tile diamond!
      const GG_OFFSET = {
        "army-camp":          [0,     0.02],
        "inferno-tower":      [0,     0.14],
        "b-o-b-s-hut":        [0,     0.02],
        "super-wizard-tower": [0,    -0.02],
        "spiky-tower":        [-0.02, -0.08],
        "spell-tower":        [0,     0.06],
        "air-sweeper":        [0,     -0.03],
        "firespitter":        [0,     -0.03],
        "guardian-shrine":    [-0.03, -0.01],
        "gold-storage":       [-0.015,-0.02],
        "clan-castle":        [0,     -0.02],
        "town-hall":          [0,      0.02],
        "crafting-station":   [0,     -0.06],
        "firecracker-tower":  [-0.015, -0.19]
      };
      let [oxFrac, botFrac] = GG_OFFSET[defId] || [0, -0.14];
      // Compensate for the pink arrow extending right on the TH19 Archer sprite
      if (defId === "town-hall" && url.includes("town_hall_lvl19_archer")) {
        oxFrac = 0.032;
      }
      const dx = cx - drawW / 2 + footW * oxFrac;
      const dy = pBot.y + footH * botFrac - drawH;
      return {
        sx: 0, sy: 0, sw: nw, sh: nh,
        dx, dy, dw: drawW, dh: drawH,
        footW, footH, cx, centerY, isGG: true
      };
    }

    const [sx, sy, sw, sh] = rec.box || [0, 0, sprite.naturalWidth, sprite.naturalHeight];
    const nw = Math.max(1, sw);
    const nh = Math.max(1, sh);
    if (d.category === "trap") {
      const pair = TRAP_SCALE_MAP[defId] || [0.88, 1.00];
      const scale = Math.min((footW * pair[0]) / nw, (footH * pair[1]) / nh);
      const drawW = nw * scale;
      const drawH = nh * scale;
      const isAirTrap = defId === "air-bomb" || defId === "seeking-air-mine";
      const bottomY = isAirTrap ? centerY + drawH * 0.22 : centerY + drawH / 2;
      return { sx, sy, sw, sh, dx: cx - drawW / 2, dy: bottomY - drawH, dw: drawW, dh: drawH, footW, footH, cx, centerY };
    }
    const wRatio = BUILDING_WIDTH_SCALE[defId] ?? (d.size >= 4 ? 0.80 : 0.76);
    const drawW = footW * wRatio;
    const drawH = nh * (drawW / nw);
    const bottomY = pBot.y - footH * 0.14;
    return { sx, sy, sw, sh, dx: cx - drawW / 2, dy: bottomY - drawH, dw: drawW, dh: drawH, footW, footH, cx, centerY };
  }

  const TH19_VARIANTS = {
    archer:    { lv: 19, url: "assets/gg/town_hall_lvl19_archer__townhall_base_th12.e7199afa2d.webp",    label: "Archer" },
    barbarian: { lv: 19, url: "assets/gg/town_hall_lvl19_barbarian__townhall_base_th12.4067bb983b.webp", label: "Barbarian" },
    wizard:    { lv: 19, url: "assets/gg/town_hall_lvl19_wizard__townhall_base_th12.2068f4c284.webp",    label: "Wizard" },
    none:      { lv: 19, url: "assets/gg/town_hall_lvl19_default__townhall_base_th12.a90ca6cade.webp",   label: "No Troops" }
  };

  const CRAFTED_VARIANTS = {
    "hero-hunter": { lv: 4, label: "Hero Hunter", url: "assets/gg/hero-hunter.webp" },
    "hot-candle":  { lv: 4, label: "Hot Candle",  url: "assets/gg/hot-candle.webp" },
    "cake-a-pult": { lv: 4, label: "Cake-a-pult", url: "assets/gg/cake-a-pult.webp" }
  };

  const GG_SWEEPER_URLS = {
    0:   "assets/gg/air_mortar_lvl7__windmachine_base__aim0.937b8d9f0a.webp",
    45:  "assets/gg/air_mortar_lvl7__windmachine_base__aim45.5aea8ada06.webp",
    90:  "assets/gg/air_mortar_lvl7__windmachine_base__aim90.2dbe5c73f6.webp",
    135: "assets/gg/air_mortar_lvl7__windmachine_base__aim135.45b5e8b98e.webp",
    180: "assets/gg/air_mortar_lvl7__windmachine_base__aim180.c49a2d244c.webp",
    225: "assets/gg/air_mortar_lvl7__windmachine_base__aim225.92b6e12c66.webp",
    270: "assets/gg/air_mortar_lvl7__windmachine_base__aim270.66b20834d0.webp",
    315: "assets/gg/air_mortar_lvl7__windmachine_base__aim315.177b397103.webp"
  };
  const GG_FIRESPITTER_URLS = {
    0:   "assets/gg/firespitter_lvl3__gold_storage_lvl8_base__aim0.11d122b833.webp",
    90:  "assets/gg/firespitter_lvl3__gold_storage_lvl8_base__aim90.4d12e9483f.webp",
    180: "assets/gg/firespitter_lvl3__gold_storage_lvl8_base__aim180.c39a07620b.webp",
    270: "assets/gg/firespitter_lvl3__gold_storage_lvl8_base__aim270.155b97d3cf.webp"
  };

  const MODE_SPRITES = window.MODE_SPRITES || {};

  function getSpriteEntry(defId, explicitLv = null, mode = null, angle = 0) {
    if (defId === "town-hall" && state.th >= 19 && (explicitLv == null || explicitLv === 19) && (state.levelOverrides["town-hall"] == null || state.levelOverrides["town-hall"] === 19)) {
      const m = mode || state.th19Variant;
      return TH19_VARIANTS[m] || TH19_VARIANTS.archer;
    }
    if (defId === "crafting-station") {
      const m = mode || state.craftedVariant;
      return CRAFTED_VARIANTS[m] || CRAFTED_VARIANTS["hero-hunter"];
    }
    // Official Goofy Goblins directional sprites (razor-sharp transparent alpha!)
    if (defId === "air-sweeper") {
      const a = (Math.round((((angle || 0) % 360) + 360) / 45) * 45) % 360;
      return { lv: 7, url: GG_SWEEPER_URLS[a] || GG_SWEEPER_URLS[0] };
    }
    if (defId === "firespitter") {
      const a = (Math.round((((angle || 0) % 360) + 360) / 90) * 90) % 360;
      return { lv: 3, url: GG_FIRESPITTER_URLS[a] || GG_FIRESPITTER_URLS[0] };
    }
    const list = SPRITES[defId];
    if (!list || !list.length) return null;

    // Resolve target level first
    let entry = null;
    if (explicitLv != null) entry = list.find(e => e.lv === explicitLv);
    if (!entry && state.levelOverrides[defId] != null) entry = list.find(e => e.lv === state.levelOverrides[defId]);
    if (!entry) {
      const thFrac = { 19: 1.0, 18: 0.95, 17: 0.88, 16: 0.8, 15: 0.72, 14: 0.64, 13: 0.56, 12: 0.48 };
      const frac = thFrac[state.th] ?? 1.0;
      if (frac >= 1.0 || list.length === 1) entry = list[list.length - 1];
      else entry = list[Math.min(list.length - 1, Math.max(0, Math.round((list.length - 1) * frac)))];
    }

    // Apply mode-specific sprite (Multi-Gear Long/Fast, Inferno Multi/Single, X-Bow Air+Gnd/Ground, Spell Tower)
    const mDef = MODE_SPRITES[defId];
    if (mDef && entry) {
      const cfg = BUILDING_MODES[defId];
      const activeMode = mode || (cfg ? cfg.defaultMode : null);
      const map = activeMode && mDef[activeMode];
      if (map) {
        let modeUrl = map[entry.lv];
        if (!modeUrl) {
          const lvs = Object.keys(map).map(Number).sort((a, b) => a - b);
          const nearest = lvs.reduce((best, l) => (Math.abs(l - entry.lv) < Math.abs(best - entry.lv) ? l : best), lvs[0]);
          modeUrl = map[nearest];
        }
        if (modeUrl) return { lv: entry.lv, url: modeUrl };
      }
    }
    return entry;
  }

  function getSpriteRecord(defId, explicitLv = null, mode = null, angle = 0) {
    const entry = getSpriteEntry(defId, explicitLv, mode, angle);
    if (!entry) return null;
    const cached = imgCache.get(entry.url);
    if (cached === "err") return null;
    if (cached) return cached.img.complete && cached.img.naturalWidth > 0 ? cached : null;
    const img = new Image();
    img.crossOrigin = "anonymous";
    const rec = { img, box: null };
    img.onload = () => {
      const tm = computeTrimMetrics(img);
      rec.box = tm.box;
      rec.baseCxShift = tm.baseCxShift;
      render();
    };
    img.onerror = () => imgCache.set(entry.url, "err");
    img.src = entry.url;
    imgCache.set(entry.url, rec);
    return null;
  }

  // --- DOM ---
  const canvas = document.getElementById("gridCanvas");
  const ctx = canvas.getContext("2d");
  const wrap = document.getElementById("canvasWrap");
  const hudTile = document.getElementById("hudTile");
  const hudTool = document.getElementById("hudTool");
  const hudSymPill = document.getElementById("hudSymPill");
  const hudSym = document.getElementById("hudSym");
  const hudSelPill = document.getElementById("hudSelPill");
  const hudSel = document.getElementById("hudSel");
  const inspector = document.getElementById("inspector");
  const hoverTip = document.getElementById("hoverTip");
  const baseNameInput = document.getElementById("baseNameInput");
  const baseSub = document.getElementById("baseSub");
  const thLabel = document.getElementById("thLabel");
  const wallCountEl = document.getElementById("wallCount");
  const wallRow = document.getElementById("wallRow");
  const paletteList = document.getElementById("paletteList");
  const searchInput = document.getElementById("searchInput");
  const toastEl = document.getElementById("toast");

  function escHtml(s) {
    return String(s).replace(/[&<>"']/g, ch => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[ch]));
  }

  function toast(msg, ms = 1900) {
    toastEl.textContent = msg;
    toastEl.classList.add("show");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => toastEl.classList.remove("show"), ms);
  }

  // --- Geometry helpers ---
  function tileToWorld(gx, gy) {
    return {
      x: (gx - gy) * (TILE_W / 2),
      y: (gx + gy) * (TILE_H / 2)
    };
  }

  function worldToTile(wx, wy) {
    const a = wx / (TILE_W / 2);
    const b = wy / (TILE_H / 2);
    return { x: (a + b) / 2, y: (b - a) / 2 };
  }

  function screenToWorld(sx, sy) {
    return {
      x: (sx - canvas.clientWidth / 2 - state.camX) / state.zoom,
      y: (sy - canvas.clientHeight / 2 - state.camY) / state.zoom
    };
  }

  function screenToTile(sx, sy) {
    const w = screenToWorld(sx, sy);
    return worldToTile(w.x, w.y);
  }

  function tileToScreen(gx, gy) {
    const w = tileToWorld(gx, gy);
    return {
      x: w.x * state.zoom + canvas.clientWidth / 2 + state.camX,
      y: w.y * state.zoom + canvas.clientHeight / 2 + state.camY
    };
  }

  function fitCamera() {
    const cw = canvas.clientWidth || wrap.clientWidth;
    const ch = canvas.clientHeight || wrap.clientHeight;
    const worldW = GRID * TILE_W;
    const worldH = GRID * TILE_H;
    state.zoom = Math.max(0.45, Math.min(2.2, Math.min((cw - 90) / worldW, (ch - 140) / worldH)));
    state.camX = 0;
    state.camY = -(worldH / 2) * state.zoom - 12;
  }

  function resize() {
    const dpr = window.devicePixelRatio || 1;
    const w = wrap.clientWidth;
    const h = wrap.clientHeight;
    canvas.width = Math.max(1, Math.floor(w * dpr));
    canvas.height = Math.max(1, Math.floor(h * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    render();
  }

  // --- Data & History ---
  // Per-building mode configs (stats & ranges vary by selected mode)
  const BUILDING_MODES = {
    "town-hall": {
      defaultMode: "archer",
      modes: {
        archer:    { label: "Archer",    range: 13, dps: 360, targets: "both" },
        barbarian: { label: "Barb",      range: 13, dps: 380, targets: "both" },
        wizard:    { label: "Wizard",    range: 13, dps: 340, targets: "both", splash: true },
        none:      { label: "None",      range: 0,  dps: 0,   targets: "both" }
      }
    },
    "crafting-station": {
      defaultMode: "hero-hunter",
      modes: {
        "hero-hunter": { label: "Hero Hunter", range: 9.5, dps: 145, targets: "both", splash: false, heroMult: 2, poison: true, note: "2× vs Heroes (290) · Poison" },
        "hot-candle":  { label: "Hot Candle",  range: 10,  dps: 750, targets: "both", splash: true,  multiTargets: 6, note: "Multi-flame (6→3 targets) · Decays" },
        "cake-a-pult": { label: "Cake-a-pult", range: 12,  dps: 375, targets: "both", splash: true,  blastDmg: 950, note: "375 hit · 950 detonation blast" }
      }
    },
    "inferno-tower": {
      defaultMode: "multi",
      modes: {
        multi:  { label: "Multi",  range: 10, dps: 160, targets: "both", splash: true, note: "160 DPS/beam (×5–6 targets)" },
        single: { label: "Single", range: 10, dps: 950, targets: "both", splash: false, note: "Ramps 55 → 2,200 DPS" }
      }
    },
    "x-bow": {
      defaultMode: "both",
      modes: {
        both:   { label: "Air+Gnd", range: 11.5, dps: 200, targets: "both" },
        ground: { label: "Ground",  range: 14,   dps: 200, targets: "ground" }
      }
    },
    "multi-gear-tower": {
      defaultMode: "long",
      modes: {
        long: { label: "Long", range: 12, dps: 430, targets: "both" },
        fast: { label: "Fast", range: 8,  dps: 770, targets: "both" }
      }
    },
    "spell-tower": {
      defaultMode: "rage",
      modes: {
        rage:   { label: "Rage",   range: 9, dps: 120, targets: "both",   splash: true, spellRadius: 5.0 },
        poison: { label: "Poison", range: 9, dps: 160, targets: "both",   splash: true, spellRadius: 4.0 },
        invis:  { label: "Invis",  range: 9, dps: 0,   targets: "both",   splash: true, spellRadius: 4.5 },
        quake:  { label: "Quake",  range: 9, dps: 140, targets: "ground", splash: true, spellRadius: 4.7 }
      }
    },
    "guardian-shrine": {
      defaultMode: "longshot",
      modes: {
        longshot: { label: "Longshot", range: 11.5, triggerRange: 16, dps: 400, targets: "both", splash: true, hp: 9500,  note: "Ranged splash · 16t alert · Death explosion" },
        smasher:  { label: "Smasher",  range: 1.3,  triggerRange: 12, dps: 850, targets: "both", splash: true, hp: 15000, note: "Melee splash · 12t alert · Drops Rage on death" },
        logger:   { label: "Logger",   range: 7.5,  triggerRange: 15, dps: 350, targets: "both", splash: true, hp: 12000, note: "Piercing log (15t travel) · 1t knockback" }
      }
    },
    "hero-banner": {
      defaultMode: "queen",
      modes: {
        king:   { label: "King",   range: 10, dps: 0, targets: "ground" },
        queen:  { label: "Queen",  range: 10, dps: 0, targets: "both" },
        warden: { label: "Warden", range: 10, dps: 0, targets: "both" },
        rc:     { label: "RC",     range: 10, dps: 0, targets: "both" },
        prince: { label: "Prince", range: 10, dps: 0, targets: "both" },
        duke:   { label: "Duke",   range: 10, dps: 0, targets: "both" }
      }
    },
    "revenge-tower": {
      defaultMode: "stage-3",
      modes: {
        normal:    { label: "Base",    range: 11, dps: 0,   targets: "both", splash: true, note: "Inactive until 5 buildings fall" },
        "stage-1": { label: "Stage 1", range: 11, dps: 350, targets: "both", splash: true },
        "stage-2": { label: "Stage 2", range: 11, dps: 495, targets: "both", splash: true },
        "stage-3": { label: "Stage 3", range: 11, dps: 742, targets: "both", splash: true, note: "Bounces up to 2 extra targets" }
      }
    },
    "skeleton-trap": {
      defaultMode: "ground",
      modes: {
        ground: { label: "Ground", range: 5, dps: 50, targets: "ground" },
        air:    { label: "Air",    range: 5, dps: 50, targets: "air" }
      }
    }
  };

  function getItemHp(it, explicitLv = null) {
    const d = DEFS[it.defId];
    if (!d) return 0;
    if (it.defId === "guardian-shrine") {
      const mCfg = BUILDING_MODES["guardian-shrine"];
      const ms = mCfg.modes[it.mode || mCfg.defaultMode] || mCfg.modes.longshot;
      return ms.hp || d.hp || 9500;
    }
    if (it.defId === "wall" && window.WALL_HP_BY_LEVEL) {
      const entry = explicitLv != null ? { lv: explicitLv } : getSpriteEntry(it.defId, it.lv, it.mode, it.angle);
      const lv = entry?.lv ?? 20;
      return window.WALL_HP_BY_LEVEL[lv] || d.hp || 15000;
    }
    return d.hp || 0;
  }

  const SPELL_TOWER_META = {
    rage:   { color: "#c084fc", fill: "rgba(192,132,252,0.16)", bldgStroke: "#d8b4fe", bldgFill: "rgba(192,132,252,0.22)", spellRadius: 5.0, kind: "buff",   action: "Boosts" },
    invis:  { color: "#67e8f9", fill: "rgba(103,232,249,0.16)", bldgStroke: "#a5f3fc", bldgFill: "rgba(103,232,249,0.20)", spellRadius: 4.5, kind: "buff",   action: "Hides" },
    poison: { color: "#4ade80", fill: "rgba(74,222,128,0.11)",  bldgStroke: "#86efac", bldgFill: "rgba(74,222,128,0.18)",  spellRadius: 4.0, kind: "attack", action: "Drops poison" },
    quake:  { color: "#f59e0b", fill: "rgba(245,158,11,0.12)",  bldgStroke: "#fcd34d", bldgFill: "rgba(245,158,11,0.18)",  spellRadius: 4.7, kind: "attack", action: "Drops quake" }
  };

  function getSpellTowerAffected(it) {
    if (!it || it.defId !== "spell-tower") return [];
    const mode = it.mode || "rage";
    const meta = SPELL_TOWER_META[mode] || SPELL_TOWER_META.rage;
    if (meta.kind !== "buff") return [];
    const cx = it.x + 1, cy = it.y + 1;
    const r2 = meta.spellRadius * meta.spellRadius;
    const hits = [];
    for (const b of state.items) {
      if (b.id === it.id) continue;
      const bd = DEFS[b.defId];
      if (!bd || bd.category === "wall" || bd.category === "trap") continue;
      const bcx = Math.max(b.x, Math.min(cx, b.x + bd.size));
      const bcy = Math.max(b.y, Math.min(cy, b.y + bd.size));
      if ((bcx - cx) ** 2 + (bcy - cy) ** 2 <= r2) hits.push(b);
    }
    return hits;
  }

  function getItemStats(it) {
    const d = DEFS[it.defId];
    if (!d) return { range: 0, minRange: 0, dps: 0, targets: "both", splash: false, cone: 0, angle: 0 };
    const cfg = BUILDING_MODES[it.defId];
    let mode = it.mode;
    if (it.defId === "town-hall" && state.th >= 19) mode = mode || state.th19Variant;
    if (it.defId === "crafting-station") mode = mode || state.craftedVariant;
    const ms = cfg ? (cfg.modes[mode] || cfg.modes[cfg.defaultMode]) : null;
    return {
      range: ms ? ms.range : (d.range || 0),
      triggerRange: ms && ms.triggerRange != null ? ms.triggerRange : (d.triggerRange || 0),
      minRange: d.minRange || 0,
      dps: ms ? ms.dps : (d.dps || 0),
      targets: ms ? ms.targets : (d.targets || "both"),
      splash: ms && ms.splash !== undefined ? ms.splash : !!d.splash,
      cone: d.cone || 0,
      angle: it.angle || 0,
      note: (ms && ms.note) ? ms.note : (d.note || "")
    };
  }

  function inCone(dx, dy, angleDeg, coneDeg) {
    if (!coneDeg) return true;
    const a = Math.atan2(dy, dx) * 180 / Math.PI;
    let diff = ((a - angleDeg + 540) % 360) - 180;
    return Math.abs(diff) <= coneDeg / 2;
  }

  function drawIsoCone(cx, cy, radius, angleDeg, coneDeg, stroke, fill) {
    if (radius <= 0) return;
    const half = (coneDeg / 2) * Math.PI / 180;
    const base = angleDeg * Math.PI / 180;
    const steps = 32;
    const origin = tileToScreen(cx, cy);
    ctx.beginPath();
    ctx.moveTo(origin.x, origin.y);
    for (let i = 0; i <= steps; i++) {
      const a = base - half + (i / steps) * (half * 2);
      const p = tileToScreen(cx + Math.cos(a) * radius, cy + Math.sin(a) * radius);
      ctx.lineTo(p.x, p.y);
    }
    ctx.closePath();
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 1.6; ctx.stroke(); }
  }

  function computeDeployGrid() {
    // 1 = protected (cannot deploy: within 1 tile of any visible building or wall; traps & Hidden Teslas excluded!)
    // Live-follows dragged buildings (and swaps!) so newly opened white spaces / holes appear immediately.
    const dm = (state.dragging && state.dragging.mode === "move" && (state.dragging.dx || state.dragging.dy))
      ? state.dragging : null;
    const swapTarget = dm && dm.swapTarget ? dm.swapTarget : null;
    const dragOrig = dm && dm.orig.size === 1 ? Array.from(dm.orig.values())[0] : null;
    const prot = new Uint8Array(GRID * GRID);
    for (const it of state.items) {
      const d = DEFS[it.defId];
      if (!d || d.category === "trap" || it.defId === "hidden-tesla") continue;
      let ix = it.x, iy = it.y;
      if (dm && dm.orig.has(it.id)) {
        const o = dm.orig.get(it.id);
        ix = o.x + dm.dx;
        iy = o.y + dm.dy;
      } else if (swapTarget && dragOrig && it.id === swapTarget.id) {
        ix = dragOrig.x;
        iy = dragOrig.y;
      }
      const x1 = Math.max(0, ix - 1);
      const y1 = Math.max(0, iy - 1);
      const x2 = Math.min(GRID - 1, ix + d.size);
      const y2 = Math.min(GRID - 1, iy + d.size);
      for (let y = y1; y <= y2; y++) {
        for (let x = x1; x <= x2; x++) {
          prot[y * GRID + x] = 1;
        }
      }
    }
    // Flood-fill outside deployable tiles from map border to distinguish true internal HOLES
    const outside = new Uint8Array(GRID * GRID);
    const q = [];
    for (let i = 0; i < GRID; i++) {
      for (const [x, y] of [[i, 0], [i, GRID - 1], [0, i], [GRID - 1, i]]) {
        const idx = y * GRID + x;
        if (!prot[idx] && !outside[idx]) { outside[idx] = 1; q.push(idx); }
      }
    }
    while (q.length) {
      const cur = q.pop();
      const x = cur % GRID, y = (cur - x) / GRID;
      const nbrs = [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]];
      for (const [nx, ny] of nbrs) {
        if (nx < 0 || ny < 0 || nx >= GRID || ny >= GRID) continue;
        const ni = ny * GRID + nx;
        if (!prot[ni] && !outside[ni]) { outside[ni] = 1; q.push(ni); }
      }
    }
    return { prot, outside };
  }

  function cloneItems(items = state.items) {
    return items.map(it => ({ id: it.id, defId: it.defId, x: it.x, y: it.y, mode: it.mode, angle: it.angle }));
  }

  function markDirty() {
    if (!state.isDirty) {
      state.isDirty = true;
      updateBaseSub();
    }
  }
  function markSaved() {
    state.isDirty = false;
    updateBaseSub();
  }
  function updateBaseSub() {
    baseSub.innerHTML = `Town Hall ${state.th} · ${state.items.length} items${state.isDirty ? ` <span style="color:#f59e0b;font-weight:600">• unsaved changes</span>` : ""}`;
  }

  function pushUndo() {
    state.undoStack.push({ items: cloneItems(), name: state.name, th: state.th });
    if (state.undoStack.length > 80) state.undoStack.shift();
    state.redoStack = [];
    markDirty();
  }

  function undo() {
    if (!state.undoStack.length) return;
    state.redoStack.push({ items: cloneItems(), name: state.name, th: state.th });
    const snap = state.undoStack.pop();
    state.items = snap.items;
    state.name = snap.name;
    state.th = snap.th;
    state.selected.clear();
    heatmapDirty = true;
    syncUI();
    render();
    toast("Undone");
  }

  function redo() {
    if (!state.redoStack.length) return;
    state.undoStack.push({ items: cloneItems(), name: state.name, th: state.th });
    const snap = state.redoStack.pop();
    state.items = snap.items;
    state.name = snap.name;
    state.th = snap.th;
    state.selected.clear();
    heatmapDirty = true;
    syncUI();
    render();
    toast("Redone");
  }

  function getSize(defId) {
    return (DEFS[defId] && DEFS[defId].size) || 1;
  }

  function directionStep(defId) {
    return FACING.directionStep(defId);
  }

  function normalizeFacing(defId, angle) {
    return FACING.normalizeFacing(defId, angle);
  }

  function countPlaced(defId) {
    let c = 0;
    for (const it of state.items) if (it.defId === defId) c++;
    return c;
  }

  function canPlace(defId, x, y, ignoreIds = null) {
    const s = getSize(defId);
    if (x < 0 || y < 0 || x + s > GRID || y + s > GRID) return false;
    for (const it of state.items) {
      if (ignoreIds && ignoreIds.has(it.id)) continue;
      const os = getSize(it.defId);
      if (x < it.x + os && x + s > it.x && y < it.y + os && y + s > it.y) {
        return false;
      }
    }
    return true;
  }

  function findItemAt(gx, gy) {
    for (let i = state.items.length - 1; i >= 0; i--) {
      const it = state.items[i];
      const def = DEFS[it.defId];
      if (!def) continue;
      if (state.wallsOnly && def.category !== "wall") continue;
      if (state.trapsOnly && def.category !== "trap") continue;
      if (state.scoutView && !state.trapsOnly && def.hidden) continue;
      const s = def.size;
      if (gx >= it.x && gx < it.x + s && gy >= it.y && gy < it.y + s) return it;
    }
    return null;
  }

  function symPositions(defId, x, y) {
    const s = getSize(defId);
    const mx = GRID - s - x;
    const my = GRID - s - y;
    const pts = [{ x, y }];
    const add = (nx, ny) => {
      if (nx < 0 || ny < 0 || nx + s > GRID || ny + s > GRID) return;
      if (!pts.some(p => p.x === nx && p.y === ny)) pts.push({ x: nx, y: ny });
    };
    const m = state.symmetry;
    if (m === "x") add(mx, y);
    else if (m === "y") add(x, my);
    else if (m === "diag1") add(y, x);                       // Main diagonal (\, vertical screen line)
    else if (m === "diag2") add(my, mx);                     // Anti-diagonal (/, horizontal screen line)
    else if (m === "rot180") add(mx, my);                    // 180° rotational symmetry
    else if (m === "4way") { add(mx, y); add(x, my); add(mx, my); }
    else if (m === "4diag") { add(y, x); add(my, mx); add(mx, my); }
    else if (m === "8way") {
      add(mx, y); add(x, my); add(mx, my);
      add(y, x); add(my, mx); add(y, mx); add(my, x);
    }
    return pts;
  }

  function placeWithSymmetry(defId, x, y, recordUndo = true) {
    const maxMap = window.getMaxCountsForTH(state.th);
    const max = maxMap[defId] ?? 99;
    let placed = 0;
    const positions = symPositions(defId, x, y);
    const valid = positions.filter(p => canPlace(defId, p.x, p.y));
    if (!valid.length) return 0;
    const remaining = max - countPlaced(defId);
    if (remaining <= 0) {
      if (recordUndo) toast(`No ${DEFS[defId].name} left`);
      return 0;
    }
    if (recordUndo) pushUndo();
    for (const p of valid.slice(0, remaining)) {
      state.items.push({ id: nextId++, defId, x: p.x, y: p.y });
      placed++;
    }
    if (placed) {
      heatmapDirty = true;
      syncUI();
    }
    return placed;
  }

  const GOOFY_MODE_MAP = {
    "town-hall": {
      "archer-hall": "archer",
      "archer": "archer",
      "barbarian-hall": "barbarian",
      "barbarian": "barbarian",
      "wizard-hall": "wizard",
      "wizard": "wizard",
      "default": "none",
      "none": "none"
    },
    "x-bow": {
      "ground-air": "both",
      "both": "both",
      "ground": "ground"
    },
    "spell-tower": {
      "invisibility": "invis",
      "invis": "invis",
      "earthquake": "quake",
      "quake": "quake",
      "poison": "poison",
      "rage": "rage"
    },
    "hero-banner": {
      "barbarian-king": "king",
      "king": "king",
      "archer-queen": "queen",
      "queen": "queen",
      "grand-warden": "warden",
      "warden": "warden",
      "royal-champion": "rc",
      "rc": "rc",
      "minion-prince": "prince",
      "prince": "prince",
      "dragon-duke": "duke",
      "duke": "duke"
    },
    "multi-gear-tower": {
      "long-range": "long",
      "long": "long",
      "fast-attack": "fast",
      "fast": "fast"
    },
    "inferno-tower": {
      "single": "single",
      "multi": "multi"
    },
    "crafting-station": {
      "hero-hunter": "hero-hunter",
      "hot-candle": "hot-candle",
      "cake-a-pult": "cake-a-pult"
    },
    "guardian-shrine": {
      "longshot": "longshot",
      "smasher": "smasher",
      "logger": "logger"
    },
    "revenge-tower": {
      "normal": "normal",
      "stage-1": "stage-1",
      "stage-2": "stage-2",
      "stage-3": "stage-3"
    },
    "skeleton-trap": {
      "ground": "ground",
      "air": "air"
    }
  };

  function normalizeImportedMode(defId, rawMode) {
    if (!rawMode) return undefined;
    const key = String(rawMode).toLowerCase().trim();
    const map = GOOFY_MODE_MAP[defId];
    if (map && map[key]) return map[key];
    return key;
  }

  function loadLayoutObj(obj) {
    const rawItems = obj.items || (obj.base && obj.base.buildings) || [];
    state.slug = obj.slug || (obj.base && obj.base.slug) || null;
    state.name = obj.name || (obj.base && obj.base.name) || "Imported Base";
    state.th = obj.th || (obj.base && obj.base.thLevel) || 19;
    state.items = [];
    const defaultHeroes = ["king", "queen", "prince", "rc"];
    let hbIdx = 0;
    for (const it of rawItems) {
      if (!DEFS[it.defId]) continue;
      let mode = normalizeImportedMode(it.defId, it.mode);
      if (!mode && it.defId === "hero-banner") {
        mode = defaultHeroes[hbIdx++ % defaultHeroes.length];
      }
      const rawAngle = it.angle != null ? it.angle : (it.facing != null ? it.facing : (it.rotation != null ? it.rotation : undefined));
      const angle = rawAngle != null ? normalizeFacing(it.defId, rawAngle) : undefined;
      const lv = it.lv != null ? Number(it.lv) : (it.level != null ? Number(it.level) : undefined);
      const entry = { id: nextId++, defId: it.defId, x: it.x, y: it.y, mode, angle };
      if (lv != null && !Number.isNaN(lv)) entry.lv = lv;
      if (it.defId === "town-hall" && mode && TH19_VARIANTS[mode]) {
        state.th19Variant = mode;
      }
      if (it.defId === "crafting-station" && mode && CRAFTED_VARIANTS[mode]) {
        state.craftedVariant = mode;
      }
      state.items.push(entry);
    }
    state.selected.clear();
    state.undoStack = [];
    state.redoStack = [];
    state.isDirty = false;
    heatmapDirty = true;
    syncUI();
    fitCamera();
    render();
  }

  function computeExportSlug(items) {
    // Stable FNV-1a hash of base name + sorted item layout so each unique layout gets a distinct slug
    const sig = `${state.th}|${state.name}|` + items
      .map(i => `${i.defId}@${i.x},${i.y}`)
      .sort()
      .join(";");
    let h = 2166136261 >>> 0;
    for (let i = 0; i < sig.length; i++) {
      h ^= sig.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    const basePart = (state.slug && state.slug !== "custom" && !state.isDirty)
      ? state.slug
      : (String(state.name || "base").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 18) || "base");
    return (state.slug && state.slug !== "custom" && !state.isDirty)
      ? state.slug
      : `${basePart}-${h.toString(16).padStart(8, "0")}`;
  }

  function validateLayoutItems(items) {
    const issues = [];
    const occ = new Map();
    for (const it of items) {
      const d = DEFS[it.defId];
      if (!d) continue;
      const s = d.size;
      if (it.x < 0 || it.y < 0 || it.x + s > GRID || it.y + s > GRID) {
        issues.push(`${d.name} at (${it.x},${it.y}) is out of bounds`);
        if (issues.length >= 10) break;
        continue;
      }
      for (let dx = 0; dx < s; dx++) {
        for (let dy = 0; dy < s; dy++) {
          const k = `${it.x + dx},${it.y + dy}`;
          if (occ.has(k)) {
            issues.push(`Overlap at (${k}): ${occ.get(k)} & ${d.name}`);
            dx = s; break;
          }
          occ.set(k, d.name);
        }
      }
      if (issues.length >= 10) break;
    }
    return issues;
  }

  function buildExportObj() {
    const items = state.items.map(it => {
      const d = DEFS[it.defId];
      const out = {
        defId: it.defId,
        name: d.name,
        size: d.size,
        category: d.category,
        x: it.x,
        y: it.y,
        cx: it.x + d.size / 2,
        cy: it.y + d.size / 2
      };
      if (it.mode != null) out.mode = it.mode;
      else if (it.defId === "spell-tower") out.mode = "rage";
      else if (it.defId === "multi-gear-tower") out.mode = "long";
      else if (it.defId === "town-hall" && state.th >= 19) out.mode = state.th19Variant;
      else if (it.defId === "crafting-station") out.mode = state.craftedVariant;
      const facing = directionStep(it.defId) ? normalizeFacing(it.defId, it.angle ?? 0) : null;
      if (facing != null) {
        out.facing = facing;
        out.rotation = facing;
      }
      if (it.lv != null) out.level = it.lv;
      return out;
    });
    return {
      slug: computeExportSlug(items),
      name: state.name,
      th: state.th,
      items
    };
  }

  // --- Heatmaps ---
  function computeHeatmap() {
    const n = GRID * GRID;
    const total = new Float32Array(n);
    const air = new Float32Array(n);
    const ground = new Float32Array(n);
    const overlap = new Int16Array(n);
    const splash = new Float32Array(n);
    const traps = new Float32Array(n);
    const sweeper = new Float32Array(n);
    const heroes = new Float32Array(n);
    const killzone = new Float32Array(n);
    const weak = new Float32Array(n);
    const rageBoosted = new Set();
    const invisProtected = new Set();

    // Pass 1: Real Spell Tower support auras (Rage = +60% DPS to defenses in 5t, Invis = survivability shield in 4.5t)
    let rageCount = 0, invisCount = 0;
    for (const st of state.items) {
      if (st.defId !== "spell-tower") continue;
      const mode = st.mode || "rage";
      const affected = getSpellTowerAffected(st);
      if (mode === "rage") {
        rageCount += affected.length;
        for (const ab of affected) rageBoosted.add(ab.id);
      } else if (mode === "invis") {
        invisCount += affected.length;
        for (const ab of affected) invisProtected.add(ab.id);
      }
    }

    // Track Tornado Trap locations for real trap-synergy multipliers (GB/GG/AB/SAM pulled in!)
    const tornadoes = state.items.filter(it => it.defId === "tornado-trap");
    const HERO_PRESSURE = {
      king:   { dps: 190, targets: "ground" },
      queen:  { dps: 260, targets: "both" },
      warden: { dps: 145, targets: "both" },
      rc:     { dps: 280, targets: "both" },
      prince: { dps: 225, targets: "both" },
      duke:   { dps: 215, targets: "both" }
    };
    const VALUE_WEIGHTS = {
      "town-hall": 1.0, "monolith": 0.9, "revenge-tower": 0.85, "firespitter": 0.85,
      "scattershot": 0.8, "inferno-tower": 0.78, "multi-gear-tower": 0.75, "spell-tower": 0.75,
      "eagle-artillery": 0.9, "x-bow": 0.65, "super-wizard-tower": 0.7, "air-defense": 0.65,
      "clan-castle": 0.75, "multi-archer-tower": 0.65, "ricochet-cannon": 0.62
    };

    // Pass 2: Accumulate tactical DPS, Rage boosts, Air Sweeper control, Hero pressure, and Trap synergy
    const hpField = new Float32Array(n); // local stall HP density for Kill Zone
    const valueField = new Float32Array(n); // nearby high-value objective density for Weak / Entry
    const wallCount = new Float32Array(n); // nearby wall barrier density

    for (const it of state.items) {
      const d = DEFS[it.defId];
      if (!d) continue;
      const cx = it.x + d.size / 2;
      const cy = it.y + d.size / 2;

      // Collect HP stall & wall protection for Kill Zone and Entry Vulnerability
      if (d.category === "wall") {
        const wHp = getItemHp(it);
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            const gx = it.x + dx, gy = it.y + dy;
            if (gx < 0 || gy < 0 || gx >= GRID || gy >= GRID) continue;
            const dist = Math.hypot(dx, dy);
            if (dist > 2.5) continue;
            wallCount[gy * GRID + gx] += (wHp / 15000) * (1 - dist / 3);
          }
        }
        continue;
      }
      if (d.category !== "trap" && d.hp) {
        const hpW = d.hp * (invisProtected.has(it.id) ? 1.45 : 1.0);
        const rad = Math.min(6, d.size + 2);
        const r2 = rad * rad;
        for (let gy = Math.max(0, Math.floor(cy - rad)); gy <= Math.min(GRID - 1, Math.ceil(cy + rad)); gy++) {
          for (let gx = Math.max(0, Math.floor(cx - rad)); gx <= Math.min(GRID - 1, Math.ceil(cx + rad)); gx++) {
            const d2 = (gx + 0.5 - cx) ** 2 + (gy + 0.5 - cy) ** 2;
            if (d2 <= r2) hpField[gy * GRID + gx] += hpW * (1 - Math.sqrt(d2) / (rad + 1));
          }
        }
      }
      const valW = VALUE_WEIGHTS[it.defId] || 0;
      if (valW > 0) {
        const vRad = 9;
        const vr2 = vRad * vRad;
        for (let gy = Math.max(0, Math.floor(cy - vRad)); gy <= Math.min(GRID - 1, Math.ceil(cy + vRad)); gy++) {
          for (let gx = Math.max(0, Math.floor(cx - vRad)); gx <= Math.min(GRID - 1, Math.ceil(cx + vRad)); gx++) {
            const d2 = (gx + 0.5 - cx) ** 2 + (gy + 0.5 - cy) ** 2;
            if (d2 <= vr2) valueField[gy * GRID + gx] += valW * (1 - Math.sqrt(d2) / (vRad + 1));
          }
        }
      }

      const isTrap = d.category === "trap";
      if (isTrap && d.hidden && !state.hmIncludeTraps && state.heatmap !== "traps") continue;
      if (state.scoutView && d.hidden && state.heatmap !== "traps") continue;

      const st = getItemStats(it);
      // Skip Rage Spell Tower's flat dummy DPS — its real +60% buff is applied directly to boosted defenses!
      if (it.defId === "spell-tower" && (it.mode === "rage" || !it.mode || it.mode === "invis")) continue;

      const r = d.blastRange || st.range;
      if (!r) continue;
      const minR = st.minRange;
      const isHero = it.defId === "hero-banner";
      const isSweeper = it.defId === "air-sweeper";
      const hInfo = isHero ? (HERO_PRESSURE[it.mode || "queen"] || HERO_PRESSURE.queen) : null;
      const isCrafted = it.defId === "crafting-station";
      const craftedMode = isCrafted ? (it.mode || state.craftedVariant || "hero-hunter") : null;
      const craftedCfg = isCrafted ? BUILDING_MODES["crafting-station"].modes[craftedMode] : null;
      let baseDps = hInfo ? hInfo.dps : st.dps;
      // Effective threat overrides for special mechanics so heatmaps reflect true CoC combat danger:
      if (it.defId === "monolith") baseDps = 420; // 235 base + %HP bonus vs heroes/tanks
      else if (it.defId === "spiky-tower") baseDps = 180; // retaliatory %HP spikes when damaged
      else if (it.defId === "inferno-tower" && (it.mode || "multi") === "multi") baseDps = 480; // 160/beam × ~3 avg beams hitting a push
      let craftedBonusSplash = 0;
      let craftedKzBonus = 0;
      if (craftedCfg) {
        if (craftedMode === "hero-hunter") {
          // 145 base + 50% weighted 2x hero-snipe bonus (290 vs Heroes) + poison slow threat
          baseDps = craftedCfg.dps * 1.5;
          craftedKzBonus = 135; // poison slow keeps troops under nearby defense fire!
        } else if (craftedMode === "hot-candle") {
          // Effective mid-battle multi-flame output (decays 6 -> 4 -> 3 flames over duration)
          baseDps = craftedCfg.dps;
          craftedBonusSplash = 200;
        } else if (craftedMode === "cake-a-pult") {
          // 375 hit DPS + 950 detonation splash threat
          baseDps = craftedCfg.dps;
          craftedBonusSplash = craftedCfg.blastDmg * 0.45;
        }
      }
      const targets = hInfo ? hInfo.targets : st.targets;
      const boostMult = (!isTrap && !isHero && rageBoosted.has(it.id)) ? 1.6 : 1.0;
      const invisMult = (!isTrap && invisProtected.has(it.id)) ? 1.25 : 1.0;
      const effDps = baseDps * boostMult;

      // Tornado synergy bonus for nearby burst traps!
      let trapSyn = 1.0;
      if (isTrap && ["giant-bomb", "giga-bomb", "air-bomb", "seeking-air-mine"].includes(it.defId)) {
        for (const tt of tornadoes) {
          if (Math.hypot((tt.x + 0.5) - cx, (tt.y + 0.5) - cy) <= 5.5) { trapSyn = 1.35; break; }
        }
      }

      const r2 = r * r;
      const minR2 = minR * minR;
      const gx0 = Math.max(0, Math.floor(cx - r));
      const gx1 = Math.min(GRID - 1, Math.ceil(cx + r));
      const gy0 = Math.max(0, Math.floor(cy - r));
      const gy1 = Math.min(GRID - 1, Math.ceil(cy + r));

      for (let gy = gy0; gy <= gy1; gy++) {
        const dy = gy + 0.5 - cy;
        for (let gx = gx0; gx <= gx1; gx++) {
          const dx = gx + 0.5 - cx;
          const dist2 = dx * dx + dy * dy;
          if (dist2 > r2 || dist2 < minR2) continue;
          if (st.cone && !inCone(dx, dy, st.angle, st.cone)) continue;
          const dist = Math.sqrt(dist2);
          // Smooth tactical range falloff (1.00 near core -> 0.86 at max range)
          const falloff = 1.0 - 0.14 * (dist / r);
          const idx = gy * GRID + gx;

          if (isSweeper) {
            // Air Sweeper pushback control weight (stronger closer to nozzle!)
            const swVal = 240 * (1.0 - 0.45 * (dist / r));
            sweeper[idx] += swVal;
            air[idx] += swVal;
            continue;
          }
          if (isTrap) {
            const w = Math.max(1, (baseDps / 70) * trapSyn) * (it.defId === "tornado-trap" ? 2.2 : 1.0) * (it.defId === "giga-bomb" ? 2.5 : 1.0);
            traps[idx] += w * falloff;
            if (!d.hidden || state.hmIncludeTraps) {
              const tDps = effDps * trapSyn * falloff;
              total[idx] += tDps;
              if (targets === "air" || targets === "both") air[idx] += tDps;
              if (targets === "ground" || targets === "both") ground[idx] += tDps;
              if (st.splash) splash[idx] += tDps;
            }
          } else if (isHero) {
            const hVal = effDps * falloff;
            heroes[idx] += hVal;
            total[idx] += hVal;
            if (targets === "air" || targets === "both") air[idx] += hVal;
            if (targets === "ground" || targets === "both") ground[idx] += hVal;
          } else if (effDps > 0) {
            const val = effDps * falloff;
            const cSplash = craftedBonusSplash * boostMult * falloff;
            const cKz = craftedKzBonus * falloff;
            total[idx] += val;
            overlap[idx] += 1;
            killzone[idx] += (val + cKz) * invisMult;
            if (targets === "air" || targets === "both") air[idx] += val;
            if (targets === "ground" || targets === "both") ground[idx] += val;
            if (st.splash) splash[idx] += val + cSplash;
          }
        }
      }
    }

    // Pass 3: Compose Kill Zone (DPS × stall HP × overlap synergy) & Weak/Entry (high objective value ÷ defense + wall stall)
    let maxTotal = 1;
    for (let i = 0; i < n; i++) if (total[i] > maxTotal) maxTotal = total[i];
    for (let y = 0; y < GRID; y++) {
      for (let x = 0; x < GRID; x++) {
        const i = y * GRID + x;
        const ovFactor = 1 + Math.min(8, overlap[i]) * 0.08;
        const hpFactor = 1 + Math.min(1.0, hpField[i] / 12000) * 0.55;
        killzone[i] = (killzone[i] + splash[i] * 0.25 + heroes[i] * 0.8 + traps[i] * 35) * ovFactor * hpFactor;

        // Weak / Entry score peaks along outer & mid lanes with high nearby objective value and LOW DPS/wall cover!
        const distEdge = Math.min(x, y, GRID - 1 - x, GRID - 1 - y);
        const edgeAccess = distEdge <= 14 ? (1.0 - distEdge / 22) : 0.35;
        const defNorm = (total[i] + sweeper[i] * 0.35) / maxTotal;
        const wallNorm = Math.min(1.0, wallCount[i] / 4.5);
        const valScore = valueField[i];
        weak[i] = valScore > 0.2
          ? Math.max(0, (valScore * 120 * edgeAccess) / (0.35 + defNorm * 1.9 + wallNorm * 0.8))
          : 0;
      }
    }

    hmData = { total, air, ground, overlap, splash, traps, sweeper, heroes, killzone, weak, rageCount, invisCount, rageBoosted };
    heatmapDirty = false;
    updateHeatmapStats();
  }

  function activeHmArray() {
    if (!hmData) return null;
    if (state.heatmap === "dps") return hmData.total;
    if (state.heatmap === "air") return hmData.air;
    if (state.heatmap === "ground") return hmData.ground;
    if (state.heatmap === "splash") return hmData.splash;
    if (state.heatmap === "killzone") return hmData.killzone;
    if (state.heatmap === "weak") return hmData.weak;
    if (state.heatmap === "overlap") return hmData.overlap;
    if (state.heatmap === "traps") return hmData.traps;
    return null;
  }

  function hmColor(t, alpha) {
    // 0 -> indigo, 0.25 -> blue, 0.45 -> cyan, 0.65 -> green, 0.82 -> yellow, 1 -> red
    const stops = [
      [0.0,  [30,  27,  75]],
      [0.2,  [29,  78, 216]],
      [0.45, [6,  182, 212]],
      [0.65, [34, 197,  94]],
      [0.82, [234, 179,  8]],
      [1.0,  [239,  68,  68]]
    ];
    t = Math.max(0, Math.min(1, t));
    let a = stops[0], b = stops[stops.length - 1];
    for (let i = 0; i < stops.length - 1; i++) {
      if (t >= stops[i][0] && t <= stops[i + 1][0]) {
        a = stops[i]; b = stops[i + 1]; break;
      }
    }
    const f = (t - a[0]) / Math.max(1e-6, b[0] - a[0]);
    const r = Math.round(a[1][0] + (b[1][0] - a[1][0]) * f);
    const g = Math.round(a[1][1] + (b[1][1] - a[1][1]) * f);
    const bl = Math.round(a[1][2] + (b[1][2] - a[1][2]) * f);
    return `rgba(${r},${g},${bl},${alpha})`;
  }

  function updateHeatmapStats() {
    const metaEl = document.getElementById("hmMetaNote");
    if (!hmData || state.heatmap === "off") {
      document.getElementById("stCov").textContent = "—";
      document.getElementById("stAvg").textContent = "—";
      document.getElementById("stPeak").textContent = "—";
      document.getElementById("stBlind").textContent = "—";
      document.getElementById("hmMid").textContent = "Medium";
      document.getElementById("hmMax").textContent = "Max";
      if (metaEl) metaEl.textContent = "";
      return;
    }
    const arr = activeHmArray() || hmData.total;
    let covered = 0, sum = 0, peak = 0;
    for (let i = 0; i < arr.length; i++) {
      const v = arr[i];
      if (v > 0) covered++;
      sum += v;
      if (v > peak) peak = v;
    }
    const n = arr.length;
    const unit = state.heatmap === "overlap" ? " defs" : (state.heatmap === "traps" ? " syn" : (state.heatmap === "weak" ? " vuln" : ""));
    document.getElementById("stCov").textContent = `${Math.round((covered / n) * 100)}%`;
    document.getElementById("stAvg").textContent = `${Math.round(sum / n)}${unit}`;
    document.getElementById("stPeak").textContent = `${Math.round(peak)}${unit}`;
    document.getElementById("stBlind").textContent = `${n - covered}`;
    document.getElementById("hmMid").textContent = `${Math.round(peak / 2)}${unit}`;
    document.getElementById("hmMax").textContent = `${Math.round(peak)}${unit}`;
    if (metaEl) {
      const modeHelp = {
        dps: "Includes +60% Rage buffs, Crafted Defenses (2× Hero Hunter, Hot Candle, Cake-a-pult), Heroes (10t) & Giga Bomb.",
        air: "Includes Air Sweeper cones (15t), Rage buffs, Air Heroes & all 3 Crafted Defenses.",
        ground: "Ground DPS with Rage buffs, King/Heroes, Quake Tower, Crafted Defenses & Giga Bomb.",
        splash: "AoE/splash burst (TH, Firespitter, Revenge, Cake-a-pult 950 blast, Hot Candle, Wiz/SW, Mortar, Giga).",
        killzone: "DPS × overlap × HP stall × Invis × Hero Hunter Poison slow × Cake-a-pult blast × Tornado/trap burst.",
        weak: "Red = highest-value outer lanes with weakest DPS & wall cover (likely attacker entries!).",
        overlap: "Count of active defenses covering each tile (excludes blind/dead zones).",
        traps: "Trap burst density with +35% Tornado Trap synergy bonus for paired GB/GG/AB/SAM."
      };
      const auraInfo = (hmData.rageCount || hmData.invisCount)
        ? ` · ${hmData.rageCount} boosted by Rage, ${hmData.invisCount} hidden by Invis`
        : "";
      metaEl.textContent = (modeHelp[state.heatmap] || "") + auraInfo;
    }
  }

  // --- Rendering ---
  function drawTilePoly(x, y, s = 1) {
    const p0 = tileToScreen(x, y);
    const p1 = tileToScreen(x + s, y);
    const p2 = tileToScreen(x + s, y + s);
    const p3 = tileToScreen(x, y + s);
    ctx.beginPath();
    ctx.moveTo(p0.x, p0.y);
    ctx.lineTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.lineTo(p3.x, p3.y);
    ctx.closePath();
  }

  function drawIsoBlock(x, y, s, hPx, topColor, baseColor, strokeColor) {
    const p0 = tileToScreen(x, y);
    const p1 = tileToScreen(x + s, y);
    const p2 = tileToScreen(x + s, y + s);
    const p3 = tileToScreen(x, y + s);

    // left face
    ctx.fillStyle = shadeColor(baseColor, -22);
    ctx.beginPath();
    ctx.moveTo(p3.x, p3.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.lineTo(p2.x, p2.y - hPx);
    ctx.lineTo(p3.x, p3.y - hPx);
    ctx.closePath();
    ctx.fill();

    // right face
    ctx.fillStyle = shadeColor(baseColor, -8);
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.lineTo(p2.x, p2.y - hPx);
    ctx.lineTo(p1.x, p1.y - hPx);
    ctx.closePath();
    ctx.fill();

    // top face
    ctx.fillStyle = topColor;
    ctx.beginPath();
    ctx.moveTo(p0.x, p0.y - hPx);
    ctx.lineTo(p1.x, p1.y - hPx);
    ctx.lineTo(p2.x, p2.y - hPx);
    ctx.lineTo(p3.x, p3.y - hPx);
    ctx.closePath();
    ctx.fill();

    if (strokeColor) {
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }

  function shadeColor(hex, pct) {
    const num = parseInt(hex.slice(1), 16);
    let r = (num >> 16) + pct;
    let g = ((num >> 8) & 255) + pct;
    let b = (num & 255) + pct;
    r = Math.max(0, Math.min(255, r));
    g = Math.max(0, Math.min(255, g));
    b = Math.max(0, Math.min(255, b));
    return `rgb(${r},${g},${b})`;
  }

  function drawIsoRange(cx, cy, radius, stroke, fill) {
    if (radius <= 0) return;
    ctx.beginPath();
    const steps = 64;
    for (let i = 0; i <= steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      const p = tileToScreen(cx + Math.cos(a) * radius, cy + Math.sin(a) * radius);
      if (i === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    }
    ctx.closePath();
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }
  }

  function render() {
    const cw = canvas.clientWidth;
    const ch = canvas.clientHeight;
    ctx.clearRect(0, 0, cw, ch);

    // Base diamond floor
    drawTilePoly(0, 0, GRID);
    ctx.fillStyle = "#161c2c";
    ctx.fill();
    ctx.strokeStyle = "#2b3552";
    ctx.lineWidth = 2;
    ctx.stroke();

    // Optional warped screenshot underlay (from Import Image / Screenshot Scanner!)
    if (state.underlayCanvas) {
      const uc = state.underlayCanvas;
      const p0 = tileToScreen(0, 0);
      const pX = tileToScreen(GRID, 0);
      const pY = tileToScreen(0, GRID);
      ctx.save();
      drawTilePoly(0, 0, GRID);
      ctx.clip();
      ctx.globalAlpha = state.underlayOpacity ?? 0.42;
      const a = (pX.x - p0.x) / uc.width;
      const b = (pX.y - p0.y) / uc.width;
      const c = (pY.x - p0.x) / uc.height;
      const d = (pY.y - p0.y) / uc.height;
      ctx.transform(a, b, c, d, p0.x, p0.y);
      ctx.drawImage(uc, 0, 0);
      ctx.restore();
    }

    // Checkerboard subtle tiles + optional grid
    if (state.showGrid) {
      ctx.strokeStyle = "rgba(148, 163, 184, 0.11)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 1; i < GRID; i++) {
        let a = tileToScreen(i, 0), b = tileToScreen(i, GRID);
        ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
        a = tileToScreen(0, i); b = tileToScreen(GRID, i);
        ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
      }
      ctx.stroke();

      // Center guide crosshairs
      ctx.strokeStyle = "rgba(16, 185, 129, 0.18)";
      ctx.beginPath();
      let c1 = tileToScreen(22, 0), c2 = tileToScreen(22, GRID);
      ctx.moveTo(c1.x, c1.y); ctx.lineTo(c2.x, c2.y);
      c1 = tileToScreen(0, 22); c2 = tileToScreen(GRID, 22);
      ctx.moveTo(c1.x, c1.y); ctx.lineTo(c2.x, c2.y);
      ctx.stroke();
    }

    // Symmetry & Giant Arrow / Backpack alignment lines
    if (state.symmetry !== "off") {
      const m = state.symmetry;
      const drawAxis = (p0, p1, color, dash) => {
        ctx.save();
        ctx.setLineDash(dash || [6, 5]);
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.9;
        ctx.beginPath(); ctx.moveTo(p0.x, p0.y); ctx.lineTo(p1.x, p1.y); ctx.stroke();
        ctx.restore();
      };
      if (m === "x" || m === "4way" || m === "8way") {
        drawAxis(tileToScreen(22, 0), tileToScreen(22, GRID), "rgba(52, 211, 153, 0.78)");
      }
      if (m === "y" || m === "4way" || m === "8way") {
        drawAxis(tileToScreen(0, 22), tileToScreen(GRID, 22), "rgba(52, 211, 153, 0.78)");
      }
      if (m === "diag1" || m === "4diag" || m === "8way") {
        // Straight vertical screen line (main Giant Arrow / Backpack path!)
        drawAxis(tileToScreen(0, 0), tileToScreen(GRID, GRID), "rgba(251, 191, 36, 0.85)", [8, 4]);
      }
      if (m === "diag2" || m === "4diag" || m === "8way") {
        // Straight horizontal screen line (main Giant Arrow / Backpack path!)
        drawAxis(tileToScreen(GRID, 0), tileToScreen(0, GRID), "rgba(56, 189, 248, 0.85)", [8, 4]);
      }
      if (m === "rot180" || m === "4way" || m === "4diag" || m === "8way") {
        const c = tileToScreen(22, 22);
        ctx.save();
        ctx.strokeStyle = "rgba(251, 191, 36, 0.9)";
        ctx.fillStyle = "rgba(251, 191, 36, 0.25)";
        ctx.lineWidth = 1.8;
        ctx.beginPath(); ctx.arc(c.x, c.y, 7, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.restore();
      }
    }

    // Heatmap layer
    if (state.heatmap !== "off") {
      if (heatmapDirty) computeHeatmap();
      const arr = activeHmArray();
      if (arr) {
        let peak = 1;
        for (let i = 0; i < arr.length; i++) if (arr[i] > peak) peak = arr[i];
        for (let gy = 0; gy < GRID; gy++) {
          for (let gx = 0; gx < GRID; gx++) {
            const v = arr[gy * GRID + gx];
            if (v <= 0) continue;
            drawTilePoly(gx, gy, 1);
            ctx.fillStyle = hmColor(v / peak, state.hmOpacity);
            ctx.fill();
          }
        }
      }
    }

    // Goofy Goblins merged 1-tile no-deploy zone (soft white wash + crisp outer contour line)
    // Excludes traps; includes all buildings and walls. Touching/overlapping zones merge automatically!
    const baseDep = computeDeployGrid();
    ctx.save();
    if (!state.showDeploy) {
      // 1) Soft translucent white wash across all protected tiles (drawn before buildings)
      ctx.fillStyle = "rgba(255, 255, 255, 0.065)";
      for (let gy = 0; gy < GRID; gy++) {
        for (let gx = 0; gx < GRID; gx++) {
          if (!baseDep.prot[gy * GRID + gx]) continue;
          drawTilePoly(gx, gy, 1);
          ctx.fill();
        }
      }
      // 2) Crisp bright white 1px contour strictly along the outer merged boundary
      ctx.strokeStyle = "rgba(255, 255, 255, 0.62)";
      ctx.lineWidth = Math.max(1, 1.15);
      ctx.beginPath();
      for (let gy = 0; gy < GRID; gy++) {
        for (let gx = 0; gx < GRID; gx++) {
          if (!baseDep.prot[gy * GRID + gx]) continue;
          const isEdge = (nx, ny) => nx < 0 || ny < 0 || nx >= GRID || ny >= GRID || !baseDep.prot[ny * GRID + nx];
          if (isEdge(gx, gy - 1)) { const a = tileToScreen(gx, gy), b = tileToScreen(gx + 1, gy); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); }
          if (isEdge(gx + 1, gy)) { const a = tileToScreen(gx + 1, gy), b = tileToScreen(gx + 1, gy + 1); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); }
          if (isEdge(gx, gy + 1)) { const a = tileToScreen(gx, gy + 1), b = tileToScreen(gx + 1, gy + 1); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); }
          if (isEdge(gx - 1, gy)) { const a = tileToScreen(gx, gy), b = tileToScreen(gx, gy + 1); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); }
        }
      }
      ctx.stroke();
      // While dragging, highlight any internal drop hole that opens up inside the base!
      if (state.dragging && state.dragging.mode === "move" && (state.dragging.dx || state.dragging.dy)) {
        ctx.fillStyle = "rgba(239, 68, 68, 0.34)";
        ctx.strokeStyle = "rgba(252, 165, 165, 0.72)";
        ctx.lineWidth = 1;
        for (let gy = 0; gy < GRID; gy++) {
          for (let gx = 0; gx < GRID; gx++) {
            const idx = gy * GRID + gx;
            if (!baseDep.prot[idx] && !baseDep.outside[idx]) {
              drawTilePoly(gx, gy, 1);
              ctx.fill();
              ctx.stroke();
            }
          }
        }
      }
    }
    ctx.restore();

    // Deployable / No-Deploy outline + internal Holes detector
    if (state.showDeploy) {
      const { prot, outside } = baseDep;
      for (let gy = 0; gy < GRID; gy++) {
        for (let gx = 0; gx < GRID; gx++) {
          const idx = gy * GRID + gx;
          if (!prot[idx] && !outside[idx]) {
            // Internal DROP HOLE inside base!
            drawTilePoly(gx, gy, 1);
            ctx.fillStyle = "rgba(239, 68, 68, 0.58)";
            ctx.fill();
            ctx.strokeStyle = "#fca5a5";
            ctx.lineWidth = 1;
            ctx.stroke();
          } else if (prot[idx]) {
            // Outline outer boundary edges where protected meets deployable
            const isEdge = (nx, ny) => nx < 0 || ny < 0 || nx >= GRID || ny >= GRID || !prot[ny * GRID + nx];
            ctx.strokeStyle = "rgba(248, 113, 113, 0.9)";
            ctx.lineWidth = 2;
            if (isEdge(gx, gy - 1)) { const a = tileToScreen(gx, gy), b = tileToScreen(gx + 1, gy); ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); }
            if (isEdge(gx + 1, gy)) { const a = tileToScreen(gx + 1, gy), b = tileToScreen(gx + 1, gy + 1); ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); }
            if (isEdge(gx, gy + 1)) { const a = tileToScreen(gx, gy + 1), b = tileToScreen(gx + 1, gy + 1); ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); }
            if (isEdge(gx - 1, gy)) { const a = tileToScreen(gx, gy), b = tileToScreen(gx, gy + 1); ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); }
          }
        }
      }
    }

    // Defense Ranges (G toggle, selected building, or hovering a Spell Tower!)
    const rangeDm = (state.dragging && state.dragging.mode === "move" && (state.dragging.dx || state.dragging.dy))
      ? state.dragging : null;
    const rangeSwap = rangeDm && rangeDm.swapTarget ? rangeDm.swapTarget : null;
    const rangeDragOrig = rangeDm && rangeDm.orig.size === 1 ? Array.from(rangeDm.orig.values())[0] : null;
    const hoveredItem = state.hoverInt ? findItemAt(state.hoverInt.x, state.hoverInt.y) : null;
    const activeSpellTowerHover = hoveredItem && hoveredItem.defId === "spell-tower" ? hoveredItem : null;
    if (state.showRanges || state.selected.size > 0 || activeSpellTowerHover) {
      for (const it of state.items) {
        const d = DEFS[it.defId];
        if (!d) continue;
        const st = getItemStats(it);
        if (!st.range && !st.triggerRange) continue;
        if (state.scoutView && d.hidden) continue;
        const isSel = state.selected.has(it.id);
        const isHoverST = activeSpellTowerHover && activeSpellTowerHover.id === it.id;
        if (!state.showRanges && !isSel && !isHoverST) continue;
        // Live-follow dragged building (and swapped partner!) while dragging
        let ix = it.x, iy = it.y;
        if (rangeDm && rangeDm.orig.has(it.id)) {
          const o = rangeDm.orig.get(it.id);
          ix = o.x + rangeDm.dx;
          iy = o.y + rangeDm.dy;
        } else if (rangeSwap && rangeDragOrig && it.id === rangeSwap.id) {
          ix = rangeDragOrig.x;
          iy = rangeDragOrig.y;
        }
        const cx = ix + d.size / 2;
        const cy = iy + d.size / 2;
        const drawIt = (ix !== it.x || iy !== it.y) ? Object.assign({}, it, { x: ix, y: iy }) : it;

        // Special rich visualizer for Spell Towers (Rage / Invis / Poison / Quake)!
        if (it.defId === "spell-tower") {
          const mode = it.mode || "rage";
          const meta = SPELL_TOWER_META[mode] || SPELL_TOWER_META.rage;
          if (isSel || isHoverST) {
            ctx.save();
            ctx.setLineDash([5, 4]);
            drawIsoRange(cx, cy, st.range, meta.color, meta.kind === "attack" ? meta.fill : null);
            ctx.restore();
            if (meta.kind === "buff") {
              drawIsoRange(cx, cy, meta.spellRadius, meta.color, meta.fill);
              const affected = getSpellTowerAffected(drawIt);
              for (const ab of affected) {
                const ad = DEFS[ab.defId];
                if (!ad) continue;
                drawTilePoly(ab.x, ab.y, ad.size);
                ctx.fillStyle = meta.bldgFill;
                ctx.fill();
                ctx.strokeStyle = meta.bldgStroke;
                ctx.lineWidth = 2;
                ctx.stroke();
              }
            } else if (state.hoverTile && Math.hypot(state.hoverTile.x - cx, state.hoverTile.y - cy) <= st.range + 0.5) {
              drawIsoRange(state.hoverTile.x, state.hoverTile.y, meta.spellRadius, meta.color, meta.fill);
            } else {
              ctx.save();
              ctx.setLineDash([3, 3]);
              drawIsoRange(cx, cy, meta.spellRadius, meta.color + "aa", null);
              ctx.restore();
            }
          } else {
            drawIsoRange(cx, cy, st.range, meta.color + "66", null);
          }
          continue;
        }

        // Clan Castle trigger radius (distinct dashed sky-blue ring)
        if (d.isTrigger) {
          ctx.save();
          ctx.setLineDash([6, 4]);
          drawIsoRange(cx, cy, st.range, isSel ? "rgba(125, 211, 252, 0.90)" : "rgba(125, 211, 252, 0.42)", isSel ? "rgba(56, 189, 248, 0.08)" : null);
          ctx.restore();
          continue;
        }

        // Guardian Shrine: solid attack range + dashed teal trigger/alert/log ring
        if (it.defId === "guardian-shrine") {
          const strokeAtk = isSel ? "rgba(45, 212, 191, 0.92)" : "rgba(45, 212, 191, 0.42)";
          const fillAtk = isSel ? "rgba(20, 184, 166, 0.12)" : null;
          drawIsoRange(cx, cy, st.range, strokeAtk, fillAtk);
          if (st.triggerRange && (isSel || state.showRanges)) {
            ctx.save();
            ctx.setLineDash([6, 4]);
            drawIsoRange(cx, cy, st.triggerRange, isSel ? "rgba(94, 234, 212, 0.72)" : "rgba(94, 234, 212, 0.25)", isSel ? "rgba(45, 212, 191, 0.04)" : null);
            ctx.restore();
          }
          continue;
        }

        const stroke = isSel ? "rgba(248, 113, 113, 0.78)" : (st.targets === "air" ? "rgba(248, 113, 113, 0.42)" : "rgba(255, 255, 255, 0.24)");
        const fill = isSel ? "rgba(244, 63, 94, 0.09)" : null;
        if (st.cone) {
          drawIsoCone(cx, cy, Math.min(st.range, 28), st.angle, st.cone, stroke, fill || "rgba(56,189,248,0.12)");
        } else {
          drawIsoRange(cx, cy, Math.min(st.range, 28), stroke, fill);
        }
        if (st.minRange && isSel) {
          drawIsoRange(cx, cy, st.minRange, "rgba(239,68,68,0.8)", "rgba(239,68,68,0.18)");
        }
      }
    }

    // Build fast wall lookup set for seamless connected-wall rendering
    const wallSet = new Set();
    for (const it of state.items) {
      if (it.defId === "wall") wallSet.add(`${it.x},${it.y}`);
    }

    // Sort back-to-front by front-most bottom corner so 3x3/4x4 buildings (e.g. Guardian Shrine)
    // are never clipped/eaten by adjacent 1x1 walls!
    const sorted = state.items.slice().sort((a, b) => {
      const sa = DEFS[a.defId]?.size || 1;
      const sb = DEFS[b.defId]?.size || 1;
      const da = (a.x + sa) + (a.y + sa);
      const db = (b.x + sb) + (b.y + sb);
      if (da !== db) return da - db;
      // Draw flat walls behind taller buildings on exact depth ties
      const wa = a.defId === "wall" ? 0 : 1;
      const wb = b.defId === "wall" ? 0 : 1;
      return wa - wb;
    });
    const hmFade = state.heatmap !== "off" ? 0.58 : 1.0;

    function drawIsoPrism(x1, y1, x2, y2, h, topCol, rightCol, leftCol, strokeCol) {
      const p0 = tileToScreen(x1, y1);
      const p1 = tileToScreen(x2, y1);
      const p2 = tileToScreen(x2, y2);
      const p3 = tileToScreen(x1, y2);

      // Left / South face
      ctx.fillStyle = leftCol;
      ctx.beginPath();
      ctx.moveTo(p3.x, p3.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.lineTo(p2.x, p2.y - h);
      ctx.lineTo(p3.x, p3.y - h);
      ctx.closePath();
      ctx.fill();
      if (strokeCol) { ctx.strokeStyle = strokeCol; ctx.lineWidth = Math.max(0.6, 0.9 * state.zoom); ctx.stroke(); }

      // Right / East face
      ctx.fillStyle = rightCol;
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.lineTo(p2.x, p2.y - h);
      ctx.lineTo(p1.x, p1.y - h);
      ctx.closePath();
      ctx.fill();
      if (strokeCol) { ctx.strokeStyle = strokeCol; ctx.lineWidth = Math.max(0.6, 0.9 * state.zoom); ctx.stroke(); }

      // Top face
      ctx.fillStyle = topCol;
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y - h);
      ctx.lineTo(p1.x, p1.y - h);
      ctx.lineTo(p2.x, p2.y - h);
      ctx.lineTo(p3.x, p3.y - h);
      ctx.closePath();
      ctx.fill();
      if (strokeCol) { ctx.strokeStyle = strokeCol; ctx.lineWidth = Math.max(0.6, 0.9 * state.zoom); ctx.stroke(); }
    }

    function drawConnectedWall(gx, gy, isSel) {
      const hasE = wallSet.has(`${gx + 1},${gy}`);
      const hasW = wallSet.has(`${gx - 1},${gy}`);
      const hasS = wallSet.has(`${gx},${gy + 1}`);
      const hasN = wallSet.has(`${gx},${gy - 1}`);
      const isHoriz = hasE && hasW && !hasN && !hasS;
      const isVert = hasN && hasS && !hasE && !hasW;
      const isStraight = isHoriz || isVert;

      const outline = "#1a1626";
      const beamTop = isSel ? "#c9e4ff" : "#7b6f9e";
      const beamGoldR = isSel ? "#86b6e8" : "#c8b256";
      const beamGoldL = isSel ? "#689bd1" : "#9c8a43";
      const pillarTop = isSel ? "#d7ecff" : "#746894";
      const pillarR = isSel ? "#86b6e8" : "#564c73";
      const pillarL = isSel ? "#689bd1" : "#443c5c";
      const beamH = 6.2 * state.zoom;
      const pillarH = 8.4 * state.zoom;

      // Exact Goofy Goblins Lv 19 wall look:
      // - Straight runs: slim beam with golden side bands + purple top strip
      // - Corners / endpoints / T-junctions / crosses / isolated walls: chunky square purple pillar
      if (isHoriz) {
        drawIsoPrism(gx, gy + 0.25, gx + 1, gy + 0.75, beamH, beamTop, beamGoldR, beamGoldL, outline);
      } else if (isVert) {
        drawIsoPrism(gx + 0.25, gy, gx + 0.75, gy + 1, beamH, beamTop, beamGoldR, beamGoldL, outline);
      } else {
        // Draw slim connectors into each adjacent neighbor first, then cap with chunky square pillar
        if (hasN) drawIsoPrism(gx + 0.25, gy, gx + 0.75, gy + 0.5, beamH, beamTop, beamGoldR, beamGoldL, outline);
        if (hasW) drawIsoPrism(gx, gy + 0.25, gx + 0.5, gy + 0.75, beamH, beamTop, beamGoldR, beamGoldL, outline);
        drawIsoPrism(gx + 0.14, gy + 0.14, gx + 0.86, gy + 0.86, pillarH, pillarTop, pillarR, pillarL, outline);
        if (hasE) drawIsoPrism(gx + 0.5, gy + 0.25, gx + 1, gy + 0.75, beamH, beamTop, beamGoldR, beamGoldL, outline);
        if (hasS) drawIsoPrism(gx + 0.25, gy + 0.5, gx + 0.75, gy + 1, beamH, beamTop, beamGoldR, beamGoldL, outline);
      }
      if (!isStraight && isSel) {
        // Re-cap top brightly so selected corner/pillar clearly glows ice-blue
        const p0 = tileToScreen(gx + 0.14, gy + 0.14);
        const p1 = tileToScreen(gx + 0.86, gy + 0.14);
        const p2 = tileToScreen(gx + 0.86, gy + 0.86);
        const p3 = tileToScreen(gx + 0.14, gy + 0.86);
        ctx.fillStyle = "#d7ecff";
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y - pillarH); ctx.lineTo(p1.x, p1.y - pillarH);
        ctx.lineTo(p2.x, p2.y - pillarH); ctx.lineTo(p3.x, p3.y - pillarH);
        ctx.closePath(); ctx.fill();
      }
    }

    const movingIds = (state.dragging && state.dragging.mode === "move" && (state.dragging.dx || state.dragging.dy))
      ? state.dragging.orig : null;

    // Flat subtle footprint base pads (no raised 3D offset, so Goofy Goblins sprites align identically to the 4:3 grid!)
    if (!state.wallsOnly && !state.trapsOnly) {
      const PAD_RIMS = {
        townhall: "rgba(245, 198, 92, 0.34)",
        defense:  "rgba(94, 166, 182, 0.26)",
        army:     "rgba(129, 140, 248, 0.24)",
        resource: "rgba(217, 174, 96, 0.22)",
        misc:     "rgba(110, 178, 146, 0.24)"
      };
      const inset = 0.04;
      ctx.save();
      ctx.globalAlpha = hmFade * 0.92;
      for (const it of sorted) {
        if (movingIds && movingIds.has(it.id)) continue;
        const d = DEFS[it.defId];
        if (!d || d.category === "trap" || d.category === "wall") continue;
        if (state.scoutView && d.hidden) continue;
        const x0 = it.x + inset, y0 = it.y + inset;
        const x1 = it.x + d.size - inset, y1 = it.y + d.size - inset;
        const p0 = tileToScreen(x0, y0), p1 = tileToScreen(x1, y0);
        const p2 = tileToScreen(x1, y1), p3 = tileToScreen(x0, y1);
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y); ctx.lineTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y); ctx.lineTo(p3.x, p3.y);
        ctx.closePath();
        ctx.fillStyle = "rgba(255, 255, 255, 0.025)";
        ctx.fill();
        ctx.save();
        if (it.defId === "hidden-tesla") ctx.setLineDash([3, 3]);
        ctx.strokeStyle = it.defId === "hidden-tesla" ? "rgba(56, 189, 248, 0.38)" : (PAD_RIMS[d.category] || PAD_RIMS.defense);
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.restore();
      }
      ctx.restore();
    }

    ctx.save();
    for (const it of sorted) {
      // Hide picked-up object(s) from their original position while dragging!
      if (movingIds && movingIds.has(it.id)) continue;
      const d = DEFS[it.defId];
      if (!d) continue;
      if (state.scoutView && !state.trapsOnly && d.hidden) continue;
      const isGhost = (state.wallsOnly && d.category !== "wall") || (state.trapsOnly && d.category !== "trap");
      if (isGhost) {
        if (d.category === "trap") continue;
        ctx.globalAlpha = 1;
        drawTilePoly(it.x + 0.06, it.y + 0.06, d.size - 0.12);
        ctx.fillStyle = d.category === "wall" ? "rgba(181,171,201,0.12)" : "rgba(148,163,184,0.14)";
        ctx.fill();
        ctx.strokeStyle = d.category === "wall" ? "rgba(181,171,201,0.35)" : "rgba(148,163,184,0.38)";
        ctx.lineWidth = 1;
        ctx.stroke();
        continue;
      }
      const isSel = state.selected.has(it.id);

      // Render walls as Goofy Goblins pillar + slim gold-trimmed beams
      if (d.category === "wall") {
        ctx.globalAlpha = hmFade;
        drawConnectedWall(it.x, it.y, isSel);
        continue;
      }

      // Draw crisp glowing yellow-green footprint border under selected non-wall building (like Army Camp ref)
      if (isSel) {
        ctx.globalAlpha = 1;
        drawTilePoly(it.x, it.y, d.size);
        ctx.fillStyle = "rgba(234, 179, 8, 0.14)";
        ctx.fill();
        ctx.strokeStyle = "#d9c84e";
        ctx.lineWidth = 2;
        ctx.stroke();
      }

      ctx.globalAlpha = d.category === "trap" ? 0.92 : hmFade;
      const rec = state.showSprites ? getSpriteRecord(it.defId, it.lv, it.mode, it.angle) : null;
      if (rec) {
        const pTop = tileToScreen(it.x, it.y);
        const pBot = tileToScreen(it.x + d.size, it.y + d.size);
        const pLeft = tileToScreen(it.x, it.y + d.size);
        const pRight = tileToScreen(it.x + d.size, it.y);
        const dr = computeSpriteDrawRect(it.defId, d, rec, pTop, pBot, pLeft, pRight);
        if (d.category === "trap" && !dr.isGG) {
          ctx.fillStyle = "rgba(0,0,0,0.28)";
          ctx.beginPath();
          ctx.ellipse(dr.cx, dr.centerY + dr.footH * 0.08, dr.footW * 0.28, dr.footH * 0.22, 0, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.drawImage(rec.img, dr.sx, dr.sy, dr.sw, dr.sh, dr.dx, dr.dy, dr.dw, dr.dh);
      } else if (d.category === "wall") {
        drawIsoBlock(it.x, it.y, 1, 7 * state.zoom, d.top, d.color, isSel ? "#60a5fa" : "rgba(15,23,42,0.5)");
      } else if (d.category === "trap") {
        drawTilePoly(it.x, it.y, d.size);
        ctx.fillStyle = d.color;
        ctx.fill();
        ctx.strokeStyle = isSel ? "#60a5fa" : "rgba(255,255,255,0.45)";
        ctx.lineWidth = isSel ? 2 : 1;
        ctx.stroke();
        if (state.zoom >= 0.72) {
          const c = tileToScreen(it.x + d.size / 2, it.y + d.size / 2);
          ctx.fillStyle = "#fff";
          ctx.font = `700 ${Math.max(8, Math.round(9 * state.zoom))}px sans-serif`;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(d.abbr, c.x, c.y);
        }
      } else {
        const h = (d.size >= 4 ? 7 : d.size === 3 ? 5 : 4) * state.zoom;
        drawIsoBlock(it.x + 0.06, it.y + 0.06, d.size - 0.12, h, d.top, d.color, isSel ? "#93c5fd" : "rgba(15,23,42,0.65)");
        if (state.zoom >= 0.35) {
          const c = tileToScreen(it.x + d.size / 2, it.y + d.size / 2);
          ctx.fillStyle = "rgba(10,12,20,0.9)";
          ctx.font = `800 ${Math.max(9, Math.round((d.size >= 4 ? 13 : 10) * state.zoom))}px sans-serif`;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(d.abbr, c.x, c.y - h);
        }
      }

      if (isSel) {
        drawTilePoly(it.x, it.y, d.size);
        ctx.strokeStyle = "#60a5fa";
        ctx.lineWidth = 2.2;
        ctx.stroke();
      }
    }
    ctx.restore();

    // Ghost preview when placing or painting walls
    if (state.hoverInt && (state.tool === "place" || state.tool === "wall")) {
      const defId = state.tool === "wall" ? "wall" : state.placeDefId;
      if (defId && DEFS[defId]) {
        const d = DEFS[defId];
        const pts = symPositions(defId, state.hoverInt.x, state.hoverInt.y);
        for (const p of pts) {
          const ok = canPlace(defId, p.x, p.y);
          drawTilePoly(p.x, p.y, d.size);
          ctx.fillStyle = ok ? "rgba(16, 185, 129, 0.38)" : "rgba(239, 68, 68, 0.4)";
          ctx.fill();
          ctx.strokeStyle = ok ? "#34d399" : "#f87171";
          ctx.lineWidth = 2;
          ctx.stroke();
          if (d.range && ok) {
            drawIsoRange(p.x + d.size / 2, p.y + d.size / 2, Math.min(d.range, 28), "rgba(52,211,153,0.7)", null);
          }
        }
      }
    }

    // Spell Value Checker overlay
    if (state.spellMode && state.hoverTile) {
      const sp = SPELLS[state.spellMode];
      drawIsoRange(state.hoverTile.x, state.hoverTile.y, sp.radius, sp.color, sp.color + "28");
    }

    // AI Trap Placement Suggestions overlay (with Tornado synergy lines + Giga Bomb & Skeleton mode tags)
    if (state.showAiTraps && state.aiTrapSuggestions.length) {
      const tt = state.aiTrapSuggestions.find(s => s.defId === "tornado-trap");
      if (tt) {
        const tc = tileToScreen(tt.x + 0.5, tt.y + 0.5);
        ctx.save();
        ctx.setLineDash([4, 4]);
        ctx.lineWidth = 1.6;
        for (const s of state.aiTrapSuggestions) {
          if (s === tt) continue;
          if (!["giant-bomb", "giga-bomb", "air-bomb", "seeking-air-mine"].includes(s.defId)) continue;
          const sd = DEFS[s.defId];
          if (!sd) continue;
          const dist = Math.hypot((s.x + sd.size / 2) - (tt.x + 0.5), (s.y + sd.size / 2) - (tt.y + 0.5));
          if (dist <= 6.2) {
            const sc = tileToScreen(s.x + sd.size / 2, s.y + sd.size / 2);
            ctx.strokeStyle = s.defId === "giga-bomb" ? "rgba(251,146,60,0.75)" : s.defId === "air-bomb" ? "rgba(248,113,113,0.65)" : "rgba(56,189,248,0.65)";
            ctx.beginPath();
            ctx.moveTo(tc.x, tc.y);
            ctx.lineTo(sc.x, sc.y);
            ctx.stroke();
          }
        }
        ctx.restore();
      }
      const palette = {
        "giga-bomb":        ["rgba(234,88,12,0.62)",  "#fdba74"],
        "tornado-trap":     ["rgba(14,165,233,0.65)", "#7dd3fc"],
        "giant-bomb":       ["rgba(16,185,129,0.52)", "#6ee7b7"],
        "spring-trap":      ["rgba(217,119,6,0.58)",  "#fcd34d"],
        "skeleton-trap":    ["rgba(132,204,22,0.52)", "#bef264"],
        "bomb":             ["rgba(100,116,139,0.60)","#cbd5e1"],
        "air-bomb":         ["rgba(239,68,68,0.64)",  "#fca5a5"],
        "seeking-air-mine": ["rgba(59,130,246,0.58)", "#93c5fd"]
      };
      for (const s of state.aiTrapSuggestions) {
        const sd = DEFS[s.defId];
        if (!sd) continue;
        drawTilePoly(s.x, s.y, sd.size);
        const [fillC, strokeC] = palette[s.defId] || ["rgba(16,185,129,0.50)", "#6ee7b7"];
        ctx.fillStyle = fillC;
        ctx.fill();
        ctx.strokeStyle = strokeC;
        ctx.lineWidth = s.defId === "giga-bomb" || s.defId === "tornado-trap" ? 2.4 : 1.8;
        ctx.stroke();
        const c = tileToScreen(s.x + sd.size / 2, s.y + sd.size / 2);
        const label = s.defId === "skeleton-trap" ? (s.mode === "air" ? "SK·A" : "SK·G") : sd.abbr;
        ctx.fillStyle = "#fff";
        ctx.font = `800 ${Math.max(8, Math.round((s.defId === "giga-bomb" ? 10 : 8.5) * state.zoom))}px sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(label, c.x, c.y);
      }
    }

    // Hidden Tesla Strategy Suggestions + dummy 2x2 decoy spots
    if (state.showAiTeslas && (state.aiTeslaSuggestions.length || state.aiTeslaDecoys.length)) {
      for (const dxy of state.aiTeslaDecoys) {
        ctx.save();
        ctx.setLineDash([4, 3]);
        drawTilePoly(dxy.x, dxy.y, 2);
        ctx.fillStyle = "rgba(148, 163, 184, 0.22)";
        ctx.fill();
        ctx.strokeStyle = "rgba(203, 213, 225, 0.72)";
        ctx.lineWidth = 1.6;
        ctx.stroke();
        ctx.restore();
        const dc = tileToScreen(dxy.x + 1, dxy.y + 1);
        ctx.fillStyle = "#e2e8f0";
        ctx.font = `700 ${Math.max(9, Math.round(10 * state.zoom))}px sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("?", dc.x, dc.y);
      }
      for (const s of state.aiTeslaSuggestions) {
        drawTilePoly(s.x, s.y, 2);
        ctx.fillStyle = "rgba(6, 182, 212, 0.42)";
        ctx.fill();
        ctx.strokeStyle = "#67e8f9";
        ctx.lineWidth = 2.2;
        ctx.stroke();
        const c = tileToScreen(s.x + 1, s.y + 1);
        ctx.fillStyle = "#ecfeff";
        ctx.font = `800 ${Math.max(8, Math.round(9.5 * state.zoom))}px sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("HT", c.x, c.y);
      }
    }

    // Live floating picked-up building preview (original spot is hidden; cyan highlight when swapping same-size building!)
    if (state.dragging && state.dragging.mode === "move" && (state.dragging.dx || state.dragging.dy)) {
      const dm = state.dragging;
      const isSwap = !!dm.swapTarget;
      for (const [id, o] of dm.orig) {
        const it = state.items.find(x => x.id === id);
        if (!it || !DEFS[it.defId]) continue;
        const dd = DEFS[it.defId];
        // Show subtle cyan dashed outline at original empty slot when ready to swap
        if (isSwap) {
          ctx.save();
          ctx.setLineDash([4, 3]);
          drawTilePoly(o.x, o.y, dd.size);
          ctx.fillStyle = "rgba(56, 189, 248, 0.16)";
          ctx.fill();
          ctx.strokeStyle = "#38bdf8";
          ctx.lineWidth = 1.8;
          ctx.stroke();
          ctx.restore();
        }
        const tx = o.x + dm.dx;
        const ty = o.y + dm.dy;
        drawTilePoly(tx, ty, dd.size);
        ctx.fillStyle = isSwap ? "rgba(56, 189, 248, 0.34)" : dm.valid ? "rgba(16, 185, 129, 0.30)" : "rgba(239, 68, 68, 0.34)";
        ctx.fill();
        ctx.strokeStyle = isSwap ? "#38bdf8" : dm.valid ? "#34d399" : "#f87171";
        ctx.lineWidth = 2.2;
        ctx.stroke();
        const ghostRec = state.showSprites ? getSpriteRecord(it.defId, it.lv, it.mode, it.angle) : null;
        if (ghostRec) {
          const ptT = tileToScreen(tx, ty);
          const ptB = tileToScreen(tx + dd.size, ty + dd.size);
          const ptL = tileToScreen(tx, ty + dd.size);
          const ptR = tileToScreen(tx + dd.size, ty);
          const dr = computeSpriteDrawRect(it.defId, dd, ghostRec, ptT, ptB, ptL, ptR);
          ctx.save();
          ctx.globalAlpha = 0.94;
          ctx.drawImage(ghostRec.img, dr.sx, dr.sy, dr.sw, dr.sh, dr.dx, dr.dy, dr.dw, dr.dh);
          ctx.restore();
        }
        if (isSwap) {
          const c = tileToScreen(tx + dd.size / 2, ty + dd.size / 2);
          ctx.save();
          ctx.fillStyle = "rgba(15, 23, 42, 0.88)";
          ctx.beginPath();
          ctx.roundRect(c.x - 26, c.y - 10, 52, 20, 6);
          ctx.fill();
          ctx.strokeStyle = "#38bdf8";
          ctx.lineWidth = 1.2;
          ctx.stroke();
          ctx.fillStyle = "#e0f2fe";
          ctx.font = "700 10px sans-serif";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText("⇄ SWAP", c.x, c.y);
          ctx.restore();
        }
      }
    }

    // Box selection rect
    if (state.dragging && state.dragging.mode === "box") {
      const d = state.dragging;
      const x = Math.min(d.startX, d.curX);
      const y = Math.min(d.startY, d.curY);
      const w = Math.abs(d.curX - d.startX);
      const h = Math.abs(d.curY - d.startY);
      ctx.fillStyle = "rgba(59, 130, 246, 0.18)";
      ctx.strokeStyle = "#60a5fa";
      ctx.lineWidth = 1.5;
      ctx.fillRect(x, y, w, h);
      ctx.strokeRect(x, y, w, h);
    }
  }

  // --- Inspector ---
  function updateInspector() {
    if (!state.hoverInt) {
      inspector.classList.remove("show");
      if (hoverTip) hoverTip.classList.remove("show");
      return;
    }
    const { x, y } = state.hoverInt;
    if (x < 0 || y < 0 || x >= GRID || y >= GRID) {
      inspector.classList.remove("show");
      if (hoverTip) hoverTip.classList.remove("show");
      return;
    }
    const idx = y * GRID + x;
    const it = findItemAt(x, y);
    const lines = [];

    if (state.spellMode && state.hoverTile) {
      if (hoverTip) hoverTip.classList.remove("show");
      const sp = SPELLS[state.spellMode];
      const r2 = sp.radius * sp.radius;
      const hits = [];
      let totalHp = 0;
      for (const b of state.items) {
        const bd = DEFS[b.defId];
        if (!bd || bd.category === "wall" || bd.category === "trap") continue;
        // closest point on building square to spell center
        const cx = Math.max(b.x, Math.min(state.hoverTile.x, b.x + bd.size));
        const cy = Math.max(b.y, Math.min(state.hoverTile.y, b.y + bd.size));
        const dist2 = (cx - state.hoverTile.x) ** 2 + (cy - state.hoverTile.y) ** 2;
        if (dist2 <= r2) {
          hits.push(bd.name);
          totalHp += bd.hp || 0;
        }
      }
      lines.push(`<div class="inspector-title"><span>${sp.name} Value</span><span>${hits.length} bldgs</span></div>`);
      lines.push(`<div class="inspector-row"><span>Total HP</span><span>${totalHp.toLocaleString()}</span></div>`);
      if (hits.length) {
        lines.push(`<div class="inspector-tags">${hits.slice(0, 8).map(h => `<span class="inspector-tag">${h}</span>`).join("")}${hits.length > 8 ? `<span class="inspector-tag">+${hits.length - 8}</span>` : ""}</div>`);
      }
      inspector.innerHTML = lines.join("");
      inspector.classList.add("show");
      return;
    }

    // Update top-left pill with building name + coords when hovering a building
    hudTile.textContent = it && DEFS[it.defId] ? `${DEFS[it.defId].name} · ${it.x},${it.y}` : `${x}, ${y}`;

    // Always hide floating cursor pill; use pointer (index finger) cursor on buildings instead!
    if (hoverTip) hoverTip.classList.remove("show");
    if (state.dragging && state.dragging.mode === "move") {
      canvas.style.cursor = "grabbing";
    } else if (state.dragging && state.dragging.mode === "pan") {
      canvas.style.cursor = "grabbing";
    } else if (state.spaceDown) {
      canvas.style.cursor = "grab";
    } else if (state.tool === "select" && it && DEFS[it.defId] && !state.locked) {
      canvas.style.cursor = "pointer";
    } else if (state.tool === "wall" || state.tool === "erase" || state.placeDefId) {
      canvas.style.cursor = "crosshair";
    } else {
      canvas.style.cursor = "default";
    }

    // If a building is already selected and #selCard is open, don't cover it with hover card
    const selCardOpen = state.selected.size === 1 && document.getElementById("selCard")?.classList.contains("open");
    if (selCardOpen) {
      inspector.classList.remove("show");
      return;
    }

    if (it || state.heatmap !== "off") {
      if (it && DEFS[it.defId]) {
        const d = DEFS[it.defId];
        const st = getItemStats(it);
        const list = SPRITES[it.defId] || [];
        const mCfg = BUILDING_MODES[it.defId];
        const curMode = it.mode || (it.defId === "town-hall" ? state.th19Variant : it.defId === "crafting-station" ? state.craftedVariant : mCfg?.defaultMode);
        const modeLbl = mCfg?.modes[curMode]?.label;
        const entry = getSpriteEntry(it.defId, it.lv, it.mode, it.angle);
        const curLv = entry?.lv ?? (list.length ? list[list.length - 1].lv : null);
        const maxLv = list.length ? list[list.length - 1].lv : null;
        const thumb = entry ? `<img src="${escHtml(entry.url)}" alt="${escHtml(d.name)}" />` : `<span style="font-size:11px;font-weight:800;color:${d.top}">${d.abbr || "W"}</span>`;
        const catLabel = (window.CATEGORY_LABELS && window.CATEGORY_LABELS[d.category]) || d.category;
        lines.push(`<div class="sel-card-head">
          <div class="sel-card-thumb">${thumb}</div>
          <div>
            <div class="sel-card-title">${escHtml(d.name)}</div>
            <div class="sel-card-sub">${escHtml(catLabel)}${modeLbl ? ` · ${escHtml(modeLbl)}` : ""}</div>
          </div>
        </div>`);
        if (curLv != null && maxLv != null) {
          lines.push(`<div class="hover-lv-badge"><strong>Level ${curLv}</strong><span>of ${maxLv}</span></div>`);
        }
        const rows = [];
        rows.push(`<div class="sel-stat-row"><span>Footprint</span><strong>${d.size}×${d.size}</strong></div>`);
        const itemHp = getItemHp(it, curLv);
        if (itemHp) rows.push(`<div class="sel-stat-row"><span>Hitpoints</span><strong>${itemHp.toLocaleString()}</strong></div>`);
        if (st.range) rows.push(`<div class="sel-stat-row"><span>Targets</span><strong>${st.targets === "both" ? "Ground & Air" : st.targets === "air" ? "Air" : "Ground"}</strong></div>`);
        if (st.dps) rows.push(`<div class="sel-stat-row"><span>DPS</span><strong>${st.dps}</strong></div>`);
        if (st.range) rows.push(`<div class="sel-stat-row"><span>${d.isTrigger ? "Trigger radius" : "Range"}</span><strong>${st.range}${st.minRange ? ` (min ${st.minRange})` : ""} tiles</strong></div>`);
        if (st.triggerRange) rows.push(`<div class="sel-stat-row"><span>${it.defId === "guardian-shrine" && (it.mode || "longshot") === "logger" ? "Log travel" : "Alert radius"}</span><strong>${st.triggerRange} tiles</strong></div>`);
        if (d.blastRange) rows.push(`<div class="sel-stat-row"><span>Blast</span><strong>${d.blastRange} tiles</strong></div>`);
        if (st.note) rows.push(`<div class="sel-stat-row"><span>Mechanic</span><strong>${escHtml(st.note)}</strong></div>`);
        if (it.defId === "spell-tower") {
          const stm = SPELL_TOWER_META[it.mode || "rage"] || SPELL_TOWER_META.rage;
          rows.push(`<div class="sel-stat-row"><span>Spell radius</span><strong>${stm.spellRadius} tiles</strong></div>`);
          if (stm.kind === "buff") {
            const aff = getSpellTowerAffected(it);
            rows.push(`<div class="sel-stat-row"><span>${stm.action}</span><strong>${aff.length} buildings</strong></div>`);
          } else {
            rows.push(`<div class="sel-stat-row"><span>Effect</span><strong>${stm.action}</strong></div>`);
          }
        }
        if (st.cone) rows.push(`<div class="sel-stat-row"><span>Cone</span><strong>${st.cone}° @ ${st.angle}°</strong></div>`);
        lines.push(`<div class="sel-stats">${rows.join("")}</div>`);
      } else {
        lines.push(`<div class="inspector-title"><span>Tile (${x}, ${y})</span></div>`);
      }
      if (state.heatmap !== "off" && hmData) {
        const isRage = it && hmData.rageBoosted && hmData.rageBoosted.has(it.id);
        lines.push(`<div class="sel-stats" style="border-top:1px solid var(--border);padding-top:6px">
          <div class="sel-stat-row"><span>Total DPS${isRage ? " (⚡)" : ""}</span><strong>${Math.round(hmData.total[idx])}</strong></div>
          <div class="sel-stat-row"><span>Air / Ground</span><strong>${Math.round(hmData.air[idx])} / ${Math.round(hmData.ground[idx])}</strong></div>
          <div class="sel-stat-row"><span>Overlap</span><strong>${hmData.overlap[idx]} defenses</strong></div>
          ${hmData.sweeper && hmData.sweeper[idx] > 0 ? `<div class="sel-stat-row"><span>Sweeper ctrl</span><strong>${Math.round(hmData.sweeper[idx])}</strong></div>` : ""}
          ${hmData.heroes && hmData.heroes[idx] > 0 ? `<div class="sel-stat-row"><span>Hero pressure</span><strong>${Math.round(hmData.heroes[idx])}</strong></div>` : ""}
          ${state.heatmap === "killzone" ? `<div class="sel-stat-row"><span>Kill Zone</span><strong>${Math.round(hmData.killzone[idx])}</strong></div>` : ""}
          ${state.heatmap === "weak" ? `<div class="sel-stat-row"><span>Entry Vuln</span><strong>${Math.round(hmData.weak[idx])}</strong></div>` : ""}
        </div>`);
      }
      inspector.innerHTML = lines.join("");
      inspector.classList.add("show");
    } else {
      inspector.classList.remove("show");
    }
  }

  // --- UI Sync ---
  function syncUI() {
    baseNameInput.value = state.name;
    updateBaseSub();
    thLabel.textContent = `Town Hall ${state.th}`;
    const thvRow = document.getElementById("thVariantRow");
    if (thvRow) {
      thvRow.style.display = state.th >= 19 ? "flex" : "none";
      thvRow.querySelectorAll("[data-thv]").forEach(b => b.classList.toggle("active", b.dataset.thv === state.th19Variant));
    }
    const craftedRow = document.getElementById("craftedRow");
    if (craftedRow) {
      craftedRow.querySelectorAll("[data-crafted]").forEach(b => b.classList.toggle("active", b.dataset.crafted === state.craftedVariant));
    }

    const maxMap = window.getMaxCountsForTH(state.th);
    const wMax = maxMap.wall || 350;
    const wPlaced = countPlaced("wall");
    wallCountEl.textContent = `${wPlaced}/${wMax}`;
    wallRow.classList.toggle("selected", state.tool === "wall");

    hudTool.textContent = state.tool === "place" && state.placeDefId ? DEFS[state.placeDefId].name : state.tool[0].toUpperCase() + state.tool.slice(1);
    hudSymPill.style.display = state.symmetry !== "off" ? "inline-flex" : "none";
    hudSym.textContent = state.symmetry.toUpperCase();
    hudSelPill.style.display = state.selected.size ? "inline-flex" : "none";
    hudSel.textContent = state.selected.size;

    document.querySelectorAll("[data-tool]").forEach(btn => {
      btn.classList.toggle("active", btn.dataset.tool === state.tool);
    });
    document.getElementById("btnRange").classList.toggle("active", state.showRanges);
    document.getElementById("btnDeploy").classList.toggle("active-green", state.showDeploy);
    document.getElementById("btnGrid").classList.toggle("active", state.showGrid);
    document.getElementById("btnScout").classList.toggle("active", state.scoutView);
    document.getElementById("btnWallsOnly").classList.toggle("active-green", state.wallsOnly);
    document.getElementById("btnTrapsOnly").classList.toggle("active-green", state.trapsOnly);
    document.getElementById("btnLock").classList.toggle("active", state.locked);
    document.getElementById("btnSprites").classList.toggle("active", state.showSprites);
    document.getElementById("btnSym").classList.toggle("active-green", state.symmetry !== "off");

    // Per-defense level, mode/type switcher, and directional rotation bar when a single item is selected
    const lvBar = document.getElementById("selLevelBar");
    const lvName = document.getElementById("selLevelName");
    const lvSel = document.getElementById("selLevelSelect");
    const modeRow = document.getElementById("selModeRow");
    const rotRow = document.getElementById("selRotateRow");
    const angleLbl = document.getElementById("selAngleLabel");
    if (state.selected.size === 1) {
      const selId = nextSelectedId();
      const it = state.items.find(x => x.id === selId);
      const list = it ? SPRITES[it.defId] : null;
      const mCfg = it ? BUILDING_MODES[it.defId] : null;
      const hasCone = it && DEFS[it.defId] && !!DEFS[it.defId].cone;
      if (it && ((list && list.length > 0) || mCfg || hasCone)) {
        lvName.textContent = `${DEFS[it.defId].name}`;
        if (list && list.length > 0) {
          const curEntry = getSpriteEntry(it.defId, it.lv);
          lvSel.style.display = "block";
          lvSel.innerHTML = list.map(e => `<option value="${e.lv}" ${curEntry && e.lv === curEntry.lv ? "selected" : ""}>Lv ${e.lv}</option>`).join("");
          lvSel.onchange = () => {
            const lv = Number(lvSel.value);
            state.levelOverrides[it.defId] = lv;
            render();
            renderPalette();
            toast(`${DEFS[it.defId].name} → Lv ${lv}`);
          };
        } else {
          lvSel.style.display = "none";
        }
        if (mCfg) {
          let curMode = it.mode;
          if (it.defId === "town-hall" && state.th >= 19) curMode = curMode || state.th19Variant;
          else if (it.defId === "crafting-station") curMode = curMode || state.craftedVariant;
          else curMode = curMode || mCfg.defaultMode;
          modeRow.style.display = "flex";
          modeRow.innerHTML = Object.entries(mCfg.modes).map(([mk, mv]) =>
            `<button class="hm-chip ${mk === curMode ? "active" : ""}" data-bmode="${mk}" style="flex:1;padding:3px 6px;font-size:10.5px">${mv.label}</button>`
          ).join("");
          modeRow.querySelectorAll("[data-bmode]").forEach(btn => {
            btn.onclick = () => {
              const mk = btn.dataset.bmode;
              it.mode = mk;
              if (it.defId === "town-hall") { state.th19Variant = mk; delete state.levelOverrides["town-hall"]; }
              if (it.defId === "crafting-station") state.craftedVariant = mk;
              heatmapDirty = true;
              syncUI();
              render();
              toast(`${DEFS[it.defId].name}: ${mCfg.modes[mk].label}`);
            };
          });
        } else {
          modeRow.style.display = "none";
        }
        if (hasCone) {
          rotRow.style.display = "flex";
          angleLbl.textContent = `Facing ${it.angle || 0}°`;
          const rotateItemBtn = document.getElementById("btnRotateItem");
          const rotateStep = directionStep(it.defId);
          rotateItemBtn.textContent = `↻ Rotate ${rotateStep}° (R)`;
          document.getElementById("btnRotateItem").onclick = () => {
            it.angle = normalizeFacing(it.defId, (it.angle || 0) + rotateStep);
            heatmapDirty = true;
            syncUI();
            render();
          };
        } else {
          rotRow.style.display = "none";
        }
        lvBar.style.display = "flex";
      } else {
        lvBar.style.display = "none";
      }
    } else {
      lvBar.style.display = "none";
    }
    document.getElementById("btnHeatmap").classList.toggle("active-green", state.heatmap !== "off");
    document.getElementById("btnSpell").classList.toggle("active", !!state.spellMode);
    document.getElementById("spellBar").classList.toggle("open", !!state.spellMode);

    lvBar.style.display = "none";
    renderSelCard();
    document.getElementById("btnTogglePlaced").textContent = state.showPlaced ? "Hide placed buildings" : "Show placed buildings too";
    renderPalette();
  }

  function wallInItem(it) {
    const d = DEFS[it.defId];
    if (!d) return;
    pushUndo();
    let placed = 0;
    for (let x = it.x - 1; x <= it.x + d.size; x++) {
      for (let y = it.y - 1; y <= it.y + d.size; y++) {
        if (x >= it.x && x < it.x + d.size && y >= it.y && y < it.y + d.size) continue;
        if (canPlace("wall", x, y)) {
          placed += placeWithSymmetry("wall", x, y, false);
        }
      }
    }
    heatmapDirty = true;
    syncUI();
    render();
    toast(placed ? `Walled in (+${placed} walls)` : "No room to add walls");
  }

  function renderSelCard() {
    const card = document.getElementById("selCard");
    if (!card) return;
    if (state.selected.size !== 1) {
      card.classList.remove("open");
      return;
    }
    const it = state.items.find(x => x.id === nextSelectedId());
    if (!it || !DEFS[it.defId]) {
      card.classList.remove("open");
      return;
    }
    const d = DEFS[it.defId];
    const st = getItemStats(it);
    const list = SPRITES[it.defId] || [];
    const curSp = getSpriteEntry(it.defId, it.lv, it.mode, it.angle);
    const curIdx = curSp && list.length ? Math.max(0, list.findIndex(e => e.lv === curSp.lv)) : -1;
    const curLv = curSp ? curSp.lv : (d.category === "townhall" ? state.th : 1);
    const maxLv = list.length ? list[list.length - 1].lv : curLv;
    const mCfg = BUILDING_MODES[it.defId];
    let curMode = it.mode;
    if (it.defId === "town-hall" && state.th >= 19) curMode = curMode || state.th19Variant;
    else if (it.defId === "crafting-station") curMode = curMode || state.craftedVariant;
    else if (mCfg) curMode = curMode || mCfg.defaultMode;
    const modeLabel = mCfg && mCfg.modes[curMode] ? ` · ${mCfg.modes[curMode].label}` : "";
    const thumbHtml = d.category === "wall"
      ? `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#e2e8f0" stroke-width="1.8" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="1.5"/><path d="M3 9.3h18M3 14.7h18M9 4v5.3M15 4v5.3M12 9.3v5.4M6 9.3v5.4M18 9.3v5.4M9 14.7V20M15 14.7V20"/></svg>`
      : (curSp ? `<img src="${curSp.url}" alt="" />` : `<span style="font-weight:800">${d.abbr}</span>`);

    let html = `
      <div class="sel-card-head">
        <div class="sel-card-thumb">${thumbHtml}</div>
        <div style="min-width:0">
          <div class="sel-card-title">${d.name}</div>
          <div class="sel-card-sub">${window.CATEGORY_LABELS[d.category] || d.category}${modeLabel}</div>
        </div>
        <button class="sel-card-close" id="scClose" title="Close (Esc)">✕</button>
      </div>`;

    if (list.length > 1) {
      html += `
        <div class="sel-stepper">
          <button id="scLvPrev" title="Previous level">‹</button>
          <div class="sel-stepper-mid"><strong>Level ${curLv}</strong><span>of ${maxLv}</span></div>
          <button id="scLvNext" title="Next level">›</button>
        </div>`;
    }

    html += `<div class="sel-stats">
      <div class="sel-stat-row"><span>Footprint</span><strong>${d.size}×${d.size}</strong></div>
      ${getItemHp(it, curLv) ? `<div class="sel-stat-row"><span>Hitpoints</span><strong>${getItemHp(it, curLv).toLocaleString()}</strong></div>` : ""}
      ${st.range ? `<div class="sel-stat-row"><span>Targets</span><strong>${st.targets === "both" ? "Ground & Air" : st.targets === "air" ? "Air" : "Ground"}</strong></div>` : ""}
      ${st.dps ? `<div class="sel-stat-row"><span>DPS</span><strong>${st.dps}</strong></div>` : ""}
      ${st.range ? `<div class="sel-stat-row"><span>${d.isTrigger ? "Trigger radius" : "Range"}</span><strong>${st.range} tiles</strong></div>` : ""}
      ${st.triggerRange ? `<div class="sel-stat-row"><span>${it.defId === "guardian-shrine" && (it.mode || "longshot") === "logger" ? "Log travel" : "Alert radius"}</span><strong>${st.triggerRange} tiles</strong></div>` : ""}
      ${st.note ? `<div class="sel-stat-row"><span>Mechanic</span><strong>${escHtml(st.note)}</strong></div>` : ""}
      ${it.defId === "spell-tower" ? (() => {
        const stm = SPELL_TOWER_META[it.mode || "rage"] || SPELL_TOWER_META.rage;
        const extra = stm.kind === "buff"
          ? `<div class="sel-stat-row"><span>${stm.action}</span><strong>${getSpellTowerAffected(it).length} buildings</strong></div>`
          : `<div class="sel-stat-row"><span>Effect</span><strong>${stm.action}</strong></div>`;
        return `<div class="sel-stat-row"><span>Spell radius</span><strong>${stm.spellRadius} tiles</strong></div>${extra}`;
      })() : ""}
      ${st.cone ? `<div class="sel-stat-row"><span>Cone angle</span><strong>${st.cone}° @ ${st.angle}°</strong></div>` : ""}
    </div>`;

    if (mCfg) {
      html += `<div class="sel-card-modes">${Object.entries(mCfg.modes).map(([mk, mv]) =>
        `<button class="hm-chip ${mk === curMode ? "active" : ""}" data-scmode="${mk}" style="flex:1;padding:3px 5px;font-size:10.5px">${mv.label}</button>`
      ).join("")}</div>`;
    }

    const rotStep = it.defId === "firespitter" ? 90 : 45;
    html += `<div class="sel-card-actions">
      ${d.category !== "wall" && d.category !== "trap" ? `<button class="btn" id="scWallIn" title="Shift+W">Wall in</button>` : ""}
      ${d.cone ? `<button class="btn" id="scRotate" title="R">↻ ${rotStep}°</button>` : ""}
      <button class="btn btn-danger" id="scDel" title="Del">Delete</button>
    </div>
    <div class="sel-card-note">Saved with this base. New buildings start at max level.</div>`;

    card.innerHTML = html;
    card.classList.add("open");

    card.querySelector("#scClose").onclick = () => { state.selected.clear(); syncUI(); render(); };
    const pBtn = card.querySelector("#scLvPrev");
    const nBtn = card.querySelector("#scLvNext");
    if (pBtn) pBtn.onclick = () => {
      const idx = Math.max(0, (curIdx >= 0 ? curIdx : list.length - 1) - 1);
      state.levelOverrides[it.defId] = list[idx].lv;
      syncUI(); render();
    };
    if (nBtn) nBtn.onclick = () => {
      const idx = Math.min(list.length - 1, (curIdx >= 0 ? curIdx : list.length - 1) + 1);
      state.levelOverrides[it.defId] = list[idx].lv;
      syncUI(); render();
    };
    card.querySelectorAll("[data-scmode]").forEach(btn => {
      btn.onclick = () => {
        const mk = btn.dataset.scmode;
        if (it.defId === "hero-banner") {
          const prev = it.mode || "queen";
          const other = state.items.find(x => x.id !== it.id && x.defId === "hero-banner" && x.mode === mk);
          if (other) {
            other.mode = prev;
            toast(`Swapped ${mCfg.modes[mk].label} ↔ ${mCfg.modes[prev]?.label || prev}`);
          }
        }
        it.mode = mk;
        if (it.defId === "town-hall") { state.th19Variant = mk; delete state.levelOverrides["town-hall"]; }
        if (it.defId === "crafting-station") state.craftedVariant = mk;
        heatmapDirty = true;
        syncUI(); render();
      };
    });
    const wBtn = card.querySelector("#scWallIn");
    if (wBtn) wBtn.onclick = () => wallInItem(it);
    const rBtn = card.querySelector("#scRotate");
    if (rBtn) rBtn.onclick = () => { it.angle = ((it.angle || 0) + rotStep) % 360; heatmapDirty = true; syncUI(); render(); };
    card.querySelector("#scDel").onclick = () => {
      pushUndo();
      state.items = state.items.filter(x => x.id !== it.id);
      state.selected.clear();
      heatmapDirty = true;
      syncUI(); render();
    };
  }

  function nextSelectedId() {
    for (const id of state.selected) return id;
    return null;
  }

  function renderPalette() {
    const maxMap = window.getMaxCountsForTH(state.th);
    const q = state.search.trim().toLowerCase();
    const groups = {};
    let leftTotal = 0;

    for (const [id, d] of Object.entries(DEFS)) {
      if (id === "wall") continue;
      if (q && !d.name.toLowerCase().includes(q) && !d.category.includes(q)) continue;
      const max = maxMap[id] || 0;
      const placed = countPlaced(id);
      const left = Math.max(0, max - placed);
      leftTotal += left;
      if (!state.showPlaced && !q && left === 0) continue;
      if (max === 0 && !q) continue;
      (groups[d.category] = groups[d.category] || []).push({ id, d, max, placed, left });
    }

    let html = "";
    if (!state.showPlaced && !q && leftTotal === 0) {
      html += `<div class="section-label">Left to Place</div>`;
      html += `<div class="empty-note">Every building is placed at TH${state.th}.<br><br>Click or drag a building on the grid to move it. Shift+click or drag a box to multi-select. Press <b>H</b> for Heatmaps, <b>W</b> to paint walls.</div>`;
    } else {
      for (const cat of window.CATEGORY_ORDER) {
        const list = groups[cat];
        if (!list || !list.length) continue;
        html += `<div class="section-label">${window.CATEGORY_LABELS[cat]}</div>`;
        for (const item of list) {
          const sel = state.tool === "place" && state.placeDefId === item.id;
          const sp = getSpriteEntry(item.id);
          const iconHtml = sp
            ? `<span class="bldg-icon"><img src="${sp.url}" alt="" loading="lazy" /></span>`
            : `<span class="bldg-icon" style="background:${item.d.color}">${item.d.abbr}</span>`;
          html += `
            <div class="bldg-item ${sel ? "selected" : ""} ${item.left === 0 ? "done" : ""}" data-def="${item.id}"${item.left === 0 && item.placed > 0 ? ` title="Click to cycle through placed ${item.d.name} (${item.placed})"` : ""}>
              <div class="bldg-left">
                ${iconHtml}
                <div style="min-width:0">
                  <div class="bldg-name">${item.d.name}</div>
                  <div class="bldg-meta">${item.d.size}×${item.d.size}${sp ? ` · Lv ${sp.lv}` : ""}${item.d.dps ? ` · ${item.d.dps} DPS` : ""}</div>
                </div>
              </div>
              <span class="bldg-badge">${item.placed}/${item.max}</span>
            </div>`;
        }
      }
    }
    paletteList.innerHTML = html;
    paletteList.querySelectorAll("[data-def]").forEach(el => {
      el.addEventListener("click", () => {
        const defId = el.dataset.def;
        const d = DEFS[defId];
        const max = maxMap[defId] || 0;
        const matches = state.items
          .filter(it => it.defId === defId)
          .sort((a, b) => (a.y - b.y) || (a.x - b.x));
        // When all copies are already placed, clicking cycles circularly through every placed instance!
        if (matches.length > 0 && matches.length >= max) {
          if (state.cycleFinder.defId === defId) {
            state.cycleFinder.idx = (state.cycleFinder.idx + 1) % matches.length;
          } else {
            state.cycleFinder = { defId, idx: 0 };
          }
          const target = matches[state.cycleFinder.idx];
          state.tool = "select";
          state.placeDefId = null;
          state.selected.clear();
          state.selected.add(target.id);
          // Smoothly bring target into view if it's currently near or outside the canvas edge
          const sz = d ? d.size : 1;
          const p = tileToScreen(target.x + sz / 2, target.y + sz / 2);
          const pad = 70;
          if (p.x < pad || p.x > canvas.clientWidth - pad || p.y < pad || p.y > canvas.clientHeight - pad) {
            state.camX += (canvas.clientWidth / 2 - p.x);
            state.camY += (canvas.clientHeight / 2 - p.y);
          }
          toast(`${d ? d.name : defId} ${state.cycleFinder.idx + 1}/${matches.length} (${target.x}, ${target.y})`, 1800);
          syncUI();
          render();
          return;
        }
        state.cycleFinder = { defId: null, idx: -1 };
        state.tool = "place";
        state.placeDefId = defId;
        state.selected.clear();
        syncUI();
      });
    });
  }

  // --- Mouse & Touch Events ---
  canvas.addEventListener("contextmenu", e => e.preventDefault());

  canvas.addEventListener("mousedown", e => {
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const tf = screenToTile(sx, sy);
    const gx = Math.floor(tf.x), gy = Math.floor(tf.y);

    if (e.button === 1 || e.button === 2 || state.spaceDown) {
      state.dragging = { mode: "pan", startX: e.clientX, startY: e.clientY, camX: state.camX, camY: state.camY };
      canvas.style.cursor = "grabbing";
      return;
    }

    if (state.tool === "wall") {
      state.dragging = { mode: "wall", lastKey: `${gx},${gy}`, pushedUndo: false };
      if (canPlace("wall", gx, gy)) {
        pushUndo();
        state.dragging.pushedUndo = true;
        placeWithSymmetry("wall", gx, gy, false);
      }
      render();
      return;
    }

    if (state.tool === "erase") {
      const hit = findItemAt(gx, gy);
      state.dragging = { mode: "erase", pushedUndo: false };
      if (hit) {
        pushUndo();
        state.dragging.pushedUndo = true;
        state.items = state.items.filter(it => it.id !== hit.id);
        state.selected.delete(hit.id);
        heatmapDirty = true;
        syncUI();
      }
      render();
      return;
    }

    if (state.tool === "place" && state.placeDefId) {
      placeWithSymmetry(state.placeDefId, gx, gy, true);
      const max = window.getMaxCountsForTH(state.th)[state.placeDefId] || 0;
      if (countPlaced(state.placeDefId) >= max) {
        state.tool = "select";
        state.placeDefId = null;
        syncUI();
      }
      render();
      return;
    }

    // Select / Move
    const hit = findItemAt(gx, gy);
    if (hit && !state.locked) {
      if (e.shiftKey) {
        if (state.selected.has(hit.id)) state.selected.delete(hit.id);
        else state.selected.add(hit.id);
      } else if (!state.selected.has(hit.id)) {
        state.selected.clear();
        state.selected.add(hit.id);
      }
      const orig = new Map();
      for (const it of state.items) {
        if (state.selected.has(it.id)) orig.set(it.id, { x: it.x, y: it.y });
      }
      state.dragging = { mode: "move", startGx: tf.x, startGy: tf.y, orig, dx: 0, dy: 0, valid: true };
      syncUI();
      render();
    } else {
      if (!e.shiftKey) state.selected.clear();
      state.dragging = { mode: "box", startX: sx, startY: sy, curX: sx, curY: sy };
      syncUI();
      render();
    }
  });

  window.addEventListener("mousemove", e => {
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const tf = screenToTile(sx, sy);
    const gx = Math.floor(tf.x), gy = Math.floor(tf.y);

    state.hoverTile = tf;
    state.hoverInt = { x: gx, y: gy };
    state.hoverScreen = { x: sx, y: sy };
    hudTile.textContent = (gx >= 0 && gy >= 0 && gx < GRID && gy < GRID) ? `${gx}, ${gy}` : "—";

    if (state.dragging) {
      const d = state.dragging;
      if (d.mode === "pan") {
        state.camX = d.camX + (e.clientX - d.startX);
        state.camY = d.camY + (e.clientY - d.startY);
      } else if (d.mode === "wall") {
        const key = `${gx},${gy}`;
        if (key !== d.lastKey) {
          d.lastKey = key;
          const ok = symPositions("wall", gx, gy).some(p => canPlace("wall", p.x, p.y));
          if (ok && !d.pushedUndo) { pushUndo(); d.pushedUndo = true; }
          placeWithSymmetry("wall", gx, gy, false);
        }
      } else if (d.mode === "erase") {
        const hit = findItemAt(gx, gy);
        if (hit) {
          if (!d.pushedUndo) { pushUndo(); d.pushedUndo = true; }
          state.items = state.items.filter(it => it.id !== hit.id);
          state.selected.delete(hit.id);
          heatmapDirty = true;
          syncUI();
        }
      } else if (d.mode === "move") {
        let dx = Math.round(tf.x - d.startGx);
        let dy = Math.round(tf.y - d.startGy);
        const ignore = new Set(d.orig.keys());
        d.swapTarget = null;
        let ok = true;
        for (const [id, o] of d.orig) {
          const it = state.items.find(i => i.id === id);
          if (!it || !canPlace(it.defId, o.x + dx, o.y + dy, ignore)) { ok = false; break; }
        }
        // Smart same-size building swap when dragging a single object onto a same-footprint building!
        if (!ok && d.orig.size === 1) {
          const [[dragId, o]] = Array.from(d.orig.entries());
          const dragIt = state.items.find(i => i.id === dragId);
          const dDef = dragIt && DEFS[dragIt.defId];
          if (dragIt && dDef && dDef.category !== "wall") {
            const tx = o.x + dx, ty = o.y + dy;
            const dragIsTrap = dDef.category === "trap";
            // Prefer building directly under pointer, otherwise unique overlapping same-size target
            const hit = findItemAt(gx, gy);
            const candidates = [];
            if (hit && hit.id !== dragId) candidates.push(hit);
            for (const other of state.items) {
              if (other.id === dragId || (hit && other.id === hit.id)) continue;
              const od = DEFS[other.defId];
              if (!od || od.category === "wall" || (od.category === "trap") !== dragIsTrap) continue;
              if (other.x < tx + dDef.size && other.x + od.size > tx && other.y < ty + dDef.size && other.y + od.size > ty) {
                candidates.push(other);
              }
            }
            for (const cand of candidates) {
              const cd = DEFS[cand.defId];
              if (!cd || cd.category === "wall" || cd.size !== dDef.size) continue;
              if ((cd.category === "trap") !== dragIsTrap) continue;
              const ig = new Set([dragId, cand.id]);
              if (canPlace(dragIt.defId, cand.x, cand.y, ig) && canPlace(cand.defId, o.x, o.y, ig)) {
                dx = cand.x - o.x;
                dy = cand.y - o.y;
                ok = true;
                d.swapTarget = cand;
                break;
              }
            }
          }
        }
        d.dx = dx;
        d.dy = dy;
        d.valid = ok;
      } else if (d.mode === "box") {
        d.curX = sx;
        d.curY = sy;
      }
    }

    updateInspector();
    render();
  });

  canvas.addEventListener("mouseleave", () => {
    state.hoverInt = null;
    state.hoverTile = null;
    state.hoverScreen = null;
    inspector.classList.remove("show");
    if (hoverTip) hoverTip.classList.remove("show");
  });

  window.addEventListener("mouseup", () => {
    if (!state.dragging) return;
    if (state.dragging.mode === "move") {
      const dm = state.dragging;
      if (dm.swapTarget && dm.orig.size === 1) {
        const [[dragId, o]] = Array.from(dm.orig.entries());
        const dragIt = state.items.find(i => i.id === dragId);
        const other = dm.swapTarget;
        if (dragIt && other) {
          pushUndo();
          const ox = other.x, oy = other.y;
          other.x = o.x;
          other.y = o.y;
          dragIt.x = ox;
          dragIt.y = oy;
          heatmapDirty = true;
          toast(`Swapped ${DEFS[dragIt.defId].name} ⇄ ${DEFS[other.defId].name}`);
        }
      } else if ((dm.dx || dm.dy) && dm.valid) {
        pushUndo();
        for (const [id, o] of dm.orig) {
          const it = state.items.find(i => i.id === id);
          if (it) { it.x = o.x + dm.dx; it.y = o.y + dm.dy; }
        }
        heatmapDirty = true;
      } else if ((dm.dx || dm.dy) && !dm.valid) {
        toast("Blocked — drop onto an open tile or same-size building");
      }
    } else if (state.dragging.mode === "box") {
      const d = state.dragging;
      const x1 = Math.min(d.startX, d.curX), x2 = Math.max(d.startX, d.curX);
      const y1 = Math.min(d.startY, d.curY), y2 = Math.max(d.startY, d.curY);
      if (x2 - x1 > 4 && y2 - y1 > 4) {
        for (const it of state.items) {
          const def = DEFS[it.defId];
          if (state.scoutView && def && def.hidden) continue;
          const p = tileToScreen(it.x + def.size / 2, it.y + def.size / 2);
          if (p.x >= x1 && p.x <= x2 && p.y >= y1 && p.y <= y2) state.selected.add(it.id);
        }
      }
    }
    state.dragging = null;
    canvas.style.cursor = state.spaceDown ? "grab" : "default";
    syncUI();
    render();
  });

  function zoomAt(factor, sx = canvas.clientWidth / 2, sy = canvas.clientHeight / 2) {
    const before = screenToWorld(sx, sy);
    state.zoom = Math.max(0.35, Math.min(3.5, state.zoom * factor));
    state.camX = sx - canvas.clientWidth / 2 - before.x * state.zoom;
    state.camY = sy - canvas.clientHeight / 2 - before.y * state.zoom;
    render();
  }

  canvas.addEventListener("wheel", e => {
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    // Trackpad pinch (ctrlKey/metaKey) -> ZOOM toward cursor
    if (e.ctrlKey || e.metaKey) {
      const factor = Math.exp(-e.deltaY * 0.01);
      zoomAt(factor, sx, sy);
      return;
    }
    // Two-finger trackpad scroll -> smooth PAN
    state.camX -= e.deltaX;
    state.camY -= e.deltaY;
    render();
  }, { passive: false });

  // --- Controls ---
  document.querySelectorAll("[data-tool]").forEach(btn => {
    btn.addEventListener("click", () => {
      state.tool = btn.dataset.tool;
      if (state.tool !== "place") state.placeDefId = null;
      syncUI();
      render();
    });
  });

  wallRow.addEventListener("click", () => {
    state.tool = state.tool === "wall" ? "select" : "wall";
    syncUI();
    render();
  });

  document.getElementById("btnUndo").onclick = undo;
  document.getElementById("btnRedo").onclick = redo;
  document.getElementById("btnDeselect").onclick = () => {
    state.selected.clear();
    state.tool = "select";
    state.placeDefId = null;
    state.spellMode = null;
    syncUI();
    render();
    toast("Cleared selection");
  };
  document.getElementById("btnWallsOnly").onclick = () => {
    state.wallsOnly = !state.wallsOnly;
    if (state.wallsOnly) state.trapsOnly = false;
    syncUI();
    render();
    toast(state.wallsOnly ? "Viewing walls only" : "Showing all items");
  };
  document.getElementById("btnTrapsOnly").onclick = () => {
    state.trapsOnly = !state.trapsOnly;
    if (state.trapsOnly) { state.wallsOnly = false; state.scoutView = false; }
    syncUI();
    render();
    toast(state.trapsOnly ? "Viewing traps only" : "Showing all items");
  };
  document.getElementById("btnRange").onclick = () => { state.showRanges = !state.showRanges; syncUI(); render(); };
  document.getElementById("btnDeploy").onclick = () => {
    state.showDeploy = !state.showDeploy;
    syncUI();
    render();
    toast(state.showDeploy ? "Showing deploy boundary & holes" : "Hiding deploy outline");
  };
  document.getElementById("btnGrid").onclick = () => { state.showGrid = !state.showGrid; syncUI(); render(); };
  document.getElementById("btnScout").onclick = () => { state.scoutView = !state.scoutView; syncUI(); render(); };
  document.getElementById("btnLock").onclick = () => { state.locked = !state.locked; syncUI(); };
  document.getElementById("btnSprites").onclick = () => { state.showSprites = !state.showSprites; syncUI(); render(); };
  document.getElementById("btnResetView").onclick = () => { fitCamera(); render(); };

  document.getElementById("btnSym").onclick = () => {
    const order = ["off", "x", "y", "diag1", "diag2", "rot180", "4way", "4diag", "8way"];
    const labels = {
      off: "Off",
      x: "Horizontal (|)",
      y: "Vertical (—)",
      diag1: "Diagonal \\ (Arrow Top↔Bot)",
      diag2: "Diagonal / (Arrow L↔R)",
      rot180: "180° Rotational (↻)",
      "4way": "4-Way Cross (+)",
      "4diag": "4-Way X (Arrow Cross ×)",
      "8way": "8-Way Full Star (✦)"
    };
    state.symmetry = order[(order.indexOf(state.symmetry) + 1) % order.length];
    toast(`Symmetry: ${labels[state.symmetry] || state.symmetry.toUpperCase()}`, 2000);
    syncUI();
    render();
  };

  document.getElementById("btnRotate").onclick = () => {
    pushUndo();
    for (const it of state.items) {
      const s = getSize(it.defId);
      const nx = GRID - s - it.y;
      const ny = it.x;
      it.x = nx;
      it.y = ny;
      if (directionStep(it.defId)) {
        it.angle = FACING.rotateFacing(it.defId, it.angle || 0, 90);
      }
    }
    heatmapDirty = true;
    render();
    toast("Rotated 90°");
  };

  document.getElementById("btnFlip").onclick = () => {
    pushUndo();
    for (const it of state.items) {
      const s = getSize(it.defId);
      it.x = GRID - s - it.x;
      if (directionStep(it.defId)) {
        it.angle = FACING.mirrorFacing(it.defId, it.angle || 0);
      }
    }
    heatmapDirty = true;
    render();
    toast("Mirrored horizontally");
  };

  // Mutually exclusive bottom panels so Heatmap, AI Traps, and Teslas NEVER overlap!
  function closeOtherBottomPanels(keep) {
    if (keep !== "heatmap") hmPanel.classList.remove("open");
    if (keep !== "traps" && state.showAiTraps) {
      state.showAiTraps = false;
      const b = document.getElementById("btnAutoTraps");
      if (b) b.classList.remove("active-green");
      renderAiTrapsPanel();
    }
    if (keep !== "teslas" && state.showAiTeslas) {
      state.showAiTeslas = false;
      const b = document.getElementById("btnAutoTeslas");
      if (b) b.classList.remove("active-green");
      renderAiTeslasPanel();
    }
  }

  // Heatmap panel
  const hmPanel = document.getElementById("heatmapPanel");
  document.getElementById("btnHeatmap").onclick = () => {
    const opening = !hmPanel.classList.contains("open");
    if (opening) closeOtherBottomPanels("heatmap");
    hmPanel.classList.toggle("open", opening);
    if (opening && state.heatmap === "off") {
      state.heatmap = "dps";
      document.querySelectorAll("#hmModes [data-hm]").forEach(b => b.classList.toggle("active", b.dataset.hm === "dps"));
      heatmapDirty = true;
      syncUI();
      render();
    }
  };
  document.getElementById("btnCloseHeatmap").onclick = () => hmPanel.classList.remove("open");
  document.querySelectorAll("#hmModes [data-hm]").forEach(btn => {
    btn.addEventListener("click", () => {
      state.heatmap = btn.dataset.hm;
      document.querySelectorAll("#hmModes [data-hm]").forEach(b => b.classList.toggle("active", b === btn));
      heatmapDirty = true;
      if (state.heatmap !== "off") computeHeatmap();
      else updateHeatmapStats();
      syncUI();
      render();
    });
  });
  document.getElementById("hmOpacity").addEventListener("input", e => {
    state.hmOpacity = Number(e.target.value) / 100;
    document.getElementById("hmOpacityVal").textContent = `${e.target.value}%`;
    render();
  });
  document.getElementById("hmIncludeTraps").addEventListener("change", e => {
    state.hmIncludeTraps = e.target.checked;
    heatmapDirty = true;
    render();
  });

  // AI Trap Placement Engine: 3 strategies (DPS + Heatmap, Bait, Normal) + 12 named tactical ideas
  const AI_GROUND_IDEAS = [
    { id: "tt-giga-box", name: "Tornado + Giga Kill Box", desc: "Pairs Tornado directly with Giga Bomb & GBs so 18+ housing pushes get pulled into the blast & knockback." },
    { id: "rb-entry",    name: "Right-to-Bottom Entry Bait", desc: "Loads the right/bottom attack faces with 3–4 high-DPS Springs, WB Bombs, and paired GB funnels." },
    { id: "spring-dps",  name: "High-DPS Spring Funnel", desc: "Packs 3–4 Spring Traps in defense gaps hugging the peak DPS compartment to fling Root Riders/Hogs/PEKKAs." },
    { id: "anti-wb",     name: "Anti-WB Outer Corners", desc: "Places Bombs 1 tile outside exposed wall faces & junctions to clip Wall Breakers before breaching." },
    { id: "miner-stall", name: "Core Miner-Stall Skeletons", desc: "Sets all 4 Skeleton Traps to Ground inside the peak DPS / Single-Inferno / Monolith kill zone." },
    { id: "backend-gb",  name: "Back-End Double GB Trap", desc: "Stacks Giant Bombs along secondary back-end pathing channels to finish weakened ground pushes." }
  ];
  const AI_AIR_IDEAS = [
    { id: "ab-stack",    name: "Stacked Red AB Cluster", desc: "Tightly clusters red Air Bombs for instant Balloon/Minion wipes, keeping outer edges clear for SAMs." },
    { id: "healer-sam",  name: "Healer/Siege Edge SAM Web", desc: "Spreads Seeking Air Mines on outer right-to-bottom lanes to snipe Healers, Siege, Heroes & Pets (≥5 space)." },
    { id: "tt-air-hub",  name: "Tornado + AB/SAM Air Trap", desc: "Anchors Air Bombs & SAMs right beside Tornado Trap so pulled air packs eat splash + single-target burst." },
    { id: "sweeper-cf",  name: "Air Sweeper Crossfire", desc: "Places Air Bombs in swept-back zones and SAMs along opposing flanks where attackers dodge Sweepers." },
    { id: "giga-air",    name: "Giga Knockback Air Funnel", desc: "Pairs Air Bombs behind the visible Giga Bomb to punish air packs knocked off-course by the blast." },
    { id: "th-lalo",     name: "TH-Side LaLo Shutdown", desc: "Concentrates Air Bombs and core SAMs defending the Town Hall & Scattershot/Revenge cluster." }
  ];

  function computeAiTrapSuggestions(scope = "both") {
    if (heatmapDirty) computeHeatmap();
    const taken = new Uint8Array(GRID * GRID);
    const defs = [];
    const wallSet = new Set();
    for (const it of state.items) {
      const d = DEFS[it.defId];
      if (!d) continue;
      if (it.defId === "wall") wallSet.add(`${it.x},${it.y}`);
      // Allow AI trap suggestions to overlap existing traps and Hidden Teslas
      if (d.category !== "trap" && it.defId !== "hidden-tesla") {
        for (let y = it.y; y < it.y + d.size; y++) {
          for (let x = it.x; x < it.x + d.size; x++) {
            if (x >= 0 && y >= 0 && x < GRID && y < GRID) taken[y * GRID + x] = 1;
          }
        }
      }
      if (d.category === "defense" || d.category === "townhall") defs.push({ it, d });
    }
    const isFree = (x, y, s) => {
      if (x < 1 || y < 1 || x + s >= GRID - 1 || y + s >= GRID - 1) return false;
      for (let dy = 0; dy < s; dy++) {
        for (let dx = 0; dx < s; dx++) {
          if (taken[(y + dy) * GRID + (x + dx)]) return false;
        }
      }
      return true;
    };
    const markTaken = (x, y, s) => {
      for (let dy = 0; dy < s; dy++) {
        for (let dx = 0; dx < s; dx++) taken[(y + dy) * GRID + (x + dx)] = 1;
      }
    };
    const isWallAt = (x, y) => wallSet.has(`${x},${y}`);
    const nearDefDist = (x, y, s, filterFn = null) => {
      const cx = x + s / 2, cy = y + s / 2;
      let best = 99;
      for (const { it, d } of defs) {
        if (filterFn && !filterFn(it, d)) continue;
        const dist = Math.hypot(cx - (it.x + d.size / 2), cy - (it.y + d.size / 2));
        if (dist < best) best = dist;
      }
      return best;
    };
    const countDefsWithin = (x, y, s, r, filterFn = null) => {
      const cx = x + s / 2, cy = y + s / 2;
      let c = 0;
      for (const { it, d } of defs) {
        if (filterFn && !filterFn(it, d)) continue;
        if (Math.hypot(cx - (it.x + d.size / 2), cy - (it.y + d.size / 2)) <= r) c++;
      }
      return c;
    };

    const maxMap = window.getMaxCountsForTH(state.th);
    const cap = (id, fallback) => {
      if (maxMap[id] === undefined) return fallback;
      return Math.min(maxMap[id], fallback);
    };
    const AIR_IDS = new Set(["air-bomb", "seeking-air-mine"]);
    const mode = state.aiTrapMode;
    const isDps = mode === "dps";          // Anti-RC Charge
    const isBait = mode === "bait";        // Legend Meta Bait
    const isTome = mode === "tome";        // Anti-Eternal Tome
    const isLalo = mode === "normal";      // Anti-LavaLoon
    const isRoot = mode === "root";        // Anti-Root Rider
    const isDragons = mode === "dragons";  // Anti-Dragon Spam
    const isHog = mode === "hog";          // Anti-Super Hog
    const isBlimp = mode === "blimp";      // Anti-Blimp / SArch
    const isYeti = mode === "yeti";        // Anti-Yeti / Smash
    const isQC = mode === "qc";            // Anti-Queen Charge
    const isZap = mode === "zap";          // Anti-Zap / Quake
    const isQuad = mode === "quad";        // Balanced 4-Quadrant

    const mkRand = (seed) => {
      let s = (seed * 1664525 + 1013904223) >>> 0;
      return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
    };
    const rG = mkRand(state.aiGroundSeed + 3);
    const rA = mkRand(state.aiAirSeed + 19);

    const gIdea = AI_GROUND_IDEAS[state.aiGroundSeed % AI_GROUND_IDEAS.length];
    const aIdea = AI_AIR_IDEAS[state.aiAirSeed % AI_AIR_IDEAS.length];
    const trapBanners = {
      bait:    `<strong>${gIdea.name}</strong> + ${aIdea.name}`,
      dps:     `<strong>Anti-RC Charge</strong> · Springs + Ground Skel inside peak DPS`,
      tome:    `<strong>Anti-Eternal Tome</strong> · heavy bombs pushed past Warden Tome peak`,
      normal:  `<strong>Anti-LavaLoon</strong> · 5× core splash AB pack · 3 Air Skel`,
      root:    `<strong>Anti-Root Rider</strong> · Tornado + 4-Spring choke + breach GBs`,
      dragons: `<strong>Anti-Dragon Spam</strong> · deep core SAMs · ABs off ADs`,
      hog:     `<strong>Anti-Super Hog</strong> · Double-GB pairs · backend Springs`,
      blimp:   `<strong>Anti-Blimp / SArch</strong> · TH kill-box (TT + Giga + AB/GB)`,
      yeti:    `<strong>Anti-Yeti / Smash</strong> · Core 5× Springs + SWB bombs`,
      qc:      `<strong>Anti-Queen Charge</strong> · Healer SAM lanes + single-DPS Skel`,
      zap:     `<strong>Anti-Zap / Quake</strong> · traps spread away from AD/IT Zap clumps`,
      quad:    `<strong>Balanced 4-Quadrant</strong> · even coverage, no null-wall traps`
    };
    state.aiIdeaNote = trapBanners[mode] || trapBanners.bait;

    // Find true peak DPS compartment center from live heatmap
    let peakX = 22, peakY = 22, peakDps = -1;
    let peakAirX = 22, peakAirY = 22, peakAir = -1;
    const quadDps = [0, 0, 0, 0];
    for (let y = 4; y < GRID - 4; y++) {
      for (let x = 4; x < GRID - 4; x++) {
        const idx = y * GRID + x;
        const t = hmData ? hmData.total[idx] : 0;
        const a = hmData ? hmData.air[idx] : 0;
        const q = (x >= 22 ? 1 : 0) + (y >= 22 ? 2 : 0);
        quadDps[q] += t;
        if (t > peakDps) { peakDps = t; peakX = x; peakY = y; }
        if (a > peakAir) { peakAir = a; peakAirX = x; peakAirY = y; }
      }
    }
    const maxDpsVal = Math.max(1, peakDps);
    const thItem = state.items.find(it => it.defId === "town-hall");
    const thX = thItem ? thItem.x + 2 : 22;
    const thY = thItem ? thItem.y + 2 : 22;

    // Right-to-bottom isometric attack bias (in isometric view, right=(44,0), bottom=(44,44))
    const rightBottomBias = (x, y) => {
      const rightScore = x / (GRID - 1);          // 0..1 toward right corner
      const botScore = (x + y) / (2 * (GRID - 1)); // 0..1 toward bottom corner
      return Math.max(0, rightScore * 0.65 + botScore * 0.55 - 0.35); // strongest on right & bottom faces
    };

    const existing = state.aiTrapSuggestions || [];
    const keepAir = existing.filter(s => AIR_IDS.has(s.defId));
    const keepGround = existing.filter(s => !AIR_IDS.has(s.defId));
    const suggestions = scope === "ground" ? keepAir.slice() : scope === "air" ? keepGround.slice() : [];
    for (const s of suggestions) markTaken(s.x, s.y, DEFS[s.defId]?.size || 1);

    // Track Tornado / Giga / Air Bomb anchors for genuine CoC synergy combos
    let ttAnchor = suggestions.find(s => s.defId === "tornado-trap") || null;
    let ggAnchor = suggestions.find(s => s.defId === "giga-bomb") || null;

    const isCore = (it) => ["town-hall", "monolith", "revenge-tower", "firespitter", "scattershot"].includes(it.defId);
    const isMultiSplash = (it) => ["scattershot", "super-wizard-tower", "wizard-tower", "bomb-tower", "mortar", "firespitter", "revenge-tower", "inferno-tower"].includes(it.defId) || !!getItemStats(it).splash;
    const isSplash = (it) => !!getItemStats(it).splash;
    const isAirDef = (it) => it.defId === "air-defense";
    const isSweeper = (it) => it.defId === "air-sweeper";
    const isSingle = (it) => it.defId === "monolith" || (it.defId === "inferno-tower" && it.mode === "single");
    const inQuad = (x, y, q) => ((x >= 22 ? 1 : 0) + (y >= 22 ? 2 : 0)) === q;
    const cornerDistOf = (x, y, sz = 1) => Math.min(
      Math.hypot(x, y), Math.hypot(GRID - sz - x, y),
      Math.hypot(x, GRID - sz - y), Math.hypot(GRID - sz - x, GRID - sz - y)
    );
    // Reject "null / dead wall" compartments that have almost no active defenses nearby
    const inNullArea = (x, y, sz = 1) => countDefsWithin(x, y, sz, 4.5) < 1;

    const pickFrom = (cands, defId, size, limit, minDist, reason, opts = {}) => {
      const { clusterStack = false, quadSpread = false, trapMode = undefined, anchorRef = null, maxAnchorDist = 3.6 } = opts;
      cands.sort((a, b) => b.score - a.score);
      let placed = 0;
      let clusterAnchor = anchorRef;
      const quadCount = [0, 0, 0, 0];
      for (const s of suggestions) {
        if (s.defId === defId) quadCount[(s.x >= 22 ? 1 : 0) + (s.y >= 22 ? 2 : 0)]++;
      }
      const tryPlace = (c, strictMin, respectCluster, respectQuad) => {
        if (!isFree(c.x, c.y, size)) return false;
        if (respectCluster && clusterAnchor) {
          if (Math.hypot(c.x - clusterAnchor.x, c.y - clusterAnchor.y) > maxAnchorDist && placed < Math.min(4, limit)) return false;
        }
        if (respectQuad) {
          const q = (c.x >= 22 ? 1 : 0) + (c.y >= 22 ? 2 : 0);
          if (quadCount[q] >= Math.ceil(limit / 4)) return false;
        }
        const ok = suggestions.every(s => {
          const md = s.defId === defId ? strictMin : Math.min(1.3, strictMin * 0.6);
          return Math.hypot(s.x - c.x, s.y - c.y) >= md;
        });
        if (!ok) return false;
        markTaken(c.x, c.y, size);
        const entry = { defId, x: c.x, y: c.y, reason };
        if (trapMode) entry.mode = typeof trapMode === "function" ? trapMode(placed) : trapMode;
        suggestions.push(entry);
        quadCount[(c.x >= 22 ? 1 : 0) + (c.y >= 22 ? 2 : 0)]++;
        if (!clusterAnchor && clusterStack) clusterAnchor = c;
        placed++;
        return true;
      };
      for (const c of cands) {
        if (placed >= limit) break;
        tryPlace(c, minDist, clusterStack, quadSpread);
      }
      // Backfill cleanly if strict cluster/quad rule left traps unused
      if (placed < limit) {
        for (const c of cands) {
          if (placed >= limit) break;
          tryPlace(c, Math.max(1.0, minDist * 0.65), false, false);
        }
      }
    };

    // Build ground candidates (Tornado -> Giga Bomb -> Springs -> Giant Bombs -> Skeletons -> Bombs)
    if (scope !== "air") {
      // 1. Tornado Trap (synergy hub: peak DPS next to core / kill box)
      const ttCand = [];
      for (let y = 6; y < GRID - 6; y++) {
        for (let x = 6; x < GRID - 6; x++) {
          if (!isFree(x, y, 1)) continue;
          const idx = y * GRID + x;
          const dps = hmData ? hmData.total[idx] : 0;
          const coreD = nearDefDist(x, y, 1, isCore);
          if (coreD > 5.0) continue;
          const rb = isBait ? rightBottomBias(x, y) * 320 : 0;
          const pkD = Math.hypot(x - peakX, y - peakY);
          const thD = Math.hypot(x - thX, y - thY);
          const adD = nearDefDist(x, y, 1, isAirDef);
          const score = dps * (isDps || isRoot || isYeti ? 1.15 : 0.7)
            - coreD * (isBlimp ? 35 : 80)
            - (isBlimp ? thD * 95 : 0)
            - (isDps || isRoot || isYeti ? pkD * 45 : 0)
            + (isZap && adD < 3.5 ? -260 : 0)
            + rb + rG() * (isDps ? 60 : 120);
          ttCand.push({ x, y, score });
        }
      }
      pickFrom(ttCand, "tornado-trap", 1, cap("tornado-trap", 1), 3.0,
        isDps ? "Peak-DPS Tornado hub" : isBait ? "Bait Tornado kill-zone" : "Core stall Tornado");
      ttAnchor = suggestions.find(s => s.defId === "tornado-trap") || null;

      // 2. Giga Bomb (visible 2x2 trap hitting BOTH ground & air with knockback, triggers at 18 housing space!)
      const hasGiga = maxMap["giga-bomb"] === undefined ? state.th >= 17 : maxMap["giga-bomb"] > 0;
      if (hasGiga) {
        const ggCand = [];
        for (let y = 4; y < GRID - 5; y++) {
          for (let x = 4; x < GRID - 5; x++) {
            if (!isFree(x, y, 2)) continue;
            const idx = y * GRID + x;
            const dps = hmData ? hmData.total[idx] : 0;
            const ttD = ttAnchor ? Math.hypot((x + 1) - (ttAnchor.x + 0.5), (y + 1) - (ttAnchor.y + 0.5)) : 4;
            const thD = Math.hypot((x + 1) - thX, (y + 1) - thY);
            const distEdge = Math.min(x, y, GRID - 2 - x, GRID - 2 - y);
            if (distEdge < 3) continue;
            let score = dps * 0.45 - Math.abs(ttD - 2.6) * (gIdea.id === "tt-giga-box" || isDps ? 140 : 60) + rG() * 80;
            if (isBait) score += rightBottomBias(x, y) * 340 - thD * 22;
            if (isDps) score += dps * 0.5 - ttD * 70;
            if (!isDps && !isBait) score += 260 - thD * 45;
            ggCand.push({ x, y, score });
          }
        }
        pickFrom(ggCand, "giga-bomb", 2, cap("giga-bomb", 1), 2.5,
          isDps ? "Peak-DPS Giga Bomb (air+gnd)" : isBait ? "Paired Giga knockback bait" : "Core Giga Bomb (air+gnd)");
        ggAnchor = suggestions.find(s => s.defId === "giga-bomb") || null;
      }

      // 3. Spring Traps: RC Charge packs them in high-DPS core; reject dead/null wall areas!
      const spCand = [];
      for (let y = 2; y < GRID - 2; y++) {
        for (let x = 2; x < GRID - 2; x++) {
          if (!isFree(x, y, 1) || inNullArea(x, y, 1)) continue;
          const idx = y * GRID + x;
          const dps = hmData ? hmData.total[idx] : 0;
          const gDps = hmData ? hmData.ground[idx] : 0;
          const adjDefs = countDefsWithin(x, y, 1, 3.8);
          if (adjDefs < 2) continue;
          const distEdge = Math.min(x, y, GRID - 1 - x, GRID - 1 - y);
          if (distEdge < 3) continue;
          const pkD = Math.hypot(x - peakX, y - peakY);
          const nearHighDps = dps / maxDpsVal;
          const ttD = ttAnchor ? Math.hypot(x - ttAnchor.x, y - ttAnchor.y) : 10;
          const thD = Math.hypot(x - thX, y - thY);
          let score = adjDefs * 155 + nearHighDps * (isDps || isRoot || isYeti ? 600 : isBait ? 340 : 200) + gDps * 0.14 + rG() * (isDps ? 60 : 100);
          if (isBait) score += rightBottomBias(x, y) * (gIdea.id === "rb-entry" ? 400 : 260);
          if (isTome && pkD < 4.5) score -= 240; // spread Springs outside Eternal Tome pop peak
          if (isRoot && ttD <= 4.5) score += 380; // Tornado + Spring funnel choke vs Root Riders
          if (isHog) score += (1 - rightBottomBias(x, y)) * 220; // backend hog seam springs
          if (isBlimp) score += Math.max(0, 260 - thD * 26);
          if (gIdea.id === "spring-dps" || isDps || isYeti) score += pkD <= 8 ? 360 : 0;
          spCand.push({ x, y, score });
        }
      }
      // First 4–5 Springs hug the peak DPS compartment directly; rest fill defense gaps
      const spTotal = cap("spring-trap", 10);
      const spCoreCount = Math.min(isDps || isRoot || isYeti ? 5 : 4, spTotal);
      pickFrom(spCand, "spring-trap", 1, spCoreCount, isDps || isRoot ? 1.7 : 2.1,
        isDps ? "RC Charge high-DPS spring" : isRoot ? "Root Rider Tornado choke spring" : isTome ? "Post-Tome defense spring" : isHog ? "Backend Hog spring" : "Core gap spring");
      if (spTotal > spCoreCount) {
        pickFrom(spCand, "spring-trap", 1, spTotal - spCoreCount, isBait ? 2.2 : 3.2,
          isBait ? "Right/bottom funnel spring" : "Active defense gap spring", { quadSpread: isLalo || isQuad });
      }

      // 4. Giant Bombs: placed near multi-splash defenses; in Anti-Tome avoid #1 peak Tome pop zone!
      const gbCand = [];
      for (let y = 2; y < GRID - 3; y++) {
        for (let x = 2; x < GRID - 3; x++) {
          if (!isFree(x, y, 2) || inNullArea(x, y, 2)) continue;
          const distEdge = Math.min(x, y, GRID - 2 - x, GRID - 2 - y);
          if (distEdge < 3) continue;
          const adjDefs2 = countDefsWithin(x, y, 2, 4.6);
          if (adjDefs2 < 2) continue;
          const msD = nearDefDist(x, y, 2, isMultiSplash);
          const pkD = Math.hypot((x + 1) - peakX, (y + 1) - peakY);
          const idx = y * GRID + x;
          const gDps = hmData ? hmData.ground[idx] : 0;
          const adD = nearDefDist(x, y, 2, isAirDef);
          const thD = Math.hypot((x + 1) - thX, (y + 1) - thY);
          const ttD = ttAnchor ? Math.hypot((x + 1) - (ttAnchor.x + 0.5), (y + 1) - (ttAnchor.y + 0.5)) : 8;
          let score = adjDefs2 * 165 + Math.max(0, 260 - msD * 45) + gDps * (isDps ? 0.30 : 0.14) + rG() * 95;
          if (isTome) {
            // Eternal Tome protects troops entering the #1 density peak — move heavy bombs past it (6–13t out!)
            score += (pkD < 5.5 ? -420 : pkD <= 13 ? 320 : 0);
          } else if (ttD <= 4.5 && (isDps || isBait || isBlimp || isRoot)) {
            score += 280;
          }
          if (isBlimp) score += Math.max(0, 320 - thD * 30);
          if (isHog) score += (distEdge >= 4 && distEdge <= 10 ? 220 : 0);
          if (isZap && adD < 4.0) score -= 280;
          if (isBait) score += rightBottomBias(x, y) * (gIdea.id === "rb-entry" ? 360 : 240);
          if (gIdea.id === "backend-gb") score += (1 - rightBottomBias(x, y)) * 220;
          gbCand.push({ x, y, score });
        }
      }
      pickFrom(gbCand, "giant-bomb", 2, cap("giant-bomb", 8), isHog || isBait || isDps || isBlimp ? 2.1 : 3.6,
        isTome ? "Anti-Tome mid/backend splash GB" : isHog ? "Double-GB Hog trap" : isBlimp ? "Blimp payload GB" : "Splash-paired GB",
        { clusterStack: isHog || isBait || isDps || isBlimp, quadSpread: isLalo || isQuad, anchorRef: (isBlimp || gIdea.id === "tt-giga-box") && ttAnchor ? ttAnchor : null, maxAnchorDist: 4.4 });

      // 5. Skeleton Traps: meta-tuned Ground/Air split (RC Charge=4G/0A, LavaLoon=1G/3A, Anti-Tome/Bait=2G/2A)
      const skCand = [];
      for (let y = 4; y < GRID - 4; y++) {
        for (let x = 4; x < GRID - 4; x++) {
          if (!isFree(x, y, 1) || inNullArea(x, y, 1)) continue;
          const idx = y * GRID + x;
          const dps = hmData ? hmData.total[idx] : 0;
          const sgD = nearDefDist(x, y, 1, isSingle);
          const coreD = nearDefDist(x, y, 1, isCore);
          if (Math.min(sgD, coreD) > 5.2) continue;
          let score = dps * (isDps ? 0.45 : 0.25) - Math.min(sgD, coreD) * 65 + rG() * 85;
          if (isBait) score += rightBottomBias(x, y) * 180;
          skCand.push({ x, y, score });
        }
      }
      const allGroundSk = isDps || isQC || isHog || isYeti || gIdea.id === "miner-stall";
      const allAirSk = isDragons;
      const skModeFn = (i) => {
        if (allGroundSk) return "ground";
        if (allAirSk) return "air";
        if (isLalo) return i < 1 ? "ground" : "air";
        return i < 2 ? "ground" : "air";
      };
      pickFrom(skCand, "skeleton-trap", 1, cap("skeleton-trap", 4), isDps ? 2.2 : 3.2,
        allGroundSk ? "Ground: RC/Hero stall under DPS" : isLalo ? "Air-biased Loon/Dragon distract" : "Mixed stall trap",
        { trapMode: skModeFn, quadSpread: isLalo });

      // 6. Small Bombs: 1 tile outside exposed outer walls to clip Wall Breakers / Super WBs
      const bCand = [];
      for (let y = 1; y < GRID - 1; y++) {
        for (let x = 1; x < GRID - 1; x++) {
          if (!isFree(x, y, 1)) continue;
          const adjWall = (isWallAt(x + 1, y) ? 1 : 0) + (isWallAt(x - 1, y) ? 1 : 0) + (isWallAt(x, y + 1) ? 1 : 0) + (isWallAt(x, y - 1) ? 1 : 0);
          if (adjWall < 1) continue;
          const distEdge = Math.min(x, y, GRID - 1 - x, GRID - 1 - y);
          if (distEdge > 12) continue;
          const nearDef = nearDefDist(x, y, 1);
          if (nearDef < 1.2) continue;
          const idx = y * GRID + x;
          const dps = hmData ? hmData.total[idx] : 0;
          // Wall corners (adjWall >= 2) are prime Super WB targets!
          let score = 380 + (adjWall >= 2 ? 180 : 0) - distEdge * 14 + rG() * 95;
          if (isBait) score += rightBottomBias(x, y) * (gIdea.id === "anti-wb" ? 420 : 300);
          if (isDps) score += dps * 0.35;
          bCand.push({ x, y, score });
        }
      }
      pickFrom(bCand, "bomb", 1, cap("bomb", 8), isBait ? 2.1 : 3.2,
        isBait ? "Anti-WB outer wall corner" : isDps ? "Shields high-DPS wall" : "Wall-breaker guard",
        { quadSpread: !isDps && !isBait });
    }

    // Build air candidates (Air Bombs cluster vs outer Seeking Air Mines for Healers/Siege/Heroes/Pets)
    if (scope !== "ground") {
      const abCand = [];
      const samCand = [];
      for (let y = 2; y < GRID - 2; y++) {
        for (let x = 2; x < GRID - 2; x++) {
          if (!isFree(x, y, 1)) continue;
          const idx = y * GRID + x;
          const dps = hmData ? hmData.total[idx] : 0;
          const airDps = hmData ? hmData.air[idx] : 0;
          const distEdge = Math.min(x, y, GRID - 1 - x, GRID - 1 - y);
          const adD = nearDefDist(x, y, 1, isAirDef);
          const spD = nearDefDist(x, y, 1, isSplash);
          const swD = nearDefDist(x, y, 1, isSweeper);
          const ttD = ttAnchor ? Math.hypot(x - ttAnchor.x, y - ttAnchor.y) : 10;
          const ggD = ggAnchor ? Math.hypot((x + 0.5) - (ggAnchor.x + 1), (y + 0.5) - (ggAnchor.y + 1)) : 10;
          const thD = Math.hypot(x - thX, y - thY);
          const pkAD = Math.hypot(x - peakAirX, y - peakAirY);

          // Air Bombs: 4–5 tightly grouped near CORE multi-splash defenses (NEVER in corners!)
          // One-shots Healers & LavaLoon Balloons simultaneously.
          const cDist = cornerDistOf(x, y, 1);
          const msD = nearDefDist(x, y, 1, isMultiSplash);
          if (spD <= 4.5 && distEdge >= 6 && cDist >= 9 && !inNullArea(x, y, 1)) {
            let score = Math.max(0, 320 - msD * 50) + Math.max(0, 260 - Math.hypot(x - 22, y - 22) * 16)
              + airDps * (isLalo ? 0.40 : isDps ? 0.30 : 0.20) + (adD >= 2.8 ? 140 : -90) + rA() * 75;
            if (isBait) score += rightBottomBias(x, y) * 200;
            if (aIdea.id === "tt-air-hub" && ttD <= 4.2) score += 320;
            if (aIdea.id === "giga-air" && ggD <= 4.8) score += 300;
            if (aIdea.id === "sweeper-cf" && swD <= 5.0) score += 260;
            if (isLalo || aIdea.id === "th-lalo") score += Math.max(0, 280 - thD * 28);
            if (isTome && Math.hypot(x - peakX, y - peakY) < 5.0) score -= 220;
            abCand.push({ x, y, score });
          }

          // Seeking Air Mines: strictly SPACED 1-by-1 (no wasting 2-3 mines on one Balloon!)
          if (distEdge >= 3 && adD >= 1.2 && adD <= 7.5 && !inNullArea(x, y, 1)) {
            let score = airDps * (isDps ? 0.30 : 0.18) + (distEdge <= 11 ? 150 : 0) + (adD <= 4.0 ? 110 : 0) + rA() * 90;
            if (isBait) score += rightBottomBias(x, y) * (aIdea.id === "healer-sam" ? 360 : 250);
            if (isDragons) score += (distEdge >= 7 ? 240 : -120) + airDps * 0.22; // deep core vs Dragons/Dragon Riders
            if (isQC) score += (distEdge <= 8 ? 260 : 0) + Math.max(0, 140 - adD * 22); // outer QC Healer snipers
            if (isBlimp) score += Math.max(0, 280 - thD * 24);
            if (isZap && adD < 3.5) score -= 260;
            if (aIdea.id === "tt-air-hub" && ttD <= 5.0) score += 180;
            if (aIdea.id === "sweeper-cf" && swD > 5.0) score += 180;
            if (isLalo || aIdea.id === "th-lalo") score += Math.max(0, 200 - thD * 22);
            samCand.push({ x, y, score });
          }
        }
      }
      // Cluster 4–5 Air Bombs tightly around core splash to erase Healers/LavaLoon; keep rest near secondary splash!
      const abTotal = cap("air-bomb", 8);
      const abPack = Math.min(5, abTotal);
      pickFrom(abCand, "air-bomb", 1, abPack, 1.05,
        "Core splash AB pack (Healers/LavaLoon)",
        { clusterStack: true, anchorRef: aIdea.id === "tt-air-hub" ? ttAnchor : (aIdea.id === "giga-air" ? ggAnchor : null), maxAnchorDist: 2.8 });
      if (abTotal > abPack) {
        pickFrom(abCand, "air-bomb", 1, abTotal - abPack, 2.8,
          "Secondary splash Air Bomb", { quadSpread: false });
      }
      // Seeking Air Mines: strictly spaced ≥ 3.2 tiles apart so 2-3 never lock onto a single Balloon!
      pickFrom(samCand, "seeking-air-mine", 1, cap("seeking-air-mine", 9), 3.4,
        "Spaced SAM (1 per Balloon/Healer/Siege)",
        { quadSpread: isLalo });
    }
    return suggestions;
  }

  function renderAiTrapsPanel() {
    const panel = document.getElementById("aiTrapsPanel");
    if (!panel) return;
    panel.classList.toggle("open", state.showAiTraps);
    if (!state.showAiTraps) return;
    const presetEl = document.getElementById("aiTrapPreset");
    if (presetEl) presetEl.value = state.aiTrapMode;
    const banner = document.getElementById("aiIdeaBanner");
    if (banner) banner.innerHTML = state.aiIdeaNote || "";
    const counts = {};
    let skG = 0, skA = 0;
    for (const s of state.aiTrapSuggestions) {
      counts[s.defId] = (counts[s.defId] || 0) + 1;
      if (s.defId === "skeleton-trap") { if (s.mode === "air") skA++; else skG++; }
    }
    const modeNotes = {
      bait:    "Core 4–5× AB pack (Healers/LavaLoon), spaced SAMs (≥3.4t), no corner ABs or null areas.",
      dps:     "RC Charge counter: 5 Springs + 4 Ground Skel inside high-DPS core. No null-wall traps.",
      tome:    "Anti-Eternal Tome: heavy GBs placed 6–13t past peak pop zone + core 5× AB pack.",
      normal:  "Anti-LavaLoon: 5× core splash AB pack, 3 Air Skel traps, spaced SAMs (no multi-hit).",
      root:    "Anti-Root Rider: Tornado + 5 Springs choke + multi-splash GBs behind breaches.",
      dragons: "Anti-Dragon Spam: deep core SAMs (≥7t inside), 4 Air Skel, ABs away from ADs.",
      hog:     "Anti-Super Hog: Double-GB pairs, backend Springs, 4 Ground Skel.",
      blimp:   "Anti-Blimp / SArch: TH kill-box with Tornado + Giga + stacked GB/AB + TH SAMs.",
      yeti:    "Anti-Yeti / Smash: 5 core Springs, 4 Ground Skel, outer SWB Small Bombs.",
      qc:      "Anti-Queen Charge: outer Healer-snipe SAMs, Ground Skel near key DPS.",
      zap:     "Anti-Zap / Quake: spreads traps away from AD/IT Lightning clumps.",
      quad:    "Balanced 4-quadrant spread with core splash AB pack & spaced SAMs."
    };
    const modeNote = modeNotes[state.aiTrapMode] || modeNotes.bait;
    document.getElementById("aiTrapsSummary").textContent =
      `${state.aiTrapSuggestions.length} traps · ${modeNote}`;
    const colors = {
      "giga-bomb": "#fb923c",
      "tornado-trap": "#38bdf8",
      "seeking-air-mine": "#60a5fa",
      "air-bomb": "#ef4444",
      "giant-bomb": "#10b981",
      "spring-trap": "#f59e0b",
      "skeleton-trap": "#a3e635",
      "bomb": "#94a3b8"
    };
    const order = ["giga-bomb", "tornado-trap", "giant-bomb", "spring-trap", "skeleton-trap", "bomb", "air-bomb", "seeking-air-mine"];
    const entries = order.filter(id => counts[id]).map(id => [id, counts[id]]);
    document.getElementById("aiTrapsGrid").innerHTML = entries.map(([id, k]) => {
      const extra = id === "skeleton-trap" ? ` (${skG}G/${skA}A)` : "";
      return `<div class="ai-trap-chip"><span><span class="ai-trap-dot" style="background:${colors[id] || "#10b981"}"></span>${DEFS[id].name}</span><strong>${k}${extra}</strong></div>`;
    }).join("");
  }

  document.getElementById("btnAutoTraps").onclick = () => {
    state.showAiTraps = !state.showAiTraps;
    if (state.showAiTraps) {
      closeOtherBottomPanels("traps");
      state.aiTrapSuggestions = computeAiTrapSuggestions("both");
      toast(`AI Traps (${state.aiTrapMode.toUpperCase()}): ${state.aiTrapSuggestions.length} spots`, 2600);
    }
    document.getElementById("btnAutoTraps").classList.toggle("active-green", state.showAiTraps);
    renderAiTrapsPanel();
    render();
  };
  const aiTrapPreset = document.getElementById("aiTrapPreset");
  if (aiTrapPreset) {
    aiTrapPreset.onchange = () => {
      state.aiTrapMode = aiTrapPreset.value;
      state.aiTrapSuggestions = computeAiTrapSuggestions("both");
      renderAiTrapsPanel();
      render();
      toast(`AI Traps: ${aiTrapPreset.options[aiTrapPreset.selectedIndex].text}`);
    };
  }
  document.getElementById("btnRerollGround").onclick = () => {
    state.aiGroundSeed += 1;
    state.aiTrapSuggestions = computeAiTrapSuggestions("ground");
    renderAiTrapsPanel();
    render();
    const idea = AI_GROUND_IDEAS[state.aiGroundSeed % AI_GROUND_IDEAS.length];
    toast(`Ground idea: ${idea.name}`);
  };
  document.getElementById("btnRerollAir").onclick = () => {
    state.aiAirSeed += 1;
    state.aiTrapSuggestions = computeAiTrapSuggestions("air");
    renderAiTrapsPanel();
    render();
    const idea = AI_AIR_IDEAS[state.aiAirSeed % AI_AIR_IDEAS.length];
    toast(`Air idea: ${idea.name}`);
  };
  document.getElementById("btnCloseAiTraps").onclick = () => {
    state.showAiTraps = false;
    document.getElementById("btnAutoTraps").classList.remove("active-green");
    renderAiTrapsPanel();
    render();
  };
  document.getElementById("btnApplyAiTraps").onclick = () => {
    if (!state.aiTrapSuggestions.length) return;
    pushUndo();
    const types = new Set(state.aiTrapSuggestions.map(s => s.defId));
    state.items = state.items.filter(it => !types.has(it.defId));
    for (const s of state.aiTrapSuggestions) {
      const obj = { id: nextId++, defId: s.defId, x: s.x, y: s.y };
      if (s.mode) obj.mode = s.mode;
      state.items.push(obj);
    }
    state.showAiTraps = false;
    heatmapDirty = true;
    document.getElementById("btnAutoTraps").classList.remove("active-green");
    renderAiTrapsPanel();
    syncUI();
    render();
    toast(`Applied ${state.aiTrapSuggestions.length} AI traps! (⌘Z to undo)`);
  };

  // --- Hidden Tesla Strategy Helper (Anti-Fireball, Edge Re-Route, Tesla Farm, Flame Flinger) ---
  function computeAiTeslaSuggestions() {
    const mode = state.aiTeslaMode || "fireball";
    const seed = state.aiTeslaSeed || 0;
    const maxTeslas = (window.getMaxCountsForTH ? window.getMaxCountsForTH(state.th)["hidden-tesla"] : 5) || 5;
    const occ = new Set();
    const highValue = [];
    let thItem = null;
    for (const it of state.items) {
      if (it.defId === "hidden-tesla") continue; // allow relocating existing teslas
      const d = DEFS[it.defId];
      if (!d) continue;
      for (let dx = 0; dx < d.size; dx++) {
        for (let dy = 0; dy < d.size; dy++) {
          occ.add(`${it.x + dx},${it.y + dy}`);
        }
      }
      if (it.defId === "town-hall") thItem = it;
      if (["monolith", "scattershot", "inferno-tower", "eagle-artillery", "revenge-tower", "firespitter", "spell-tower", "multi-gear-tower", "x-bow"].includes(it.defId)) {
        highValue.push({ cx: it.x + d.size / 2, cy: it.y + d.size / 2, defId: it.defId });
      }
    }
    const free2x2 = [];
    for (let y = 0; y <= GRID - 2; y++) {
      for (let x = 0; x <= GRID - 2; x++) {
        if (occ.has(`${x},${y}`) || occ.has(`${x + 1},${y}`) || occ.has(`${x},${y + 1}`) || occ.has(`${x + 1},${y + 1}`)) continue;
        const edgeDist = Math.min(x, y, GRID - 2 - x, GRID - 2 - y);
        const cornerDist = Math.min(
          Math.hypot(x, y), Math.hypot(GRID - 2 - x, y),
          Math.hypot(x, GRID - 2 - y), Math.hypot(GRID - 2 - x, GRID - 2 - y)
        );
        const thDist = thItem ? Math.hypot((x + 1) - (thItem.x + 2), (y + 1) - (thItem.y + 2)) : Math.hypot(x + 1 - 22, y + 1 - 22);
        const hvDist = highValue.length ? Math.min(...highValue.map(v => Math.hypot((x + 1) - v.cx, (y + 1) - v.cy))) : 10;
        const centerDist = Math.hypot(x + 1 - 22, y + 1 - 22);
        // Count nearby walls/buildings (prefer snug 2x2 pockets that don't widen spawn holes!)
        let neighbors = 0;
        for (let nx = x - 1; nx <= x + 2; nx++) {
          for (let ny = y - 1; ny <= y + 2; ny++) {
            if (nx >= x && nx <= x + 1 && ny >= y && ny <= y + 1) continue;
            if (occ.has(`${nx},${ny}`)) neighbors++;
          }
        }
        // Subtle deterministic jitter for Variant re-rolls
        const hash = Math.sin((x * 127.1 + y * 311.7 + seed * 74.7)) * 43758.5453;
        const jitter = (hash - Math.floor(hash)) * 0.6;
        free2x2.push({ x, y, edgeDist, cornerDist, thDist, hvDist, centerDist, neighbors, jitter });
      }
    }

    // Never auto-pick extreme corners (vulnerable to Backpack + Giant Arrow loophole)
    const noCorner = free2x2.filter(c => c.cornerDist >= 6);
    const pool = noCorner.length >= maxTeslas ? noCorner : free2x2;

    if (mode === "fireball") {
      pool.sort((a, b) => {
        const sa = Math.abs(a.hvDist - 4.2) * 2.2 - a.neighbors * 0.15 + (a.edgeDist < 2 ? 4 : 0) + a.jitter;
        const sb = Math.abs(b.hvDist - 4.2) * 2.2 - b.neighbors * 0.15 + (b.edgeDist < 2 ? 4 : 0) + b.jitter;
        return sa - sb;
      });
    } else if (mode === "reroute") {
      pool.sort((a, b) => {
        const sa = Math.abs(a.edgeDist - 3.0) * 2.4 - a.cornerDist * 0.25 - a.neighbors * 0.1 + a.jitter;
        const sb = Math.abs(b.edgeDist - 3.0) * 2.4 - b.cornerDist * 0.25 - b.neighbors * 0.1 + b.jitter;
        return sa - sb;
      });
    } else if (mode === "farm") {
      const anchors = pool.filter(c => c.thDist >= 2 && c.thDist <= 8);
      const pickPool = anchors.length ? anchors : pool;
      const anchor = pickPool[seed % Math.min(pickPool.length, 6)] || { x: 22, y: 22 };
      pool.sort((a, b) => (Math.hypot(a.x - anchor.x, a.y - anchor.y) + a.jitter * 0.25) - (Math.hypot(b.x - anchor.x, b.y - anchor.y) + b.jitter * 0.25));
    } else if (mode === "flankfarm") {
      const anchors = pool.filter(c => c.thDist >= 10 && c.thDist <= 18 && c.edgeDist >= 2 && c.edgeDist <= 8);
      const pickPool = anchors.length ? anchors : pool;
      const anchor = pickPool[seed % Math.min(pickPool.length, 8)] || { x: 10, y: 30 };
      pool.sort((a, b) => (Math.hypot(a.x - anchor.x, a.y - anchor.y) + a.jitter * 0.25) - (Math.hypot(b.x - anchor.x, b.y - anchor.y) + b.jitter * 0.25));
    } else if (mode === "blimp") {
      // Cluster directly along likely Battle Blimp entry path into the TH/core
      pool.sort((a, b) => {
        const sa = Math.abs(a.thDist - 5.0) * 2.0 + Math.abs(a.centerDist - 8.0) * 0.5 + a.jitter;
        const sb = Math.abs(b.thDist - 5.0) * 2.0 + Math.abs(b.centerDist - 8.0) * 0.5 + b.jitter;
        return sa - sb;
      });
    } else if (mode === "funnel") {
      // Tight wall-gap pockets & outer seams (high neighbor count!) to split troop/hero funnels
      pool.sort((a, b) => (b.neighbors * 1.4 - Math.abs(b.edgeDist - 4.5) * 0.8 + b.jitter) - (a.neighbors * 1.4 - Math.abs(a.edgeDist - 4.5) * 0.8 + a.jitter));
    } else if (mode === "flinger") {
      pool.sort((a, b) => {
        const sa = Math.abs(a.edgeDist - 2.0) * 2.5 - Math.min(a.hvDist, 10) * 0.35 + (a.cornerDist < 6 ? 6 : 0) + a.jitter;
        const sb = Math.abs(b.edgeDist - 2.0) * 2.5 - Math.min(b.hvDist, 10) * 0.35 + (b.cornerDist < 6 ? 6 : 0) + b.jitter;
        return sa - sb;
      });
    }

    const chosen = [];
    if (mode === "split") {
      // Pro TH18/TH19 standard: 3-Tesla mini-farm near core + 2 floating Fireball/pathing bait Teslas
      const coreAnchors = pool.filter(c => c.thDist >= 3 && c.thDist <= 10);
      const anchor = (coreAnchors.length ? coreAnchors : pool)[seed % Math.min(Math.max(1, coreAnchors.length || pool.length), 6)] || { x: 22, y: 22 };
      const byAnchor = pool.slice().sort((a, b) => Math.hypot(a.x - anchor.x, a.y - anchor.y) - Math.hypot(b.x - anchor.x, b.y - anchor.y));
      for (const c of byAnchor) {
        if (chosen.length >= Math.min(3, maxTeslas)) break;
        if (chosen.some(p => Math.abs(p.x - c.x) < 2 && Math.abs(p.y - c.y) < 2)) continue;
        chosen.push({ x: c.x, y: c.y });
      }
      const byBait = pool.slice().sort((a, b) => (Math.abs(a.hvDist - 4.5) * 2.0 - Math.min(a.edgeDist, 8) * 0.2 + a.jitter) - (Math.abs(b.hvDist - 4.5) * 2.0 - Math.min(b.edgeDist, 8) * 0.2 + b.jitter));
      for (const c of byBait) {
        if (chosen.length >= maxTeslas) break;
        if (chosen.some(p => Math.hypot(p.x - c.x, p.y - c.y) < 7.0)) continue;
        chosen.push({ x: c.x, y: c.y });
      }
    } else {
      const minSep = (mode === "farm" || mode === "flankfarm" || mode === "blimp") ? 2.0 : 5.5;
      for (const c of pool) {
        if (chosen.length >= maxTeslas) break;
        if (chosen.some(p => Math.abs(p.x - c.x) < 2 && Math.abs(p.y - c.y) < 2)) continue;
        if (chosen.some(p => Math.hypot(p.x - c.x, p.y - c.y) < minSep)) continue;
        chosen.push({ x: c.x, y: c.y });
      }
    }
    // Backfill if strict separation left fewer than maxTeslas
    if (chosen.length < maxTeslas) {
      for (const c of pool) {
        if (chosen.length >= maxTeslas) break;
        if (chosen.some(p => Math.abs(p.x - c.x) < 2 && Math.abs(p.y - c.y) < 2)) continue;
        chosen.push({ x: c.x, y: c.y });
      }
    }
    // Pick up to 3 extra "dummy" 2x2 decoy spots so attackers can't read real Tesla locations
    const decoys = [];
    for (const c of pool) {
      if (decoys.length >= 3) break;
      if (chosen.some(p => Math.abs(p.x - c.x) < 2 && Math.abs(p.y - c.y) < 2)) continue;
      if (decoys.some(p => Math.hypot(p.x - c.x, p.y - c.y) < 5)) continue;
      if (c.neighbors >= 5) decoys.push({ x: c.x, y: c.y });
    }
    return { chosen, decoys };
  }

  function renderAiTeslasPanel() {
    const panel = document.getElementById("aiTeslasPanel");
    if (!panel) return;
    panel.classList.toggle("open", state.showAiTeslas);
    if (!state.showAiTeslas) return;
    const presetEl = document.getElementById("aiTeslaPreset");
    if (presetEl) presetEl.value = state.aiTeslaMode;
    const banners = {
      fireball:  "Anti-Fireball Bait · offsets Teslas ~3–5t from key defenses",
      reroute:   "Edge Re-Route · pulls Hogs/Loons/RRs along the perimeter",
      farm:      "Tesla Farm (TH Core) · burst DPS + Blimp shredder",
      flankfarm: "Tesla Farm (Flank) · surprise outer-flank hero killer",
      split:     "Split (3 Farm + 2 Bait) · pro TH18/TH19 standard",
      flinger:   "Flame Flinger Trap · pops early on outer deploy flanks",
      blimp:     "Blimp Intercept · guards the TH/core Blimp flight lane",
      funnel:    "Funnel / Gap Trap · snug wall pockets to split heroes"
    };
    const tips = {
      fireball:  "Use dummy (?) 2×2 gaps so Warden Fireball value is unpredictable. Keep Teslas staggered off core clumps.",
      reroute:   "Avoid extreme corner Teslas — Backpack + Giant Arrow clears them cheaply for free value.",
      farm:      "Tuck Spring Traps between farm tiles. Remember Teslas do NOT expand your no-spawn zone.",
      flankfarm: "Great on anti-3 bases to instantly ruin a Queen Charge or Root Rider entry on the blind flank.",
      split:     "Combines 3-Tesla point-DPS burst near the core with 2 floating Teslas that disrupt pathing & Fireball.",
      flinger:   "Place on low-DPS flanks where attackers drop Flame Flingers. Move upgrading Teslas so they stay hidden.",
      blimp:     "Pair with Tornado Trap & Air Bombs/GBs near the TH to shred Super Archer / Yeti Blimp payloads.",
      funnel:    "A sudden pop-up Tesla inside an inviting wall gap splits armies and forces early abilities."
    };
    // Warn if any CURRENT Tesla on board is in an exposed corner
    const cornerWarn = state.items.filter(it => it.defId === "hidden-tesla" &&
      Math.min(Math.hypot(it.x, it.y), Math.hypot(GRID - 2 - it.x, it.y), Math.hypot(it.x, GRID - 2 - it.y), Math.hypot(GRID - 2 - it.x, GRID - 2 - it.y)) < 6).length;
    document.getElementById("aiTeslaBanner").textContent = banners[state.aiTeslaMode] || "";
    document.getElementById("aiTeslaSummary").innerHTML =
      `${state.aiTeslaSuggestions.length} Tesla spots (cyan <strong>HT</strong>) · ${state.aiTeslaDecoys.length} dummy 2×2 decoy spots (<strong>?</strong>)` +
      (cornerWarn ? `<br><span style="color:#fbbf24">⚠ ${cornerWarn} current Tesla(s) near a corner (vulnerable to Backpack+Arrow).</span>` : "");
    document.getElementById("aiTeslaTips").textContent = tips[state.aiTeslaMode] || "";
  }

  const btnAutoTeslas = document.getElementById("btnAutoTeslas");
  if (btnAutoTeslas) {
    btnAutoTeslas.onclick = () => {
      state.showAiTeslas = !state.showAiTeslas;
      if (state.showAiTeslas) {
        closeOtherBottomPanels("teslas");
        const res = computeAiTeslaSuggestions();
        state.aiTeslaSuggestions = res.chosen;
        state.aiTeslaDecoys = res.decoys;
      }
      btnAutoTeslas.classList.toggle("active-green", state.showAiTeslas);
      renderAiTeslasPanel();
      render();
    };
    document.getElementById("btnCloseAiTeslas").onclick = () => {
      state.showAiTeslas = false;
      btnAutoTeslas.classList.remove("active-green");
      renderAiTeslasPanel();
      render();
    };
    const aiTeslaPreset = document.getElementById("aiTeslaPreset");
    if (aiTeslaPreset) {
      aiTeslaPreset.onchange = () => {
        state.aiTeslaMode = aiTeslaPreset.value;
        state.aiTeslaSeed = 0;
        const res = computeAiTeslaSuggestions();
        state.aiTeslaSuggestions = res.chosen;
        state.aiTeslaDecoys = res.decoys;
        renderAiTeslasPanel();
        render();
        toast(`Teslas: ${aiTeslaPreset.options[aiTeslaPreset.selectedIndex].text}`);
      };
    }
    document.getElementById("btnRerollTeslas").onclick = () => {
      state.aiTeslaSeed += 1;
      const res = computeAiTeslaSuggestions();
      state.aiTeslaSuggestions = res.chosen;
      state.aiTeslaDecoys = res.decoys;
      renderAiTeslasPanel();
      render();
    };
    document.getElementById("btnApplyAiTeslas").onclick = () => {
      if (!state.aiTeslaSuggestions.length) return;
      pushUndo();
      state.items = state.items.filter(it => it.defId !== "hidden-tesla");
      for (const s of state.aiTeslaSuggestions) {
        state.items.push({ id: nextId++, defId: "hidden-tesla", x: s.x, y: s.y });
      }
      state.showAiTeslas = false;
      heatmapDirty = true;
      btnAutoTeslas.classList.remove("active-green");
      renderAiTeslasPanel();
      syncUI();
      render();
      toast(`Placed ${state.aiTeslaSuggestions.length} Hidden Teslas (${state.aiTeslaMode})! (⌘Z to undo)`);
    };
  }

  document.getElementById("btnZoomIn").onclick = () => zoomAt(1.2);
  document.getElementById("btnZoomOut").onclick = () => zoomAt(1 / 1.2);

  document.getElementById("btnSpell").onclick = () => {
    state.spellMode = state.spellMode ? null : "zap";
    syncUI();
    render();
  };
  document.getElementById("btnCloseSpell").onclick = () => { state.spellMode = null; syncUI(); render(); };
  document.querySelectorAll("[data-spell]").forEach(btn => {
    btn.addEventListener("click", () => {
      state.spellMode = btn.dataset.spell;
      document.querySelectorAll("[data-spell]").forEach(b => b.classList.toggle("active", b === btn));
      render();
    });
  });

  // Sidebar
  document.getElementById("thPrev").onclick = () => { state.th = Math.max(12, state.th - 1); syncUI(); render(); };
  document.getElementById("thNext").onclick = () => { state.th = Math.min(19, state.th + 1); syncUI(); render(); };
  document.querySelectorAll("[data-thv]").forEach(btn => {
    btn.addEventListener("click", () => {
      state.th19Variant = btn.dataset.thv;
      delete state.levelOverrides["town-hall"];
      syncUI();
      render();
      toast(`TH19: ${TH19_VARIANTS[state.th19Variant].label}`);
    });
  });
  document.querySelectorAll("[data-crafted]").forEach(btn => {
    btn.addEventListener("click", () => {
      state.craftedVariant = btn.dataset.crafted;
      syncUI();
      render();
      toast(`Crafted: ${CRAFTED_VARIANTS[state.craftedVariant].label}`);
    });
  });
  searchInput.addEventListener("input", e => { state.search = e.target.value; renderPalette(); });
  document.getElementById("btnTogglePlaced").onclick = () => { state.showPlaced = !state.showPlaced; syncUI(); };
  baseNameInput.addEventListener("input", e => { state.name = e.target.value; markDirty(); });

  document.getElementById("btnFullscreen").onclick = () => {
    if (!document.fullscreenElement) document.documentElement.requestFullscreen().catch(() => {});
    else document.exitFullscreen().catch(() => {});
  };

  // --- Save / Load / Export / New ---
  function readSaves() {
    try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]"); } catch { return []; }
  }
  function writeSaves(list) { localStorage.setItem(STORAGE_KEY, JSON.stringify(list)); }

  const LAST_BASE_KEY = "coc_last_saved_base_v1";
  function saveCurrentBase() {
    const saves = readSaves();
    const obj = buildExportObj();
    obj.savedAt = new Date().toLocaleString();
    const existing = saves.findIndex(s => s.name === obj.name);
    if (existing >= 0) saves.splice(existing, 1);
    saves.unshift(obj);
    writeSaves(saves.slice(0, 20));
    try { localStorage.setItem(LAST_BASE_KEY, obj.name); } catch {}
    markSaved();
    toast(`Saved "${obj.name}"`);
  }

  let pendingUnsavedAction = null;
  function confirmUnsaved(actionLabel, onProceed) {
    if (!state.isDirty) {
      onProceed();
      return;
    }
    const msgEl = document.getElementById("unsavedMsg");
    if (msgEl) {
      msgEl.textContent = `You have unsaved changes on "${state.name || "Untitled Base"}". Save them before ${actionLabel}, or discard them?`;
    }
    pendingUnsavedAction = onProceed;
    openModal("modalUnsaved");
  }
  const btnUnsavedCancel = document.getElementById("btnUnsavedCancel");
  const btnUnsavedDiscard = document.getElementById("btnUnsavedDiscard");
  const btnUnsavedSave = document.getElementById("btnUnsavedSave");
  if (btnUnsavedCancel) btnUnsavedCancel.onclick = () => {
    pendingUnsavedAction = null;
    closeModal("modalUnsaved");
  };
  if (btnUnsavedDiscard) btnUnsavedDiscard.onclick = () => {
    const fn = pendingUnsavedAction;
    pendingUnsavedAction = null;
    markSaved();
    closeModal("modalUnsaved");
    if (fn) fn();
  };
  if (btnUnsavedSave) btnUnsavedSave.onclick = () => {
    const fn = pendingUnsavedAction;
    pendingUnsavedAction = null;
    saveCurrentBase();
    closeModal("modalUnsaved");
    if (fn) fn();
  };

  document.getElementById("btnSave").onclick = saveCurrentBase;

  document.getElementById("btnNew").onclick = () => {
    confirmUnsaved("starting a new empty base", () => {
      pushUndo();
      state.slug = null;
      state.name = "Untitled Base";
      state.items = [];
      state.selected.clear();
      state.underlayCanvas = null;
      const bar = document.getElementById("hudUnderlayBar");
      if (bar) bar.style.display = "none";
      state.isDirty = false;
      heatmapDirty = true;
      syncUI();
      render();
      toast("New empty base");
    });
  };

  function openModal(id) { document.getElementById(id).classList.add("open"); }
  function closeModal(id) { document.getElementById(id).classList.remove("open"); }
  document.querySelectorAll("[data-close]").forEach(btn => {
    btn.addEventListener("click", () => closeModal(btn.dataset.close));
  });
  document.querySelectorAll(".modal-backdrop").forEach(bg => {
    bg.addEventListener("click", e => { if (e.target === bg) bg.classList.remove("open"); });
  });

  document.getElementById("btnLoad").onclick = () => {
    const list = readSaves();
    const el = document.getElementById("savedList");
    if (!list.length) {
      el.innerHTML = `<div class="empty-note">No saved bases yet. Click Save in the top bar to store one in this browser.</div>`;
    } else {
      el.innerHTML = list.map((s, i) => `
        <div class="saved-card">
          <div>
            <div style="font-weight:700">${escHtml(s.name)}</div>
            <div style="font-size:11px;color:var(--muted)">TH${escHtml(s.th)} · ${(s.items || []).length} items · ${escHtml(s.savedAt || "")}</div>
          </div>
          <div style="display:flex;gap:6px">
            <button class="btn btn-primary" data-load-idx="${i}">Load</button>
            <button class="btn btn-danger" data-del-idx="${i}">✕</button>
          </div>
        </div>`).join("");
      el.querySelectorAll("[data-load-idx]").forEach(b => {
        b.onclick = () => {
          const target = list[Number(b.dataset.loadIdx)];
          closeModal("modalLoad");
          confirmUnsaved(`loading "${target.name || "saved base"}"`, () => {
            loadLayoutObj(target);
            toast("Loaded!");
          });
        };
      });
      el.querySelectorAll("[data-del-idx]").forEach(b => {
        b.onclick = () => { list.splice(Number(b.dataset.delIdx), 1); writeSaves(list); document.getElementById("btnLoad").click(); };
      });
    }
    openModal("modalLoad");
  };

  const goofyUrlInput = document.getElementById("goofyUrlInput");
  const goofyUrlStatus = document.getElementById("goofyUrlStatus");
  const btnLoadGoofy = document.getElementById("btnLoadGoofy");
  async function loadFromGoofyLink() {
    if (!goofyUrlInput || !btnLoadGoofy) return;
    const url = goofyUrlInput.value.trim();
    if (!url) {
      if (goofyUrlStatus) goofyUrlStatus.textContent = "Paste a Goofy Goblins base URL or slug first.";
      return;
    }
    btnLoadGoofy.disabled = true;
    if (goofyUrlStatus) { goofyUrlStatus.style.color = "var(--muted)"; goofyUrlStatus.textContent = "Fetching base from goofygoblins.gg…"; }
    try {
      const resp = await fetch("/api/goofy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url })
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        if (goofyUrlStatus) { goofyUrlStatus.style.color = "#f87171"; goofyUrlStatus.textContent = data.error || `Could not load link (HTTP ${resp.status})`; }
        return;
      }
      if (goofyUrlStatus) goofyUrlStatus.textContent = "";
      goofyUrlInput.value = "";
      closeModal("modalLoad");
      confirmUnsaved(`loading "${data.name || data.slug || "Goofy Goblins base"}"`, () => {
        loadLayoutObj(data);
        toast(`Loaded "${data.name || data.slug}" (TH${data.th}, ${(data.items || []).length} items)`);
      });
    } catch (err) {
      if (goofyUrlStatus) { goofyUrlStatus.style.color = "#f87171"; goofyUrlStatus.textContent = `Request failed: ${err && err.message ? err.message : err}`; }
    } finally {
      btnLoadGoofy.disabled = false;
    }
  }
  if (btnLoadGoofy) btnLoadGoofy.onclick = loadFromGoofyLink;
  if (goofyUrlInput) goofyUrlInput.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); loadFromGoofyLink(); } });

  document.getElementById("btnDoImport").onclick = async () => {
    const raw = document.getElementById("importText").value.trim();
    if (!raw) return;
    // Smart convenience: if user pastes a Goofy Goblins URL or slug here, fetch it via /api/goofy!
    if (/goofygoblins\.gg\/base\//i.test(raw) || (/^[A-Za-z0-9_-]{6,20}$/.test(raw) && !raw.startsWith("{"))) {
      if (goofyUrlInput) goofyUrlInput.value = raw;
      await loadFromGoofyLink();
      return;
    }
    try {
      const obj = JSON.parse(raw);
      closeModal("modalLoad");
      confirmUnsaved("importing JSON", () => {
        loadLayoutObj(obj);
        toast("Imported layout JSON!");
      });
    } catch (err) {
      alert("Invalid JSON (or paste a full goofygoblins.gg/base/... link): " + err.message);
    }
  };
  document.getElementById("btnLoadSample").onclick = () => {
    closeModal("modalLoad");
    confirmUnsaved("loading sample base +204", () => {
      loadLayoutObj(window.SAMPLE_BASE);
      toast("Loaded sample base +204");
    });
  };

  document.getElementById("btnExport").onclick = () => {
    const issues = validateLayoutItems(state.items);
    if (issues.length) {
      toast(`Warning: ${issues[0]}`, 4200);
    }
    document.getElementById("exportText").value = JSON.stringify(buildExportObj(), null, 1);
    openModal("modalExport");
  };

  // --- One-click Build on Phone (ADB via /api/build) ---
  let buildPollTimer = null;
  function renderBuildStatus(s) {
    const bar = document.getElementById("buildProgBar");
    const txt = document.getElementById("buildStatusText");
    const logBox = document.getElementById("buildLogBox");
    const btnStart = document.getElementById("btnBuildStart");
    const btnStop = document.getElementById("btnBuildStop");
    const total = Math.max(1, s.total || state.items.length || 1);
    const pct = Math.min(100, Math.round(((s.done || 0) / total) * 100));
    if (bar) bar.style.width = `${pct}%`;
    if (txt) {
      if (s.running) {
        txt.style.color = "#38bdf8";
        txt.textContent = `Building "${s.name || state.name}": ${s.done}/${s.total} placed, ${s.failed || 0} failed (${pct}%)`;
      } else if (s.exit_code === 0) {
        txt.style.color = "#4ade80";
        txt.textContent = `Finished! ${s.done}/${s.total} placed, ${s.failed || 0} failed. Save & Share in CoC!`;
      } else if (s.exit_code != null) {
        txt.style.color = "#fbbf24";
        txt.textContent = `Stopped (exit ${s.exit_code}): ${s.done}/${s.total} placed. ${s.last_line || ""}`;
      }
    }
    if (logBox && Array.isArray(s.logs)) {
      logBox.textContent = s.logs.join("\n");
      logBox.scrollTop = logBox.scrollHeight;
    }
    if (btnStart) btnStart.disabled = !!s.running;
    if (btnStop) btnStop.disabled = !s.running;
  }

  async function pollBuildStatus() {
    if (!isLocalCompanionOrigin()) return;
    try {
      const r = await fetch("/api/build/status");
      if (!r.ok) return;
      const s = await r.json();
      renderBuildStatus(s);
      if (!s.running && buildPollTimer) {
        clearInterval(buildPollTimer);
        buildPollTimer = null;
      }
    } catch (_) {}
  }

  function isLocalCompanionOrigin() {
    return window.location.hostname === "127.0.0.1" || window.location.hostname === "localhost";
  }

  async function refreshPhoneStatus() {
    const line = document.getElementById("phoneStatusLine");
    const sel = document.getElementById("phoneDeviceSelect");
    const tplEl = document.getElementById("phoneTplInfo");
    const localOnlyControls = [
      sel,
      document.getElementById("phoneAddrInput"),
      document.getElementById("phonePairAddrInput"),
      document.getElementById("phonePairCodeInput"),
      document.getElementById("btnPhonePair"),
      document.getElementById("btnPhoneConnect"),
      document.getElementById("btnPhonePreview"),
      document.getElementById("btnPhoneClear"),
      document.getElementById("btnBuildStart"),
      document.getElementById("btnBuildStop")
    ].filter(Boolean);
    if (!isLocalCompanionOrigin()) {
      localOnlyControls.forEach(el => { el.disabled = true; });
      if (line) {
        line.style.color = "#fbbf24";
        line.textContent = "ADB is local-only. Open this layout in the Mac companion to pair/build; this hosted page cannot access your phone.";
      }
      if (tplEl) tplEl.textContent = "Phone build actions are not sent to the public API.";
      return;
    }
    localOnlyControls.forEach(el => { el.disabled = false; });
    try {
      const r = await fetch("/api/phone/status");
      if (!r.ok) return;
      const s = await r.json();
      const ready = (s.devices || []).filter(d => d.state === "device");
      if (line) {
        if (ready.length) {
          line.style.color = "#4ade80";
          line.textContent = `● Connected (${ready.length} device${ready.length > 1 ? "s" : ""}, adb:${s.adb_port})`;
        } else {
          line.style.color = "#f87171";
          line.textContent = `○ No device connected (adb:${s.adb_port})`;
        }
      }
      if (sel) {
        sel.innerHTML = "";
        if (!ready.length) {
          sel.add(new Option("— no ready ADB device —", ""));
        } else {
          ready.forEach(d => {
            const label = `${d.kind.toUpperCase()} · ${d.serial}${d.model ? " (" + d.model + ")" : ""}`;
            const opt = new Option(label, d.serial);
            if (d.serial === s.serial) opt.selected = true;
            sel.add(opt);
          });
        }
      }
      if (tplEl) {
        const stInfo = s.state_slug ? ` · state: ${s.state_done} placed (${s.state_slug})` : "";
        tplEl.textContent = `Templates: ${s.templates_types} buildings (${s.templates_files} icons)${stInfo}`;
      }
    } catch (_) {
      if (line) { line.style.color = "#f87171"; line.textContent = "Could not query /api/phone/status"; }
    }
  }

  const btnPhoneRefresh = document.getElementById("btnPhoneRefresh");
  if (btnPhoneRefresh) btnPhoneRefresh.onclick = refreshPhoneStatus;

  const btnPhonePair = document.getElementById("btnPhonePair");
  if (btnPhonePair) {
    btnPhonePair.onclick = async () => {
      const addr = (document.getElementById("phonePairAddrInput")?.value || "").trim();
      const code = (document.getElementById("phonePairCodeInput")?.value || "").trim();
      btnPhonePair.disabled = true;
      try {
        const r = await fetch("/api/phone/pair", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ addr, code })
        });
        const data = await r.json().catch(() => ({}));
        if (r.ok) {
          document.getElementById("phonePairCodeInput").value = "";
          toast("Phone paired. Now connect with the separate Wireless debugging IP:PORT.");
        } else {
          toast(data.error || "Phone pairing failed", 4200);
        }
      } catch (err) {
        toast(`Pair request failed: ${err.message || err}`, 4200);
      } finally {
        btnPhonePair.disabled = false;
      }
    };
  }

  const phoneDeviceSelect = document.getElementById("phoneDeviceSelect");
  if (phoneDeviceSelect) {
    phoneDeviceSelect.onchange = async () => {
      const serial = phoneDeviceSelect.value;
      if (!serial) return;
      const r = await fetch("/api/phone/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ serial })
      });
      const d = await r.json().catch(() => ({}));
      if (r.ok) toast(`Selected ${serial}`);
      else toast(d.error || "Failed to select device");
      refreshPhoneStatus();
    };
  }

  const btnPhoneConnect = document.getElementById("btnPhoneConnect");
  if (btnPhoneConnect) {
    btnPhoneConnect.onclick = async () => {
      const addr = (document.getElementById("phoneAddrInput")?.value || "").trim();
      if (!addr) { toast("Enter Wi-Fi IP:PORT first"); return; }
      btnPhoneConnect.disabled = true;
      try {
        const r = await fetch("/api/phone/connect", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ addr })
        });
        const d = await r.json().catch(() => ({}));
        if (r.ok) toast(d.message || `Connected ${addr}`);
        else toast(d.error || "Connect failed", 4000);
        await refreshPhoneStatus();
      } finally {
        btnPhoneConnect.disabled = false;
      }
    };
  }

  const btnPhoneClear = document.getElementById("btnPhoneClear");
  if (btnPhoneClear) {
    btnPhoneClear.onclick = async () => {
      if (!confirm("Tap 'Remove All -> Okay' on the connected phone?")) return;
      btnPhoneClear.disabled = true;
      try {
        const r = await fetch("/api/phone/clear", { method: "POST" });
        const d = await r.json().catch(() => ({}));
        toast(r.ok ? "Board cleared on phone!" : (d.error || "Clear failed"));
      } finally {
        btnPhoneClear.disabled = false;
      }
    };
  }

  const btnPhonePreview = document.getElementById("btnPhonePreview");
  if (btnPhonePreview) {
    btnPhonePreview.onclick = async () => {
      btnPhonePreview.disabled = true;
      const imgEl = document.getElementById("phonePreviewImg");
      try {
        const r = await fetch("/api/phone/preview", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ layout: buildExportObj() })
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) { toast(d.error || "Preview failed", 4000); return; }
        if (imgEl && d.image) {
          imgEl.src = d.image;
          imgEl.style.display = "block";
        }
        toast("Preview updated!");
      } finally {
        btnPhonePreview.disabled = false;
      }
    };
  }

  const btnBuildPhone = document.getElementById("btnBuildPhone");
  if (btnBuildPhone) {
    btnBuildPhone.onclick = async () => {
      const issues = validateLayoutItems(state.items);
      const valEl = document.getElementById("buildValidation");
      if (valEl) {
        if (issues.length === 0) {
          valEl.style.color = "#4ade80";
          valEl.style.borderColor = "rgba(74,222,128,.4)";
          valEl.textContent = `✓ Layout valid: ${state.items.length} items, 0 overlaps, all inside 44×44 grid.`;
        } else {
          valEl.style.color = "#f87171";
          valEl.style.borderColor = "rgba(248,113,113,.45)";
          valEl.textContent = `⚠ ${issues.length} issue(s): ${issues.slice(0, 3).join(" · ")}`;
        }
      }
      openModal("modalBuild");
      await refreshPhoneStatus();
      await pollBuildStatus();
      if (!buildPollTimer) buildPollTimer = setInterval(pollBuildStatus, 1500);
    };
  }
  const btnBuildStart = document.getElementById("btnBuildStart");
  if (btnBuildStart) {
    btnBuildStart.onclick = async () => {
      const reset = !!document.getElementById("buildResetChk")?.checked;
      const layout = buildExportObj();
      btnBuildStart.disabled = true;
      try {
        const r = await fetch("/api/build", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ layout, reset })
        });
        const data = await r.json().catch(() => ({}));
        if (!r.ok) {
          toast(data.error || "Could not start build", 4200);
          btnBuildStart.disabled = false;
          return;
        }
        toast(`Build started (${data.total} items)!`);
        await pollBuildStatus();
        if (!buildPollTimer) buildPollTimer = setInterval(pollBuildStatus, 1500);
      } catch (err) {
        toast(`Build request failed: ${err.message || err}`, 4200);
        btnBuildStart.disabled = false;
      }
    };
  }
  const btnBuildStop = document.getElementById("btnBuildStop");
  if (btnBuildStop) {
    btnBuildStop.onclick = async () => {
      try {
        await fetch("/api/build/stop", { method: "POST" });
        toast("Stopping build (progress saved in state.json)…");
        await pollBuildStatus();
      } catch (_) {}
    };
  }
  document.getElementById("btnCopyExport").onclick = () => {
    navigator.clipboard.writeText(document.getElementById("exportText").value).then(() => toast("Copied JSON!"));
  };
  document.getElementById("btnDownloadExport").onclick = () => {
    const blob = new Blob([document.getElementById("exportText").value], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "layout.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  document.getElementById("btnKeys").onclick = () => openModal("modalKeys");

  // --- Keyboard shortcuts ---
  window.addEventListener("keydown", e => {
    if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA") return;
    if (e.code === "Space") { state.spaceDown = true; canvas.style.cursor = "grab"; e.preventDefault(); return; }
    const k = e.key.toLowerCase();
    if ((e.metaKey || e.ctrlKey) && k === "z") { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
    if ((e.metaKey || e.ctrlKey) && k === "f") { e.preventDefault(); searchInput.focus(); return; }
    if (k === "escape") { state.tool = "select"; state.placeDefId = null; state.selected.clear(); syncUI(); render(); }
    else if (k === "v") { state.tool = "select"; state.placeDefId = null; syncUI(); render(); }
    else if (k === "e") { state.tool = "erase"; syncUI(); render(); }
    else if (k === "g") { document.getElementById("btnRange").click(); }
    else if (k === "d") { document.getElementById("btnDeploy").click(); }
    else if (k === "r" && !e.shiftKey && state.selected.size === 1) {
      const it = state.items.find(x => x.id === nextSelectedId());
      if (it && DEFS[it.defId] && DEFS[it.defId].cone) {
        const step = directionStep(it.defId);
        it.angle = normalizeFacing(it.defId, (it.angle || 0) + step);
        heatmapDirty = true;
        syncUI();
        render();
      }
    }
    else if (k === "m" && state.selected.size === 1) {
      const it = state.items.find(x => x.id === nextSelectedId());
      const mCfg = it ? BUILDING_MODES[it.defId] : null;
      if (it && mCfg) {
        const keys = Object.keys(mCfg.modes);
        const cur = it.mode || (it.defId === "town-hall" ? state.th19Variant : it.defId === "crafting-station" ? state.craftedVariant : mCfg.defaultMode);
        const next = keys[(keys.indexOf(cur) + 1) % keys.length];
        if (it.defId === "hero-banner") {
          const other = state.items.find(x => x.id !== it.id && x.defId === "hero-banner" && x.mode === next);
          if (other) other.mode = cur;
        }
        it.mode = next;
        if (it.defId === "town-hall") { state.th19Variant = next; delete state.levelOverrides["town-hall"]; }
        if (it.defId === "crafting-station") state.craftedVariant = next;
        heatmapDirty = true;
        syncUI(); render();
        toast(`${DEFS[it.defId].name}: ${mCfg.modes[next].label}`);
      }
    }
    else if (k === "w" && e.shiftKey && state.selected.size === 1) {
      const it = state.items.find(x => x.id === nextSelectedId());
      if (it && DEFS[it.defId] && DEFS[it.defId].category !== "wall" && DEFS[it.defId].category !== "trap") {
        wallInItem(it);
      }
    }
    else if (k === "w" && !e.shiftKey) { state.tool = "wall"; syncUI(); render(); }
    else if (k === "q") { document.getElementById("btnWallsOnly").click(); }
    else if (k === "x") { document.getElementById("btnTrapsOnly").click(); }
    else if (k === "t" && e.shiftKey) { const b = document.getElementById("btnAutoTeslas"); if (b) b.click(); }
    else if (k === "t" && !e.shiftKey) { document.getElementById("btnAutoTraps").click(); }
    else if (k === "f" && e.shiftKey) { document.getElementById("btnFlip").click(); }
    else if (k === "f" && !e.shiftKey) { document.getElementById("btnResetView").click(); }
    else if (k === "i" && e.shiftKey) { document.getElementById("btnSprites").click(); }
    else if (k === "o") { document.getElementById("btnGrid").click(); }
    else if (k === "h") { document.getElementById("btnHeatmap").click(); }
    else if (k === "p") { document.getElementById("btnSpell").click(); }
    else if (k === "l") { document.getElementById("btnLock").click(); }
    else if (k === "s" && e.shiftKey) { document.getElementById("btnSym").click(); }
    else if (k === "s" && !e.shiftKey) { document.getElementById("btnScout").click(); }
    else if (k === "r" && e.shiftKey) { document.getElementById("btnRotate").click(); }
    else if (k === "?") { openModal("modalKeys"); }
    else if ((k === "backspace" || k === "delete") && state.selected.size && !state.locked) {
      pushUndo();
      state.items = state.items.filter(it => !state.selected.has(it.id));
      state.selected.clear();
      heatmapDirty = true;
      syncUI();
      render();
    }
  });
  window.addEventListener("keyup", e => {
    if (e.code === "Space") { state.spaceDown = false; canvas.style.cursor = "default"; }
  });

  window.addEventListener("resize", resize);

  // Expose clean bridge for scanner.js (Import Image / Screenshot Scanner)
  window.BASE_APP = {
    getTH: () => state.th,
    isDirty: () => state.isDirty,
    confirmUnsaved,
    setUnderlay: (canvasEl) => {
      state.underlayCanvas = canvasEl || null;
      const bar = document.getElementById("hudUnderlayBar");
      if (bar) bar.style.display = canvasEl ? "inline-flex" : "none";
      render();
      if (canvasEl) toast("Screenshot underlay placed beneath grid — adjust opacity or trace!");
    },
    applyScannedItems: (dets) => {
      pushUndo();
      const defaultHeroes = ["king", "queen", "prince", "rc", "warden", "duke"];
      let hb = 0;
      state.items = dets.map(d => {
        const obj = { id: nextId++, defId: d.defId, x: d.x, y: d.y };
        if (d.mode && /^rot\d+$/.test(d.mode)) {
          obj.angle = Number(d.mode.slice(3)) || 0;
        } else if (d.mode) {
          obj.mode = d.mode;
        } else if (d.defId === "hero-banner") {
          obj.mode = defaultHeroes[hb++ % defaultHeroes.length];
        }
        return obj;
      });
      state.selected.clear();
      heatmapDirty = true;
      syncUI();
      fitCamera();
      render();
      const b = dets.filter(x => x.defId !== "wall").length;
      const w = dets.filter(x => x.defId === "wall").length;
      toast(`Imported ${b} buildings + ${w} walls from screenshot! (⌘Z to undo)`, 3200);
    }
  };

  const ulSlider = document.getElementById("underlayOpacity");
  if (ulSlider) ulSlider.oninput = () => { state.underlayOpacity = Number(ulSlider.value) / 100; render(); };
  const ulClear = document.getElementById("btnClearUnderlay");
  if (ulClear) ulClear.onclick = () => {
    state.underlayCanvas = null;
    const bar = document.getElementById("hudUnderlayBar");
    if (bar) bar.style.display = "none";
    render();
  };

  // --- Home Page ---
  const homeView = document.getElementById("homeView");
  const btnGoHome = document.getElementById("btnGoHome");
  const btnHomeContinue = document.getElementById("btnHomeContinue");
  const homeSavedGrid = document.getElementById("homeSavedGrid");
  const homeSavedCount = document.getElementById("homeSavedCount");

  function renderHomeSaved() {
    if (!homeSavedGrid) return;
    const saves = readSaves();
    if (homeSavedCount) homeSavedCount.textContent = `${saves.length} saved`;
    homeSavedGrid.innerHTML = "";
    if (!saves.length) {
      const empty = document.createElement("div");
      empty.className = "home-empty";
      empty.textContent = "No saved bases yet. Save a base in the editor or load one from Goofy Goblins above.";
      homeSavedGrid.appendChild(empty);
      return;
    }
    saves.forEach((s, i) => {
      const card = document.createElement("div");
      card.className = "home-saved-item";
      card.style.cursor = "pointer";

      const top = document.createElement("div");
      top.className = "home-saved-top";
      const nm = document.createElement("span");
      nm.className = "home-saved-name";
      nm.textContent = s.name || "Untitled Base";
      const del = document.createElement("button");
      del.className = "hm-chip";
      del.style.padding = "1px 6px";
      del.style.fontSize = "11px";
      del.textContent = "✕";
      del.title = "Delete saved base";
      del.onclick = (ev) => {
        ev.stopPropagation();
        const list = readSaves();
        list.splice(i, 1);
        writeSaves(list);
        renderHomeSaved();
      };
      top.append(nm, del);

      const meta = document.createElement("div");
      meta.className = "home-saved-meta";
      meta.textContent = `TH${s.th || 19} · ${(s.items || []).length} items${s.savedAt ? " · " + s.savedAt : ""}`;

      card.append(top, meta);
      card.onclick = () => {
        confirmUnsaved(`opening "${s.name || "saved base"}"`, () => {
          loadLayoutObj(s);
          closeHome();
          fitCamera();
          render();
          toast(`Loaded "${s.name || "saved base"}"`);
        });
      };
      homeSavedGrid.appendChild(card);
    });
  }

  function openHome() {
    if (!homeView) return;
    renderHomeSaved();
    homeView.classList.add("open");
    try { history.replaceState(null, "", "#home"); } catch (_) {}
  }

  function closeHome() {
    if (!homeView) return;
    homeView.classList.remove("open");
    try { history.replaceState(null, "", "#editor"); } catch (_) {}
    resize();
    render();
  }

  if (btnGoHome) {
    btnGoHome.onclick = () => {
      if (homeView && homeView.classList.contains("open")) closeHome();
      else openHome();
    };
  }
  if (btnHomeContinue) btnHomeContinue.onclick = closeHome;

  const btnHomeNew = document.getElementById("btnHomeNew");
  if (btnHomeNew) {
    btnHomeNew.onclick = () => {
      confirmUnsaved("starting a new empty base", () => {
        pushUndo();
        state.slug = null;
        state.name = "Untitled Base";
        state.items = [];
        state.selected.clear();
        state.underlayCanvas = null;
        const bar = document.getElementById("hudUnderlayBar");
        if (bar) bar.style.display = "none";
        state.isDirty = false;
        heatmapDirty = true;
        syncUI();
        closeHome();
        toast("New empty base");
      });
    };
  }

  const btnHomeLoad = document.getElementById("btnHomeLoad");
  if (btnHomeLoad) {
    btnHomeLoad.onclick = () => {
      document.getElementById("btnLoad").click();
      // Keep editor visible behind the load modal once user opens a base
      closeHome();
    };
  }

  const btnHomeSample = document.getElementById("btnHomeSample");
  if (btnHomeSample) {
    btnHomeSample.onclick = () => {
      confirmUnsaved("loading sample base +204", () => {
        loadLayoutObj(window.SAMPLE_BASE);
        closeHome();
        toast("Loaded sample base +204");
      });
    };
  }

  const homeGoofyInput = document.getElementById("homeGoofyInput");
  const homeGoofyStatus = document.getElementById("homeGoofyStatus");
  const btnHomeGoofy = document.getElementById("btnHomeGoofy");
  async function loadGoofyFromHome() {
    if (!homeGoofyInput || !btnHomeGoofy) return;
    const url = homeGoofyInput.value.trim();
    if (!url) {
      if (homeGoofyStatus) { homeGoofyStatus.style.color = "#f87171"; homeGoofyStatus.textContent = "Paste a Goofy Goblins base URL or slug first."; }
      return;
    }
    btnHomeGoofy.disabled = true;
    if (homeGoofyStatus) { homeGoofyStatus.style.color = "var(--muted)"; homeGoofyStatus.textContent = "Fetching base from goofygoblins.gg…"; }
    try {
      const resp = await fetch("/api/goofy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url })
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        if (homeGoofyStatus) { homeGoofyStatus.style.color = "#f87171"; homeGoofyStatus.textContent = data.error || `Could not load link (HTTP ${resp.status})`; }
        return;
      }
      if (homeGoofyStatus) homeGoofyStatus.textContent = "";
      homeGoofyInput.value = "";
      confirmUnsaved(`loading "${data.name || data.slug || "Goofy Goblins base"}"`, () => {
        loadLayoutObj(data);
        closeHome();
        toast(`Loaded "${data.name || data.slug}" (TH${data.th}, ${(data.items || []).length} items)`);
      });
    } catch (err) {
      if (homeGoofyStatus) { homeGoofyStatus.style.color = "#f87171"; homeGoofyStatus.textContent = `Request failed: ${err && err.message ? err.message : err}`; }
    } finally {
      btnHomeGoofy.disabled = false;
    }
  }
  if (btnHomeGoofy) btnHomeGoofy.onclick = loadGoofyFromHome;
  if (homeGoofyInput) homeGoofyInput.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); loadGoofyFromHome(); } });

  // --- Boot ---
  // Prefer the latest saved version from localStorage; always open on the Home page first
  // unless the user specifically reloaded inside #editor.
  (() => {
    const saves = readSaves();
    let last = null;
    try { last = localStorage.getItem(LAST_BASE_KEY); } catch {}
    const savedMatch = (last && saves.find(s => s.name === last))
      || (window.SAMPLE_BASE && saves.find(s => s.name === window.SAMPLE_BASE.name))
      || null;
    if (savedMatch) loadLayoutObj(savedMatch);
    else if (window.SAMPLE_BASE) loadLayoutObj(window.SAMPLE_BASE);
  })();
  resize();
  fitCamera();
  render();
  if (location.hash !== "#editor") openHome();
})();
