"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Engine = require("../dnb-machine/engine.js");
const Audio = require("../dnb-machine/audio.js");
const Wav = require("../dnb-machine/wav.js");
const SingleFile = require("../dnb-machine/build-single.js");

const root = path.resolve(__dirname, "..", "dnb-machine");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const exists = (file) => fs.existsSync(path.join(root, file));

function seeded(seed) {
  let value = seed >>> 0;
  return () => {
    value = (value * 1664525 + 1013904223) >>> 0;
    return value / 4294967296;
  };
}

test("drum & bass machine has ten lanes in three groups", () => {
  assert.equal(Engine.LANES.length, 10);
  assert.equal(Engine.LANE_IDS.length, 10);
  assert.equal(new Set(Engine.LANE_IDS).size, 10);
  assert.deepEqual([...new Set(Engine.LANES.map((lane) => lane.group))], ["drums", "low", "music"]);
  assert.deepEqual(Engine.NOTE_LANES, ["sub", "reese", "stab", "pad"]);
  for (const lane of Engine.LANES) {
    assert.ok(lane.name && lane.short && lane.color && lane.hint);
    assert.ok(["drum", "note"].includes(lane.kind));
    assert.ok(lane.kind === "note" ? Engine.NOTE_FIELDS[lane.id] : true);
  }
});

test("every preset fills both banks with valid levels, notes and tempo", () => {
  assert.ok(Engine.PRESET_IDS.length >= 4);
  for (const id of Engine.PRESET_IDS) {
    const state = Engine.createPreset(id);
    assert.equal(state.preset, id);
    assert.ok(state.bpm >= Engine.BPM_MIN && state.bpm <= Engine.BPM_MAX, `${id} bpm`);
    assert.ok(state.swing >= 0 && state.swing <= Engine.SWING_MAX);
    assert.equal(state.banks.a.steps.kick.length, 16);
    assert.equal(state.banks.b.steps.kick.length, 16);
    for (const bankId of Engine.BANKS) {
      const bank = state.banks[bankId];
      for (const laneId of Engine.LANE_IDS) {
        assert.equal(bank.steps[laneId].length, 16);
        assert.ok(bank.steps[laneId].every((level) => [0, 1, 2].includes(level)), `${id}/${bankId}/${laneId}`);
      }
      for (const laneId of Engine.NOTE_LANES) {
        const row = bank.notes[Engine.NOTE_FIELDS[laneId]];
        assert.equal(row.length, 16);
        assert.ok(row.every((note) => Number.isInteger(note) && note >= 0 && note < Engine.NOTE_SCALES[laneId].length));
      }
      assert.ok(bank.steps.kick.some(Boolean), `${id}/${bankId} needs a kick`);
      assert.ok(bank.steps.snare.some(Boolean), `${id}/${bankId} needs a snare`);
      assert.ok(bank.steps.hatC.some(Boolean), `${id}/${bankId} needs hats`);
    }
  }
});

test("presets are musically distinct and DnB-fast", () => {
  const tempos = new Set();
  for (const id of Engine.PRESET_IDS) {
    const state = Engine.createPreset(id);
    tempos.add(state.bpm);
    assert.ok(state.bpm >= 160 && state.bpm <= 178, `${id} should sit in the drum & bass range`);
    const positions = Engine.LANE_IDS.map((lane) => state.banks.a.steps[lane].join(""));
    assert.ok(positions.some((row) => row.includes("2")), `${id} should contain hard hits`);
  }
  assert.ok(tempos.size >= 3);
});

test("sanitizing saved data clamps values, drops unknown lanes and never mutates", () => {
  const raw = {
    preset: "nope",
    bpm: 900,
    swing: -20,
    master: 3,
    bank: "z",
    chain: "yes",
    macros: { reeseCutoff: 999999, detune: -5, drive: 400, delay: "60", space: NaN },
    banks: {
      a: { steps: { kick: [2, 1, 9, "2", true], unknown: Array(16).fill(2) }, notes: { subNotes: [99, -3, 4.6] } },
      b: { steps: { snare: Array(16).fill(2) } }
    }
  };
  const before = structuredClone(raw);
  const clean = Engine.sanitizeState(raw);
  assert.deepEqual(raw, before);
  assert.equal(clean.preset, "custom");
  assert.equal(clean.bpm, Engine.BPM_MAX);
  assert.equal(clean.swing, 0);
  assert.equal(clean.master, 1);
  assert.equal(clean.bank, "a");
  assert.equal(clean.chain, true);
  assert.equal(clean.macros.reeseCutoff, 6000);
  assert.equal(clean.macros.detune, 0);
  assert.equal(clean.macros.drive, 100);
  assert.equal(clean.macros.delay, Engine.DEFAULT_MACROS.delay);
  assert.equal(clean.macros.space, Engine.DEFAULT_MACROS.space);
  assert.deepEqual(clean.banks.a.steps.kick.slice(0, 5), [2, 1, 2, 0, 0]);
  assert.equal(Object.hasOwn(clean.banks.a.steps, "unknown"), false);
  assert.equal(clean.banks.a.notes.subNotes[0], Engine.NOTE_SCALES.sub.length - 1);
  assert.equal(clean.banks.a.notes.subNotes[1], 0);
  assert.equal(clean.banks.a.notes.subNotes[2], 5);
  assert.equal(clean.banks.b.steps.snare.every((level) => level === 2), true);
  assert.ok(clean.banks.b.steps.kick.length === 16 || clean.banks.b.steps.kick.some(Boolean));
});

