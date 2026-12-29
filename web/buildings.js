// Building definitions & Clash of Clans stats for rendering, counts, and heatmaps.
// Matches all 56 entries in ../defs.json.

window.BUILDING_DEFS = {
  "town-hall":          { name: "Town Hall",          size: 4, category: "townhall", color: "#3b82f6", top: "#60a5fa", abbr: "TH", hp: 11200, range: 13, targets: "both", dps: 360, splash: true },
  "air-defense":        { name: "Air Defense",        size: 3, category: "defense",  color: "#dc2626", top: "#f87171", abbr: "AD", hp: 1950, range: 10, targets: "air", dps: 650, splash: false },
  "air-sweeper":        { name: "Air Sweeper",        size: 2, category: "defense",  color: "#0ea5e9", top: "#7dd3fc", abbr: "AS", hp: 1200, range: 15, targets: "air", dps: 0, splash: false, cone: 120 },
  "archer-tower":       { name: "Archer Tower",       size: 3, category: "defense",  color: "#22c55e", top: "#86efac", abbr: "AT", hp: 1900, range: 10, targets: "both", dps: 165, splash: false },
  "bomb-tower":         { name: "Bomb Tower",         size: 3, category: "defense",  color: "#b45309", top: "#f59e0b", abbr: "BT", hp: 2700, range: 6, targets: "ground", dps: 115, splash: true },
  "cannon":             { name: "Cannon",             size: 3, category: "defense",  color: "#64748b", top: "#94a3b8", abbr: "CN", hp: 2250, range: 9, targets: "ground", dps: 185, splash: false },
  "crafting-station":   { name: "Crafting Station",   size: 3, category: "defense",  color: "#7c3aed", top: "#a78bfa", abbr: "CS", hp: 2800, range: 11, targets: "both", dps: 210, splash: true },
  "eagle-artillery":    { name: "Eagle Artillery",    size: 4, category: "defense",  color: "#eab308", top: "#fde047", abbr: "EA", hp: 6200, range: 50, minRange: 7, targets: "both", dps: 280, splash: true },
  "firecracker-tower":  { name: "Firecracker Tower",  size: 3, category: "defense",  color: "#ef4444", top: "#fca5a5", abbr: "FC", hp: 2650, range: 10, targets: "air", dps: 280, splash: true },
  "firespitter":        { name: "Firespitter",        size: 3, category: "defense",  color: "#ea580c", top: "#fb923c", abbr: "FS", hp: 5300, range: 16, targets: "both", dps: 473, splash: true, cone: 150 },
  "hidden-tesla":       { name: "Hidden Tesla",       size: 2, category: "defense",  color: "#06b6d4", top: "#67e8f9", abbr: "HT", hp: 1650, range: 7, targets: "both", dps: 220, splash: false, hidden: true },
  "inferno-tower":      { name: "Inferno Tower",      size: 2, category: "defense",  color: "#f97316", top: "#fdba74", abbr: "IT", hp: 5100, range: 10, targets: "both", dps: 160, splash: false },
  "monolith":           { name: "Monolith",           size: 3, category: "defense",  color: "#4c1d95", top: "#a78bfa", abbr: "MN", hp: 5600, range: 11, targets: "both", dps: 235, splash: false, note: "235 base + %HP bonus damage" },
  "mortar":             { name: "Mortar",             size: 3, category: "defense",  color: "#57534e", top: "#a8a29e", abbr: "MT", hp: 2200, range: 11, minRange: 4, targets: "ground", dps: 68, splash: true },
  "multi-archer-tower": { name: "Multi-Archer Tower", size: 3, category: "defense",  color: "#16a34a", top: "#4ade80", abbr: "MA", hp: 2600, range: 10, targets: "both", dps: 340, splash: false },
  "multi-gear-tower":   { name: "Multi-Gear Tower",   size: 3, category: "defense",  color: "#0891b2", top: "#22d3ee", abbr: "MG", hp: 4700, range: 12, targets: "both", dps: 430, splash: false },
  "revenge-tower":      { name: "Revenge Tower",      size: 3, category: "defense",  color: "#991b1b", top: "#f87171", abbr: "RV", hp: 5800, range: 11, targets: "both", dps: 742, splash: true },
  "ricochet-cannon":    { name: "Ricochet Cannon",    size: 3, category: "defense",  color: "#475569", top: "#cbd5e1", abbr: "RC", hp: 2700, range: 9, targets: "ground", dps: 280, splash: false },
  "scattershot":        { name: "Scattershot",        size: 3, category: "defense",  color: "#b91c1c", top: "#fb7185", abbr: "SS", hp: 5400, range: 10, minRange: 3, targets: "both", dps: 300, splash: true },
  "spell-tower":        { name: "Spell Tower",        size: 2, category: "defense",  color: "#9333ea", top: "#d8b4fe", abbr: "ST", hp: 3200, range: 9, targets: "both", dps: 120, splash: true },
  "spiky-tower":        { name: "Spiky Tower",        size: 3, category: "defense",  color: "#be123c", top: "#fda4af", abbr: "SK", hp: 2500, range: 8, targets: "ground", dps: 0, splash: true, note: "Retaliatory (%HP spikes when hit)" },
  "super-wizard-tower": { name: "Super Wizard Tower", size: 3, category: "defense",  color: "#6d28d9", top: "#c4b5fd", abbr: "SW", hp: 3100, range: 8, targets: "both", dps: 327, splash: true, note: "Chains up to 15 targets" },
  "wizard-tower":       { name: "Wizard Tower",       size: 3, category: "defense",  color: "#7e22ce", top: "#c084fc", abbr: "WT", hp: 3300, range: 7, targets: "both", dps: 110, splash: true },
  "x-bow":              { name: "X-Bow",              size: 3, category: "defense",  color: "#4338ca", top: "#818cf8", abbr: "XB", hp: 4800, range: 11.5, targets: "both", dps: 200, splash: false },

  "army-camp":          { name: "Army Camp",          size: 4, category: "army",     color: "#2563eb", top: "#60a5fa", abbr: "AC", hp: 1600 },
  "barracks":           { name: "Barracks",           size: 3, category: "army",     color: "#1d4ed8", top: "#93c5fd", abbr: "BK", hp: 1650 },
  "blacksmith":         { name: "Blacksmith",         size: 3, category: "army",     color: "#334155", top: "#94a3b8", abbr: "BS", hp: 1700 },
  "clan-castle":        { name: "Clan Castle",        size: 3, category: "army",     color: "#0284c7", top: "#7dd3fc", abbr: "CC", hp: 5600, range: 12, targets: "both", dps: 0, isTrigger: true },
  "dark-barracks":      { name: "Dark Barracks",      size: 3, category: "army",     color: "#312e81", top: "#6366f1", abbr: "DB", hp: 1600 },
  "dark-spell-factory": { name: "Dark Spell Factory", size: 3, category: "army",     color: "#581c87", top: "#a855f7", abbr: "DS", hp: 1350 },
  "guardian-shrine":    { name: "Guardian Shrine",    size: 3, category: "army",     color: "#0f766e", top: "#5eead4", abbr: "GS", hp: 9500, range: 11.5, triggerRange: 16, targets: "both", dps: 400, splash: true },
  "hero-banner":        { name: "Hero Banner",        size: 2, category: "army",     color: "#b45309", top: "#fcd34d", abbr: "HB" },
  "hero-hall":          { name: "Hero Hall",          size: 4, category: "army",     color: "#92400e", top: "#fbbf24", abbr: "HH", hp: 4400 },
  "laboratory":         { name: "Laboratory",         size: 3, category: "army",     color: "#0369a1", top: "#38bdf8", abbr: "LB", hp: 1750 },
  "pet-house":          { name: "Pet House",          size: 3, category: "army",     color: "#0d9488", top: "#2dd4bf", abbr: "PH", hp: 1850 },
  "spell-factory":      { name: "Spell Factory",      size: 3, category: "army",     color: "#7c3aed", top: "#c4b5fd", abbr: "SF", hp: 1300 },
  "squad-barracks":     { name: "Squad Barracks",     size: 3, category: "army",     color: "#1e40af", top: "#60a5fa", abbr: "SB", hp: 1800 },
  "workshop":           { name: "Workshop",           size: 4, category: "army",     color: "#a16207", top: "#facc15", abbr: "WS", hp: 2050 },

  "gold-mine":          { name: "Gold Mine",          size: 3, category: "resource", color: "#ca8a04", top: "#fde047", abbr: "GM", hp: 1450 },
  "gold-storage":       { name: "Gold Storage",       size: 3, category: "resource", color: "#d97706", top: "#fcd34d", abbr: "GS", hp: 4200 },
  "elixir-collector":   { name: "Elixir Collector",   size: 3, category: "resource", color: "#a21caf", top: "#f0abfc", abbr: "EC", hp: 1450 },
  "elixir-storage":     { name: "Elixir Storage",     size: 3, category: "resource", color: "#c026d3", top: "#e879f9", abbr: "ES", hp: 4200 },
  "dark-elixir-drill":  { name: "Dark Elixir Drill",  size: 3, category: "resource", color: "#1e293b", top: "#64748b", abbr: "DE", hp: 1500 },
  "dark-elixir-storage":{ name: "Dark Elixir Storage",size: 3, category: "resource", color: "#0f172a", top: "#475569", abbr: "DS", hp: 4500 },

  "builder-s-hut":      { name: "Builder's Hut",      size: 2, category: "misc",     color: "#78350f", top: "#d97706", abbr: "BH", hp: 2200, range: 7, targets: "both", dps: 195, splash: false },
  "b-o-b-s-hut":        { name: "B.O.B's Hut",        size: 2, category: "misc",     color: "#4d7c0f", top: "#a3e635", abbr: "BB", hp: 1800, range: 6, targets: "both", dps: 135, splash: false },
  "helper-hut":         { name: "Helper Hut",         size: 3, category: "misc",     color: "#15803d", top: "#4ade80", abbr: "HL", hp: 1600 },

  "air-bomb":           { name: "Air Bomb",           size: 1, category: "trap",     color: "#dc2626", top: "#f87171", abbr: "AB", range: 4,   targets: "air",    dps: 90,  splash: true,  hidden: true },
  "bomb":               { name: "Bomb",               size: 1, category: "trap",     color: "#44403c", top: "#a8a29e", abbr: "B",  range: 3,   targets: "ground", dps: 60,  splash: true,  hidden: true },
  "giant-bomb":         { name: "Giant Bomb",         size: 2, category: "trap",     color: "#991b1b", top: "#ef4444", abbr: "GB", range: 3.5, targets: "ground", dps: 170, splash: true,  hidden: true },
  "giga-bomb":          { name: "Giga Bomb",          size: 2, category: "trap",     color: "#7f1d1d", top: "#fb923c", abbr: "GG", range: 3.5, targets: "both",   dps: 280, splash: true,  hidden: false, blastRange: 4.5 },
  "seeking-air-mine":   { name: "Seeking Air Mine",   size: 1, category: "trap",     color: "#1e1b4b", top: "#ef4444", abbr: "SM", range: 4,   targets: "air",    dps: 220, splash: false, hidden: true },
  "skeleton-trap":      { name: "Skeleton Trap",      size: 1, category: "trap",     color: "#52525b", top: "#e4e4e7", abbr: "SK", range: 5,   targets: "ground", dps: 50,  splash: false, hidden: true },
  "spring-trap":        { name: "Spring Trap",        size: 1, category: "trap",     color: "#b45309", top: "#fbbf24", abbr: "SP", range: 1,   targets: "ground", dps: 80,  splash: false, hidden: true },
  "tornado-trap":       { name: "Tornado Trap",       size: 1, category: "trap",     color: "#0284c7", top: "#38bdf8", abbr: "TT", range: 3,   targets: "both",   dps: 40,  splash: true,  hidden: true },

  "wall":               { name: "Wall",               size: 1, category: "wall",     color: "#433d5c", top: "#7c72a0", abbr: "", hp: 15000 }
};

