/* view renderers: chat · models · setup · settings + shared components */

import { api } from './api.js';
import { state, emit, escapeHtml, fmtTime, fmtAgo, toast, confirmModal } from './store.js';

const $ = (s, el = document) => el.querySelector(s);

/* ─────────────────────── helpers ─────────────────────── */

export async function saveSettings(patch) {
  try {
    const next = await api('/api/settings', { method: 'PUT', body: patch });
    state.settings = next;
    if (state.sys) state.sys.settings = next;
    emit('settings', next);
    return next;
  } catch (e) {
    toast(`SAVE FAILED — ${escapeHtml(e.message)}`, 'err');
    return null;
  }
}

export function toastErr(e) {
  toast(escapeHtml(String(e && e.message || e)), 'err');
}

function progressBar(kind, id) {
  const job = (state.sys?.downloads || []).find(
    (j) => j.id === `${kind}:${id}` && j.status === 'running');
  if (!job) return '';
  const pct = job.total ? Math.min(100, Math.round((job.received / job.total) * 100)) : 0;
  const indet = job.total ? '' : ' indet';
  return `
    <div class="progress" data-prog="${kind}:${id}">
      <div class="bar${indet}" style="width:${pct}%"></div>
    </div>
    <div class="progress-label">
      <span>${escapeHtml(job.label || 'downloading…')}</span><span>${pct}%</span>
    </div>`;
}

function isDownloading(kind, id) {
  return (state.sys?.downloads || []).some(
    (j) => j.id === `${kind}:${id}` && j.status === 'running');
}

/* ─────────────────────── BRAIN panel ─────────────────────── */

export function renderBrain(el) {
  const sys = state.sys;
  const ollama = sys.ollama || { connected: false, models: [] };
  const settings = state.settings;
  const head = `
    <div class="block-head">
      <div class="block-title"><span class="sec">/01</span>BRAIN</div>
      <div class="block-sub">OLLAMA SERVER · LOCAL LLM · NOTHING CLOUD</div>
      <button class="btn sm" data-act="brain-recheck">RECHECK ↻</button>
    </div>`;

  if (!ollama.connected) {
    el.innerHTML = `${head}
      <div class="step-status bad">● OFFLINE — CAN'T REACH ${escapeHtml(settings.ollama_host)}</div>
      <div class="step-desc">
        1 · INSTALL → <span class="inline-code">ollama.com/download</span>
        <span class="dim">(mac/linux: <span class="inline-code">curl -fsSL https://ollama.com/install.sh | sh</span>)</span><br>
        2 · START IT → <span class="inline-code">ollama serve</span><br>
        3 · GRAB A MODEL → <span class="inline-code">ollama pull llama3.2</span><br>
        4 · HIT <b class="lime">RECHECK</b>
      </div>`;
    return;
  }

  const models = ollama.models || [];
  const selected = settings.ollama_model || '';
  const opts = models.map((m) =>
    `<option value="${escapeHtml(m)}" ${m === selected ? 'selected' : ''}>${escapeHtml(m)}</option>`
  ).join('');
  const missing = selected && !models.includes(selected)
    ? `<option value="${escapeHtml(selected)}" selected>⚠ ${escapeHtml(selected)} (not found)</option>` : '';

  el.innerHTML = `${head}
    <div class="step-status ok">● CONNECTED — ${models.length} LOCAL MODEL${models.length === 1 ? '' : 'S'} · OLLAMA ${escapeHtml(ollama.version || '?')}</div>
    ${models.length ? `
      <div class="row">
        <span class="tiny dim">ACTIVE MODEL</span>
        <select data-set="ollama_model">${missing}${opts}</select>
        <span class="tiny dim">CHANGES APPLY ON NEXT MESSAGE</span>
      </div>` : `
      <div class="step-desc">NO MODELS FOUND — RUN <span class="inline-code">ollama pull llama3.2</span> THEN RECHECK</div>`}
    <div class="row">
      <span class="tiny dim">SERVER</span>
      <input type="text" data-set="ollama_host" value="${escapeHtml(settings.ollama_host)}" style="min-width:230px">
      <button class="btn sm" data-act="brain-recheck">APPLY + RECHECK</button>
    </div>`;
}

