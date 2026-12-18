/* mic capture + adaptive VAD + WAV encode + gapless TTS player
   the "human-like" half of the pipeline:
     · continuous listening with noise-floor tracking
     · silence hangover ends an utterance (configurable ms)
     · speaking over the reply = barge-in (cancels server turn)
     · TTS chunks scheduled back-to-back for gapless playback        */

/* ───────────────────────── utils ───────────────────────── */

export function bytesToB64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

export function b64ToBytes(b64) {
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return arr;
}

function writeStr(dv, off, s) {
  for (let i = 0; i < s.length; i++) dv.setUint8(off + i, s.charCodeAt(i));
}

/** concat Float32 chunks → 16-bit mono 16 kHz WAV (Uint8Array) */
export async function encodeWav16(chunks, rate) {
  let len = 0;
  for (const c of chunks) len += c.length;
  if (!len) return null;
  let mono = new Float32Array(len);
  let off = 0;
  for (const c of chunks) { mono.set(c, off); off += c.length; }

  if (Math.abs(rate - 16000) > 1) {
    const frames = Math.max(1, Math.ceil((len * 16000) / rate));
    const octx = new OfflineAudioContext(1, frames, 16000);
    const buf = octx.createBuffer(1, len, rate);
    buf.copyToChannel(mono, 0);
    const src = octx.createBufferSource();
    src.buffer = buf;
    src.connect(octx.destination);
    src.start();
    const rendered = await octx.startRendering();
    mono = rendered.getChannelData(0);
  }

  const n = mono.length;
  const wav = new ArrayBuffer(44 + n * 2);
  const dv = new DataView(wav);
  writeStr(dv, 0, 'RIFF');
  dv.setUint32(4, 36 + n * 2, true);
  writeStr(dv, 8, 'WAVE');
  writeStr(dv, 12, 'fmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true);          // PCM
  dv.setUint16(22, 1, true);          // mono
  dv.setUint32(24, 16000, true);      // sample rate
  dv.setUint32(28, 32000, true);      // byte rate
  dv.setUint16(32, 2, true);          // block align
  dv.setUint16(34, 16, true);         // bits
  writeStr(dv, 36, 'data');
  dv.setUint32(40, n * 2, true);
  let idx = 44;
  for (let i = 0; i < n; i++) {
    const s = Math.max(-1, Math.min(1, mono[i]));
    dv.setInt16(idx, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    idx += 2;
  }
  return new Uint8Array(wav);
}

/* ───────────────────────── player ──────────────────────── */

export const player = {
  ctx: null,
  sources: new Set(),
  nextTime: 0,
  onStarted: null,
  onDrained: null,

  get playing() { return this.sources.size > 0; },

  ensure() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC();
    }
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    return this.ctx;
  },

  async playB64(b64) {
    const ctx = this.ensure();
    const bytes = b64ToBytes(b64);
    let audioBuf;
    try {
      audioBuf = await ctx.decodeAudioData(bytes.buffer);
    } catch (e) {
      console.error('decode failed', e);
      return;
    }
    const src = ctx.createBufferSource();
    src.buffer = audioBuf;
    src.connect(ctx.destination);
    const now = ctx.currentTime;
    if (this.nextTime < now + 0.02) this.nextTime = now + 0.04;
    src.start(this.nextTime);
    this.nextTime += audioBuf.duration;
    const first = this.sources.size === 0;
    this.sources.add(src);
    if (first && this.onStarted) this.onStarted();
    src.onended = () => {
      this.sources.delete(src);
      if (this.sources.size === 0) {
        this.nextTime = 0;
        if (this.onDrained) this.onDrained();
      }
    };
  },

  stopAll() {
    for (const s of this.sources) {
      try { s.onended = null; s.stop(); } catch (_) { /* already stopped */ }
    }
    const had = this.sources.size > 0;
    this.sources.clear();
    this.nextTime = 0;
    return had;
  },
};

/* ───────────────────── voice capture ───────────────────── */

