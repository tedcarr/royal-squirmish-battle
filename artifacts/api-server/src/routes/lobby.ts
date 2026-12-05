import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import {
  cancelLobbyGame,
  createCpuGame,
  createLobbyGame,
  destroyActiveGame,
  getActiveGame,
  getActiveGameForUser,
  getSessionByToken,
  joinLobbyGame,
  listLobby,
  playerSlotForUser,
  type Session,
} from "../lib/multiplayer";
import type { Difficulty } from "@workspace/squirmish-engine";
import { readToken } from "./auth";

const router: IRouter = Router();

interface AuthedRequest extends Request {
  session?: Session;
}

function requireSession(req: AuthedRequest, res: Response, next: NextFunction) {
  const token = readToken(req);
  const session = getSessionByToken(token);
  if (!session) {
    res.status(401).json({ error: "not signed in" });
    return;
  }
  req.session = session;
  next();
}

router.get("/games", requireSession, (_req: AuthedRequest, res) => {
  res.json({ games: listLobby() });
});

router.post("/games", requireSession, (req: AuthedRequest, res) => {
  // Don't let a player who's already mid-game spawn another lobby slot.
  const active = getActiveGameForUser(req.session!.userId);
  if (active) {
    res.json({
      kind: "active",
      gameId: active.id,
      slot: playerSlotForUser(active, req.session!.userId),
    });
    return;
  }
  const lobby = createLobbyGame(req.session!);
  res.json({ kind: "waiting", gameId: lobby.id });
});

router.post("/games/cpu", requireSession, (req: AuthedRequest, res) => {
  const raw = String(req.body?.difficulty ?? "medium").toLowerCase();
  const difficulty: Difficulty =
    raw === "easy" || raw === "hard" ? raw : "medium";

  const existing = getActiveGameForUser(req.session!.userId);
  if (existing) {
    res.json({
      kind: "active",
      gameId: existing.id,
      slot: playerSlotForUser(existing, req.session!.userId),
    });
    return;
  }
  const game = createCpuGame(req.session!, difficulty);
  res.json({
    kind: "active",
    gameId: game.id,
    slot: playerSlotForUser(game, req.session!.userId),
  });
});

router.post("/games/:id/join", requireSession, (req: AuthedRequest, res) => {
  const gameId = String(req.params.id);
  const result = joinLobbyGame(gameId, req.session!);
  if (result.kind === "ok" || result.kind === "alreadyInGame") {
    res.json({
      kind: "active",
      gameId: result.game.id,
      slot: playerSlotForUser(result.game, req.session!.userId),
    });
    return;
  }
  if (result.kind === "selfJoin") {
    res.status(400).json({ error: "cannot join your own game" });
    return;
  }
  res.status(404).json({ error: "game unavailable" });
});

router.delete("/games/:id", requireSession, (req: AuthedRequest, res) => {
  const ok = cancelLobbyGame(String(req.params.id), req.session!.userId);
  res.json({ ok });
});

// Leave the user's currently-active game (forfeit). For CPU games this just
// destroys the room. For PvP games the other player receives a roomClosed
// message via the existing destroy broadcast. We intentionally don't auto-
// rejoin into a game the player explicitly walked away from.
router.post("/me/leave", requireSession, (req: AuthedRequest, res) => {
  const active = getActiveGameForUser(req.session!.userId);
  if (!active) {
    res.json({ ok: true });
    return;
  }
  const reason = active.cpu ? "You left the game." : "Opponent left the game.";
  destroyActiveGame(active.id, reason);
  res.json({ ok: true });
});

router.get("/me/game", requireSession, (req: AuthedRequest, res) => {
  const active = getActiveGameForUser(req.session!.userId);
  if (active) {
    res.json({
      kind: "active",
      gameId: active.id,
      slot: playerSlotForUser(active, req.session!.userId),
    });
    return;
  }
  // Look for a lobby game they hosted.
  const waiting = listLobby().find((g) => g.hostUserId === req.session!.userId);
  if (waiting) {
    res.json({ kind: "waiting", gameId: waiting.id });
    return;
  }
  res.json({ kind: "none" });
});

router.get("/games/:id", requireSession, (req: AuthedRequest, res) => {
  const game = getActiveGame(String(req.params.id));
  if (game) {
    const slot = playerSlotForUser(game, req.session!.userId);
    if (!slot) {
      res.status(403).json({ error: "not a player in this game" });
      return;
    }
    res.json({ kind: "active", gameId: game.id, slot, players: game.players });
    return;
  }
  res.status(404).json({ error: "not found" });
});

export default router;
