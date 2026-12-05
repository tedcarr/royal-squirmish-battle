# Royal Squirmish Battle

A browser-based multiplayer battle game with a local lobby and WebSocket server.

## Local setup

Use Node.js 22 or later and pnpm 11.

```sh
pnpm install --frozen-lockfile
pnpm dev:server
# In another terminal:
pnpm dev:client
```

Open http://127.0.0.1:5053. The server runs on port 4101. Use separate browser sessions to try multiple players. This snapshot is for local development, not a hardened public game server.
