/* boot · routing · websocket glue · status chrome */

import { api, link } from './api.js';
import { state, emit, on, toast, wireModal, escapeHtml } from './store.js';
import { voice, player, bytesToB64 } from './audio.js';
import * as V from './views.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => document.querySelectorAll(s);

state.repoUrl = 'https://github.com/Nischith7102005/ai_voice_chat';

/* ═══════════════════ routing ═══════════════════ */

const nav = { go, openConvo, refreshConvos, refreshSystem };

function go(view) {
  if (!['chat', 'models', 'setup', 'settings'].includes(view)) view = 'chat';
  if (state.view === view) return;
  state.view = view;
  $$('.view').forEach((v) => v.classList.add('hidden'));
  $(`#view-${view}`).classList.remove('hidden');
  $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.nav === view));
  if (location.hash !== `#${view}`) location.hash = view;
  renderCurrent();
  V.restoreFocus();
}

function renderCurrent() {
  if (state.view === 'setup') V.renderSetup();
  else if (state.view === 'models') V.renderModels();
  else if (state.view === 'settings') V.renderSettings();
  else if (state.view === 'chat') { V.renderChatHead(); V.renderConvoList(); }
}

async function refreshConvos() {
  try {
    state.convos = await api('/api/conversations');
  } catch (_) { state.convos = []; }
  V.renderConvoList();
  V.renderChatHead();
}

async function openConvo(id) {
  if (state.activeId !== id) link.send({ type: 'cancel' });
  state.activeId = id;
  state.streamConvo = null;
  if (!id) {
    state.messages = [];
    V.clearTranscript();
    V.renderChatHead();
    V.renderConvoList();
    go('chat');
    return;
  }
  try {
    const data = await api(`/api/conversations/${id}`);
    state.messages = data.messages;
  } catch (_) { state.messages = []; }
  V.renderMessages();
  V.renderChatHead();
  V.renderConvoList();
  go('chat');
}

/* ═══════════════════ system refresh ═══════════════════ */

function runningIds(sys) {
  return (sys?.downloads || [])
    .filter((j) => j.status === 'running')
    .map((j) => j.id).sort().join('|');
}

async function autoSelect(sys) {
  const s = sys.settings;
  const patch = {};
  if (sys.ollama.connected && !s.ollama_model && (sys.ollama.models || []).length) {
    patch.ollama_model = sys.ollama.models[0];
  }
  if (!s.stt_model) {
    const inst = (sys.stt.catalog || []).filter((m) => m.installed);
    if (inst.length) patch.stt_model = inst[0].id;
  }
  if (!s.tts_voice) {
    const inst = (sys.tts.catalog || []).filter((v) => v.installed);
    if (inst.length) {
      const preferred = inst.find((v) => v.id === sys.tts.default_voice);
      patch.tts_voice = (preferred || inst[0]).id;
    }
  }
  if (Object.keys(patch).length) {
    const next = await api('/api/settings', { method: 'PUT', body: patch }).catch(() => null);
    if (next) { state.settings = next; sys.settings = next; }
  }
}

async function refreshSystem(force = false) {
  const prevRun = runningIds(state.sys);
  const prevJobs = new Map((state.sys?.downloads || []).map((j) => [j.id, j.status]));
  let sys;
  try {
    sys = await api('/api/system');
  } catch (_) { return; }
  state.sys = sys;
  state.settings = sys.settings;
  state.downloading = runningIds(sys) !== '';

  await autoSelect(sys);
  updateChips();
  V.updateProgress();

  const nowRun = runningIds(sys);
  if (force || nowRun !== prevRun) {
    renderCurrent();
    V.restoreFocus();
  }

  for (const j of sys.downloads || []) {
    const was = prevJobs.get(j.id);
    if (was === 'running' && j.status === 'done') {
      toast(`✓ INSTALLED — ${escapeHtml(j.target.toUpperCase())}`);
      emit('installed', j);
    } else if (was === 'running' && j.status === 'error') {
      toast(`DOWNLOAD FAILED — ${escapeHtml(j.error || j.target)}`, 'err', 6000);
    }
  }
}

/* ═══════════════════ status chrome ═══════════════════ */

