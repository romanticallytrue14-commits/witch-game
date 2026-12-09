(function () {
  "use strict";

  const Engine = window.DnbEngine;
  const Neon = window.NeonAudio;
  const $ = (selector, root = document) => root.querySelector(selector);
  const STORAGE_KEY = "neonbreaks-state-v1";
  const INSTALL_DISMISS_KEY = "neonbreaks-install-dismissed-v1";
  const HISTORY_LIMIT = 40;
  const SCHEDULER_MS = 25;
  const LOOKAHEAD = 0.26;
  const WAV_BARS = 8;
  const WAV_TAIL = 2.4;
  const WAV_START = 0.06;

  const STORAGE = (() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return { state: raw ? Engine.sanitizeState(JSON.parse(raw)) : Engine.createPreset("liquid"), restored: Boolean(raw) };
    } catch (_) {
      return { state: Engine.createPreset("liquid"), restored: false };
    }
  })();

  let state = STORAGE.state;
  const history = [];
  let playing = false;
  let starting = false;
  let playbackToken = 0;
  let audio = null;
  let schedulerId = null;
  let nextBarTime = 0;
  let currentBarBank = "a";
  let timeline = [];
  let shownStep = -1;
  let shownBank = null;
  let rafId = null;
  let saveTimer = null;
  let toastTimer = null;
  let installPrompt = null;
  let wakeLock = null;
  let longPressTimer = null;
  let longPressPoint = null;
  let longPressCell = null;
  let suppressClick = false;
  let wavUrl = null;
  let wavSignature = null;
  let wavName = "neon-breaks.wav";
  let renderingWav = false;
  const tapTimes = [];

  const el = {
    playBtn: $("#playBtn"),
    playLabel: $("#playLabel"),
    playState: $("#playState"),
    stepReadout: $("#stepReadout"),
    barLights: $("#barLights"),
    bpmRange: $("#bpmRange"),
    bpmValue: $("#bpmValue"),
    presetList: $("#presetList"),
    presetInfo: $("#presetInfo"),
    bankLabel: $("#bankLabel"),
    laneList: $("#laneList"),
    ruler: $("#ruler"),
    saveStatus: $("#saveStatus"),
    toast: $("#toast"),
    undoBtn: $("#undoBtn"),
    wavBtn: $("#wavBtn"),
    wavLabel: $("#wavLabel"),
    scope: $("#scope"),
    scopeState: $("#scopeState"),
    transport: $(".transport")
  };

  const NOTE_LENGTHS = Object.freeze({ sub: 1.8, reese: 2.6, stab: 1.1, pad: 15.2 });

  /* ---------- statuses ---------- */

  function setSaveStatus(kind, text) {
    el.saveStatus.classList.remove("is-saving", "is-error");
    if (kind) el.saveStatus.classList.add(kind);
    el.saveStatus.lastElementChild.textContent = text;
  }

  function showToast(message) {
    el.toast.textContent = message;
    el.toast.classList.add("is-visible");
    if (toastTimer !== null) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => el.toast.classList.remove("is-visible"), 2100);
  }

  function buzz(pattern) {
    try { if (navigator.vibrate) navigator.vibrate(pattern); } catch (_) {}
  }

  /* ---------- persistence ---------- */

  function saveNow() {
    if (saveTimer !== null) {
      window.clearTimeout(saveTimer);
      saveTimer = null;
    }
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      setSaveStatus("", "СОХРАНЕНО");
    } catch (_) {
      setSaveStatus("is-error", "НЕ СОХРАНЕНО");
    }
  }

  function queueSave() {
    setSaveStatus("is-saving", "СОХРАНЯЮ");
    invalidateWav();
    if (saveTimer !== null) window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(saveNow, 260);
  }

  function pushHistory() {
    history.push(JSON.stringify(state));
    if (history.length > HISTORY_LIMIT) history.shift();
    el.undoBtn.disabled = history.length === 0;
  }

  function undo() {
    const snapshot = history.pop();
    if (!snapshot) return;
    try {
      state = Engine.sanitizeState(JSON.parse(snapshot));
    } catch (_) {
      return;
    }
    el.undoBtn.disabled = history.length === 0;
    paintAll();
    queueSave();
    showToast("Шаг отменён");
  }

  /* ---------- rendering ---------- */

  function formatHz(value) {
    return value >= 1000 ? (value / 1000).toFixed(value % 1000 ? 1 : 0) + " kHz" : value + " Hz";
  }

  function updateRangeFill(input) {
    const min = Number(input.min || 0);
    const max = Number(input.max || 100);
    const value = Number(input.value);
    const percent = max === min ? 0 : ((value - min) / (max - min)) * 100;
    input.style.setProperty("--fill", percent + "%");
  }

  function renderPresets() {
    el.presetList.replaceChildren();
    for (const preset of Engine.presetList()) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "preset-chip";
      button.dataset.preset = preset.id;
      button.setAttribute("aria-pressed", String(state.preset === preset.id));
      const style = document.createElement("span");
      style.className = "chip-style";
      style.textContent = preset.style;
      const name = document.createElement("span");
      name.className = "chip-name";
      name.textContent = preset.name;
      const bpm = document.createElement("span");
      bpm.className = "chip-bpm";
      bpm.textContent = preset.bpm;
      button.append(style, name, bpm);
      el.presetList.appendChild(button);
    }
  }

  function renderRuler() {
    el.ruler.replaceChildren();
    for (let step = 0; step < Engine.STEP_COUNT; step++) {
      const tick = document.createElement("span");
      tick.className = "tick" + (step % 4 === 0 ? " is-beat" : "");
      tick.dataset.step = String(step);
      if (step % 4 === 0) tick.textContent = String(step / 4 + 1);
      el.ruler.appendChild(tick);
    }
  }

  function buildGrid() {
    el.laneList.replaceChildren();
    for (const lane of Engine.LANES) {
      const row = document.createElement("div");
      row.className = "lane lane--" + lane.group;
      row.dataset.lane = lane.id;
      row.style.setProperty("--lane", lane.color);

      const head = document.createElement("button");
      head.type = "button";
      head.className = "lane-head";
      head.dataset.audition = lane.id;
      head.setAttribute("aria-label", "Прослушать: " + lane.name);
      head.title = lane.hint + " · нажми, чтобы услышать";

      const name = document.createElement("span");
      name.className = "lane-name";
      name.textContent = lane.short;
      const hint = document.createElement("span");
      hint.className = "lane-hint";
      hint.textContent = lane.kind === "note" ? "НОТА" : lane.hint;
      head.append(name, hint);
      row.appendChild(head);

      const steps = document.createElement("div");
      steps.className = "lane-steps";
      for (let step = 0; step < Engine.STEP_COUNT; step++) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "step" + (lane.kind === "note" ? " step--note" : "") + (step % 4 === 0 ? " is-downbeat" : "");
        button.dataset.lane = lane.id;
        button.dataset.step = String(step);
        const mark = document.createElement("span");
        mark.className = "step-mark";
        button.appendChild(mark);
        steps.appendChild(button);
      }
      row.appendChild(steps);
      el.laneList.appendChild(row);
    }
  }

  function paintStep(button, lane, level, step, bankId) {
    const active = level > 0;
    button.classList.toggle("is-hit", level === Engine.LEVEL_HARD);
    button.classList.toggle("is-ghost", level === Engine.LEVEL_SOFT);
    button.setAttribute("aria-pressed", String(active));
    let noteText = "";
    let aria = "Шаг " + (step + 1) + ", " + lane.name + ": ";
    if (!active) aria += "выключен";
    else if (level === Engine.LEVEL_SOFT) aria += "призрак";
    else aria += "удар";
    if (lane.kind === "note") {
      const note = Engine.noteAt(state, bankId, lane.id, step);
      if (active) {
        noteText = note.short;
        aria += ", нота " + note.name;
      }
      aria += lane.kind === "note" ? ". Удерживай, чтобы сменить ноту." : ".";
    }
    button.firstElementChild.textContent = noteText;
    button.setAttribute("aria-label", aria);
    button.title = lane.name + " · шаг " + (step + 1) + (noteText ? " · " + noteText : "");
    button.classList.toggle("is-playhead", shownStep === step && shownBank === bankId && playing);
  }

  function paintGrid() {
    const bank = Engine.getBank(state, state.bank);
    for (const row of el.laneList.children) {
      const lane = Engine.getLane(row.dataset.lane);
      if (!lane) continue;
      const buttons = row.querySelectorAll(".step");
      for (const button of buttons) {
        const step = Number(button.dataset.step);
        paintStep(button, lane, bank.steps[lane.id][step], step, state.bank);
      }
    }
    el.ruler.querySelectorAll(".tick").forEach((tick) => {
      tick.classList.toggle("is-playhead", Number(tick.dataset.step) === shownStep && playing && shownBank === state.bank);
    });
  }

  function paintBankSwitch() {
    for (const button of document.querySelectorAll("[data-bank]")) {
      const on = button.dataset.bank === state.bank;
      button.classList.toggle("is-on", on);
      button.setAttribute("aria-pressed", String(on));
    }
    const chain = $("#chainBtn");
    chain.classList.toggle("is-on", state.chain);
    chain.setAttribute("aria-pressed", String(state.chain));
    el.bankLabel.textContent = "ПАТТЕРН " + state.bank.toUpperCase();
    const clear = $("#clearBtn");
    clear.title = "Очистить паттерн " + state.bank.toUpperCase();
    clear.setAttribute("aria-label", "Очистить паттерн " + state.bank.toUpperCase());
  }

  function paintPresetState() {
    const preset = Engine.PRESETS[state.preset];
    for (const chip of el.presetList.children) {
      chip.setAttribute("aria-pressed", String(chip.dataset.preset === state.preset));
    }
    el.presetInfo.textContent = preset
      ? preset.description
      : "Свой паттерн. Тап по шагу — удар, призрак или пауза; всё сохраняется на устройстве.";
  }

  function paintControls() {
    el.bpmRange.value = String(state.bpm);
    el.bpmValue.textContent = String(state.bpm);
    const fields = [
      ["cutoffRange", state.macros.reeseCutoff],
      ["detuneRange", state.macros.detune],
      ["driveRange", state.macros.drive],
      ["delayRange", state.macros.delay],
      ["spaceRange", state.macros.space],
      ["swingRange", state.swing],
      ["masterRange", Math.round(state.master * 100)]
    ];
    for (const [id, value] of fields) {
      const input = document.getElementById(id);
      input.value = String(value);
      updateRangeFill(input);
    }
    $("#cutoffValue").textContent = formatHz(state.macros.reeseCutoff);
    $("#detuneValue").textContent = String(state.macros.detune);
    $("#driveValue").textContent = state.macros.drive + "%";
    $("#delayValue").textContent = state.macros.delay + "%";
    $("#spaceValue").textContent = state.macros.space + "%";
    $("#swingValue").textContent = state.swing + "%";
    $("#masterValue").textContent = Math.round(state.master * 100) + "%";
  }

  function paintAll() {
    paintControls();
    paintBankSwitch();
    paintPresetState();
    paintGrid();
    if (!wavUrl && !renderingWav) {
      el.wavLabel.textContent = "WAV";
      el.wavBtn.classList.remove("is-ready");
    }
  }

  function paintPlaybackUI() {
    el.playBtn.classList.toggle("is-playing", playing);
    el.playBtn.setAttribute("aria-pressed", String(playing));
    el.playBtn.setAttribute("aria-label", playing ? "Остановить" : "Играть");
    el.playLabel.textContent = playing ? "СТОП" : "ИГРАТЬ";
    el.playState.textContent = playing ? "ИГРАЕТ" : "ГОТОВ";
    el.playState.classList.toggle("is-playing", playing);
    el.scopeState.textContent = playing ? "В ЭФИРЕ" : "ОЖИДАНИЕ";
    if (!playing) {
      shownStep = -1;
      shownBank = null;
      el.stepReadout.firstChild.nodeValue = "—";
      paintGrid();
      el.barLights.querySelectorAll("i").forEach((light) => light.classList.remove("is-on"));
      drawScopeIdle();
    }
  }

  function setPlayhead(step, bankId) {
    if (shownStep === step && shownBank === bankId) return;
    const previousSteps = el.laneList.querySelectorAll(".is-playhead");
    for (const cell of previousSteps) cell.classList.remove("is-playhead");
    el.ruler.querySelectorAll(".tick.is-playhead").forEach((tick) => tick.classList.remove("is-playhead"));
    shownStep = step;
    shownBank = bankId;
    for (const row of el.laneList.children) {
      const cell = row.querySelector('.step[data-step="' + step + '"]');
      if (cell) cell.classList.add("is-playhead");
    }
    const tick = el.ruler.querySelector('.tick[data-step="' + step + '"]');
    if (tick) tick.classList.add("is-playhead");
    el.stepReadout.firstChild.nodeValue = String(step + 1).padStart(2, "0");
    el.barLights.querySelectorAll("i").forEach((light) => {
      light.classList.toggle("is-on", light.dataset.light === bankId);
    });
    // Audible steps pulse the lane label a little.
    const bank = Engine.getBank(state, bankId);
    for (const row of el.laneList.children) {
      const laneId = row.dataset.lane;
      const level = bank.steps[laneId][step];
      if (level > 0) {
        row.classList.add(level === Engine.LEVEL_SOFT ? "pulse-soft" : "pulse-hard");
        window.setTimeout(() => row.classList.remove("pulse-soft", "pulse-hard"), 110);
      }
    }
  }

  /* ---------- scope ---------- */

  function fitScope() {
    const canvas = el.scope;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const width = Math.max(1, Math.round(canvas.clientWidth * dpr));
    const height = Math.max(1, Math.round(canvas.clientHeight * dpr));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    return dpr;
  }

  function spectrumGradient(ctx, width) {
    const gradient = ctx.createLinearGradient(0, 0, width, 0);
    gradient.addColorStop(0, "#4ef0ff");
    gradient.addColorStop(0.45, "#c6ff4e");
    gradient.addColorStop(0.75, "#ff2ec4");
    gradient.addColorStop(1, "#b78bff");
    return gradient;
  }

  function drawScopeIdle() {
    const ctx = el.scope.getContext("2d");
    if (!ctx) return;
    const dpr = fitScope();
    const width = el.scope.width;
    const height = el.scope.height;
    ctx.clearRect(0, 0, width, height);
    ctx.lineWidth = 1.6 * dpr;
    ctx.strokeStyle = "rgba(78, 240, 255, 0.35)";
    ctx.beginPath();
    const mid = height * 0.56;
    for (let x = 0; x <= width; x += 2 * dpr) {
      const y = mid + Math.sin((x / width) * Math.PI * 4) * height * 0.13;
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    const gradient = spectrumGradient(ctx, width);
    ctx.strokeStyle = gradient;
    ctx.globalAlpha = 0.7;
    ctx.beginPath();
    for (let x = 0; x <= width; x += 2 * dpr) {
      const y = mid + Math.sin((x / width) * Math.PI * 2 + 1.2) * height * 0.07;
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  function drawScopeFrame() {
    const ctx = el.scope.getContext("2d");
    if (!ctx) return;
    const dpr = fitScope();
    const width = el.scope.width;
    const height = el.scope.height;
    ctx.clearRect(0, 0, width, height);

    const analyser = audio && audio.analyser;
    if (!analyser) return;
    const bins = new Uint8Array(analyser.frequencyBinCount);
    analyser.getByteFrequencyData(bins);
    const bars = 36;
    const gap = 1.6 * dpr;
    const barWidth = Math.max(1, (width - gap * (bars - 1)) / bars);
    const gradient = spectrumGradient(ctx, width);
    ctx.fillStyle = gradient;
    ctx.shadowColor = "rgba(255, 46, 196, 0.55)";
    ctx.shadowBlur = 7 * dpr;
    const usable = Math.floor(bins.length * 0.62);
    for (let index = 0; index < bars; index++) {
      const position = Math.floor(Math.pow(index / bars, 1.55) * usable);
      const value = bins[position] / 255;
      const wobble = 0.55 + 0.45 * Math.sin(index * 0.7 + performance.now() / 420);
      const barHeight = Math.max(2 * dpr, Math.pow(value, 1.15) * height * 0.92 * wobble);
      const x = index * (barWidth + gap);
      ctx.globalAlpha = 0.35 + value * 0.65;
      ctx.fillRect(x, height - barHeight, barWidth, barHeight);
      ctx.globalAlpha *= 0.4;
      ctx.fillRect(x, 0, barWidth, barHeight * 0.22);
    }
    ctx.globalAlpha = 1;
    ctx.shadowBlur = 0;
  }

  /* ---------- audio ---------- */

  function ensureAudio() {
    if (audio && audio.context.state !== "closed") return audio;
    const Context = window.AudioContext || window.webkitAudioContext;
    if (!Context) throw new Error("NO_WEB_AUDIO");
    audio = new Neon.NeonAudio(new Context());
    audio.setMaster(state.master);
    audio.setTempo(state.bpm);
    audio.applyMacros(state.macros);
    return audio;
  }

  function primeAudioFromGesture() {
    usePlaybackAudioSession();
    try {
      const engine = ensureAudio();
      if (engine.context.state !== "running") engine.unlock().catch(() => {});
    } catch (_) {}
  }

  function usePlaybackAudioSession() {
    try {
      const session = navigator.audioSession;
      if (session && "type" in session) session.type = "playback";
    } catch (_) {}
  }

  async function requestWakeLock() {
    try {
      if (navigator.wakeLock && !wakeLock) {
        wakeLock = await navigator.wakeLock.request("screen");
        wakeLock.addEventListener("release", () => { wakeLock = null; });
      }
    } catch (_) {
      wakeLock = null;
    }
  }

  function releaseWakeLock() {
    try { if (wakeLock) wakeLock.release(); } catch (_) {}
    wakeLock = null;
  }

  function frameLoop() {
    if (!playing || !audio) {
      rafId = null;
      return;
    }
    const ctx = audio.context;
    const now = ctx.currentTime;
    for (let index = timeline.length - 1; index >= 0; index--) {
      if (timeline[index].time <= now + 0.005) {
        setPlayhead(timeline[index].step, timeline[index].bank);
        break;
      }
    }
    if (timeline.length > 0 && timeline[0].time < now - Engine.barSeconds(state.bpm) * 2) {
      timeline = timeline.filter((entry) => entry.time > now - Engine.barSeconds(state.bpm));
    }
    drawScopeFrame();
    rafId = window.requestAnimationFrame(frameLoop);
  }

  async function startPlayback() {
    if (playing || starting) return;
    if (!Engine.hasAnyStep(state)) {
      showToast("Сетка пустая — выбери грув или включи шаги.");
      return;
    }
    if (state.master <= 0) {
      showToast("Громкость на нуле — подними ползунок.");
      return;
    }
    starting = true;
    try {
      usePlaybackAudioSession();
      const engine = ensureAudio();
      const ok = await engine.unlock();
      if (!ok || engine.context.state !== "running") throw new Error("AUDIO_SUSPENDED");
      engine.setMaster(state.master);
      engine.setTempo(state.bpm);
      engine.applyMacros(state.macros);
      engine.setGate(true);
      playing = true;
      currentBarBank = state.bank;
      timeline = [];
      shownStep = -1;
      shownBank = null;
      nextBarTime = engine.context.currentTime + 0.08;
      const token = ++playbackToken;
      paintPlaybackUI();
      scheduleTick(token);
      schedulerId = window.setInterval(() => scheduleTick(token), SCHEDULER_MS);
      if (rafId === null) rafId = window.requestAnimationFrame(frameLoop);
      requestWakeLock();
    } catch (error) {
      playing = false;
      paintPlaybackUI();
      showToast(error && error.message === "NO_WEB_AUDIO"
        ? "В этом браузере нет Web Audio."
        : "Звук не включился. Коснись «Играть» ещё раз и проверь громкость.");
    } finally {
      starting = false;
    }
  }

  function stopPlayback() {
    if (schedulerId !== null) {
      window.clearInterval(schedulerId);
      schedulerId = null;
    }
    playbackToken++;
    playing = false;
    timeline = [];
    if (audio && audio.context.state !== "closed") audio.setGate(false);
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    releaseWakeLock();
    paintPlaybackUI();
    el.stepReadout.firstChild.nodeValue = "—";
    drawScopeIdle();
  }

  function bankAfter(bankId) {
    if (!state.chain) return state.bank;
    return bankId === "a" ? "b" : "a";
  }

  function scheduleTick(token) {
    if (!playing || token !== playbackToken || !audio) return;
    const ctx = audio.context;
    if (ctx.state !== "running") return;
    const now = ctx.currentTime;
    if (nextBarTime < now - 0.4) nextBarTime = now + 0.05;
    let guard = 0;
    while (nextBarTime < now + LOOKAHEAD && guard++ < 4) {
      const bankId = currentBarBank;
      const barStart = nextBarTime;
      audio.playBar(bankId, state, barStart);
      const sixteenth = Engine.stepSeconds(state.bpm);
      for (let step = 0; step < Engine.STEP_COUNT; step++) {
        timeline.push({
          bank: bankId,
          step,
          time: barStart + step * sixteenth + Engine.swingOffsetSeconds(state.bpm, state.swing, step)
        });
      }
      nextBarTime = barStart + Engine.barSeconds(state.bpm);
      currentBarBank = bankAfter(bankId);
    }
    if (timeline.length > 400) timeline = timeline.slice(-200);
  }

  async function audition(laneId) {
    if (state.master <= 0) {
      showToast("Громкость на нуле — подними ползунок.");
      return;
    }
    const lane = Engine.getLane(laneId);
    if (!lane) return;
    try {
      usePlaybackAudioSession();
      const engine = ensureAudio();
      await engine.unlock();
      engine.setMaster(state.master);
      engine.setTempo(state.bpm);
      engine.applyMacros(state.macros);
      engine.setGate(true);
      const step = shownStep >= 0 ? shownStep : 0;
      const bankId = shownBank || state.bank;
      const when = engine.context.currentTime + 0.02;
      if (lane.kind === "note") {
        const note = Engine.noteAt(state, bankId, laneId, step);
        engine.trigger(laneId, when, Engine.LEVEL_HARD, {
          midi: note.midi,
          duration: laneId === "pad" ? 1.1 : Math.max(0.25, Engine.stepSeconds(state.bpm) * (NOTE_LENGTHS[laneId] || 1) * 0.45)
        });
      } else {
        engine.trigger(laneId, when, Engine.LEVEL_HARD);
      }
      const head = el.laneList.querySelector('[data-audition="' + laneId + '"]');
      if (head) {
        head.classList.add("is-live");
        window.setTimeout(() => head.classList.remove("is-live"), 130);
      }
    } catch (_) {
      showToast("Браузер заблокировал звук. Коснись «Играть» ещё раз.");
    }
  }

  /* ---------- mutations ---------- */

  function applyState(next) {
    state = next;
    paintAll();
    queueSave();
    if (audio && audio.context.state !== "closed") {
      audio.setTempo(state.bpm);
      audio.setMaster(state.master);
      audio.applyMacros(state.macros);
    }
  }

  function choosePreset(id) {
    if (!Object.prototype.hasOwnProperty.call(Engine.PRESETS, id)) return;
    pushHistory();
    const next = Engine.createPreset(id);
    next.master = state.master;
    applyState(next);
    showToast("Грув «" + Engine.PRESETS[id].name + "» загружен");
  }

  function clearBank() {
    pushHistory();
    applyState(Engine.clearBank(state, state.bank));
    showToast("Паттерн " + state.bank.toUpperCase() + " очищен");
  }

  function randomize() {
    pushHistory();
    applyState(Engine.randomizeState(state));
    showToast("Новый брейк собран — жми играть");
  }

  function toggleStep(laneId, step) {
    const lane = Engine.getLane(laneId);
    if (!lane) return;
    pushHistory();
    applyState(Engine.toggleLevel(state, state.bank, laneId, step));
    const level = Engine.getBank(state, state.bank).steps[laneId][step];
    if (level > 0 && !playing) {
      // Audition freshly placed steps so the groove is felt while building.
      auditionLevel(laneId, step, level);
    }
  }

  function cycleNoteStep(laneId, step) {
    const lane = Engine.getLane(laneId);
    if (!lane || lane.kind !== "note") return;
    pushHistory();
    applyState(Engine.cycleNote(state, state.bank, laneId, step));
    const note = Engine.noteAt(state, state.bank, laneId, step);
    buzz(12);
    showToast(lane.name + " · " + note.name);
    auditionLevel(laneId, step, Engine.LEVEL_HARD);
  }

  async function auditionLevel(laneId, step, level) {
    const lane = Engine.getLane(laneId);
    if (!lane || state.master <= 0) return;
    try {
      const engine = ensureAudio();
      if (engine.context.state !== "running") {
        const ok = await engine.unlock();
        if (!ok) return;
      }
      engine.setGate(true);
      engine.applyMacros(state.macros);
      const when = engine.context.currentTime + 0.015;
      if (lane.kind === "note") {
        const note = Engine.noteAt(state, state.bank, laneId, step);
        engine.trigger(laneId, when, level, {
          midi: note.midi,
          duration: Engine.stepSeconds(state.bpm) * (NOTE_LENGTHS[laneId] || 1) * 0.5
        });
      } else {
        engine.trigger(laneId, when, level);
      }
    } catch (_) {
      // Silent audition is harmless; playback reports audio problems itself.
    }
  }

  function setBpm(value) {
    const bpm = Engine.clamp(Math.round(Number(value) || 174), Engine.BPM_MIN, Engine.BPM_MAX);
    if (bpm === state.bpm) return;
    state = { ...state, bpm };
    paintControls();
    queueSave();
    if (audio) audio.setTempo(bpm);
  }

  function onMacroInput(event) {
    const input = event.currentTarget;
    const id = input.id;
    let next = { ...state, macros: { ...state.macros } };
    switch (id) {
      case "cutoffRange": next.macros.reeseCutoff = Number(input.value); break;
      case "detuneRange": next.macros.detune = Number(input.value); break;
      case "driveRange": next.macros.drive = Number(input.value); break;
      case "delayRange": next.macros.delay = Number(input.value); break;
      case "spaceRange": next.macros.space = Number(input.value); break;
      case "swingRange": next.swing = Number(input.value); break;
      case "masterRange": next.master = Number(input.value) / 100; break;
      default: return;
    }
    state = next;
    if (id === "cutoffRange") $("#cutoffValue").textContent = formatHz(state.macros.reeseCutoff);
    if (id === "detuneRange") $("#detuneValue").textContent = String(state.macros.detune);
    if (id === "driveRange") $("#driveValue").textContent = state.macros.drive + "%";
    if (id === "delayRange") $("#delayValue").textContent = state.macros.delay + "%";
    if (id === "spaceRange") $("#spaceValue").textContent = state.macros.space + "%";
    if (id === "swingRange") $("#swingValue").textContent = state.swing + "%";
    if (id === "masterRange") $("#masterValue").textContent = Math.round(state.master * 100) + "%";
    updateRangeFill(input);
    if (audio && audio.context.state !== "closed") {
      if (["cutoffRange", "detuneRange", "driveRange", "delayRange", "spaceRange"].includes(id)) {
        audio.applyMacros(state.macros);
      }
      if (id === "masterRange") audio.setMaster(state.master);
    }
    queueSave();
  }

  function tapTempo() {
    const now = performance.now();
    if (tapTimes.length && now - tapTimes[tapTimes.length - 1] > 2400) tapTimes.length = 0;
    tapTimes.push(now);
    if (tapTimes.length > 6) tapTimes.shift();
    if (tapTimes.length < 2) {
      showToast("Тапни ещё раз в такт");
      return;
    }
    const intervals = [];
    for (let i = 1; i < tapTimes.length; i++) intervals.push(tapTimes[i] - tapTimes[i - 1]);
    const average = intervals.reduce((sum, value) => sum + value, 0) / intervals.length;
    let bpm = 60000 / average;
    if (bpm < 110 && bpm * 2 <= Engine.BPM_MAX) bpm *= 2;
    setBpm(bpm);
    showToast("Темп: " + state.bpm + " BPM");
  }

  /* ---------- WAV ---------- */

  function stateSignature() {
    return JSON.stringify(state);
  }

  function invalidateWav() {
    if (wavUrl && window.URL && window.URL.revokeObjectURL) window.URL.revokeObjectURL(wavUrl);
    wavUrl = null;
    wavSignature = null;
    el.wavBtn.classList.remove("is-ready");
    if (!renderingWav) el.wavLabel.textContent = "WAV";
  }

  async function renderWavBlob() {
    const OfflineContext = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!OfflineContext || !window.NeonWav) throw new Error("NO_WAV_EXPORT");
    const rate = audio && audio.context.sampleRate ? audio.context.sampleRate : 44100;
    const barSeconds = Engine.barSeconds(state.bpm);
    const totalSeconds = WAV_START + barSeconds * WAV_BARS + WAV_TAIL;
    const context = new OfflineContext(2, Math.ceil(totalSeconds * rate), rate);
    const renderer = new Neon.NeonAudio(context);
    renderer.setMaster(state.master);
    renderer.setTempo(state.bpm);
    renderer.applyMacros(state.macros);
    const sequence = state.chain ? ["a", "b"] : [state.bank];
    let time = WAV_START;
    for (let bar = 0; bar < WAV_BARS; bar++) {
      renderer.playBar(sequence[bar % sequence.length], state, time);
      time += barSeconds;
    }
    const buffer = await context.startRendering();
    return new Blob([window.NeonWav.encodeWav(buffer)], { type: "audio/wav" });
  }

  async function handleWav() {
    if (wavUrl && wavSignature === stateSignature()) {
      const link = document.createElement("a");
      link.href = wavUrl;
      link.download = wavName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      showToast("WAV сохраняется на устройство");
      return;
    }
    if (renderingWav) return;
    if (!Engine.hasAnyStep(state)) {
      showToast("Сетка пустая — сначала собери брейк.");
      return;
    }
    if (!window.OfflineAudioContext && !window.webkitOfflineAudioContext) {
      showToast("Этот браузер не умеет экспорт WAV.");
      return;
    }
    const signature = stateSignature();
    renderingWav = true;
    el.wavBtn.disabled = true;
    el.wavBtn.setAttribute("aria-busy", "true");
    el.wavLabel.textContent = "РЕНДЕР…";
    invalidateWav();
    el.wavLabel.textContent = "РЕНДЕР…";
    showToast("Собираю " + WAV_BARS + " тактов в WAV…");
    try {
      const snapshot = state;
      const blob = await renderWavBlob();
      if (stateSignature() !== signature) {
        showToast("Паттерн изменился — нажми WAV ещё раз.");
        return;
      }
      wavUrl = window.URL.createObjectURL(blob);
      wavSignature = signature;
      const name = (Engine.PRESETS[snapshot.preset] ? snapshot.preset : "custom") + "-" + snapshot.bpm + "bpm";
      wavName = "neon-breaks-" + name + "-" + WAV_BARS + "bars.wav";
      el.wavBtn.classList.add("is-ready");
      el.wavLabel.textContent = "СКАЧАТЬ";
      showToast("Готово! Нажми «Скачать» — файл " + wavName);
    } catch (_) {
      showToast("Не удалось собрать WAV — попробуй ещё раз.");
      el.wavLabel.textContent = "WAV";
    } finally {
      renderingWav = false;
      el.wavBtn.disabled = false;
      el.wavBtn.removeAttribute("aria-busy");
      if (!wavUrl) {
        el.wavLabel.textContent = "WAV";
        el.wavBtn.classList.remove("is-ready");
      }
    }
  }

  /* ---------- single-file download ---------- */

  function downloadSelf() {
    const clone = document.documentElement.cloneNode(true);
    for (const node of clone.querySelectorAll("#laneList, #ruler, #presetList")) node.replaceChildren();
    for (const node of clone.querySelectorAll("dialog[open]")) node.removeAttribute("open");
    for (const node of clone.querySelectorAll(".transport")) node.classList.remove("is-compact");
    for (const node of clone.querySelectorAll("#toast")) {
      node.classList.remove("is-visible");
      node.textContent = "";
    }
    for (const node of clone.querySelectorAll("#playBtn")) {
      node.classList.remove("is-playing");
      node.setAttribute("aria-pressed", "false");
    }
    const html = "<!doctype html>\n" + clone.outerHTML;
    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    const url = window.URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "neon-breaks.html";
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => window.URL.revokeObjectURL(url), 4000);
    showToast("Файл сохраняется на устройство");
    buzz(14);
  }

  /* ---------- install ---------- */

  function isStandalone() {
    try {
      return (
        window.matchMedia("(display-mode: standalone)").matches ||
        window.navigator.standalone === true
      );
    } catch (_) {
      return false;
    }
  }

  function installDismissed() {
    try {
      return localStorage.getItem(INSTALL_DISMISS_KEY) === "1";
    } catch (_) {
      return false;
    }
  }

  function hideInstallCta() {
    const cta = $("#installCta");
    if (cta) cta.hidden = true;
  }

  function revealInstallCta() {
    const cta = $("#installCta");
    if (!cta) return;
    if (isStandalone() || installDismissed()) {
      cta.hidden = true;
      return;
    }
    cta.hidden = false;
    cta.classList.add("is-fresh");
    window.setTimeout(() => cta.classList.remove("is-fresh"), 6200);
  }

  function openInstallDialog() {
    const dialog = $("#installDialog");
    if (typeof dialog.showModal === "function") dialog.showModal();
    else showToast("Safari: Поделиться → На экран Домой · Android: меню → Установить");
  }

  async function handleInstall() {
    if (!installPrompt) {
      openInstallDialog();
      return;
    }
    const prompt = installPrompt;
    installPrompt = null;
    try {
      await prompt.prompt();
      const choice = await prompt.userChoice;
      const accepted = choice && choice.outcome === "accepted";
      if (accepted) hideInstallCta();
      showToast(accepted ? "NEON BREAKS устанавливается" : "Можно установить позже");
    } catch (_) {
      openInstallDialog();
    }
  }

  /* ---------- events ---------- */

  function onGridPointerDown(event) {
    const cell = event.target.closest ? event.target.closest(".step--note") : null;
    if (!cell) return;
    clearLongPress();
    longPressCell = cell;
    longPressPoint = { x: event.clientX, y: event.clientY };
    suppressClick = false;
    longPressTimer = window.setTimeout(() => {
      longPressTimer = null;
      if (!longPressCell) return;
      suppressClick = true;
      cycleNoteStep(longPressCell.dataset.lane, Number(longPressCell.dataset.step));
      longPressCell.classList.add("is-sizzling");
      window.setTimeout(() => longPressCell && longPressCell.classList.remove("is-sizzling"), 180);
    }, 430);
  }

  function clearLongPress() {
    if (longPressTimer !== null) {
      window.clearTimeout(longPressTimer);
      longPressTimer = null;
    }
    if (longPressCell) longPressCell.classList.remove("is-sizzling");
    longPressCell = null;
  }

  function onGridPointerMove(event) {
    if (!longPressPoint || longPressTimer === null) return;
    const dx = event.clientX - longPressPoint.x;
    const dy = event.clientY - longPressPoint.y;
    if (dx * dx + dy * dy > 220) clearLongPress();
  }

  function onGridClick(event) {
    const target = event.target.closest ? event.target.closest("button") : null;
    if (!target) return;
    if (target.dataset.audition) {
      audition(target.dataset.audition);
      return;
    }
    if (!target.classList.contains("step")) return;
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    toggleStep(target.dataset.lane, Number(target.dataset.step));
  }

  function bind() {
    el.playBtn.addEventListener("pointerdown", primeAudioFromGesture, { passive: true });
    el.playBtn.addEventListener("click", () => (playing ? stopPlayback() : startPlayback()));
    el.laneList.addEventListener("pointerdown", (event) => {
      if (event.target.closest && event.target.closest("[data-audition]")) primeAudioFromGesture();
    }, { passive: true });
    window.addEventListener("scroll", () => {
      el.transport.classList.toggle("is-compact", window.scrollY > 150);
    }, { passive: true });
    $("#bpmRange").addEventListener("input", (event) => setBpm(event.currentTarget.value));
    $("#bpmDown").addEventListener("click", () => setBpm(state.bpm - 1));
    $("#bpmUp").addEventListener("click", () => setBpm(state.bpm + 1));
    $("#tapBtn").addEventListener("click", tapTempo);

    for (const id of ["cutoffRange", "detuneRange", "driveRange", "delayRange", "spaceRange", "swingRange", "masterRange"]) {
      document.getElementById(id).addEventListener("input", onMacroInput);
    }

    el.presetList.addEventListener("click", (event) => {
      const chip = event.target.closest("[data-preset]");
      if (chip) choosePreset(chip.dataset.preset);
    });

    document.querySelectorAll("[data-bank]").forEach((button) => {
      button.addEventListener("click", () => {
        if (state.bank === button.dataset.bank) return;
        state = { ...state, bank: button.dataset.bank };
        shownStep = -1;
        shownBank = null;
        paintBankSwitch();
        paintGrid();
        queueSave();
        buzz(8);
      });
    });

    $("#chainBtn").addEventListener("click", () => {
      state = { ...state, chain: !state.chain };
      paintBankSwitch();
      queueSave();
      showToast(state.chain ? "Паттерны играют по кругу: A → B" : "Повторяется только паттерн " + state.bank.toUpperCase());
    });

    el.laneList.addEventListener("pointerdown", onGridPointerDown);
    el.laneList.addEventListener("pointermove", onGridPointerMove);
    el.laneList.addEventListener("pointerup", clearLongPress);
    el.laneList.addEventListener("pointercancel", clearLongPress);
    el.laneList.addEventListener("pointerleave", clearLongPress);
    el.laneList.addEventListener("click", onGridClick);
    el.laneList.addEventListener("contextmenu", (event) => {
      if (event.target.closest && event.target.closest(".step")) event.preventDefault();
    });

    $("#randomBtn").addEventListener("click", randomize);
    $("#undoBtn").addEventListener("click", undo);
    $("#clearBtn").addEventListener("click", clearBank);
    el.wavBtn.addEventListener("click", handleWav);
    $("#installBtn").addEventListener("click", handleInstall);
    document.querySelectorAll("[data-download-self]").forEach((button) => {
      button.addEventListener("click", downloadSelf);
    });

    const ctaButton = $("#installCtaBtn");
    if (ctaButton) ctaButton.addEventListener("click", handleInstall);
    const ctaClose = $("#installCtaClose");
    if (ctaClose) {
      ctaClose.addEventListener("click", () => {
        try {
          localStorage.setItem(INSTALL_DISMISS_KEY, "1");
        } catch (_) {}
        hideInstallCta();
      });
    }

    const dialog = $("#installDialog");
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) dialog.close();
    });

    window.addEventListener("beforeinstallprompt", (event) => {
      event.preventDefault();
      installPrompt = event;
      revealInstallCta();
    });
    window.addEventListener("appinstalled", () => {
      hideInstallCta();
      showToast("NEON BREAKS добавлен на главный экран");
    });

    window.addEventListener("pagehide", saveNow);
    document.addEventListener("visibilitychange", () => {
      if (document.hidden && playing) stopPlayback();
    });
    window.addEventListener("resize", () => {
      if (!playing) drawScopeIdle();
    });

    document.addEventListener("keydown", (event) => {
      if (event.target && /INPUT|TEXTAREA|SELECT|BUTTON/.test(event.target.tagName)) return;
      if (event.code === "Space") {
        event.preventDefault();
        playing ? stopPlayback() : startPlayback();
      } else if (event.code === "ArrowUp") {
        event.preventDefault();
        setBpm(state.bpm + (event.shiftKey ? 5 : 1));
      } else if (event.code === "ArrowDown") {
        event.preventDefault();
        setBpm(state.bpm - (event.shiftKey ? 5 : 1));
      } else if (event.code === "KeyA" || event.code === "KeyB") {
        const bankId = event.code === "KeyA" ? "a" : "b";
        document.querySelector('[data-bank="' + bankId + '"]').click();
      }
    });
  }

  /* ---------- boot ---------- */

  renderPresets();
  renderRuler();
  buildGrid();
  paintAll();
  paintPlaybackUI();
  drawScopeIdle();
  el.undoBtn.disabled = true;
  setSaveStatus("", STORAGE.restored ? "СОХРАНЕНО" : "ГОТОВО");
  bind();
  revealInstallCta();
})();
