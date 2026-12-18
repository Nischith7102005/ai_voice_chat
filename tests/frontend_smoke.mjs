/* Frontend integration smoke test.
 *
 * Boots the real UI inside happy-dom against a live VOX server
 * (test mode + mock ollama), drives it, and asserts the DOM reacts:
 *   1. boot → chips, clock, setup view (first run)
 *   2. voice cards rendered from the catalog
 *   3. sending a chat message → user bubble + streamed reply + TTS audio
 *   4. tab routing + settings controls
 *
 *   node tests/frontend_smoke.mjs [serverPort]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Window } from 'happy-dom';
import WebSocket from 'ws';

const PORT = Number(process.argv[2] || 8123);
const BASE = `http://localhost:${PORT}`;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let failures = 0;
function check(name, cond, extra = '') {
  console.log(`[${cond ? 'PASS' : 'FAIL'}] ${name} ${extra}`);
  if (!cond) failures++;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, timeout = 9000, step = 100) {
  const t0 = Date.now();
  for (;;) {
    let v;
    try { v = fn(); } catch { v = false; }
    if (v) return v;
    if (Date.now() - t0 > timeout) return null;
    await sleep(step);
  }
}

/* ── fake media stack ─────────────────────────────────────────── */
let audioStarts = 0;
class FakeAudioContext {
  constructor() { this.currentTime = 0; this.state = 'running'; this.destination = { }; }
  resume() { return Promise.resolve(); }
  createBufferSource() {
    return {
      buffer: null, onended: null, connect() {}, disconnect() {},
      start() { audioStarts++; }, stop() {},
    };
  }
  createBuffer(ch, len) {
    return { numberOfChannels: ch, length: len, duration: len / 16000,
             copyToChannel() {}, getChannelData() { return new Float32Array(len); } };
  }
  decodeAudioData() {
    return Promise.resolve({ duration: 1.2, copyToChannel() {},
                             getChannelData() { return new Float32Array(16000); } });
  }
  createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
  createAnalyser() {
    return { fftSize: 1024, frequencyBinCount: 32, connect() {}, disconnect() {},
             getByteFrequencyData(a) { a.fill(40); } };
  }
  createScriptProcessor() { return { connect() {}, disconnect() {}, onaudioprocess: null }; }
}
class FakeOfflineAudioContext extends FakeAudioContext {
  startRendering() {
    const len = this.length || 16000;
    return Promise.resolve({ getChannelData() { return new Float32Array(len); } });
  }
}

/* ── window + globals ─────────────────────────────────────────── */
const html = fs.readFileSync(path.join(root, 'web/index.html'), 'utf8');
const win = new Window({ url: BASE + '/' });
const doc = win.document;
doc.write(html);

const fakeCtx2d = {
  setTransform() {}, clearRect() {}, fillRect() {}, fillText() {},
  set fillStyle(v) {}, get fillStyle() { return '#c8ff00'; },
  globalAlpha: 1,
};

globalThis.window = win;
globalThis.document = doc;
globalThis.location = win.location;
Object.defineProperty(globalThis, 'navigator', { value: win.navigator, configurable: true });
globalThis.Event = win.Event;
globalThis.CustomEvent = win.CustomEvent;
globalThis.HTMLElement = win.HTMLElement;
globalThis.getComputedStyle = win.getComputedStyle.bind(win);
globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 16);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
globalThis.WebSocket = WebSocket;
globalThis.AudioContext = FakeAudioContext;
globalThis.OfflineAudioContext = FakeOfflineAudioContext;
win.HTMLCanvasElement.prototype.getContext = () => fakeCtx2d;
win.AudioContext = FakeAudioContext;
win.OfflineAudioContext = FakeOfflineAudioContext;

const realFetch = globalThis.fetch;
globalThis.fetch = (p, o) => realFetch(new URL(p, BASE).href, o);
win.fetch = globalThis.fetch;

/* ── run ──────────────────────────────────────────────────────── */
const failures0 = failures;

// import the app (executes boot())
await import(path.join(root, 'web/js/main.js'));

// 1) boot completes
const clock = await waitFor(() => /^\d\d:\d\d:\d\d$/.test(doc.querySelector('#clock').textContent));
check('boot: clock ticking', !!clock);

const chip = await waitFor(() => doc.querySelector('#chip-ollama').innerHTML.includes('MODELS'));
check('boot: ollama chip shows models', !!chip, doc.querySelector('#chip-ollama').textContent.trim());