test("broken saves fall back to a playable preset", () => {
  for (const input of [null, undefined, [], "text", 42, {}]) {
    const state = Engine.sanitizeState(input);
    assert.ok(Engine.LANE_IDS.every((lane) => state.banks.a.steps[lane].length === 16));
    assert.ok(Engine.hasAnyStep(state));
    assert.ok(state.bpm >= Engine.BPM_MIN && state.bpm <= Engine.BPM_MAX);
  }
});

test("step taps cycle hard -> ghost -> off without mutating the old state", () => {
  const original = Engine.createPreset("neuro");
  const step = original.banks.a.steps.kick.indexOf(0);
  const hard = Engine.toggleLevel(original, "a", "kick", step);
  assert.equal(hard.banks.a.steps.kick[step], 2);
  assert.equal(original.banks.a.steps.kick[step], 0);
  assert.equal(hard.preset, "custom");
  const ghost = Engine.toggleLevel(hard, "a", "kick", step);
  assert.equal(ghost.banks.a.steps.kick[step], 1);
  const off = Engine.toggleLevel(ghost, "a", "kick", step);
  assert.equal(off.banks.a.steps.kick[step], 0);
  assert.equal(Engine.toggleLevel(off, "a", "nope", step), off);
  assert.equal(Engine.toggleLevel(off, "a", "kick", 99), off);
  assert.notEqual(off.banks.a.steps.kick, original.banks.a.steps.kick);
  assert.notEqual(off.banks.b, original.banks.b);
});

test("note lanes activate on first long-press and then walk the F minor scale", () => {
  const original = Engine.createPreset("liquid");
  const step = original.banks.b.steps.reese.indexOf(0);
  const activated = Engine.cycleNote(original, "b", "reese", step);
  assert.equal(activated.banks.b.steps.reese[step], 2);
  assert.equal(original.banks.b.steps.reese[step], 0);
  const firstNote = activated.banks.b.notes.reeseNotes[step];
  const moved = Engine.cycleNote(activated, "b", "reese", step);
  assert.equal(moved.banks.b.notes.reeseNotes[step], (firstNote + 1) % Engine.NOTE_SCALES.reese.length);
  assert.equal(moved.banks.b.steps.reese[step], 2);
  assert.equal(Engine.cycleNote(original, "a", "kick", 1), original);
  const resolved = Engine.noteAt(moved, "b", "reese", step);
  assert.equal(typeof resolved.name, "string");
  assert.equal(resolved.midi, Engine.NOTE_SCALES.reese[moved.banks.b.notes.reeseNotes[step]].midi);
});

test("clearing a bank keeps the other bank and all settings", () => {
  const original = Engine.createPreset("jungle");
  const cleared = Engine.clearBank(original, "a");
  assert.equal(Engine.countSteps(cleared, "a"), 0);
  assert.ok(Engine.countSteps(cleared, "b") > 0);
  assert.equal(cleared.bpm, original.bpm);
  assert.deepEqual(cleared.macros, original.macros);
  assert.equal(cleared.banks.b.steps.kick.join(""), original.banks.b.steps.kick.join(""));
  assert.equal(Engine.hasAnyStep(cleared), true);
  assert.equal(Engine.clearBank(original, "b").banks.a.steps.kick.join(""), original.banks.a.steps.kick.join(""));
});

