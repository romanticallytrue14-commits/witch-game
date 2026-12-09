/* NEON BREAKS — synthesised drum & bass instruments. No samples, no dependencies.
   The class works with a live AudioContext and with an OfflineAudioContext (WAV export). */
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.NeonAudio = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const Engine = (typeof module === "object" && module.exports)
    ? require("./engine.js")
    : (typeof globalThis !== "undefined" ? globalThis.DnbEngine : null);

  const LANE_TRIM = Object.freeze({
    kick: 0.8,
    snare: 0.6,
    ghost: 0.32,
    hatC: 0.26,
    hatO: 0.2,
    ride: 0.22,
    sub: 0.28,
    reese: 0.22,
    stab: 0.24,
    pad: 0.18
  });
  const REVERB_SEND = Object.freeze({
    kick: 0, snare: 0.3, ghost: 0.15, hatC: 0.06, hatO: 0.12, ride: 0.2,
    sub: 0, reese: 0.05, stab: 0.5, pad: 0.75
  });
  const DELAY_SEND = Object.freeze({
    kick: 0, snare: 0.12, ghost: 0.05, hatC: 0.02, hatO: 0.06, ride: 0.1,
    sub: 0, reese: 0.04, stab: 0.55, pad: 0.18
  });
  const TONAL_LANES = Object.freeze(["sub", "reese", "stab", "pad"]);
  const SIDECHAINED = Object.freeze({ sub: true, reese: true, stab: false, pad: true });

  function levelGain(level) {
    return level >= 2 ? 1 : level === 1 ? 0.52 : 0;
  }

  function midiToFrequency(midi) {
    return 440 * Math.pow(2, (midi - 69) / 12);
  }

  class NeonAudio {
    constructor(context) {
      if (!context || typeof context.createGain !== "function") throw new TypeError("An AudioContext is required.");
      this.context = context;
      this.offline = typeof context.startRendering === "function";
      this.openHat = null;
      this.activeSources = new Set();
      this.macros = { ...Engine.DEFAULT_MACROS };
      this.bpm = 174;
      this.trackSources();
      this.buildGraph();
    }

    /* Track every oscillator/noise source so the transport can silence a bar
       that was already scheduled into the future when the user hits stop. */
    trackSources() {
      const ctx = this.context;
      for (const method of ["createOscillator", "createBufferSource"]) {
        const original = ctx[method];
        if (typeof original !== "function" || original.__neonTracked) continue;
        const audio = this;
        const wrapped = function (...args) {
          const node = original.apply(ctx, args);
          const start = node.start.bind(node);
          node.start = function (when) {
            audio.activeSources.add(node);
            return start(when);
          };
          if (typeof node.addEventListener === "function") {
            node.addEventListener("ended", () => audio.activeSources.delete(node));
          }
          return node;
        };
        wrapped.__neonTracked = true;
        try {
          ctx[method] = wrapped;
        } catch (_) { /* Read-only method on some engines: stopping is best effort. */ }
      }
    }

    panic() {
      const now = this.context.currentTime;
      for (const node of Array.from(this.activeSources)) {
        try { node.stop(now); } catch (_) {}
      }
      this.activeSources.clear();
      this.choke(now);
    }

    buildGraph() {
      const ctx = this.context;
      this.mix = ctx.createGain();
      this.mix.gain.value = 0.8;

      this.drivePre = ctx.createGain();
      this.drivePre.gain.value = 1;
      this.driveShaper = ctx.createWaveShaper();
      this.driveShaper.oversample = "2x";
      this.driveShaper.curve = this.softClipCurve(0.35);
      this.drivePost = ctx.createGain();
      this.drivePost.gain.value = 0.85;

      this.compressor = ctx.createDynamicsCompressor();
      this.compressor.threshold.value = -12;
      this.compressor.knee.value = 18;
      this.compressor.ratio.value = 4;
      this.compressor.attack.value = 0.004;
      this.compressor.release.value = 0.16;

      this.master = ctx.createGain();
      this.master.gain.value = 0.8;

      this.limiter = ctx.createDynamicsCompressor();
      this.limiter.threshold.value = -3.5;
      this.limiter.knee.value = 4;
      this.limiter.ratio.value = 14;
      this.limiter.attack.value = 0.002;
      this.limiter.release.value = 0.12;

      this.mix.connect(this.drivePre);
      this.drivePre.connect(this.driveShaper);
      this.driveShaper.connect(this.drivePost);
      this.drivePost.connect(this.compressor);
      this.gate = ctx.createGain();
      this.gate.gain.value = 1;
      this.compressor.connect(this.gate);
      this.gate.connect(this.master);
      this.master.connect(this.limiter);
      this.limiter.connect(ctx.destination);
      if (!this.offline && typeof ctx.createAnalyser === "function") {
        this.analyser = ctx.createAnalyser();
        this.analyser.fftSize = 1024;
        this.analyser.smoothingTimeConstant = 0.72;
        this.master.connect(this.analyser);
      }

      this.reverb = ctx.createConvolver();
      this.reverb.buffer = this.makeImpulse(1.9, 2.6);
      this.reverbReturn = ctx.createGain();
      this.reverbReturn.gain.value = 0.5;
      this.reverb.connect(this.reverbReturn);
      this.reverbReturn.connect(this.mix);

      this.delay = ctx.createDelay(2);
      this.delay.delayTime.value = 0.26;
      this.delayFilter = ctx.createBiquadFilter();
      this.delayFilter.type = "lowpass";
      this.delayFilter.frequency.value = 2600;
      this.delayFeedback = ctx.createGain();
      this.delayFeedback.gain.value = 0.38;
      this.delayReturn = ctx.createGain();
      this.delayReturn.gain.value = 0.42;
      this.delay.connect(this.delayFilter);
      this.delayFilter.connect(this.delayFeedback);
      this.delayFeedback.connect(this.delay);
      this.delayFilter.connect(this.delayReturn);
      this.delayReturn.connect(this.mix);

      this.duck = ctx.createGain();
      this.duck.gain.value = 1;
      this.duck.connect(this.mix);

      this.lanes = {};
      this.sends = {};
      for (const lane of Engine.LANES) {
        const laneGain = ctx.createGain();
        laneGain.gain.value = LANE_TRIM[lane.id] || 0.5;
        laneGain.connect(SIDECHAINED[lane.id] ? this.duck : this.mix);
        const toReverb = ctx.createGain();
        toReverb.gain.value = (REVERB_SEND[lane.id] || 0) * 0.8;
        laneGain.connect(toReverb);
        toReverb.connect(this.reverb);
        const toDelay = ctx.createGain();
        toDelay.gain.value = DELAY_SEND[lane.id] || 0;
        laneGain.connect(toDelay);
        toDelay.connect(this.delay);
        this.lanes[lane.id] = laneGain;
        this.sends[lane.id] = { reverb: toReverb, delay: toDelay };
      }

      this.noiseBuffer = this.makeNoiseBuffer(2);
      this.applyMacros(this.macros);
    }

    makeNoiseBuffer(seconds) {
      const ctx = this.context;
      const length = Math.max(1, Math.floor(ctx.sampleRate * seconds));
      const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      let last = 0;
      for (let i = 0; i < length; i++) {
        const white = Math.random() * 2 - 1;
        last = (last + white * 0.35) * 0.92;
        data[i] = Math.max(-1, Math.min(1, white * 0.7 + last));
      }
      return buffer;
    }

    makeImpulse(seconds, decay) {
      const ctx = this.context;
      const length = Math.max(1, Math.floor(ctx.sampleRate * seconds));
      const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
      for (let channel = 0; channel < 2; channel++) {
        const data = buffer.getChannelData(channel);
        for (let i = 0; i < length; i++) {
          const t = i / length;
          data[i] = (Math.random() * 2 - 1) * Math.pow(1 - t, decay) * (i < 40 ? 0.2 : 1);
        }
      }
      return buffer;
    }

    softClipCurve(amount) {
      const samples = 1024;
      const curve = new Float32Array(samples);
      const k = 1 + amount * 12;
      for (let i = 0; i < samples; i++) {
        const x = (i / (samples - 1)) * 2 - 1;
        curve[i] = Math.tanh(k * x) / Math.tanh(k);
      }
      return curve;
    }

    applyMacros(macros) {
      this.macros = { ...Engine.DEFAULT_MACROS, ...macros };
      const now = this.context.currentTime;
      const drive = Engine.clamp(this.macros.drive, 0, 100) / 100;
      this.driveShaper.curve = this.softClipCurve(drive * 0.9);
      this.drivePre.gain.setValueAtTime(1 + drive * 0.9, now);
      this.drivePost.gain.setValueAtTime(1 / (1 + drive * 0.55), now);
      const space = Engine.clamp(this.macros.space, 0, 100) / 100;
      this.reverbReturn.gain.setTargetAtTime(0.18 + space * 0.85, now, 0.05);
      const delay = Engine.clamp(this.macros.delay, 0, 100) / 100;
      this.delayReturn.gain.setTargetAtTime(delay * 0.75, now, 0.05);
      this.delayFeedback.gain.setTargetAtTime(0.18 + delay * 0.42, now, 0.05);
    }

    setGate(open) {
      const now = this.context.currentTime;
      const gain = this.gate.gain;
      gain.cancelScheduledValues(now);
      if (open) {
        gain.setValueAtTime(1, now);
        return;
      }
      gain.setValueAtTime(gain.value, now);
      gain.linearRampToValueAtTime(0.0001, now + 0.03);
      this.panic();
    }

    setMaster(value) {
      const now = this.context.currentTime;
      this.master.gain.cancelScheduledValues(now);
      this.master.gain.setTargetAtTime(Engine.clamp(value, 0, 1), now, 0.03);
    }

    setTempo(bpm) {
      this.bpm = Engine.clamp(bpm, Engine.BPM_MIN, Engine.BPM_MAX);
      const now = this.context.currentTime;
      this.delay.delayTime.setTargetAtTime(Engine.stepSeconds(this.bpm) * 3, now, 0.12);
    }

    unlock() {
      const ctx = this.context;
      return Promise.resolve().then(() => {
        if (ctx.state === "running") return true;
        return ctx.resume().then(() => ctx.state === "running");
      });
    }

    sidechain(time, amount) {
      const gain = this.duck.gain;
      const floor = 1 - 0.5 * amount;
      gain.cancelScheduledValues(time);
      gain.setValueAtTime(Math.max(0.3, floor), time);
      gain.linearRampToValueAtTime(1, time + 0.22);
    }

    noise(time, options) {
      const ctx = this.context;
      const source = ctx.createBufferSource();
      source.buffer = this.noiseBuffer;
      source.loop = true;
      const filter = ctx.createBiquadFilter();
      filter.type = options.type || "highpass";
      filter.frequency.setValueAtTime(options.frequency, time);
      filter.Q.setValueAtTime(options.q || 0.7, time);
      const gain = ctx.createGain();
      gain.gain.value = 0;
      source.connect(filter);
      filter.connect(gain);
      return { source, filter, gain };
    }

    metal(time, options) {
      const ctx = this.context;
      const ratios = options.ratios || [205.3, 304.4, 369.6, 522.7, 540, 800];
      const base = options.base || 3.4;
      const bus = ctx.createGain();
      bus.gain.value = 1;
      const band = ctx.createBiquadFilter();
      band.type = "bandpass";
      band.frequency.setValueAtTime(options.band, time);
      band.Q.setValueAtTime(options.q || 0.9, time);
      const high = ctx.createBiquadFilter();
      high.type = "highpass";
      high.frequency.setValueAtTime(options.high || 5200, time);
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, time);
      gain.gain.exponentialRampToValueAtTime(options.level, time + 0.002);
      gain.gain.exponentialRampToValueAtTime(0.0001, time + options.duration);
      for (const ratio of ratios) {
        const osc = ctx.createOscillator();
        osc.type = "square";
        osc.frequency.setValueAtTime(ratio * base, time);
        osc.connect(bus);
        osc.start(time);
        osc.stop(time + options.duration + 0.03);
      }
      bus.connect(band);
      band.connect(high);
      high.connect(gain);
      return { gain, stop: (at) => { try { gain.gain.cancelScheduledValues(at); gain.gain.setTargetAtTime(0.0001, at, 0.01); } catch (_) {} } };
    }

    trigger(laneId, time, level, options) {
      if (!this.lanes[laneId] || levelGain(level) === 0) return;
      const settings = options || {};
      switch (laneId) {
        case "kick": this.kick(time, level); break;
        case "snare": this.snare(time, level); break;
        case "ghost": this.ghost(time, level); break;
        case "hatC": this.hat(time, level, false); break;
        case "hatO": this.hat(time, level, true); break;
        case "ride": this.ride(time, level); break;
        case "sub": this.sub(time, level, settings); break;
        case "reese": this.reese(time, level, settings); break;
        case "stab": this.stab(time, level, settings); break;
        case "pad": this.pad(time, level, settings); break;
      }
    }

    kick(time, level) {
      const ctx = this.context;
      const amp = levelGain(level);
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(178, time);
      osc.frequency.exponentialRampToValueAtTime(52, time + 0.075);
      osc.frequency.exponentialRampToValueAtTime(43, time + 0.26);
      gain.gain.setValueAtTime(0.0001, time);
      gain.gain.exponentialRampToValueAtTime(1.05 * amp, time + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.34);
      osc.connect(gain);
      gain.connect(this.lanes.kick);
      osc.start(time);
      osc.stop(time + 0.36);

      const click = ctx.createOscillator();
      const clickGain = ctx.createGain();
      click.type = "triangle";
      click.frequency.setValueAtTime(1500, time);
      click.frequency.exponentialRampToValueAtTime(240, time + 0.02);
      clickGain.gain.setValueAtTime(0.22 * amp, time);
      clickGain.gain.exponentialRampToValueAtTime(0.0001, time + 0.026);
      click.connect(clickGain);
      clickGain.connect(this.lanes.kick);
      click.start(time);
      click.stop(time + 0.03);

      const noise = this.noise(time, { type: "highpass", frequency: 2400 });
      noise.gain.gain.setValueAtTime(0.18 * amp, time);
      noise.gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.018);
      noise.gain.connect(this.lanes.kick);
      noise.source.start(time);
      noise.source.stop(time + 0.025);

      this.sidechain(time, amp);
    }

    snare(time, level) {
      const ctx = this.context;
      const amp = levelGain(level);
      const noise = this.noise(time, { type: "bandpass", frequency: 1750, q: 0.8 });
      noise.gain.gain.setValueAtTime(0.0001, time);
      noise.gain.gain.exponentialRampToValueAtTime(0.95 * amp, time + 0.003);
      noise.gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.19);
      noise.source.start(time);
      noise.source.stop(time + 0.21);
      noise.gain.connect(this.lanes.snare);

      const tail = this.noise(time, { type: "highpass", frequency: 5200 });
      tail.gain.gain.setValueAtTime(0.0001, time);
      tail.gain.gain.exponentialRampToValueAtTime(0.22 * amp, time + 0.004);
      tail.gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.13);
      tail.source.start(time);
      tail.source.stop(time + 0.15);
      tail.gain.connect(this.lanes.snare);

      for (const [frequency, gainValue, duration] of [[188, 0.42, 0.1], [332, 0.2, 0.07]]) {
        const body = ctx.createOscillator();
        const bodyGain = ctx.createGain();
        body.type = "triangle";
        body.frequency.setValueAtTime(frequency * 1.08, time);
        body.frequency.exponentialRampToValueAtTime(frequency, time + 0.05);
        bodyGain.gain.setValueAtTime(0.0001, time);
        bodyGain.gain.exponentialRampToValueAtTime(gainValue * amp, time + 0.004);
        bodyGain.gain.exponentialRampToValueAtTime(0.0001, time + duration);
        body.connect(bodyGain);
        bodyGain.connect(this.lanes.snare);
        body.start(time);
        body.stop(time + duration + 0.02);
      }
    }

    ghost(time, level) {
      const amp = levelGain(level);
      const noise = this.noise(time, { type: "bandpass", frequency: 3100, q: 1.4 });
      noise.gain.gain.setValueAtTime(0.0001, time);
      noise.gain.gain.exponentialRampToValueAtTime(0.55 * amp, time + 0.002);
      noise.gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.055);
      noise.source.start(time);
      noise.source.stop(time + 0.07);
      noise.gain.connect(this.lanes.ghost);
    }

    hat(time, level, open) {
      const amp = levelGain(level);
      if (!open) this.choke(time);
      const duration = open ? 0.3 : 0.038;
      const voice = this.metal(time, {
        base: open ? 3.35 : 3.9,
        band: open ? 7600 : 9000,
        high: open ? 5600 : 7200,
        q: 0.85,
        level: (open ? 0.5 : 0.62) * amp,
        duration
      });
      voice.gain.connect(this.lanes[open ? "hatO" : "hatC"]);
      const noise = this.noise(time, { type: "highpass", frequency: 8200 });
      noise.gain.gain.setValueAtTime(0.0001, time);
      noise.gain.gain.exponentialRampToValueAtTime((open ? 0.14 : 0.2) * amp, time + 0.002);
      noise.gain.gain.exponentialRampToValueAtTime(0.0001, time + duration);
      noise.source.start(time);
      noise.source.stop(time + duration + 0.02);
      noise.gain.connect(this.lanes[open ? "hatO" : "hatC"]);
      if (open) this.openHat = voice;
    }

    choke(time) {
      if (!this.openHat) return;
      try {
        this.openHat.stop(time);
      } catch (_) {}
      this.openHat = null;
    }

    ride(time, level) {
      const amp = levelGain(level);
      const voice = this.metal(time, {
        base: 2.6,
        band: 5200,
        high: 3400,
        q: 1.1,
        level: 0.42 * amp,
        duration: 0.6
      });
      const panner = this.context.createStereoPanner ? this.context.createStereoPanner() : null;
      if (panner) {
        panner.pan.value = 0.28;
        voice.gain.connect(panner);
        panner.connect(this.lanes.ride);
      } else {
        voice.gain.connect(this.lanes.ride);
      }
    }

    sub(time, level, settings) {
      const ctx = this.context;
      const amp = levelGain(level);
      const midi = Number.isFinite(settings.midi) ? settings.midi : 29;
      const duration = Engine.clamp(Number.isFinite(settings.duration) ? settings.duration : 0.2, 0.06, 1.4);
      const frequency = midiToFrequency(midi);
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(frequency * 1.03, time);
      osc.frequency.exponentialRampToValueAtTime(frequency, time + 0.045);
      gain.gain.setValueAtTime(0.0001, time);
      gain.gain.exponentialRampToValueAtTime(0.95 * amp, time + 0.012);
      gain.gain.setValueAtTime(0.8 * amp, time + Math.max(0.014, duration * 0.7));
      gain.gain.exponentialRampToValueAtTime(0.0001, time + duration + 0.06);
      const shaper = ctx.createWaveShaper();
      shaper.curve = this.softClipCurve(0.25);
      osc.connect(gain);
      gain.connect(shaper);
      shaper.connect(this.lanes.sub);
      osc.start(time);
      osc.stop(time + duration + 0.1);
    }

    reese(time, level, settings) {
      const ctx = this.context;
      const amp = levelGain(level);
      const midi = Number.isFinite(settings.midi) ? settings.midi : 41;
      const duration = Engine.clamp(Number.isFinite(settings.duration) ? settings.duration : 0.35, 0.12, 2.4);
      const frequency = midiToFrequency(midi);
      const cutoff = Engine.clamp(this.macros.reeseCutoff, 120, 6000);
      const detune = Engine.clamp(this.macros.detune, 0, 60);
      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(cutoff * 0.55, time);
      filter.frequency.linearRampToValueAtTime(cutoff * 1.5, time + 0.05);
      filter.frequency.exponentialRampToValueAtTime(Math.max(120, cutoff * 0.75), time + duration);
      filter.Q.setValueAtTime(7.5, time);
      const ampGain = ctx.createGain();
      ampGain.gain.setValueAtTime(0.0001, time);
      ampGain.gain.exponentialRampToValueAtTime(0.62 * amp, time + 0.015);
      ampGain.gain.setValueAtTime(0.55 * amp, time + duration * 0.82);
      ampGain.gain.exponentialRampToValueAtTime(0.0001, time + duration + 0.12);
      filter.connect(ampGain);
      ampGain.connect(this.lanes.reese);

      const shaper = ctx.createWaveShaper();
      shaper.curve = this.softClipCurve(0.3);
      shaper.oversample = "2x";
      ampGain.connect(shaper);
      shaper.connect(this.lanes.reese);

      const lfo = ctx.createOscillator();
      const lfoGain = ctx.createGain();
      lfo.type = "sine";
      lfo.frequency.setValueAtTime(0.32, time);
      lfoGain.gain.setValueAtTime(Math.max(30, cutoff * 0.28), time);
      lfo.connect(lfoGain);
      lfoGain.connect(filter.frequency);
      lfo.start(time);
      lfo.stop(time + duration + 0.2);

      const voices = [
        { detune: -detune, pan: -0.4, gain: 0.5 },
        { detune: -detune * 0.35, pan: 0, gain: 0.65 },
        { detune: detune * 0.35, pan: 0, gain: 0.65 },
        { detune: detune, pan: 0.4, gain: 0.5 }
      ];
      for (const voice of voices) {
        const osc = ctx.createOscillator();
        osc.type = "sawtooth";
        osc.frequency.setValueAtTime(frequency, time);
        osc.detune.setValueAtTime(voice.detune, time);
        const voiceGain = ctx.createGain();
        voiceGain.gain.value = voice.gain;
        const panner = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
        if (panner) {
          panner.pan.value = voice.pan;
          osc.connect(voiceGain);
          voiceGain.connect(panner);
          panner.connect(filter);
        } else {
          osc.connect(voiceGain);
          voiceGain.connect(filter);
        }
        osc.start(time);
        osc.stop(time + duration + 0.2);
      }
    }

    stab(time, level, settings) {
      const ctx = this.context;
      const amp = levelGain(level);
      const midi = Number.isFinite(settings.midi) ? settings.midi : 65;
      const duration = Engine.clamp(Number.isFinite(settings.duration) ? settings.duration : 0.2, 0.06, 0.9);
      const frequency = midiToFrequency(midi);
      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(5200, time);
      filter.frequency.exponentialRampToValueAtTime(900, time + duration * 0.8);
      filter.Q.setValueAtTime(6, time);
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, time);
      gain.gain.exponentialRampToValueAtTime(0.6 * amp, time + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.0001, time + duration + 0.08);
      filter.connect(gain);
      gain.connect(this.lanes.stab);
      for (const ratio of [1, 1.006, 2.003]) {
        const osc = ctx.createOscillator();
        osc.type = "sawtooth";
        osc.frequency.setValueAtTime(frequency * ratio, time);
        osc.connect(filter);
        osc.start(time);
        osc.stop(time + duration + 0.1);
      }
    }

    pad(time, level, settings) {
      const ctx = this.context;
      const amp = levelGain(level);
      const midi = Number.isFinite(settings.midi) ? settings.midi : 53;
      const duration = Engine.clamp(Number.isFinite(settings.duration) ? settings.duration : 1.2, 0.5, 4);
      const root = midiToFrequency(midi);
      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(900, time);
      filter.frequency.linearRampToValueAtTime(2100, time + duration * 0.5);
      filter.frequency.linearRampToValueAtTime(1200, time + duration);
      filter.Q.setValueAtTime(1.4, time);
      const gain = ctx.createGain();
      const attack = Math.min(0.45, duration * 0.35);
      gain.gain.setValueAtTime(0.0001, time);
      gain.gain.linearRampToValueAtTime(0.42 * amp, time + attack);
      gain.gain.setValueAtTime(0.36 * amp, time + duration * 0.7);
      gain.gain.exponentialRampToValueAtTime(0.0001, time + duration + 0.6);
      filter.connect(gain);
      gain.connect(this.lanes.pad);
      for (const interval of [0, 3, 7, 10]) {
        const frequency = root * Math.pow(2, interval / 12);
        for (const detune of [-7, 7]) {
          const osc = ctx.createOscillator();
          osc.type = "sawtooth";
          osc.frequency.setValueAtTime(frequency, time);
          osc.detune.setValueAtTime(detune, time);
          const voiceGain = ctx.createGain();
          voiceGain.gain.value = 0.11;
          const panner = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
          if (panner) {
            panner.pan.value = detune < 0 ? -0.5 : 0.5;
            osc.connect(voiceGain);
            voiceGain.connect(panner);
            panner.connect(filter);
          } else {
            osc.connect(voiceGain);
            voiceGain.connect(filter);
          }
          osc.start(time);
          osc.stop(time + duration + 0.7);
        }
      }
    }

    /* Sequence one bar worth of steps; returns the time of the next bar. */
    playBar(bankId, state, startTime) {
      const bank = Engine.getBank(state, bankId);
      const sixteenth = Engine.stepSeconds(state.bpm);
      const noteSteps = { sub: 1.8, reese: 2.6, stab: 1.1, pad: 15.2 };
      for (let step = 0; step < Engine.STEP_COUNT; step++) {
        const time = startTime + step * sixteenth + Engine.swingOffsetSeconds(state.bpm, state.swing, step);
        for (const lane of Engine.LANES) {
          const level = bank.steps[lane.id][step];
          if (!level) continue;
          if (lane.kind === "drum") {
            this.trigger(lane.id, time, level);
          } else {
            const field = Engine.NOTE_FIELDS[lane.id];
            const note = Engine.NOTE_SCALES[lane.id][bank.notes[field][step]];
            this.trigger(lane.id, time, level, {
              midi: note.midi,
              duration: sixteenth * noteSteps[lane.id]
            });
          }
        }
      }
      return startTime + Engine.barSeconds(state.bpm);
    }

    close() {
      try { this.context.close(); } catch (_) {}
    }
  }

  return Object.freeze({ NeonAudio, midiToFrequency, levelGain, LANE_TRIM, REVERB_SEND, DELAY_SEND, TONAL_LANES });
});
