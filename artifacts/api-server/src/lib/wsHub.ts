import type { Server as HttpServer, IncomingMessage } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import { logger } from "./logger";
import {
  applyClientAction,
  attachSocket,
  broadcast,
  detachSocket,
  getActiveGame,
  getSessionByToken,
  maybeRunCpuTurn,
  playerSlotForUser,
  snapshotFor,
} from "./multiplayer";
import { MAP_HEIGHT, MAP_WIDTH, MAPS, type ActionRequest, type MapTheme, type Position } from "@workspace/squirmish-engine";

const VALID_THEMES = new Set<MapTheme>(MAPS.map((m) => m.id));

interface ClientMessage {
  type: "action";
  action: ActionRequest;
}

const MAX_FRAME_BYTES = 4096;
const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;

function parseQuery(url: string | undefined): URLSearchParams {
  const u = new URL(url ?? "/", "http://localhost");
  return u.searchParams;
}

function isValidPos(v: unknown): v is Position {
  if (!v || typeof v !== "object") return false;
  const p = v as { x?: unknown; y?: unknown };
  return (
    typeof p.x === "number" && Number.isInteger(p.x) && p.x >= 0 && p.x < MAP_WIDTH &&
    typeof p.y === "number" && Number.isInteger(p.y) && p.y >= 0 && p.y < MAP_HEIGHT
  );
}

function isValidId(v: unknown): v is string {
  return typeof v === "string" && ID_RE.test(v);
}

function parseAction(raw: unknown): ActionRequest | null {
  if (!raw || typeof raw !== "object") return null;
  const a = raw as { type?: unknown };
  switch (a.type) {
    case "move": {
      const r = raw as { unitId?: unknown; target?: unknown };
      return isValidId(r.unitId) && isValidPos(r.target) ? { type: "move", unitId: r.unitId, target: r.target } : null;
    }
    case "moveBoat": {
      const r = raw as { boatId?: unknown; target?: unknown };
      return isValidId(r.boatId) && isValidPos(r.target) ? { type: "moveBoat", boatId: r.boatId, target: r.target } : null;
    }
    case "disembark": {
      const r = raw as { boatId?: unknown; target?: unknown };
      return isValidId(r.boatId) && isValidPos(r.target) ? { type: "disembark", boatId: r.boatId, target: r.target } : null;
    }
    case "attack": {
      const r = raw as { attackerId?: unknown; targetUnitId?: unknown };
      return isValidId(r.attackerId) && isValidId(r.targetUnitId) ? { type: "attack", attackerId: r.attackerId, targetUnitId: r.targetUnitId } : null;
    }
    case "attackBoat": {
      const r = raw as { attackerId?: unknown; targetBoatId?: unknown };
      return isValidId(r.attackerId) && isValidId(r.targetBoatId) ? { type: "attackBoat", attackerId: r.attackerId, targetBoatId: r.targetBoatId } : null;
    }
    case "boatAttackUnit": {
      const r = raw as { attackerBoatId?: unknown; targetUnitId?: unknown };
      return isValidId(r.attackerBoatId) && isValidId(r.targetUnitId)
        ? { type: "boatAttackUnit", attackerBoatId: r.attackerBoatId, targetUnitId: r.targetUnitId }
        : null;
    }
    case "boatAttackBoat": {
      const r = raw as { attackerBoatId?: unknown; targetBoatId?: unknown };
      return isValidId(r.attackerBoatId) && isValidId(r.targetBoatId)
        ? { type: "boatAttackBoat", attackerBoatId: r.attackerBoatId, targetBoatId: r.targetBoatId }
        : null;
    }
    case "pickMap": {
      const r = raw as { theme?: unknown };
      return typeof r.theme === "string" && VALID_THEMES.has(r.theme as MapTheme)
        ? { type: "pickMap", theme: r.theme as MapTheme }
        : null;
    }
    case "endTurn":
      return { type: "endTurn" };
    default:
      return null;
  }
}

export function attachWsHub(server: HttpServer) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES });

  server.on("upgrade", (req: IncomingMessage, socket, head) => {
    const url = req.url ?? "/";
    if (!url.startsWith("/api/ws")) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req);
    });
  });

  wss.on("connection", (ws: WebSocket, req: IncomingMessage) => {
    const params = parseQuery(req.url);
    const token = params.get("token");
    const gameId = params.get("gameId");

    const session = getSessionByToken(token);
    if (!session) {
      ws.close(4401, "unauthorized");
      return;
    }
    if (!gameId) {
      ws.close(4400, "gameId required");
      return;
    }
    const game = getActiveGame(gameId);
    if (!game) {
      ws.close(4404, "game not found");
      return;
    }
    const slot = playerSlotForUser(game, session.userId);
    if (!slot) {
      ws.close(4403, "not a player in this game");
      return;
    }

    attachSocket(game, session.userId, ws);
    // Initial snapshot is per-slot redacted.
    try {
      ws.send(JSON.stringify(snapshotFor(game, slot)));
    } catch (err) {
      logger.warn({ err }, "initial snapshot send failed");
    }
    // If this is a CPU game and somehow it's the bot's turn already,
    // get it moving on (re)connect.
    maybeRunCpuTurn(game);

    ws.on("message", (raw) => {
      let parsed: ClientMessage | null = null;
      try {
        const text = raw.toString();
        if (text.length > MAX_FRAME_BYTES) return;
        parsed = JSON.parse(text);
      } catch {
        return;
      }
      if (!parsed || parsed.type !== "action") return;
      const action = parseAction(parsed.action);
      if (!action) return;

      let result;
      try {
        result = applyClientAction(game, session.userId, action);
      } catch (err) {
        logger.warn({ err, userId: session.userId, action: action.type }, "engine threw applying action");
        // Resync the offender so they aren't stuck on a stale view.
        try { ws.send(JSON.stringify(snapshotFor(game, slot))); } catch { /* ignore */ }
        return;
      }
      if (!result.ok) {
        try { ws.send(JSON.stringify(snapshotFor(game, slot))); } catch { /* ignore */ }
        return;
      }
      broadcast(game, result.events, result.lastPath);
      // If the human just ended their turn into the CPU's turn, kick off the bot.
      maybeRunCpuTurn(game);
    });

    ws.on("close", () => {
      detachSocket(game, session.userId, ws);
    });

    ws.on("error", (err) => {
      logger.warn({ err }, "websocket error");
    });
  });

  return wss;
}