/* ─────────────────────── EARS (STT) panel ─────────────────────── */

export function renderStt(el) {
  const sys = state.sys;
  const settings = state.settings;
  const models = sys.stt.catalog || [];
  const langs = sys.stt.languages || [['auto', 'AUTO-DETECT']];
  const sel = settings.stt_model || '';

  const langOpts = langs.map(([code, label]) =>
    `<option value="${escapeHtml(code)}" ${code === (settings.stt_language || 'auto') ? 'selected' : ''}>${escapeHtml(label)}</option>`
  ).join('');

  const cards = models.map((m) => {
    const active = sel === m.id && m.installed;
    const busy = isDownloading('stt', m.id);
    const actions = [];
    if (busy) actions.push(`<span class="tiny lime">DOWNLOADING…</span>`);
    else if (!m.installed) actions.push(`<button class="btn btn-lime sm" data-act="stt-download" data-id="${m.id}">↓ DOWNLOAD ${m.mb} MB</button>`);
    else {
      if (!active) actions.push(`<button class="btn sm" data-act="stt-select" data-id="${m.id}">SELECT</button>`);
      actions.push(`<button class="btn btn-danger sm" data-act="stt-delete" data-id="${m.id}">✕</button>`);
    }
    return `
      <div class="card ${active ? 'selected' : ''}">
        <div class="card-top">
          <span class="card-name">${escapeHtml(m.label)}</span>
          <span class="card-tag">${m.lang === 'english' ? 'EN-FAST' : 'MULTI'}</span>
        </div>
        <div class="card-desc">${escapeHtml(m.blurb)}</div>
        <div class="card-meta">≈ ${m.mb} MB · FASTER-WHISPER</div>
        ${progressBar('stt', m.id)}
        <div class="card-actions">${actions.join('')}</div>
      </div>`;
  }).join('');

  el.innerHTML = `
    <div class="block-head">
      <div class="block-title"><span class="sec">/02</span>EARS</div>
      <div class="block-sub">SPEECH → TEXT · HEARS YOU, WRITES IT DOWN</div>
    </div>
    <div class="row between" style="margin-bottom:12px">
      <div class="row">
        <span class="tiny dim">SPOKEN LANGUAGE</span>
        <select data-set="stt_language">${langOpts}</select>
      </div>
      <div class="step-status ${sys.stt.ready ? 'ok' : ''}">${sys.stt.ready ? '● READY' : sys.stt.available ? '○ PICK A MODEL' : '● PACKAGE MISSING'}</div>
    </div>
    <div class="card-grid">${cards}</div>
    ${!sys.stt.available ? `<div class="step-desc">faster-whisper missing — run <span class="inline-code">pip install -r requirements.txt</span></div>` : ''}`;
}

/* ─────────────────────── VOICE (TTS) panel ─────────────────────── */

let voiceFilter = { q: '', lang: '' };

