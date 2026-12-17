/* shared client state + tiny pub/sub + dom utils */

export const state = {
  sys: null,          // latest /api/system payload
  settings: null,     // sys.settings (authoritative prefs)
  convos: [],
  activeId: null,
  messages: [],
  view: 'chat',
  serverState: 'idle',   // idle | thinking
  downloading: false,
  streamingEl: null,     // in-flight assistant bubble
  streamingText: '',
};

const bus = new EventTarget();

export function emit(type, detail) {
  bus.dispatchEvent(new CustomEvent(type, { detail }));
}
export function on(type, fn) {
  bus.addEventListener(type, (e) => fn(e.detail));
}

export function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function fmtTime(ts) {
  const d = new Date(ts * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function fmtAgo(ts) {
  const s = Math.max(0, Date.now() / 1000 - ts);
  if (s < 60) return 'NOW';
  if (s < 3600) return `${Math.floor(s / 60)}M AGO`;
  if (s < 86400) return `${Math.floor(s / 3600)}H AGO`;
  return `${Math.floor(s / 86400)}D AGO`;
}

export function toast(msg, kind = '', ms = 3600) {
  const host = document.getElementById('toasts');
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.innerHTML = msg;
  host.appendChild(el);
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 220);
  }, ms);
  while (host.children.length > 4) host.firstChild.remove();
}

let modalResolve = null;

export function confirmModal(title, bodyHtml, yesLabel = 'CONFIRM') {
  const modal = document.getElementById('modal');
  document.getElementById('modal-title').textContent = title;
  document.getElementById('modal-body').innerHTML = bodyHtml;
  document.getElementById('modal-yes').textContent = yesLabel;
  modal.classList.remove('hidden');
  return new Promise((resolve) => { modalResolve = resolve; });
}

export function wireModal() {
  const modal = document.getElementById('modal');
  const done = (v) => {
    modal.classList.add('hidden');
    if (modalResolve) { modalResolve(v); modalResolve = null; }
  };
  document.getElementById('modal-yes').onclick = () => done(true);
  document.getElementById('modal-no').onclick = () => done(false);
  modal.onclick = (e) => { if (e.target === modal) done(false); };
}