// Wall Hitpoints for all 20 Home Village levels (Lv 20 TH19 = 15,000 HP)
window.WALL_HP_BY_LEVEL = {
  1: 500,   2: 1000,  3: 1500,  4: 2000,  5: 2500,
  6: 3000,  7: 4000,  8: 5000,  9: 6000,  10: 7000,
  11: 8000, 12: 9000, 13: 10000, 14: 11000, 15: 12000,
  16: 12500, 17: 13000, 18: 13500, 19: 14000, 20: 15000
};

window.CATEGORY_ORDER = ["townhall", "defense", "army", "resource", "misc", "trap", "wall"];
window.CATEGORY_LABELS = {
  townhall: "Town Hall",
  defense: "Defenses",
  army: "Army",
  resource: "Resources",
  misc: "Other",
  trap: "Traps",
  wall: "Walls"
};

window.getMaxCountsForTH = function (th) {
  const base = Object.assign({}, window.TH19_COUNTS || {});
  if (th >= 19) return base;
  // Scale down gracefully for lower Town Halls
  const wallMap = { 12: 300, 13: 300, 14: 325, 15: 325, 16: 325, 17: 325, 18: 325, 19: 350 };
  const scaled = Object.assign({}, base);
  scaled.wall = wallMap[th] || 325;
  if (th <= 16) {
    delete scaled["crafting-station"];
    delete scaled["revenge-tower"];
    delete scaled["spiky-tower"];
    delete scaled["super-wizard-tower"];
    delete scaled["firecracker-tower"];
    delete scaled["guardian-shrine"];
    delete scaled["squad-barracks"];
    delete scaled["giga-bomb"];
  }
  if (th <= 15) {
    delete scaled["firespitter"];
    delete scaled["multi-gear-tower"];
    delete scaled["helper-hut"];
    delete scaled["hero-banner"];
  }
  if (th <= 14) {
    delete scaled["monolith"];
    delete scaled["spell-tower"];
    delete scaled["multi-archer-tower"];
    delete scaled["ricochet-cannon"];
    scaled["eagle-artillery"] = 1;
    scaled["cannon"] = Math.max(scaled["cannon"] || 0, 7);
    scaled["archer-tower"] = Math.max(scaled["archer-tower"] || 0, 8);
    scaled["wizard-tower"] = Math.max(scaled["wizard-tower"] || 0, 5);
  }
  if (th <= 13) {
    delete scaled["pet-house"];
  }
  if (th <= 12) {
    delete scaled["scattershot"];
    delete scaled["blacksmith"];
  }
  return scaled;
};