test("randomizer builds a coherent DnB groove deterministically", () => {
  const state = Engine.createPreset("liquid");
  const first = Engine.randomizeState(state, seeded(42));
  const second = Engine.randomizeState(state, seeded(42));
  assert.deepEqual(first.banks, second.banks);
  assert.equal(first.preset, "custom");
  assert.equal(state.preset, "liquid");
  for (const bankId of ["a", "b"]) {
    const bank = first.banks[bankId];
    assert.equal(bank.steps.kick[0], 2);
    assert.equal(bank.steps.snare[4], 2);
    assert.equal(bank.steps.snare[12], 2);
    assert.ok(bank.steps.hatC.some(Boolean));
    assert.ok(bank.steps.sub.some(Boolean));
    assert.equal(bank.steps.pad[0], 2);
    for (const laneId of Engine.LANE_IDS) {
      assert.ok(bank.steps[laneId].every((level) => [0, 1, 2].includes(level)));
    }
    for (const laneId of Engine.NOTE_LANES) {
      const notes = bank.notes[Engine.NOTE_FIELDS[laneId]];
      assert.ok(notes.every((note) => note >= 0 && note < Engine.NOTE_SCALES[laneId].length));
    }
  }
  assert.notDeepEqual(first.banks, Engine.createPreset("liquid").banks);
});

test("timing helpers keep swing on off-beats and bars at sixteen steps", () => {
  assert.ok(Math.abs(Engine.stepSeconds(174) - 60 / 174 / 4) < 1e-9);
  assert.ok(Math.abs(Engine.barSeconds(174) - (60 / 174) * 4) < 1e-9);
  assert.equal(Engine.swingOffsetSeconds(174, 30, 0), 0);
  assert.equal(Engine.swingOffsetSeconds(174, 30, 2), 0);
  assert.ok(Engine.swingOffsetSeconds(174, 30, 1) > 0);
  const low = Engine.swingOffsetSeconds(174, 10, 1);
  const high = Engine.swingOffsetSeconds(174, 30, 1);
  assert.ok(high > low);
  assert.equal(Engine.swingOffsetSeconds(174, 0, 1), 0);
  assert.equal(Engine.stepSeconds(10), Engine.stepSeconds(150));
  assert.equal(Engine.stepSeconds(400), Engine.stepSeconds(185));
});

test("chain toggles between the two patterns", () => {
  const state = Engine.createPreset("jumpup");
  assert.equal(Engine.nextBank(state, "a"), "b");
  assert.equal(Engine.nextBank(state, "b"), "a");
  state.chain = false;
  assert.equal(Engine.nextBank(state, "a"), "a");
  assert.equal(Engine.nextBank(state, "b"), "b");
});

test("audio module exposes instruments and works without a browser", () => {
  assert.equal(typeof Audio.NeonAudio, "function");
  assert.equal(typeof Audio.midiToFrequency, "function");
  assert.ok(Math.abs(Audio.midiToFrequency(69) - 440) < 1e-9);
  assert.ok(Math.abs(Audio.midiToFrequency(57) - 220) < 1e-9);
  assert.equal(Audio.levelGain(0), 0);
  assert.ok(Audio.levelGain(1) < Audio.levelGain(2));
  for (const method of ["trigger", "playBar", "setGate", "setMaster", "setTempo", "applyMacros", "panic"]) {
    assert.equal(typeof Audio.NeonAudio.prototype[method], "function", `missing NeonAudio.${method}`);
  }
  assert.equal(typeof Wav.encodeWav, "function");
});

test("the WAV encoder writes a valid PCM16 stereo file", () => {
  const frames = 64;
  const buffer = {
    numberOfChannels: 2,
    length: frames,
    sampleRate: 44100,
    getChannelData: (channel) => {
      const data = new Float32Array(frames);
      for (let i = 0; i < frames; i++) data[i] = channel === 0 ? Math.sin(i / 4) * 0.5 : -0.25;
      return data;
    }
  };
  const bytes = new Uint8Array(Wav.encodeWav(buffer));
  const text = (start, length) => String.fromCharCode(...bytes.slice(start, start + length));
  assert.equal(text(0, 4), "RIFF");
  assert.equal(text(8, 4), "WAVE");
  assert.equal(text(36, 4), "data");
  assert.equal(bytes.length, 44 + frames * 2 * 2);
  const view = new DataView(bytes.buffer);
  assert.equal(view.getUint16(22, true), 2);
  assert.equal(view.getUint32(24, true), 44100);
  assert.equal(view.getUint16(34, true), 16);
  assert.throws(() => Wav.encodeWav(null));
});