export function renderVoices(el) {
  const sys = state.sys;
  const settings = state.settings;
  const voices = sys.tts.catalog || [];
  const sel = settings.tts_voice || '';

  const langs = [];
  for (const v of voices) if (!langs.includes(v.lang_label)) langs.push(v.lang_label);

  const sorted = [...voices].sort((a, b) => {
    const ra = a.id === sel ? -2 : a.installed ? -1 : 0;
    const rb = b.id === sel ? -2 : b.installed ? -1 : 0;
    if (ra !== rb) return ra - rb;
    return a.lang_label.localeCompare(b.lang_label) || a.name.localeCompare(b.name);
  });

  const cards = sorted.map((v) => {
    const active = sel === v.id && v.installed;
    const busy = isDownloading('tts', v.id);
    const actions = [];
    if (busy) actions.push(`<span class="tiny lime">DOWNLOADING…</span>`);
    else if (!v.installed) actions.push(`<button class="btn btn-lime sm" data-act="voice-download" data-id="${v.id}">↓ DOWNLOAD${v.size_mb ? ` ~${v.size_mb} MB` : ''}</button>`);
    else {
      if (!active) actions.push(`<button class="btn sm" data-act="voice-select" data-id="${v.id}">SELECT</button>`);
      actions.push(`<button class="btn sm voice-preview" data-act="voice-preview" data-id="${v.id}" title="preview">▶</button>`);
      actions.push(`<button class="btn btn-danger sm" data-act="voice-delete" data-id="${v.id}">✕</button>`);
    }
    return `
      <div class="card ${active ? 'selected' : ''}" data-vc="${escapeHtml(v.id)}"
           data-lang="${escapeHtml(v.lang_label)}"
           data-search="${escapeHtml((v.name + ' ' + v.lang_label + ' ' + v.id).toLowerCase())}">
        <div class="card-top">
          <span class="card-name">${escapeHtml(v.name)}</span>
          <span class="card-tag">${escapeHtml(v.quality.toUpperCase())}</span>
        </div>
        <div class="card-meta">${escapeHtml(v.lang_label)} · ${escapeHtml(v.locale)}${v.size_mb ? ` · ≈${v.size_mb} MB` : ''}</div>
        ${progressBar('tts', v.id)}
        <div class="card-actions">${actions.join('')}</div>
      </div>`;
  }).join('');

  const chips = ['<span class="lang-chip' + (voiceFilter.lang === '' ? ' on' : '') + '" data-lang="">ALL</span>']
    .concat(langs.map((l) =>
      `<span class="lang-chip${voiceFilter.lang === l ? ' on' : ''}" data-lang="${escapeHtml(l)}">${escapeHtml(l)}</span>`))
    .join('');

  el.innerHTML = `
    <div class="block-head">
      <div class="block-title"><span class="sec">/03</span>VOICE</div>
      <div class="block-sub">TEXT → SPEECH · PIPER NEURAL VOICES · ${voices.filter((v) => v.installed).length} INSTALLED</div>
      <div class="step-status ${sys.tts.ready ? 'ok' : ''}">${sys.tts.ready ? '● READY' : '○ PICK A VOICE'}</div>
    </div>
    <div class="row between" style="margin-bottom:12px">
      <div class="lang-chips" id="voice-lang-chips">${chips}</div>
      <input class="search-box" id="voice-search" data-focus-key="voice-search"
             placeholder="SEARCH VOICE…" value="${escapeHtml(voiceFilter.q)}">
    </div>
    <div class="card-grid wide" id="voice-grid">${cards}</div>
    ${!sys.tts.available ? `<div class="step-desc">piper-tts missing — run <span class="inline-code">pip install -r requirements.txt</span></div>` : ''}`;

  applyVoiceFilter(el);
}

function applyVoiceFilter(root) {
  const q = voiceFilter.q.trim().toLowerCase();
  root.querySelectorAll('[data-vc]').forEach((card) => {
    const okQ = !q || card.dataset.search.includes(q);
    const okL = !voiceFilter.lang || card.dataset.lang === voiceFilter.lang;
    card.classList.toggle('hidden', !(okQ && okL));
  });
}

/* ─────────────────────── SETUP view ─────────────────────── */

export function renderSetup() {
  const sys = state.sys;
  const s = state.settings;
  renderBrain($('#setup-brain'));
  renderStt($('#setup-ears'));
  renderVoices($('#setup-voice'));

  const brainOk = !!(sys.ollama?.connected && (sys.ollama.models || []).length);
  const earsOk = !!sys.stt.ready;
  const voiceOk = !!sys.tts.ready;
  const live = brainOk && earsOk && voiceOk;

  const step = (key, ok, label) => {
    const el = document.querySelector(`[data-bp="${key}"]`);
    if (!el) return;
    el.classList.toggle('done', ok);
    el.classList.toggle('active', !ok);
  };
  step('brain', brainOk);
  step('ears', earsOk);
  step('voice', voiceOk);
  step('live', live);

  const check = (ok) => ok ? '<b class="lime">[✓] READY</b>' : '<b style="color:var(--red)">[✗] MISSING</b>';
  $('#setup-link').innerHTML = `
    <div class="finish">
      <div>
        <div class="finish-title">READY CHECK<span class="lime">_</span></div>
        <div class="finish-sub">
          ${check(brainOk)} BRAIN &nbsp;·&nbsp; ${check(earsOk)} EARS &nbsp;·&nbsp; ${check(voiceOk)} VOICE<br>
          <span class="dim">EVERYTHING IS STORED — CLOSE THE APP, COME BACK, IT'S ALL STILL HERE.</span>
        </div>
      </div>
      <div class="row">
        <button class="btn" data-act="nav-chat">LATER</button>
        <button class="btn btn-lime" data-act="enter-vox">ENTER VOX →</button>
      </div>
    </div>`;
}

