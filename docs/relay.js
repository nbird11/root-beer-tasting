// Backup route for phones that can't connect to the host directly, which some networks prevent even on
// the same Wi-Fi. Messages go through free public MQTT brokers. They come with no guarantees, so both
// sides join all of them and use whichever answers first. Anyone can read what passes through
// one, so every message is encrypted with a key that only the phone and the host know. The phone hands
// it over while PeerJS introduces them, so the broker never sees it.

const params = new URLSearchParams(location.search);
export const relayParam = params.get('relay'); // ?relay=ws://localhost:9001 uses your own broker
export const BROKERS = relayParam ? relayParam.split(',') : [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://mqtt.eclipseprojects.io:443/mqtt',
];

const toBase64 = (bytes) => btoa(String.fromCharCode(...bytes));
const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

/** A new private channel, the same on every broker. */
export const newChannel = () => ({
  id: toBase64(crypto.getRandomValues(new Uint8Array(18))).replace(/[+/]/g, '-'),
  key: toBase64(crypto.getRandomValues(new Uint8Array(32))),
});

export const isChannel = (c) => typeof c?.id === 'string' && /^[\w-]{24}$/.test(c.id) && typeof c.key === 'string';

/** One connection to a broker, shared by every channel on it. */
export class Relay {
  constructor(broker, { onReconnect } = {}) {
    this.routes = new Map(); // topic -> callback
    this.ready = import('./vendor/mqtt.esm.js').then(({ default: mqtt }) => {
      if (this.closed) return null;
      const client = (this.client = mqtt.connect(broker, { reconnectPeriod: 2000, connectTimeout: 8000 }));
      let before = false;
      client.on('connect', () => {
        if (before) onReconnect?.();
        before = true;
      });
      client.on('message', (topic, data) => this.routes.get(topic)?.(data));
      client.on('error', () => {}); // it keeps retrying by itself
      return client;
    });
    this.ready.catch(() => {});
  }

  /** Open one side of a channel. `side` is 'host' or 'phone'. */
  open({ id, key }, side, onMessage) {
    const topic = (to) => `rootbeer-tasting/${id}/${to}`;
    const inbox = topic(side);
    const outbox = topic(side === 'host' ? 'phone' : 'host');
    const secret = crypto.subtle.importKey('raw', fromBase64(key), 'AES-GCM', false, ['encrypt', 'decrypt']);
    secret.catch(() => {});
    // Encryption is asynchronous, so queue each direction to keep messages in order.
    let sending = this.ready;
    let receiving = this.ready;

    this.routes.set(inbox, (data) => {
      receiving = receiving.then(async () => {
        const bytes = new Uint8Array(data);
        const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, 12) }, await secret, bytes.subarray(12));
        onMessage(JSON.parse(new TextDecoder().decode(plain)));
      }).catch(() => {}); // not ours, or damaged
    });
    this.ready.then((client) => client?.subscribe(inbox, { qos: 1 })).catch(() => {});

    return {
      send: (msg) => {
        sending = sending.then(async () => {
          const iv = crypto.getRandomValues(new Uint8Array(12));
          const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await secret, new TextEncoder().encode(JSON.stringify(msg))));
          const bytes = new Uint8Array(12 + sealed.length);
          bytes.set(iv);
          bytes.set(sealed, 12);
          this.client?.publish(outbox, bytes, { qos: 1 });
        }).catch(() => {});
      },
      close: () => {
        this.routes.delete(inbox);
        this.client?.unsubscribe(inbox);
      },
    };
  }

  close() {
    this.closed = true;
    this.client?.end(true);
  }
}