test("PWA shell is complete and fully local", () => {
  const html = read("index.html");
  for (const asset of ["engine.js", "audio.js", "wav.js", "app.js", "style.css", "manifest.webmanifest"]) {
    assert.ok(html.includes(asset), `index.html should load ${asset}`);
    assert.ok(exists(asset), `${asset} should exist`);
  }
  assert.equal(/https?:\/\//.test(html.replace(/href="\.\.\/"/g, "")), false, "no remote URLs in index.html");
  assert.ok(html.includes('name="viewport"'));
  assert.ok(html.includes("theme-color"));

  const manifest = JSON.parse(read("manifest.webmanifest"));
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.start_url, "./");
  assert.equal(manifest.orientation, "portrait");
  assert.ok(manifest.name.includes("NEON BREAKS"));
  assert.ok(html.includes('href="neon-breaks.html" download="neon-breaks.html"'), "index.html offers the single-file download");
  assert.ok(html.includes('id="installCta"') && html.includes('id="installCtaBtn"'), "index.html shows the install call-to-action");
  assert.ok(exists("neon-breaks.html"), "single-file edition should ship with the app");
  for (const icon of manifest.icons) {
    assert.ok(exists(icon.src), `${icon.src} should exist`);
    const bytes = fs.readFileSync(path.join(root, icon.src));
    assert.deepEqual([...bytes.slice(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
  }
  assert.ok(exists("apple-touch-icon.png"));

  const sw = read("sw.js");
  for (const asset of ["./index.html", "./style.css", "./engine.js", "./audio.js", "./wav.js", "./app.js", "./manifest.webmanifest"]) {
    assert.ok(sw.includes(asset), `service worker should cache ${asset}`);
  }
  assert.ok(sw.includes("caches.match"));
});

test("CSS keeps the neon identity and mobile touch sizing", () => {
  const css = read("style.css");
  for (const token of ["--cyan", "--magenta", "--lime", "--violet", "playPulse", "backdrop-filter", "safe-area-inset-bottom"]) {
    assert.ok(css.includes(token), `style.css should define ${token}`);
  }
  assert.ok(css.includes("repeat(8, minmax(0, 1fr))"), "phone grid uses two rows of eight steps");
  assert.ok(css.includes("repeat(16, minmax(0, 1fr))"), "wide screens show all sixteen steps in one row");
  assert.ok(css.includes("prefers-reduced-motion"));
  assert.ok(css.includes("touch-action: manipulation"));
  assert.equal(/@import|url\(/.test(css.replace(/url\([^)]*\)/g, (match) => match)), false, "no external CSS resources");
});

test("single-file build is up to date and fully standalone", () => {
  const built = SingleFile.build();
  const committed = read(SingleFile.OUTPUT);
  assert.equal(committed, built, "run `node dnb-machine/build-single.js` to refresh the single-file build");
  assert.ok(!/<script src=/.test(committed), "no external scripts");
  assert.ok(!/<link[^>]+href="(?!data:)/.test(committed), "no external link targets");
  assert.ok(!committed.includes("manifest.webmanifest"), "no manifest reference");
  assert.ok(!committed.includes('href="../"'), "no parent-folder link");
  assert.ok(!committed.includes('href="neon-breaks.html"'), "no link to the multi-file edition");
  assert.ok(!committed.includes('<section id="installCta"'), "no install call-to-action in one file");
  assert.ok(!committed.includes('<button id="installCtaBtn"'), "no install button in one file");
  assert.equal((committed.match(/data-download-self/g) || []).length, 3, "two self-download buttons plus the app binding");
  assert.ok(!committed.includes("serviceWorker"), "no service worker inside a single file");
  assert.ok(!committed.includes("icons/icon"), "icons are embedded");
  for (const file of ["engine.js", "wav.js", "audio.js", "app.js"]) {
    assert.ok(committed.includes('data-source="' + file + '"'), `inlined ${file}`);
  }
  assert.ok(committed.includes("DnbEngine") && committed.includes("NeonAudio"));
  assert.ok(committed.includes("neonbreaks-state-v1"));
  assert.ok(committed.includes("<style>"));
  assert.ok(committed.includes("data:image/png;base64,"));
  assert.ok(committed.includes("--magenta"));
  assert.ok(committed.includes("Этот файл работает без интернета"));
  assert.ok(Buffer.byteLength(committed) > 120 * 1024);
  assert.ok(Buffer.byteLength(committed) < 600 * 1024);
});

test("UI copy explains the gesture model in Russian", () => {
  const html = read("index.html");
  for (const phrase of ["ПРИЗРАК", "УДЕРЖИВАЙ", "ТЕМБР", "ПАТТЕРН", "ОТМЕНА"]) {
    assert.ok(html.toUpperCase().includes(phrase), `missing UI copy: ${phrase}`);
  }
  assert.ok(html.includes("A→B"));
  assert.ok(html.includes('lang="ru"'));
});
