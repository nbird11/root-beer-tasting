# Root Beer Tasting

A Jackbox-style party game for a blind root beer tasting. A TV or laptop hosts the room, everyone
rates numbered cups on their phone, and the big screen reveals the ranking from last place to first.

It is a static site with no build step and no accounts.

## Play

1. Open `host.html` on the TV or laptop, list the root beers in cup order and open the room.
2. Everyone scans the QR code, or opens the site and types the room code.
3. Pour a cup, wait for the ratings, then pour the next.
4. After the last call, reveal the results one place at a time.

Keep the host page open. If it is refreshed or closed, open `host.html` again in the same browser
and the game carries on. Phones reconnect by themselves and send any rating made while disconnected.
Open the host page in only one tab.

## Publish

In the repository's Settings, open Pages and choose "Deploy from a branch", `main` and `/docs`.

## How it connects

Phones talk straight to the host's browser over WebRTC, using [PeerJS](https://peerjs.com). PeerJS's
free public service introduces the devices, so everyone needs internet access as well as the same
Wi-Fi. Guest networks often block devices from reaching each other, so use the main one.

To use your own [PeerServer](https://github.com/peers/peerjs-server), add `?signal=host:port` to the
host page's address.

## Develop

    npx http-server docs -p 8080
    node --test test/*.test.mjs

- `docs/game.js`: rules and scoring, with no DOM or network code
- `docs/net.js`: connections, reconnecting and heartbeats
- `docs/host.js`, `docs/phone.js`: the two screens
- `docs/vendor/`, `docs/fonts/`: PeerJS, qrcode-generator, Shrikhand and Figtree, with their licenses