/* ─────────────────────── MODELS view ─────────────────────── */

export function renderModels() {
  renderBrain($('#models-brain'));
  renderStt($('#models-stt'));
  renderVoices($('#models-tts'));
}

/* ─────────────────────── SETTINGS view ─────────────────────── */

export function renderSettings() {
  const s = state.settings;
  const sys = state.sys;
  const installedVoices = (sys.tts.catalog || []).filter((v) => v.installed);
  const voiceOpts = installedVoices.map((v) =>
    `<option value="${escapeHtml(v.id)}" ${v.id === s.tts_voice ? 'selected' : ''}>${escapeHtml(v.name)} — ${escapeHtml(v.lang_label)}</option>`
  ).join('') || '<option value="">NO VOICE INSTALLED</option>';

  const models = sys.ollama?.models || [];
  const brainOpts = models.map((m) =>
    `<option value="${escapeHtml(m)}" ${m === s.ollama_model ? 'selected' : ''}>${escapeHtml(m)}</option>`
  ).join('') || '<option value="">NO MODELS — PULL ONE</option>';

  const langs = sys.stt.languages || [];
  const langOpts = langs.map(([c, l]) =>
    `<option value="${escapeHtml(c)}" ${c === (s.stt_language || 'auto') ? 'selected' : ''}>${escapeHtml(l)}</option>`
  ).join('');

  $('#settings-body').innerHTML = `
    <div class="panel brk block-panel">
      <div class="block-head"><div class="block-title"><span class="sec">/01</span>PERSONA + BRAIN</div>
        <div class="block-sub">WHO SPEAKS · WHICH MODEL</div></div>
      <div class="set-group">
        <div>
          <div class="set-label">SYSTEM PROMPT</div>
          <div class="set-hint">How the assistant behaves. Keep it short — these words get spoken aloud.</div>
          <textarea class="set-textarea" data-set="system_prompt">${escapeHtml(s.system_prompt || '')}</textarea>
        </div>
        <div class="set-row">
          <div><div class="set-label">ACTIVE MODEL</div>
            <div class="set-hint">Listed live from your Ollama server</div></div>
          <div class="set-ctl"><select data-set="ollama_model">${brainOpts}</select></div>
        </div>
        <div class="set-row">
          <div><div class="set-label">TEMPERATURE</div>
            <div class="set-hint">0 = strict · 0.7 = balanced · 2 = wild</div></div>
          <div class="set-ctl">
            <input type="range" min="0" max="2" step="0.05" value="${s.temperature}"
                   data-set="temperature" data-fmt="dec2">
            <span class="range-val" data-val="temperature">${Number(s.temperature).toFixed(2)}</span>
          </div>
        </div>
      </div>
    </div>

    <div class="panel brk block-panel">
      <div class="block-head"><div class="block-title"><span class="sec">/02</span>VOICE OUTPUT</div>
        <div class="block-sub">HOW IT TALKS BACK</div></div>
      <div class="set-group">
        <div class="set-row">
          <div><div class="set-label">VOICE</div>
            <div class="set-hint">Download more in MODELS ↓</div></div>
          <div class="set-ctl"><select data-set="tts_voice">${voiceOpts}</select></div>
        </div>
        <div class="set-row">
          <div><div class="set-label">SPEECH SPEED</div>
            <div class="set-hint">1.00 = natural pace</div></div>
          <div class="set-ctl">
            <input type="range" min="0.5" max="2" step="0.05" value="${s.tts_speed}"
                   data-set="tts_speed" data-fmt="x">
            <span class="range-val" data-val="tts_speed">${Number(s.tts_speed).toFixed(2)}×</span>
            <button class="btn sm" data-act="settings-preview">▶ TEST</button>
          </div>
        </div>
        <div class="set-row">
          <div><div class="set-label">SPOKEN LANGUAGE (EARS)</div>
            <div class="set-hint">What your speech-to-text listens for</div></div>
          <div class="set-ctl"><select data-set="stt_language">${langOpts}</select></div>
        </div>
      </div>
    </div>

    <div class="panel brk block-panel">
      <div class="block-head"><div class="block-title"><span class="sec">/03</span>LISTENING</div>
        <div class="block-sub">HOW THE MIC BEHAVES</div></div>
      <div class="set-group">
        <div class="set-row">
          <div><div class="set-label">MIC MODE</div>
            <div class="set-hint">CONTINUOUS = always listening + auto barge-in · HOLD = press SPACE to talk</div></div>
          <div class="set-ctl">
            <div class="seg" data-seg="listen_mode">
              <button data-val="continuous" class="${s.listen_mode !== 'hold' ? 'on' : ''}">CONTINUOUS</button>
              <button data-val="hold" class="${s.listen_mode === 'hold' ? 'on' : ''}">HOLD</button>
            </div>
          </div>
        </div>
        <div class="set-row">
          <div><div class="set-label">END-OF-SPEECH PAUSE</div>
            <div class="set-hint">Silence that counts as "finished talking" (ms)</div></div>
          <div class="set-ctl">
            <input type="range" min="350" max="1600" step="50" value="${s.vad_silence_ms}"
                   data-set="vad_silence_ms" data-fmt="ms">
            <span class="range-val" data-val="vad_silence_ms">${s.vad_silence_ms} ms</span>
          </div>
        </div>
        <div class="set-row">
          <div><div class="set-label">MIC SENSITIVITY</div>
            <div class="set-hint">Higher = picks up quieter speech (risk: more false triggers)</div></div>
          <div class="set-ctl">
            <input type="range" min="1.5" max="4" step="0.1" value="${s.vad_threshold}"
                   data-set="vad_threshold" data-fmt="dec1">
            <span class="range-val" data-val="vad_threshold">${Number(s.vad_threshold).toFixed(1)}</span>
          </div>
        </div>
      </div>
    </div>

    <div class="panel brk block-panel danger-zone">
      <div class="block-head"><div class="block-title"><span class="sec" style="color:var(--red)">/04</span>DATA</div>
        <div class="block-sub">YOUR CHATS · YOUR DISK</div></div>
      <div class="set-group">
        <div class="set-row">
          <div><div class="set-label">CHAT HISTORY</div>
            <div class="set-hint">${state.convos.length} session(s) stored in data/vox.db — deleting is permanent</div></div>
          <div class="set-ctl">
            <button class="btn btn-danger" data-act="delete-all">DELETE ALL SESSIONS</button>
          </div>
        </div>
        <div class="set-row">
          <div><div class="set-label">WIZARD</div>
            <div class="set-hint">Re-run the guided setup any time</div></div>
          <div class="set-ctl"><button class="btn" data-act="nav-setup">RE-RUN SETUP</button></div>
        </div>
        <div class="set-row">
          <div><div class="set-label">ABOUT</div>
            <div class="set-hint">VOX v${escapeHtml(sys.version || '?')} · offline voice AI · open source${sys.test_mode ? ' · <b style="color:var(--amber)">TEST MODE ON</b>' : ''}</div></div>
          <div class="set-ctl"><a class="btn" id="about-src" href="#" target="_blank" rel="noopener">SOURCE ↗</a></div>
        </div>
      </div>
    </div>`;

  const src = $('#about-src');
  if (src && state.repoUrl) src.href = state.repoUrl;
}