function setChip(id, cls, label, val) {
  const el = $(id);
  el.className = `chip ${cls}`;
  el.innerHTML = `<i></i> ${label} <b>${escapeHtml(val)}</b>`;
}

function updateChips() {
  const sys = state.sys;
  if (!sys) return;
  const o = sys.ollama || {};
  if (o.connected) setChip('#chip-ollama', 'ok', 'OLLAMA', `${(o.models || []).length} MODELS`);
  else setChip('#chip-ollama', 'bad', 'OLLAMA', 'DOWN');

  if (sys.stt.ready) {
    const m = (sys.stt.catalog || []).find((x) => x.id === sys.stt.selected);
    setChip('#chip-stt', 'ok', 'EARS', m ? m.label : 'READY');
  } else setChip('#chip-stt', 'warn', 'EARS', 'SETUP');

  if (sys.tts.ready) {
    const v = (sys.tts.catalog || []).find((x) => x.id === sys.tts.selected);
    setChip('#chip-tts', 'ok', 'VOICE', v ? v.name : 'READY');
  } else setChip('#chip-tts', 'warn', 'VOICE', 'SETUP');

  updateStateUi();
}

function updateStateUi() {
  const micOn = voice.state !== 'off';
  const rec = voice.state === 'rec';
  const speaking = player.playing;
  const thinking = state.serverState === 'thinking';

  const mic = $('#btn-mic');
  mic.classList.toggle('live', micOn && !rec);
  mic.classList.toggle('rec', rec);
  mic.querySelector('.mic-label').textContent = rec ? 'REC' : micOn ? 'LIVE' : 'MIC';

  if (micOn) setChip('#chip-mic', rec ? 'bad' : 'ok', 'MIC', rec ? 'REC' : 'ON');
  else setChip('#chip-mic', '', 'MIC', 'OFF');

  const st = $('#chip-state');
  let text = 'IDLE_', live = false;
  if (thinking) { text = 'PROCESSING…'; live = true; }
  else if (rec) { text = '● RECORDING'; live = true; }
  else if (speaking) { text = '► SPEAKING'; live = true; }
  else if (micOn) { text = 'LISTENING_'; }
  st.className = `chip chip-state${live ? ' live' : ''}`;
  st.textContent = text;

  const vs = $('#voice-state');
  vs.classList.toggle('on', micOn && !thinking);
  vs.classList.toggle('hot', rec || thinking);
  if (!micOn) vs.textContent = 'MIC OFFLINE — CLICK ● MIC TO START';
  else if (rec) vs.textContent = '● CAPTURING — SPEAK NATURALLY';
  else if (thinking) vs.textContent = '◼ THINKING — DRAINING THE BRAIN…';
  else if (speaking) vs.textContent = '► SPEAKING — TALK OVER IT TO INTERRUPT';
  else if (state.settings?.listen_mode === 'hold') vs.textContent = '○ READY — HOLD SPACE TO TALK';
  else vs.textContent = '○ LISTENING — SAY SOMETHING ANY TIME';

  $('#hint-mode').textContent =
    `MODE: ${(state.settings?.listen_mode || 'continuous').toUpperCase()} LISTEN`;
}

/* ═══════════════════ websocket ═══════════════════ */

function wireWs() {
  link.on('_open', () => { updateChips(); });
  link.on('_close', () => toast('LINK DROPPED — RECONNECTING…', 'err', 2500));

  link.on('status', (m) => {
    state.serverState = m.state || 'idle';
    updateStateUi();
  });

  link.on('user_msg', (m) => {
    if (m.convo_id && m.convo_id !== state.activeId) {
      state.activeId = m.convo_id;
      refreshConvos();
    }
    state.streamConvo = m.convo_id;
    V.appendUserMsg(m.text, m.id);
    V.renderChatHead();
  });

  link.on('assistant_delta', (m) => {
    // drop in-flight tokens that belong to a session we switched away from
    if (state.streamConvo !== state.activeId) return;
    V.appendAssistantDelta(m.text);
  });

  link.on('assistant_msg', (m) => {
    const mine = !m.convo_id || m.convo_id === state.activeId;
    if (mine) {
      V.finalizeAssistant(m.text, { cancelled: m.cancelled, id: m.id });
    } else {
      state.streamingEl = null;
      state.streamingText = '';
    }
    state.streamConvo = null;
    refreshConvos();
  });

  link.on('audio', (m) => { player.playB64(m.wav_b64).catch(() => {}); });

  link.on('audio_end', () => { /* queue drains naturally */ });

  link.on('error', (m) => toast(escapeHtml(m.message || 'unknown error'), 'err', 5500));

  link.on('turn_end', () => {
    state.serverState = 'idle';
    updateStateUi();
  });
}