const setupVisible = await waitFor(() =>
  !doc.querySelector('#view-setup').classList.contains('hidden'));
check('boot: first-run lands on SETUP view', !!setupVisible);

// 2) catalog rendered
const voiceCards = await waitFor(() =>
  doc.querySelectorAll('#setup-voice .card').length >= 30);
check('setup: voice cards rendered',
  !!voiceCards, `count=${doc.querySelectorAll('#setup-voice .card').length}`);
check('setup: stt cards rendered',
  doc.querySelectorAll('#setup-ears .card').length === 4,
  `count=${doc.querySelectorAll('#setup-ears .card').length}`);
check('setup: brain panel connected',
  doc.querySelector('#setup-brain').innerHTML.includes('CONNECTED'));
check('setup: boot progress steps done',
  doc.querySelectorAll('.bp-step.done').length >= 3,
  `done=${doc.querySelectorAll('.bp-step.done').length}`);

// 3) tab routing → chat
doc.querySelector('.tab[data-nav="chat"]').click();
await sleep(150);
check('nav: chat view visible',
  !doc.querySelector('#view-chat').classList.contains('hidden'));
check('nav: tab marked active',
  doc.querySelector('.tab[data-nav="chat"]').classList.contains('active'));

// 4) send a message through the real websocket
const input = doc.querySelector('#input');
input.value = 'hello from the ui test';
doc.querySelector('#btn-send').click();

const gotUser = await waitFor(() =>
  [...doc.querySelectorAll('.msg.user .msg-text')].some((n) =>
    n.textContent.includes('hello from the ui test')));
check('chat: user bubble appears', !!gotUser);

const gotAi = await waitFor(() => {
  const msgs = [...doc.querySelectorAll('.msg.ai .msg-text')];
  return msgs.length && msgs.some((n) => n.textContent.length > 40 && !n.querySelector('.cursor'));
}, 12000);
check('chat: assistant reply finalized', !!gotAi,
  gotAi ? `len=${[...doc.querySelectorAll('.msg.ai .msg-text')].map(n => n.textContent.length).join(',')}` : '');

const gotAudio = await waitFor(() => audioStarts > 0, 6000);
check('chat: tts audio scheduled for playback', gotAudio, `starts=${audioStarts}`);

// session list updated
const items = await waitFor(() => doc.querySelectorAll('.convo-item').length >= 1);
check('chat: session appears in sidebar', !!items,
  `count=${doc.querySelectorAll('.convo-item').length}`);

// 5) models view
doc.querySelector('.tab[data-nav="models"]').click();
await sleep(200);
check('nav: models view visible',
  !doc.querySelector('#view-models').classList.contains('hidden'));
check('models: three panels populated',
  doc.querySelector('#models-brain').innerHTML.length > 100 &&
  doc.querySelectorAll('#models-stt .card').length === 4 &&
  doc.querySelectorAll('#models-tts .card').length >= 30);

// voice search filter
const search = doc.querySelector('#voice-search');
search.value = 'hi_';
search.dispatchEvent(new win.Event('input', { bubbles: true }));
await sleep(120);
const visibleVoices = [...doc.querySelectorAll('#models-tts [data-vc]')]
  .filter((c) => !c.classList.contains('hidden'));
check('models: search filters voices', visibleVoices.length > 0 && visibleVoices.length < 38,
  `visible=${visibleVoices.length}`);
search.value = '';
search.dispatchEvent(new win.Event('input', { bubbles: true }));

// 6) settings view
doc.querySelector('.tab[data-nav="settings"]').click();
await sleep(200);
check('nav: settings view visible',
  !doc.querySelector('#view-settings').classList.contains('hidden'));
check('settings: controls rendered',
  doc.querySelectorAll('#settings-body input[type="range"]').length >= 4 &&
  doc.querySelectorAll('#settings-body select').length >= 3,
  `ranges=${doc.querySelectorAll('#settings-body input[type="range"]').length}`);

// 7) persistence roundtrip: reload system → settings kept
const sys = await (await fetch('/api/system')).json();
check('persist: settings survive on server',
  sys.settings.setup_done === false && sys.settings.ollama_model.length > 0,
  `model=${sys.settings.ollama_model}`);

console.log(failures === failures0
  ? '\nALL FRONTEND TESTS PASSED'
  : `\n${failures} FRONTEND TEST(S) FAILED`);
process.exit(failures ? 1 : 0);