/* ─────────────────────── sidebar ─────────────────────── */

export function renderConvoList() {
  const host = $('#convo-list');
  $('#convo-count').textContent = state.convos.length ? `// ${state.convos.length}` : '';
  if (!state.convos.length) {
    host.innerHTML = '<div class="side-empty dim">NO SESSIONS YET</div>';
    return;
  }
  host.innerHTML = state.convos.map((c) => `
    <div class="convo-item ${c.id === state.activeId ? 'active' : ''}" data-convo="${c.id}">
      <div class="convo-title">${escapeHtml(c.title || 'Untitled')}</div>
      <div class="convo-meta">${fmtAgo(c.updated_at)} · ${c.msg_count} MSG</div>
      <span class="convo-x" data-act="convo-delete" data-id="${c.id}" title="delete">✕</span>
    </div>`).join('');
}

export function renderChatHead() {
  const convo = state.convos.find((c) => c.id === state.activeId);
  $('#chat-title').textContent = convo ? (convo.title || 'NEW SESSION') : 'NEW SESSION';
  $('#chat-meta').textContent = convo
    ? `${convo.msg_count} MSG · ${new Date(convo.created_at * 1000).toISOString().slice(0, 10)}`
    : 'NOT STARTED';
  $('#btn-delete').disabled = !state.activeId;
}