export const voice = {
  state: 'off',           // off | live | rec
  ctx: null,
  analyser: null,
  processor: null,
  stream: null,
  source: null,

  cfg: { silenceMs: 700, threshold: 2.5 },

  handlers: {
    onState: null,        // (state) => void
    onLevel: null,        // (rms) => void
    onUtterance: null,    // (wavBytes: Uint8Array) => void
    onBargeIn: null,      // () => void
    onError: null,        // (msg) => void
  },

  _chunks: [],
  _rate: 48000,
  _floor: 0.01,
  _aboveSince: 0,
  _silenceSince: 0,
  _recSince: 0,
  _rec: false,
  _hold: false,
  _cooldownUntil: 0,

  setConfig(cfg) { Object.assign(this.cfg, cfg); },

  setCooldown(ms) { this._cooldownUntil = performance.now() + ms; },

  async start() {
    if (this.state !== 'off') return;
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
      });
    } catch (err) {
      const msg = /denied|NotAllowed/i.test(String(err))
        ? 'MIC BLOCKED — allow microphone access for localhost, then retry.'
        : `MIC ERROR — ${err.name || err.message}`;
      if (this.handlers.onError) this.handlers.onError(msg);
      throw err;
    }

    const ctx = player.ensure();
    this.ctx = ctx;
    this.source = ctx.createMediaStreamSource(this.stream);
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.processor = ctx.createScriptProcessor(4096, 1, 1);
    this.source.connect(this.analyser);
    this.source.connect(this.processor);
    this.processor.connect(ctx.destination);   // pull; we leave output silent

    this._rate = ctx.sampleRate;
    this._floor = 0.01;
    this._rec = false;
    this._chunks = [];
    this._aboveSince = 0;

    this.processor.onaudioprocess = (e) => this._frame(e);
    this.state = 'live';
    if (this.handlers.onState) this.handlers.onState('live');
  },

  stop() {
    if (this.state === 'off') return;
    this._rec = false;
    this._hold = false;
    this._chunks = [];
    try {
      if (this.processor) this.processor.onaudioprocess = null;
      if (this.source) this.source.disconnect();
      if (this.analyser) this.analyser.disconnect();
      if (this.processor) this.processor.disconnect();
    } catch (_) { /* noop */ }
    if (this.stream) {
      for (const t of this.stream.getTracks()) t.stop();
      this.stream = null;
    }
    this.source = this.analyser = this.processor = null;
    this.state = 'off';
    if (this.handlers.onState) this.handlers.onState('off');
  },

  /* push-to-talk */
  beginHold() {
    if (this.state === 'off') return;
    if (player.playing) {
      player.stopAll();
      if (this.handlers.onBargeIn) this.handlers.onBargeIn();
    }
    if (this._rec) return;
    this._hold = true;
    this._startRec();
  },

  endHold() {
    if (!this._hold) return;
    this._hold = false;
    if (this._rec) this._finishRec();
  },

  _startRec() {
    this._rec = true;
    this._chunks = [];
    this._recSince = performance.now();
    this._silenceSince = 0;
    this._aboveSince = 0;
    this.state = 'rec';
    if (this.handlers.onState) this.handlers.onState('rec');
  },

  async _finishRec() {
    this._rec = false;
    this._hold = false;
    this.state = 'live';
    if (this.handlers.onState) this.handlers.onState('live');
    const chunks = this._chunks;
    this._chunks = [];
    const dur = chunks.reduce((a, c) => a + c.length, 0) / this._rate;
    if (dur < 0.28) return;               // too short — noise click
    this._cooldownUntil = performance.now() + 350; // avoid hearing ourselves
    try {
      const wav = await encodeWav16(chunks, this._rate);
      if (wav && this.handlers.onUtterance) this.handlers.onUtterance(wav);
    } catch (err) {
      if (this.handlers.onError) this.handlers.onError(`AUDIO ENCODE FAILED — ${err}`);
    }
  },

  _frame(e) {
    if (!this._rec && performance.now() < this._cooldownUntil) {
      // still track the floor so thresholds stay warm
    }
    const input = e.inputBuffer.getChannelData(0);

    let sum = 0;
    for (let i = 0; i < input.length; i++) sum += input[i] * input[i];
    const rms = Math.sqrt(sum / input.length);
    if (this.handlers.onLevel) this.handlers.onLevel(rms);

    // adaptive noise floor: falls fast on silence, creeps up slowly
    if (rms < this._floor) this._floor = this._floor * 0.995 + rms * 0.005;
    else this._floor = this._floor * 0.9995 + rms * 0.0005;

    const now = performance.now();
    const cooling = now < this._cooldownUntil;
    if (this.state === 'off') return;

    const playing = player.playing;
    const mult = this.cfg.threshold * (playing ? 1.8 : 1);
    const thr = Math.max(0.011, this._floor * mult);
    const speech = rms > thr && rms > 0.008;

    if (!this._rec) {
      if (cooling) { this._aboveSince = 0; return; }
      if (speech) {
        if (!this._aboveSince) this._aboveSince = now;
        if (now - this._aboveSince >= 260) {
          if (playing) {                 // ★ barge-in
            player.stopAll();
            if (this.handlers.onBargeIn) this.handlers.onBargeIn();
          }
          this._startRec();
        }
      } else {
        this._aboveSince = 0;
      }
      return;
    }

    /* recording */
    this._chunks.push(new Float32Array(input));
    if (this._hold) return;              // push-to-talk: end only on release

    if (speech) {
      this._silenceSince = 0;
    } else {
      if (!this._silenceSince) this._silenceSince = now;
      if (now - this._silenceSince >= this.cfg.silenceMs) {
        this._finishRec();
        return;
      }
    }
    if (now - this._recSince > 20000) this._finishRec();  // hard cap
  },
};
