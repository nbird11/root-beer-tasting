// Phone <-> host connections over WebRTC. PeerJS's free service only introduces the devices;
// answers then go straight to the host's device.

// Raise this when the messages between host and phone change, so an outdated page can say so.
export const PROTOCOL = 1;

const PREFIX = 'rootbeer-tasting-v3-'; // keep this fixed: pages with different prefixes can't see each other
const LETTERS = 'BCDFGHJKLMNPQRSTVWXZ'; // no vowels, so codes never spell words
const PING_MS = 4000;
const DEAD_MS = 13000;
const CONNECT_MS = 15000;

export const randomCode = () =>
  Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) => LETTERS[n % LETTERS.length]).join('');
export const randomId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');

// ?signal=localhost:9000 uses a self-hosted PeerServer instead of the public one.
export const signalParam = new URLSearchParams(location.search).get('signal');
function peerOptions(extra = {}) {
  if (!signalParam) return extra;
  const [host, port] = signalParam.split(':');
  return { host, port: Number(port) || 443, path: '/', secure: location.protocol === 'https:', ...extra };
}

/** Runs on the host's device. Callbacks: onStatus(status), onMessage(link, msg), onClose(link). */
export class Host {
  constructor({ code, token, onStatus, onMessage, onClose, onCodeTaken }) {
    Object.assign(this, { code, token, onStatus, onMessage, onClose, onCodeTaken });
    this.links = new Set();
    this.retry = 1000;
    this.everOpen = false;
    this.swept = Date.now();
    this.sweeper = setInterval(() => this.sweep(), PING_MS);
    this.wake = () => document.visibilityState === 'visible' && this.sweep();
    document.addEventListener('visibilitychange', this.wake);
    this.open();
  }

  open() {
    if (this.stopped) return;
    this.onStatus('connecting');
    // Reusing the token lets a refreshed host take the same room code back.
    const peer = (this.peer = new Peer(PREFIX + this.code, peerOptions({ token: this.token })));
    peer.on('open', () => {
      this.everOpen = true;
      this.retry = 1000;
      this.onStatus('open');
    });
    peer.on('connection', (conn) => this.accept(conn));
    peer.on('disconnected', () => {
      // Lost the introduction service. Phones already connected keep working.
      if (this.stopped || peer.destroyed || peer !== this.peer) return;
      this.onStatus('offline');
      this.again(() => peer.reconnect());
    });
    peer.on('error', (err) => {
      if (err.type === 'unavailable-id' && !this.everOpen && this.onCodeTaken?.()) return;
      if (err.type === 'browser-incompatible') return this.onStatus('unsupported');
      if (peer.destroyed && peer === this.peer) {
        this.onStatus('offline');
        this.again(() => this.open());
      }
    });
  }

  again(fn) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => !this.stopped && fn(), this.retry);
    this.retry = Math.min(this.retry * 2, 15000);
  }

  accept(conn) {
    const link = {
      playerId: null,
      seen: Date.now(),
      send: (msg) => conn.open && conn.send(msg),
      close: () => conn.close(),
    };
    this.links.add(link);
    conn.on('data', (msg) => {
      link.seen = Date.now();
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'ping') link.send({ type: 'pong' });
      else this.onMessage(link, msg);
    });
    const gone = () => this.drop(link);
    conn.on('close', gone);
    conn.on('error', gone);
  }

  drop(link) {
    if (this.links.delete(link)) this.onClose(link);
  }

  sweep() {
    const asleep = Date.now() - this.swept > PING_MS * 2.5;
    this.swept = Date.now();
    if (asleep) {
      // This device was locked. Give phones a chance to answer before dropping them, and sign in
      // to the introduction service again because that connection has probably gone stale.
      for (const link of this.links) link.seen = Date.now();
      this.retry = 250;
      if (this.peer.open) this.peer.disconnect();
      return;
    }
    for (const link of [...this.links]) {
      if (Date.now() - link.seen < DEAD_MS) continue;
      link.close();
      this.drop(link);
    }
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    clearInterval(this.sweeper);
    document.removeEventListener('visibilitychange', this.wake);
    this.peer.destroy();
  }
}

/** Runs on a phone. Keeps trying until stop() is called. onStatus: connecting | open, or why it failed:
 * offline: no join service. missing: no such room. asleep: the host never answered.
 * blocked: the host answered but no direct connection could be made. lost: a working connection dropped. */
export class Phone {
  constructor({ code, onStatus, onMessage }) {
    Object.assign(this, { code, onStatus, onMessage });
    this.retry = 1000;
    this.wake = () => {
      if (document.visibilityState !== 'visible' || this.stopped) return;
      // A locked phone drops its connection without noticing, so check as soon as it wakes.
      if (this.conn?.open && Date.now() - this.seen < PING_MS * 2) this.send({ type: 'ping' });
      else this.connect();
    };
    document.addEventListener('visibilitychange', this.wake);
    addEventListener('online', this.wake);
    this.connect();
  }

  connect() {
    this.teardown();
    this.onStatus('connecting');
    const attempt = (this.attempt = {});
    const live = () => this.attempt === attempt && !this.stopped;
    const fail = (status) => {
      if (!live()) return;
      this.teardown();
      this.onStatus(status);
      this.timer = setTimeout(() => this.connect(), this.retry);
      this.retry = Math.min(this.retry * 1.6, 4000);
    };

    const peer = (this.peer = new Peer(peerOptions()));
    let connected = false;
    const reason = () => {
      if (connected) return 'lost';
      if (!this.conn) return 'offline';
      return this.conn.peerConnection?.remoteDescription ? 'blocked' : 'asleep';
    };
    this.deadline = setTimeout(() => fail(reason()), CONNECT_MS);
    peer.on('error', (err) => fail(err.type === 'peer-unavailable' ? 'missing' : reason()));
    peer.on('open', () => {
      if (!live()) return;
      const conn = (this.conn = peer.connect(PREFIX + this.code, { reliable: true, serialization: 'json' }));
      conn.on('open', () => {
        if (!live()) return;
        connected = true;
        clearTimeout(this.deadline);
        this.retry = 1000;
        this.seen = Date.now();
        this.pinger = setInterval(() => {
          if (Date.now() - this.seen > DEAD_MS) fail('lost');
          else this.send({ type: 'ping' });
        }, PING_MS);
        this.onStatus('open');
      });
      conn.on('data', (msg) => {
        if (!live()) return;
        this.seen = Date.now();
        if (msg?.type !== 'pong') this.onMessage(msg);
      });
      conn.on('close', () => fail(reason()));
      conn.on('error', () => fail(reason()));
    });
  }

  send(msg) {
    if (this.conn?.open) this.conn.send(msg);
  }

  teardown() {
    this.attempt = null;
    clearTimeout(this.timer);
    clearTimeout(this.deadline);
    clearInterval(this.pinger);
    this.conn = null;
    this.peer?.destroy();
    this.peer = null;
  }

  stop() {
    this.stopped = true;
    document.removeEventListener('visibilitychange', this.wake);
    removeEventListener('online', this.wake);
    this.teardown();
  }
}