/* ─────────────────────── messages ─────────────────────── */

function msgEl(role, text, opts = {}) {
  const div = document.createElement('div');
  div.className = `msg ${role === 'user' ? 'user' : 'ai'}${opts.cancelled ? ' cancelled' : ''}`;
  const label = role === 'user' ? '> USER' : '< VOX';
  div.innerHTML = `
    <div class="msg-role"><span>${label}</span></div>
    <div class="msg-text">${escapeHtml(text)}</div>
    <div class="msg-time">${fmtTime(opts.ts || Date.now() / 1000)}</div>`;
  if (opts.id) div.dataset.msgId = opts.id;
  return div;
}

export function renderMessages() {
  const host = $('#messages');
  host.querySelectorAll('.msg').forEach((n) => n.remove());
  const empty = $('#empty-state');
  if (empty) empty.classList.toggle('hidden', state.messages.length > 0);
  for (const m of state.messages) {
    host.appendChild(msgEl(m.role, m.content, {
      id: m.id, ts: m.created_at, cancelled: !!(m.meta && m.meta.cancelled),
    }));
  }
  scrollMessages(true);
}

export function scrollMessages(force = false) {
  const host = $('#messages');
  const near = host.scrollHeight - host.scrollTop - host.clientHeight < 140;
  if (force || near) host.scrollTop = host.scrollHeight;
}

export function showEmpty(state0) {
  const empty = $('#empty-state');
  if (empty) empty.classList.toggle('hidden', !state0);
}

export function appendUserMsg(text, id) {
  showEmpty(false);
  const host = $('#messages');
  host.appendChild(msgEl('user', text, { id }));
  scrollMessages(true);
}

export function beginAssistantBubble() {
  if (state.streamingEl) return state.streamingEl;
  showEmpty(false);
  const div = document.createElement('div');
  div.className = 'msg ai';
  div.innerHTML = `
    <div class="msg-role"><span>&lt; VOX</span></div>
    <div class="msg-text"><span class="cursor"></span></div>`;
  $('#messages').appendChild(div);
  state.streamingEl = div;
  state.streamingText = '';
  scrollMessages(true);
  return div;
}

export function appendAssistantDelta(text) {
  const div = beginAssistantBubble();
  state.streamingText += text;
  const t = div.querySelector('.msg-text');
  t.innerHTML = escapeHtml(state.streamingText) + '<span class="cursor"></span>';
  scrollMessages();
}

export function finalizeAssistant(text, opts = {}) {
  let div = state.streamingEl;
  if (!div) {
    showEmpty(false);
    div = msgEl('ai', text, opts);
    $('#messages').appendChild(div);
  } else {
    div.classList.toggle('cancelled', !!opts.cancelled);
    div.querySelector('.msg-text').textContent = text || state.streamingText;
    const time = document.createElement('div');
    time.className = 'msg-time';
    time.textContent = fmtTime(Date.now() / 1000);
    div.appendChild(time);
    if (opts.id) div.dataset.msgId = opts.id;
  }
  state.streamingEl = null;
  state.streamingText = '';
  scrollMessages(true);
}

export function clearTranscript() {
  const host = $('#messages');
  host.querySelectorAll('.msg').forEach((n) => n.remove());
  state.streamingEl = null;
  state.streamingText = '';
  showEmpty(true);
}

