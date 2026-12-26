// Phone <-> host connections over WebRTC. PeerJS's free service introduces the devices;
// answers then go straight to the host's device.

import { BROKERS, Relay, isChannel, newChannel } from './relay.js';

// Raise this when the messages between host and phone change, so an outdated page can say so.
export const PROTOCOL = 1;

const PREFIX = 'rootbeer-tasting-v3-'; // keep this fixed: pages with different prefixes can't see each other
const LETTERS = 'BCDFGHJKLMNPQRSTVWXZ'; // no vowels, so codes never spell words
const PING_MS = 4000;
const DEAD_MS = 13000;
const CONNECT_MS = 15000;
const DIRECT_MS = 4000; // how long a phone tries to connect directly before also trying the backup route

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

/** Runs on the host's device. Callbacks: onStatus(status), onMessage(link, msg), onClose(link),
 * onResume() when phones on the backup route may have missed something. */
export class Host {
  constructor({ code, token, onStatus, onMessage, onClose, onCodeTaken, onResume }) {
    Object.assign(this, { code, token, onStatus, onMessage, onClose, onCodeTaken, onResume });
    this.links = new Set();
    this.relays = null; // one per broker, opened only when a phone needs them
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
    const link = this.addLink({
      send: (msg) => conn.open && conn.send(msg),
      close: () => conn.close(),
    });
    conn.on('data', (msg) => this.hear(link, msg));
    const gone = () => this.drop(link);
    conn.on('close', gone);
    conn.on('error', gone);

    const channel = conn.metadata?.relay;
    if (!isChannel(channel)) return;
    // Join the phone on the backup route unless the direct one opens first.
    setTimeout(() => !conn.open && !this.stopped && this.acceptRelayed(channel), conn.metadata.relayFirst ? 0 : DIRECT_MS - 1000);
  }

  acceptRelayed(channel) {
    this.relays ||= BROKERS.map((broker) => new Relay(broker, { onReconnect: () => this.onResume() }));
    // The phone settles on one broker. Its links on the others go quiet and get swept up.
    for (const relay of this.relays) {
      const route = relay.open(channel, 'host', (msg) => this.links.has(link) && this.hear(link, msg));
      const link = this.addLink(route);
    }
  }

  addLink(link) {
    Object.assign(link, { playerId: null, seen: Date.now() });
    this.links.add(link);
    return link;
  }

  hear(link, msg) {
    link.seen = Date.now();
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'ping') link.send({ type: 'pong' });
    else this.onMessage(link, msg);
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
    this.relays?.forEach((relay) => relay.close());
    this.peer.destroy();
  }
}

/** Runs on a phone. Keeps trying until stop() is called. onStatus: connecting | open, or why it failed:
 * offline: no join service. missing: no such room. asleep: the host never answered.
 * blocked: the host answered but neither route worked. lost: a working connection dropped. */
export class Phone {
  constructor({ code, onStatus, onMessage }) {
    this.relayFirst = false; // set once the backup route has worked, so reconnecting is quick
    Object.assign(this, { code, onStatus, onMessage });
    this.retry = 1000;
    this.wake = () => {
      if (document.visibilityState !== 'visible' || this.stopped) return;
      // A locked phone drops its connection without noticing, so check as soon as it wakes.
      if (this.link?.isOpen() && Date.now() - this.seen < PING_MS * 2) this.send({ type: 'ping' });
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
    let conn = null;
    const reason = () => {
      if (this.link) return 'lost';
      if (!conn) return 'offline';
      return conn.peerConnection?.remoteDescription ? 'blocked' : 'asleep';
    };
    const fail = (status = reason()) => {
      if (!live()) return;
      this.teardown();
      this.onStatus(status);
      this.timer = setTimeout(() => this.connect(), this.retry);
      this.retry = Math.min(this.retry * 1.6, 4000);
    };
    // Whichever route works first is used for the rest of this connection.
    const connected = (link) => {
      if (!live() || this.link) return;
      this.link = link;
      clearTimeout(this.deadline);
      clearTimeout(this.relayTimer);
      clearInterval(this.knocker);
      this.retry = 1000;
      this.seen = Date.now();
      this.pinger = setInterval(() => {
        if (Date.now() - this.seen > DEAD_MS) fail();
        else this.send({ type: 'ping' });
      }, PING_MS);
      this.relayFirst = link.relayed;
      if (link.relayed) {
        // The introduction is over and the direct attempt failed, so stop both.
        peer.destroy();
      } else {
        this.closeRelays();
      }
      this.onStatus('open');
    };
    const hear = (msg) => {
      this.seen = Date.now();
      if (msg?.type !== 'pong') this.onMessage(msg);
    };

    const peer = (this.peer = new Peer(peerOptions()));
    const host = PREFIX + this.code;
    this.deadline = setTimeout(fail, CONNECT_MS);
    peer.on('error', (err) => !this.link && fail(err.type === 'peer-unavailable' ? 'missing' : reason()));
    peer.on('disconnected', () => !this.link && fail());
    peer.on('open', () => {
      if (!live()) return;
      const channel = newChannel();
      conn = peer.connect(host, { reliable: true, serialization: 'json', metadata: { relay: channel, relayFirst: this.relayFirst } });
      const direct = { relayed: false, isOpen: () => conn.open, send: (msg) => conn.send(msg) };
      conn.on('open', () => connected(direct));
      conn.on('data', (msg) => live() && this.link === direct && hear(msg));
      const dropped = () => this.link === direct && fail();
      conn.on('close', dropped);
      conn.on('error', dropped);

      this.relayTimer = setTimeout(() => {
        this.relays = BROKERS.map((broker) => new Relay(broker));
        const routes = this.relays.map((relay) => {
          const route = relay.open(channel, 'phone', (msg) => {
            if (!live()) return;
            if (!this.link) {
              connected(link);
              this.closeRelays(relay);
            }
            if (this.link === link) hear(msg);
          });
          const link = { relayed: true, isOpen: () => true, send: route.send };
          return link;
        });
        const knock = () => routes.forEach((route) => route.send({ type: 'ping' }));
        knock();
        this.knocker = setInterval(knock, 2000);
      }, this.relayFirst ? 0 : DIRECT_MS);
    });
  }

  send(msg) {
    if (this.link?.isOpen()) this.link.send(msg);
  }

  closeRelays(keep) {
    this.relays?.forEach((relay) => relay !== keep && relay.close());
    this.relays = keep ? [keep] : null;
  }

  teardown() {
    this.attempt = null;
    clearTimeout(this.timer);
    clearTimeout(this.deadline);
    clearInterval(this.pinger);
    clearTimeout(this.relayTimer);
    clearInterval(this.knocker);
    this.closeRelays();
    this.link = null;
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