/* ═══════════════════ voice wiring ═══════════════════ */

function applyVoiceCfg() {
  const s = state.settings || {};
  voice.setConfig({
    silenceMs: Number(s.vad_silence_ms) || 700,
    threshold: Number(s.vad_threshold) || 2.5,
  });
}

function wireVoice() {
  applyVoiceCfg();
  on('settings', applyVoiceCfg);

  voice.handlers.onState = () => updateStateUi();
  voice.handlers.onUtterance = (bytes) => {
    link.send({
      type: 'audio',
      wav_b64: bytesToB64(bytes),
      convo_id: state.activeId || '',
    });
  };
  voice.handlers.onBargeIn = () => link.send({ type: 'cancel' });
  voice.handlers.onError = (msg) => toast(escapeHtml(msg), 'err', 6000);

  player.onStarted = () => updateStateUi();
  player.onDrained = () => { voice.setCooldown(500); updateStateUi(); };

  $('#btn-mic').addEventListener('click', async () => {
    if (voice.state === 'off') {
      player.ensure();               // resume audio context inside the gesture
      applyVoiceCfg();
      try { await voice.start(); } catch (_) { /* toast from handler */ }
    } else {
      voice.stop();
    }
    updateStateUi();
  });
}

/* ═══════════════════ composer ═══════════════════ */

function isTyping(el) {
  if (!el) return false;
  const tag = (el.tagName || '').toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || el.isContentEditable;
}

function wireComposer() {
  const input = $('#input');
  const autosize = () => {
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 130)}px`;
  };
  input.addEventListener('input', autosize);

  const sendText = () => {
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    autosize();
    if (player.playing) player.stopAll();
    link.send({ type: 'text', text, convo_id: state.activeId || '' });
  };

  $('#btn-send').addEventListener('click', sendText);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendText(); }
  });

  /* push-to-talk in HOLD mode */
  window.addEventListener('keydown', async (e) => {
    if (e.code !== 'Space' || isTyping(e.target)) return;
    if ((state.settings?.listen_mode || 'continuous') !== 'hold') return;
    e.preventDefault();
    if (e.repeat) return;
    if (voice.state === 'off') {
      player.ensure();
      applyVoiceCfg();
      try { await voice.start(); } catch (_) { return; }
      updateStateUi();
    }
    voice.beginHold();
    updateStateUi();
  });
  window.addEventListener('keyup', (e) => {
    if (e.code !== 'Space') return;
    voice.endHold();
  });
}

/* ═══════════════════ chrome (tabs / sessions / hash) ═══════════════════ */

function wireChrome() {
  $$('.tab').forEach((t) => t.addEventListener('click', () => go(t.dataset.nav)));
  $('.brand').addEventListener('click', (e) => { e.preventDefault(); go('chat'); });

  $('#btn-new').addEventListener('click', async () => {
    try {
      const convo = await api('/api/conversations', { method: 'POST', body: {} });
      await refreshConvos();
      await openConvo(convo.id);
      $('#input').focus();
    } catch (e) { V.toastErr(e); }
  });

  $('#btn-delete').addEventListener('click', async () => {
    if (!state.activeId) return;
    const convo = state.convos.find((c) => c.id === state.activeId);
    const { confirmModal } = await import('./store.js');
    const ok = await confirmModal('DELETE SESSION',
      `PERMANENTLY DELETE <b class="lime">${escapeHtml(convo ? convo.title : 'this session')}</b> AND ITS MESSAGES?`,
      'DELETE');
    if (!ok) return;
    link.send({ type: 'cancel' });
    await api(`/api/conversations/${state.activeId}`, { method: 'DELETE' }).catch(() => {});
    await refreshConvos();
    await openConvo(state.convos[0]?.id || null);
    toast('SESSION DELETED', 'warn');
  });

  window.addEventListener('hashchange', () => {
    const v = location.hash.replace('#', '');
    if (v && v !== state.view) go(v);
  });
}

/* ═══════════════════ meter / clock / ticker ═══════════════════ */

function startMeter() {
  const canvas = $('#meter');
  const ctx2d = canvas.getContext('2d');
  const bars = 56;
  let raf = 0;

  const draw = () => {
    raf = requestAnimationFrame(draw);
    const w = canvas.clientWidth || 200;
    const h = 34;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(w * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx2d.clearRect(0, 0, w, h);

    if (voice.state === 'off' || !voice.analyser) {
      ctx2d.fillStyle = '#1d1d23';
      ctx2d.fillRect(0, h / 2 - 1, w, 2);
      return;
    }

    const analyser = voice.analyser;
    const data = new Uint8Array(analyser.frequencyBinCount);
    analyser.getByteFrequencyData(data);

    const gap = 2;
    const bw = Math.max(2, (w - gap * (bars - 1)) / bars);
    const rec = voice.state === 'rec';
    for (let i = 0; i < bars; i++) {
      const idx = Math.floor((i / bars) * data.length * 0.7);
      const v = data[idx] / 255;
      const bh = Math.max(2, v * v * h * 1.4);
      ctx2d.fillStyle = rec ? '#ff4b4b' : (player.playing ? '#8fba00' : '#c8ff00');
      ctx2d.globalAlpha = 0.25 + v * 0.75;
      ctx2d.fillRect(i * (bw + gap), (h - bh) / 2, bw, bh);
    }
    ctx2d.globalAlpha = 1;
  };
  raf = requestAnimationFrame(draw);
}

function startClock() {
  const tick = () => {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    $('#clock').textContent = `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
  };
  tick();
  setInterval(tick, 1000);
}

