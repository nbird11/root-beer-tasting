# Root Beer Tasting

A Jackbox-style party game for a blind root beer tasting. One person hosts from their phone, everyone
else matches the numbered cups to brands on theirs, and every phone shows the reveal and the ranking.
You can also host on a TV or laptop that everyone watches.

It is a static site with no build step and no accounts.

## Play

1. Open `host.html` on the host's phone, enter which brand is in each numbered cup and open the room.
   This is the answer key, so do it while the tasters aren't looking.
   To host on a TV or laptop, turn on "Show this screen on a TV".
2. Everyone scans the QR code, or opens the site and types the room code.
3. Everyone tastes the cups and matches each number to a brand. Answers save as they go.
4. Reveal the cups one at a time, then the winner.

Keep the host page open. The game pauses while the host's phone is locked. If it is refreshed or closed, open `host.html` again in the same browser
and the game carries on. Phones reconnect by themselves and send any answers changed while disconnected.
Open the host page in only one tab.

## Publish

In the repository's Settings, open Pages and choose "Deploy from a branch", `main` and `/docs`.

## How it connects

Phones talk straight to the host's browser over WebRTC, using [PeerJS](https://peerjs.com). PeerJS's
free public service introduces the devices, so everyone needs internet access as well as the same
Wi-Fi. If a network stops two devices from
connecting directly, that phone's messages go through free
public message brokers (EMQX, HiveMQ or Eclipse) instead, encrypted so they can't read them.

To use your own [PeerServer](https://github.com/peers/peerjs-server), add `?signal=host:port` to the
host page's address. `?relay=wss://...` does the same for the backup MQTT brokers.

## Develop

    npx http-server docs -p 8080
    node --test test/*.test.mjs

- `docs/game.js`: rules and scoring, with no DOM or network code
- `docs/net.js`: connections, reconnecting and heartbeats
- `docs/relay.js`: the encrypted backup route
- `docs/host.js`, `docs/phone.js`: the two screens
- `docs/vendor/`, `docs/fonts/`: PeerJS, MQTT.js, qrcode-generator, Shrikhand and Figtree, with their licenses
