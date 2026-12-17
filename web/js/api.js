/* REST helper + websocket link (auto-reconnect, outbound queue) */

export async function api(path, { method = 'GET', body } = {}) {
  const opts = { method };
  if (body !== undefined) {
    opts.headers = { 'content-type': 'application/json' };
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(path, opts);
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const j = await res.json();
      if (j && j.detail) detail = typeof j.detail === 'string' ? j.detail : JSON.stringify(j.detail);
    } catch (_) { /* non-json error */ }
    const err = new Error(detail);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

export class Link {
  constructor() {
    this.ws = null;
    this.handlers = new Map();
    this.queue = [];
    this.retry = 0;
    this.closedByUs = false;
    this.open = false;
  }

  on(type, fn) {
    if (!this.handlers.has(type)) this.handlers.set(type, []);
    this.handlers.get(type).push(fn);
  }

  _emit(type, payload) {
    for (const fn of this.handlers.get(type) || []) {
      try { fn(payload); } catch (e) { console.error('handler error', type, e); }
    }
  }

  connect() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    let ws;
    try {
      ws = new WebSocket(`${proto}://${location.host}/ws`);
    } catch (e) {
      this._scheduleReconnect();
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      this.open = true;
      this.retry = 0;
      this._emit('_open', null);
      while (this.queue.length && ws.readyState === 1) ws.send(this.queue.shift());
    };
    ws.onmessage = (e) => {
      try {
        const msg = JSON.parse(e.data);
        if (msg && msg.type) this._emit(msg.type, msg);
      } catch (_) { /* ignore malformed */ }
    };
    ws.onclose = () => {
      const was = this.open;
      this.open = false;
      if (was) this._emit('_close', null);
      if (!this.closedByUs) this._scheduleReconnect();
    };
    ws.onerror = () => { /* onclose handles retry */ };
  }

  _scheduleReconnect() {
    const delay = 900 + Math.min(this.retry, 4) * 700;
    this.retry += 1;
    setTimeout(() => { if (!this.closedByUs) this.connect(); }, delay);
  }

  send(obj) {
    const s = JSON.stringify(obj);
    if (this.ws && this.ws.readyState === 1) this.ws.send(s);
    else this.queue.push(s);
  }
}

export const link = new Link();