function buildTicker() {
  const items = [
    'SYSTEM OPERATIONAL_', 'OFFLINE-FIRST VOICE AI', 'NO CLOUD · NO ACCOUNT',
    'YOUR MODELS · YOUR CHAT LOG', 'BARGE-IN READY', 'OLLAMA BRAIN · PIPER VOICE · WHISPER EARS',
    'ACCESS GRANTED_', 'DATA STAYS ON THIS MACHINE',
  ];
  const html = items.map((t, i) =>
    `<span class="${i % 3 === 2 ? 'ghost' : ''}">◆ ${escapeHtml(t)}</span>`).join('');
  $('#ticker-track').innerHTML = html + html;   // duplicated for seamless loop
}

/* ═══════════════════ polling ═══════════════════ */

let lastFullAt = 0;
function startPolling() {
  setInterval(async () => {
    const running = (state.sys?.downloads || []).some((j) => j.status === 'running');
    if (running || Date.now() - lastFullAt > 12000) {
      lastFullAt = Date.now();
      await refreshSystem(false);
    }
  }, 1400);
}

/* ═══════════════════ boot ═══════════════════ */

async function boot() {
  wireModal();
  buildTicker();
  startClock();
  startMeter();

  $('#source-link').href = state.repoUrl;
  wireChrome();
  wireComposer();
  wireVoice();
  wireWs();
  V.wireViewActions(nav, refreshSystem);

  try {
    state.sys = await api('/api/system');
  } catch (e) {
    toast('SERVER NOT RESPONDING — RELOAD?', 'err', 10000);
    return;
  }
  state.settings = state.sys.settings;
  if (state.sys.test_mode) $('#chip-test').classList.remove('hidden');

  await autoSelect(state.sys);
  await refreshConvos();

  const hash = location.hash.replace('#', '');
  const startView = hash || (state.settings.setup_done ? 'chat' : 'setup');
  state.view = null;
  go(startView);
  if (!hash && startView === 'setup') V.renderSetup();

  link.connect();
  updateChips();
  updateStateUi();
  startPolling();

  /* restore the last active session on reopen */
  if (state.view === 'chat' && state.convos.length && !state.activeId) {
    await openConvo(state.convos[0].id);
  }
}

boot();