/* ─────────────────────── progress refresh ─────────────────────── */

export function updateProgress() {
  const jobs = (state.sys?.downloads || []).filter((j) => j.status === 'running');
  document.querySelectorAll('[data-prog]').forEach((box) => {
    const key = box.dataset.prog;
    const job = jobs.find((j) => j.id === key);
    if (!job) { box.classList.add('hidden'); return; }
    box.classList.remove('hidden');
    const pct = job.total ? Math.min(100, Math.round((job.received / job.total) * 100)) : 0;
    const bar = box.querySelector('.bar');
    if (bar) {
      bar.classList.toggle('indet', !job.total);
      if (job.total) bar.style.width = `${pct}%`;
    }
    const label = box.nextElementSibling;
    if (label && label.classList.contains('progress-label')) {
      label.children[0].textContent = job.label || 'downloading…';
      label.children[1].textContent = job.total ? `${pct}%` : '';
    }
  });
}

/* ─────────────────────── delegated actions ─────────────────────── */

export function wireViewActions(nav, refreshAll) {
  const root = document.body;

  root.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-act], [data-convo], [data-lang].lang-chip, [data-seg] button');
    if (!t) return;

    /* language filter chips (voices) */
    if (t.classList.contains('lang-chip')) {
      voiceFilter.lang = t.dataset.lang || '';
      renderVoices($('#setup-voice'));
      renderVoices($('#models-tts'));
      return;
    }

    /* segmented controls */
    if (t.parentElement?.dataset?.seg) {
      const key = t.parentElement.dataset.seg;
      await saveSettings({ [key]: t.dataset.val });
      renderSettings();
      refreshAll();
      return;
    }

    const act = t.dataset.act;
    const id = t.dataset.id;

    /* sidebar: open conversation */
    if (t.dataset.convo && !act) { nav.openConvo(t.dataset.convo); return; }

    switch (act) {
      case 'brain-recheck':
        await refreshAll(true);
        toast('OLLAMA RECHECKED', '');
        break;

      case 'stt-download':
        await api(`/api/stt/models/${id}/download`, { method: 'POST' })
          .then(() => { toast(`EARS · ${id.toUpperCase()} DOWNLOADING…`); refreshAll(true); })
          .catch(toastErr);
        break;

      case 'stt-select':
        await saveSettings({ stt_model: id });
        refreshAll(true);
        break;

      case 'stt-delete': {
        const ok = await confirmModal('DELETE MODEL',
          `REMOVE STT MODEL <b class="lime">${escapeHtml(id)}</b> FROM DISK?`, 'DELETE');
        if (!ok) break;
        await api(`/api/stt/models/${id}`, { method: 'DELETE' }).catch(toastErr);
        await refreshAll(true);
        toast('MODEL REMOVED', 'warn');
        break;
      }

      case 'voice-download':
        await api(`/api/tts/voices/${id}/download`, { method: 'POST' })
          .then(() => { toast(`VOICE · ${id.toUpperCase()} DOWNLOADING…`); refreshAll(true); })
          .catch(toastErr);
        break;

      case 'voice-select':
        await saveSettings({ tts_voice: id });
        refreshAll(true);
        toast(`VOICE SET — ${id.toUpperCase()}`);
        break;

      case 'voice-preview':
        try {
          const res = await fetch('/api/tts/preview', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ voice_id: id }),
          });
          if (!res.ok) throw new Error((await res.json()).detail || res.status);
          const blob = await res.blob();
          new Audio(URL.createObjectURL(blob)).play();
        } catch (err) { toastErr(err); }
        break;

      case 'voice-delete': {
        const ok = await confirmModal('DELETE VOICE',
          `REMOVE VOICE <b class="lime">${escapeHtml(id)}</b> FROM DISK?`, 'DELETE');
        if (!ok) break;
        await api(`/api/tts/voices/${id}`, { method: 'DELETE' }).catch(toastErr);
        await refreshAll(true);
        toast('VOICE REMOVED', 'warn');
        break;
      }

      case 'convo-delete': {
        e.stopPropagation();
        const convo = state.convos.find((c) => c.id === id);
        const ok = await confirmModal('DELETE SESSION',
          `PERMANENTLY DELETE <b class="lime">${escapeHtml(convo ? convo.title : id)}</b> AND ITS MESSAGES?`,
          'DELETE');
        if (!ok) break;
        await api(`/api/conversations/${id}`, { method: 'DELETE' }).catch(toastErr);
        await nav.refreshConvos();
        if (state.activeId === id) await nav.openConvo(state.convos[0]?.id || null);
        toast('SESSION DELETED', 'warn');
        break;
      }

      case 'delete-all': {
        const ok = await confirmModal('DELETE EVERYTHING',
          'THIS WIPES <b class="lime">ALL SESSIONS + MESSAGES</b>. MODELS ARE KEPT. SURE?',
          'DELETE ALL');
        if (!ok) break;
        await api('/api/conversations', { method: 'DELETE' }).catch(toastErr);
        state.activeId = null;
        state.messages = [];
        clearTranscript();
        await nav.refreshConvos();
        renderChatHead();
        renderSettings();
        toast('ALL SESSIONS DELETED', 'warn');
        break;
      }

      case 'enter-vox':
        await saveSettings({ setup_done: true });
        nav.go('chat');
        toast('SYSTEM LIVE — TALK AWAY');
        break;

      case 'nav-chat': nav.go('chat'); break;
      case 'nav-setup': nav.go('setup'); break;

      case 'settings-preview':
        try {
          const res = await fetch('/api/tts/preview', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ voice_id: state.settings.tts_voice }),
          });
          if (!res.ok) throw new Error((await res.json()).detail || 'preview failed');
          new Audio(URL.createObjectURL(await res.blob())).play();
        } catch (err) { toastErr(err); }
        break;
    }
  });

  /* voice search (no re-render needed — filter in place) */
  root.addEventListener('input', (e) => {
    if (e.target.id === 'voice-search') {
      voiceFilter.q = e.target.value;
      const panel = e.target.closest('.block-panel');
      if (panel) applyVoiceFilter(panel);
    }
  });

  /* language chips — clicks handled above via .lang-chip selector */

  /* settings inputs */
  let saveTimer = null;
  const pendingPatch = {};
  root.addEventListener('input', (e) => {
    const key = e.target.dataset?.set;
    if (!key || e.target.type !== 'range') return;
    const val = parseFloat(e.target.value);
    const fmt = e.target.dataset.fmt;
    const label = document.querySelector(`[data-val="${key}"]`);
    if (label) {
      label.textContent = fmt === 'ms' ? `${val} ms`
        : fmt === 'x' ? `${val.toFixed(2)}×`
        : fmt === 'dec1' ? val.toFixed(1)
        : fmt === 'dec2' ? val.toFixed(2) : String(val);
    }
    pendingPatch[key] = val;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      const patch = { ...pendingPatch };
      for (const k of Object.keys(pendingPatch)) delete pendingPatch[k];
      await saveSettings(patch);
      emit('settings', state.settings);
    }, 350);
  });

  root.addEventListener('change', async (e) => {
    const key = e.target.dataset?.set;
    if (!key) return;
    if (e.target.type === 'range') return; // handled by input debounce
    let val = e.target.value;
    await saveSettings({ [key]: val });
    if (key === 'ollama_model' || key === 'ollama_host') await refreshAll(true);
    if (key === 'tts_voice' || key === 'stt_model' || key === 'stt_language') refreshAll(false);
  });

  /* textarea persona — debounce */
  let taTimer = null;
  root.addEventListener('input', (e) => {
    if (e.target.dataset?.set === 'system_prompt') {
      clearTimeout(taTimer);
      const val = e.target.value;
      taTimer = setTimeout(() => saveSettings({ system_prompt: val }), 500);
    }
  });
}

/* re-focus inputs after re-render (search box) */
export function restoreFocus() {
  const active = document.activeElement;
  const key = active && active.dataset ? active.dataset.focusKey : null;
  if (!key) return;
  const next = document.querySelector(`[data-focus-key="${key}"]`);
  if (next) {
    next.focus();
    const v = next.value;
    try { next.setSelectionRange(v.length, v.length); } catch (_) { /* n/a */ }
  }
}
