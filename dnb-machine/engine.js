/* NEON BREAKS — dependency-free drum & bass pattern model (browser + Node). */
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.DnbEngine = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const STEP_COUNT = 16;
  const BANKS = Object.freeze(["a", "b"]);
  const LEVEL_OFF = 0;
  const LEVEL_HARD = 2;
  const LEVEL_SOFT = 1;
  const BPM_MIN = 150;
  const BPM_MAX = 185;
  const SWING_MAX = 40;

  const SCALE_SEMITONES = Object.freeze([0, 2, 3, 5, 7, 8, 10, 12, 14]);
  const PITCH_NAMES = Object.freeze(["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"]);

  function makeScale(rootMidi) {
    return Object.freeze(SCALE_SEMITONES.map((semitones, degree) => {
      const midi = rootMidi + semitones;
      return Object.freeze({
        midi,
        degree,
        name: PITCH_NAMES[midi % 12] + (Math.floor(midi / 12) - 1),
        short: degree === 0 ? "F" : ["F", "G", "Ab", "Bb", "C", "Db", "Eb", "F↑", "G↑"][degree] || PITCH_NAMES[midi % 12]
      });
    }));
  }

  const NOTE_SCALES = Object.freeze({
    sub: makeScale(29),   // F1
    reese: makeScale(41), // F2
    stab: makeScale(65),  // F4
    pad: makeScale(53)    // F3
  });
  const NOTE_FIELDS = Object.freeze({
    sub: "subNotes",
    reese: "reeseNotes",
    stab: "stabNotes",
    pad: "padNotes"
  });
  const NOTE_LANES = Object.freeze(Object.keys(NOTE_FIELDS));
  const NOTE_DEFAULT = Object.freeze({ sub: 0, reese: 0, stab: 0, pad: 0 });

  const LANES = Object.freeze([
    Object.freeze({ id: "kick", name: "Бочка", short: "KICK", kind: "drum", group: "drums", color: "#ff2ec4", hint: "Сердце брейка" }),
    Object.freeze({ id: "snare", name: "Снейр", short: "SNARE", kind: "drum", group: "drums", color: "#4ef0ff", hint: "Основной удар" }),
    Object.freeze({ id: "ghost", name: "Призрак", short: "GHOST", kind: "drum", group: "drums", color: "#7bd3ff", hint: "Тихие призвуки" }),
    Object.freeze({ id: "hatC", name: "Хэт закрытый", short: "HAT·C", kind: "drum", group: "drums", color: "#c6ff4e", hint: "Роллинг-пульс" }),
    Object.freeze({ id: "hatO", name: "Хэт открытый", short: "HAT·O", kind: "drum", group: "drums", color: "#9dff8a", hint: "Воздух между ударами" }),
    Object.freeze({ id: "ride", name: "Райд", short: "RIDE", kind: "drum", group: "drums", color: "#a06bff", hint: "Металлический блеск" }),
    Object.freeze({ id: "sub", name: "Саб-бас", short: "SUB", kind: "note", group: "low", color: "#4ef0ff", hint: "Низкая основа" }),
    Object.freeze({ id: "reese", name: "Рис", short: "REESE", kind: "note", group: "low", color: "#ff2ec4", hint: "Широкий бас" }),
    Object.freeze({ id: "stab", name: "Стэб", short: "STAB", kind: "note", group: "music", color: "#ffd34e", hint: "Рейв-акцент" }),
    Object.freeze({ id: "pad", name: "Пэд", short: "PAD", kind: "note", group: "music", color: "#b78bff", hint: "Атмосфера" })
  ]);
  const LANE_IDS = Object.freeze(LANES.map((lane) => lane.id));
  const LANE_BY_ID = Object.freeze(Object.fromEntries(LANES.map((lane) => [lane.id, lane])));

  const DEFAULT_MACROS = Object.freeze({
    reeseCutoff: 1100,
    detune: 22,
    drive: 38,
    delay: 26,
    space: 42
  });

  const MACRO_RANGES = Object.freeze({
    reeseCutoff: Object.freeze({ min: 120, max: 6000, step: 10 }),
    detune: Object.freeze({ min: 0, max: 60, step: 1 }),
    drive: Object.freeze({ min: 0, max: 100, step: 1 }),
    delay: Object.freeze({ min: 0, max: 100, step: 1 }),
    space: Object.freeze({ min: 0, max: 100, step: 1 })
  });

  /* Step strings: 16 characters, "." = off, "0" = off, "1" = soft, "2" = hard.
     Note strings: 16 characters, one scale degree per step, "." = keep default. */
  const PRESETS = Object.freeze({
    liquid: Object.freeze({
      name: "Ликвид",
      style: "LIQUID DNB",
      bpm: 174,
      swing: 16,
      description: "Тёплый роллинг-брейк, мягкий снейр, мелодичный саб и широкий пэд.",
      a: Object.freeze({
        kick: "2.........2.....",
        snare: "....2.......2...",
        ghost: "..1.....1.......",
        hatC: "1112111211121112",
        hatO: "......1.....1...",
        ride: "",
        sub: "2...1...2...1...",
        reese: "2.......2.......",
        stab: "........2.......",
        pad: "2...............",
        notes: Object.freeze({ sub: "0...4...3...2...", reese: "0.......4.......", stab: "........4.......", pad: "0..............." })
      }),
      b: Object.freeze({
        kick: "2.........2...2.",
        snare: "....2.......2...",
        ghost: "..1.1...1.1...1.",
        hatC: "1112111211121112",
        hatO: "......1.....1.1.",
        ride: "",
        sub: "2...1...2...1.2.",
        reese: "2.......2.......",
        stab: "........2...2...",
        pad: "2...............",
        notes: Object.freeze({ sub: "0...4...3...2.4.", reese: "0.......4.......", stab: "........4...2...", pad: "0..............." })
      })
    }),
    jungle: Object.freeze({
      name: "Джунгли",
      style: "JUNGLE / AMEN",
      bpm: 166,
      swing: 22,
      description: "Рубленый эймен: сбитая бочка, призрачные снейры и 808-саб.",
      a: Object.freeze({
        kick: "2..2..2..2.2....",
        snare: "....2..1....2.1.",
        ghost: "..1..1.1..1..1.1",
        hatC: "1.2.1.1.1.2.1.1.",
        hatO: "......1.....1...",
        ride: "..1...1...1...1.",
        sub: "2...2.....2...2.",
        reese: "................",
        stab: "..............2.",
        pad: "",
        notes: Object.freeze({ sub: "0...2.....4...5.", reese: "................", stab: "..............2.", pad: "................" })
      }),
      b: Object.freeze({
        kick: "2..2..2...2..2..",
        snare: "....2..1.1..2.12",
        ghost: ".1.1.1..1.1.1...",
        hatC: "1.2.1.1.1.2.1.12",
        hatO: ".....1......1...",
        ride: "..1...1...1.....",
        sub: "2...2...2.2...2.",
        reese: "................",
        stab: "..........2...2.",
        pad: "",
        notes: Object.freeze({ sub: "0...2...4.5...2.", reese: "................", stab: "..........4...2.", pad: "................" })
      })
    }),
    neuro: Object.freeze({
      name: "Нейро",
      style: "NEUROFUNK",
      bpm: 174,
      swing: 4,
      description: "Жёсткий халф-тайм, злой рис с фильтром и колючие стэбы.",
      a: Object.freeze({
        kick: "2.........2.....",
        snare: "........2.......",
        ghost: "....1.1.....1.1.",
        hatC: "1.1.1.1.1.1.1.1.",
        hatO: "..............1.",
        ride: "",
        sub: "2...............",
        reese: "2.......2.......",
        stab: "..2.........2...",
        pad: "2...............",
        notes: Object.freeze({ sub: "0...............", reese: "0.......3.......", stab: "..4.........2...", pad: "0..............." })
      }),
      b: Object.freeze({
        kick: "2.........2...2.",
        snare: "........2.......",
        ghost: "...1.1.1....1.1.",
        hatC: "1.1.1.1.1.1.1.12",
        hatO: "..............1.",
        ride: "",
        sub: "2...............",
        reese: "2.......2.......",
        stab: "..2.........2.2.",
        pad: "2...............",
        notes: Object.freeze({ sub: "0...............", reese: "0.......3.......", stab: "..4.........2.4.", pad: "0..............." })
      })
    }),
    jumpup: Object.freeze({
      name: "Джамп-ап",
      style: "JUMP UP",
      bpm: 176,
      swing: 8,
      description: "Прыгучий брейк, плотные хэты и дерзкий саб-хук.",
      a: Object.freeze({
        kick: "2..2......2.....",
        snare: "....2.......2...",
        ghost: "..1...1...1...1.",
        hatC: "1112111211121112",
        hatO: "...1...1...1...1",
        ride: "",
        sub: "2.2...2.2.2...2.",
        reese: "........2.......",
        stab: "2.......2.......",
        pad: "",
        notes: Object.freeze({ sub: "0.2...4.0.2...4.", reese: "........4.......", stab: "0.......4.......", pad: "................" })
      }),
      b: Object.freeze({
        kick: "2..2......2...2.",
        snare: "....2.......2..2",
        ghost: "..1...1...1.....",
        hatC: "1112111211121112",
        hatO: "...1...1...1...1",
        ride: "",
        sub: "2.2...2.2.2.2.4.",
        reese: "........2.......",
        stab: "2.......2...2...",
        pad: "",
        notes: Object.freeze({ sub: "0.2...4.0.2.4.6.", reese: "........4.......", stab: "0.......4...2...", pad: "................" })
      })
    }),
    half: Object.freeze({
      name: "Халф-тайм",
      style: "HALF-TIME",
      bpm: 172,
      swing: 12,
      description: "Разреженный удар, огромный саб и туманный пэд на весь такт.",
      a: Object.freeze({
        kick: "2.........2.....",
        snare: "........2.......",
        ghost: "....1.......1...",
        hatC: "1.1.1.1.1.1.1.1.",
        hatO: "..............1.",
        ride: "",
        sub: "2...............",
        reese: "2...............",
        stab: "..............1.",
        pad: "2...............",
        notes: Object.freeze({ sub: "0...............", reese: "0...............", stab: "..............2.", pad: "0..............." })
      }),
      b: Object.freeze({
        kick: "2.........2...2.",
        snare: "........2.......",
        ghost: "....1.......1...",
        hatC: "1.1.1.1.1.1.1.12",
        hatO: "..............1.",
        ride: "",
        sub: "2...........2...",
        reese: "2...............",
        stab: "..............1.",
        pad: "2...............",
        notes: Object.freeze({ sub: "0...........3...", reese: "0...............", stab: "..............2.", pad: "0..............." })
      })
    })
  });

  const PRESET_IDS = Object.freeze(Object.keys(PRESETS));

  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

  function readLevel(char) {
    if (char === "1") return LEVEL_SOFT;
    if (char === "2") return LEVEL_HARD;
    return LEVEL_OFF;
  }

  function parseLevels(source) {
    const row = Array(STEP_COUNT).fill(LEVEL_OFF);
    if (typeof source !== "string") return row;
    for (let step = 0; step < STEP_COUNT; step++) row[step] = readLevel(source[step] || ".");
    return row;
  }

  function parseNotes(source, laneId) {
    const scaleLength = NOTE_SCALES[laneId].length;
    const row = Array(STEP_COUNT).fill(0);
    if (typeof source !== "string") return row;
    for (let step = 0; step < STEP_COUNT; step++) {
      const char = source[step];
      const degree = char >= "0" && char <= "9" ? Number(char) : 0;
      row[step] = clamp(degree, 0, scaleLength - 1);
    }
    return row;
  }

  function blankBank() {
    const steps = {};
    for (const laneId of LANE_IDS) steps[laneId] = Array(STEP_COUNT).fill(LEVEL_OFF);
    const notes = {};
    for (const laneId of NOTE_LANES) notes[NOTE_FIELDS[laneId]] = Array(STEP_COUNT).fill(NOTE_DEFAULT[laneId]);
    return { steps, notes };
  }

  function bankFromPreset(source) {
    const bank = blankBank();
    if (!source) return bank;
    for (const laneId of LANE_IDS) bank.steps[laneId] = parseLevels(source[laneId]);
    for (const laneId of NOTE_LANES) {
      const field = NOTE_FIELDS[laneId];
      bank.notes[field] = parseNotes(source.notes && source.notes[laneId], laneId);
    }
    return bank;
  }

  function emptyState(presetId) {
    return {
      version: 2,
      preset: presetId || "custom",
      bpm: PRESETS[presetId] ? PRESETS[presetId].bpm : 174,
      swing: PRESETS[presetId] ? PRESETS[presetId].swing : 8,
      master: 0.8,
      chain: true,
      bank: "a",
      macros: { ...DEFAULT_MACROS },
      banks: { a: blankBank(), b: blankBank() }
    };
  }

  function createPreset(id) {
    const key = Object.prototype.hasOwnProperty.call(PRESETS, id) ? id : "liquid";
    const preset = PRESETS[key];
    const state = emptyState(key);
    state.bpm = preset.bpm;
    state.swing = preset.swing;
    state.banks = { a: bankFromPreset(preset.a), b: bankFromPreset(preset.b) };
    return state;
  }

  function cloneState(state) {
    return {
      ...state,
      macros: { ...state.macros },
      banks: {
        a: { steps: cloneRows(state.banks.a.steps), notes: cloneRows(state.banks.a.notes) },
        b: { steps: cloneRows(state.banks.b.steps), notes: cloneRows(state.banks.b.notes) }
      }
    };
  }

  function cloneRows(source) {
    const copy = {};
    for (const [key, row] of Object.entries(source)) copy[key] = Array.from(row);
    return copy;
  }

  function sanitizeRow(row, limit, fallback) {
    const result = Array(STEP_COUNT).fill(fallback);
    if (!Array.isArray(row)) return result;
    for (let step = 0; step < STEP_COUNT; step++) {
      const value = row[step];
      if (typeof value !== "number" || !Number.isFinite(value)) continue;
      result[step] = clamp(Math.round(value), 0, limit);
    }
    return result;
  }

  function sanitizeState(input) {
    if (!input || typeof input !== "object" || Array.isArray(input)) return createPreset("liquid");
    const presetId = typeof input.preset === "string" && Object.prototype.hasOwnProperty.call(PRESETS, input.preset)
      ? input.preset
      : "custom";
    const fallback = createPreset(presetId === "custom" ? "liquid" : presetId);
    const numberOr = (value, otherwise, min, max) => (
      typeof value === "number" && Number.isFinite(value) ? clamp(value, min, max) : otherwise
    );
    const state = emptyState(presetId);
    state.bpm = Math.round(numberOr(input.bpm, fallback.bpm, BPM_MIN, BPM_MAX));
    state.swing = Math.round(numberOr(input.swing, fallback.swing, 0, SWING_MAX));
    state.master = numberOr(input.master, fallback.master, 0, 1);
    state.chain = typeof input.chain === "boolean" ? input.chain : fallback.chain;
    state.bank = input.bank === "b" ? "b" : "a";
    state.preset = presetId;

    const macros = input.macros && typeof input.macros === "object" ? input.macros : {};
    for (const [key, range] of Object.entries(MACRO_RANGES)) {
      state.macros[key] = numberOr(macros[key], fallback.macros[key], range.min, range.max);
    }

    for (const bankId of BANKS) {
      const sourceBank = input.banks && input.banks[bankId];
      const fallbackBank = fallback.banks[bankId];
      const hasAnyRow = Boolean(sourceBank && sourceBank.steps && LANE_IDS.some((lane) => Array.isArray(sourceBank.steps[lane])));
      if (!hasAnyRow) {
        state.banks[bankId] = { steps: cloneRows(fallbackBank.steps), notes: cloneRows(fallbackBank.notes) };
        continue;
      }
      const bank = blankBank();
      for (const laneId of LANE_IDS) bank.steps[laneId] = sanitizeRow(sourceBank.steps[laneId], 2, 0);
      for (const laneId of NOTE_LANES) {
        const field = NOTE_FIELDS[laneId];
        bank.notes[field] = sanitizeRow(sourceBank.notes && sourceBank.notes[field], NOTE_SCALES[laneId].length - 1, 0);
      }
      state.banks[bankId] = bank;
    }
    return state;
  }

  function withBank(state, bankId, bank) {
    const next = cloneState(state);
    next.preset = "custom";
    next.banks[bankId] = bank;
    return next;
  }

  function getBank(state, bankId) {
    return state.banks[bankId === "b" ? "b" : "a"];
  }

  function normalizeStep(step) {
    return Number.isInteger(step) && step >= 0 && step < STEP_COUNT ? step : null;
  }

  function getLane(laneId) {
    return LANE_BY_ID[laneId] || null;
  }

  function nextLevel(level) {
    if (level === LEVEL_OFF) return LEVEL_HARD;
    if (level === LEVEL_HARD) return LEVEL_SOFT;
    return LEVEL_OFF;
  }

  function toggleLevel(state, bankId, laneId, step) {
    const index = normalizeStep(step);
    if (index === null || !LANE_BY_ID[laneId]) return state;
    const bank = getBank(state, bankId);
    const levels = Array.from(bank.steps[laneId]);
    levels[index] = nextLevel(levels[index]);
    const nextBank = {
      steps: { ...cloneRows(bank.steps), [laneId]: levels },
      notes: cloneRows(bank.notes)
    };
    return withBank(state, bankId === "b" ? "b" : "a", nextBank);
  }

  function setLevel(state, bankId, laneId, step, level) {
    const index = normalizeStep(step);
    if (index === null || !LANE_BY_ID[laneId]) return state;
    const bank = getBank(state, bankId);
    const levels = Array.from(bank.steps[laneId]);
    levels[index] = clamp(Math.round(level) || 0, 0, 2);
    return withBank(state, bankId === "b" ? "b" : "a", {
      steps: { ...cloneRows(bank.steps), [laneId]: levels },
      notes: cloneRows(bank.notes)
    });
  }

  function cycleNote(state, bankId, laneId, step) {
    const index = normalizeStep(step);
    if (index === null || !LANE_BY_ID[laneId] || !NOTE_FIELDS[laneId]) return state;
    const bank = getBank(state, bankId);
    const field = NOTE_FIELDS[laneId];
    const notes = Array.from(bank.notes[field]);
    const levels = Array.from(bank.steps[laneId]);
    if (levels[index] === LEVEL_OFF) levels[index] = LEVEL_HARD;
    else notes[index] = (notes[index] + 1) % NOTE_SCALES[laneId].length;
    return withBank(state, bankId === "b" ? "b" : "a", {
      steps: { ...cloneRows(bank.steps), [laneId]: levels },
      notes: { ...cloneRows(bank.notes), [field]: notes }
    });
  }

  function noteAt(state, bankId, laneId, step) {
    const field = NOTE_FIELDS[laneId];
    if (!field) return null;
    return NOTE_SCALES[laneId][getBank(state, bankId).notes[field][step]] || null;
  }

  function clearBank(state, bankId) {
    const id = bankId === "b" ? "b" : "a";
    return withBank(state, id, blankBank());
  }

  function hasAnyStep(state) {
    for (const bankId of BANKS) {
      for (const laneId of LANE_IDS) {
        if (getBank(state, bankId).steps[laneId].some(Boolean)) return true;
      }
    }
    return false;
  }

  function countSteps(state, bankId) {
    let total = 0;
    for (const laneId of LANE_IDS) total += getBank(state, bankId).steps[laneId].filter(Boolean).length;
    return total;
  }

  /* ------------- DnB-aware randomizer ------------- */

  function randomBank(rng, variant) {
    const random = typeof rng === "function" ? rng : Math.random;
    const bank = blankBank();
    const chance = (probability) => random() < probability;
    const set = (laneId, step, level) => { bank.steps[laneId][step] = level; };
    const base = variant === "b" ? 1 : 0;

    set("kick", 0, LEVEL_HARD);
    if (base) set("kick", 11, LEVEL_HARD);
    for (const step of [3, 6, 7, 10, 13, 14]) {
      if (chance(0.22)) set("kick", step, chance(0.3) ? LEVEL_SOFT : LEVEL_HARD);
    }

    set("snare", 4, LEVEL_HARD);
    set("snare", 12, LEVEL_HARD);
    if (base && chance(0.55)) set("snare", 14, LEVEL_HARD);
    for (const step of [2, 6, 10, 15]) if (chance(0.14)) set("snare", step, LEVEL_SOFT);

    for (const step of [1, 2, 3, 5, 6, 7, 9, 10, 11, 13, 14, 15]) {
      if (chance(0.34)) set("ghost", step, chance(0.6) ? LEVEL_SOFT : LEVEL_HARD);
    }

    for (let step = 0; step < STEP_COUNT; step++) {
      const off = step % 2 === 1;
      if (chance(off ? 0.32 : 0.9)) set("hatC", step, chance(off ? 0.7 : 0.25) ? LEVEL_SOFT : LEVEL_HARD);
    }
    for (const step of [6, 14]) if (chance(0.5)) set("hatO", step, LEVEL_SOFT);
    if (chance(0.5)) for (const step of [2, 5, 9, 13]) if (chance(0.3)) set("ride", step, LEVEL_SOFT);

    const subSteps = base ? [0, 3, 6, 10, 13] : [0, 4, 8, 12];
    for (const step of subSteps) {
      if (step === 0 || chance(0.75)) set("sub", step, step === 0 ? LEVEL_HARD : chance(0.35) ? LEVEL_SOFT : LEVEL_HARD);
    }
    if (chance(base ? 0.55 : 0.3)) set("reese", 0, LEVEL_HARD);
    if (base && chance(0.6)) set("reese", 8, LEVEL_HARD);
    for (const step of [2, 10, 14]) if (chance(0.3)) set("stab", step, LEVEL_HARD);
    set("pad", 0, chance(0.65) ? LEVEL_HARD : LEVEL_OFF);

    const subDegrees = [0, 0, 2, 3, 4, 5, 6];
    const stabDegrees = [0, 2, 4, 5];
    for (let step = 0; step < STEP_COUNT; step++) {
      if (bank.steps.sub[step]) bank.notes.subNotes[step] = subDegrees[Math.floor(random() * subDegrees.length)];
      if (bank.steps.reese[step]) bank.notes.reeseNotes[step] = chance(0.6) ? 0 : 3;
      if (bank.steps.stab[step]) bank.notes.stabNotes[step] = stabDegrees[Math.floor(random() * stabDegrees.length)];
      if (bank.steps.pad[step]) bank.notes.padNotes[step] = chance(0.7) ? 0 : 3;
    }
    // Guarantee a usable backbone even with unlucky dice.
    if (!bank.steps.kick.some(Boolean)) bank.steps.kick[0] = LEVEL_HARD;
    if (!bank.steps.snare.some(Boolean)) bank.steps.snare[12] = LEVEL_HARD;
    if (!bank.steps.hatC.some(Boolean)) bank.steps.hatC[0] = LEVEL_HARD;
    if (!bank.steps.sub.some(Boolean)) bank.steps.sub[0] = LEVEL_HARD;
    return bank;
  }

  function randomizeState(state, rng) {
    const next = cloneState(state);
    next.preset = "custom";
    next.banks = { a: randomBank(rng, "a"), b: randomBank(rng, "b") };
    return next;
  }

  /* ------------- playback helpers ------------- */

  function stepSeconds(bpm) {
    return 60 / clamp(bpm, BPM_MIN, BPM_MAX) / 4;
  }

  function swingOffsetSeconds(bpm, swing, step) {
    if (step % 2 === 0) return 0;
    return stepSeconds(bpm) * (clamp(swing, 0, SWING_MAX) / 100) * 0.6;
  }

  function barSeconds(bpm) {
    return stepSeconds(bpm) * STEP_COUNT;
  }

  function nextBank(state, current) {
    if (!state.chain) return current;
    return current === "a" ? "b" : "a";
  }

  function presetList() {
    return PRESET_IDS.map((id) => ({ id, ...PRESETS[id] }));
  }

  const api = {
    STEP_COUNT,
    BANKS,
    LANES,
    LANE_IDS,
    NOTE_LANES,
    NOTE_FIELDS,
    NOTE_SCALES,
    MACRO_RANGES,
    DEFAULT_MACROS,
    PRESETS,
    PRESET_IDS,
    BPM_MIN,
    BPM_MAX,
    SWING_MAX,
    LEVEL_OFF,
    LEVEL_SOFT,
    LEVEL_HARD,
    clamp,
    parseLevels,
    blankBank,
    createPreset,
    sanitizeState,
    cloneState,
    getBank,
    getLane,
    toggleLevel,
    setLevel,
    cycleNote,
    noteAt,
    clearBank,
    hasAnyStep,
    countSteps,
    randomizeState,
    stepSeconds,
    swingOffsetSeconds,
    barSeconds,
    nextBank,
    presetList
  };
  return Object.freeze(api);
});
