import { nanoid } from "nanoid";
import type { WebSocket } from "ws";
import {
  applyAction,
  BOAT_LENGTH,
  MAP_WIDTH,
  chooseCpuAction,
  createInitialState,
  posKey,
  recomputeFog,
  serializeGame,
  type ActionRequest,
  type Boat,
  type ClientEvent,
  type Difficulty,
  type GameSettings,
  type GameState,
  type PlayerId,
  type Unit,
  type WireGameState,
} from "@workspace/squirmish-engine";
import { logger } from "./logger";

export interface Session {
  token: string;
  userId: string;
  name: string;
  createdAt: number;
}

export interface LobbyGame {
  id: string;
  hostUserId: string;
  hostName: string;
  createdAt: number;
}

export interface ActiveGame {
  id: string;
  players: { p1: { userId: string; name: string }; p2: { userId: string; name: string } };
  state: GameState;
  sockets: Map<string, WebSocket>; // userId -> ws
  startedAt: number;
  abandonTimer: ReturnType<typeof setTimeout> | null;
  cpu: { slot: PlayerId; difficulty: Difficulty } | null;
  cpuRunning: boolean;
}

const CPU_USER_ID = "__cpu__";

function cpuLabel(difficulty: Difficulty): string {
  return `Computer (${difficulty[0].toUpperCase()}${difficulty.slice(1)})`;
}

export function createCpuGame(host: Session, difficulty: Difficulty): ActiveGame {
  const settings: GameSettings = {
    turnDuration: 60,
    soundEnabled: true,
    p1Name: host.name,
    p2Name: cpuLabel(difficulty),
  };
  const state = createInitialState(settings);
  recomputeFog(state, "p1");
  recomputeFog(state, "p2");

  const game: ActiveGame = {
    id: nanoid(10),
    players: {
      p1: { userId: host.userId, name: host.name },
      p2: { userId: CPU_USER_ID, name: cpuLabel(difficulty) },
    },
    state,
    sockets: new Map(),
    startedAt: Date.now(),
    abandonTimer: null,
    cpu: { slot: "p2", difficulty },
    cpuRunning: false,
  };
  activeGames.set(game.id, game);
  scheduleAbandon(game);
  return game;
}

const CPU_STEP_DELAY_MS = 450;
const CPU_MAX_STEPS = 60;

/**
 * If the active game has a CPU player whose turn is current, run the bot
 * (broadcasting after every move) until it ends its turn. Multiple invocations
 * are coalesced via the cpuRunning flag.
 */
export function maybeRunCpuTurn(game: ActiveGame) {
  if (!game.cpu) return;
  if (game.cpuRunning) return;
  if (game.state.status !== "playing") return;
  // Simultaneous play: the CPU runs whenever it has MP to spend AND
  // hasn't passed for this turn. Spending refills the opponent so the
  // CPU may regain MP mid-turn — wsHub re-triggers this on every action.
  if (game.state.passed[game.cpu.slot]) return;
  // CPU has 0 MP. If the human has already passed, no future spending will
  // refill us — we must auto-pass now or the round will deadlock (round
  // advance requires both players passed). Otherwise wait: the human is
  // still active and their next spend will refill us.
  if (game.state.movePoints[game.cpu.slot] <= 0) {
    const human: typeof game.cpu.slot = game.cpu.slot === "p1" ? "p2" : "p1";
    if (game.state.passed[human]) {
      const r = applyAction(game.state, game.cpu.slot, { type: "endTurn" });
      if (r.ok) broadcast(game, r.events);
    }
    return;
  }

  game.cpuRunning = true;
  let step = 0;

  const tick = () => {
    if (!activeGames.has(game.id)) {
      game.cpuRunning = false;
      return;
    }
    if (!game.cpu) {
      game.cpuRunning = false;
      return;
    }
    if (game.state.status !== "playing") {
      game.cpuRunning = false;
      return;
    }
    if (game.state.passed[game.cpu.slot]) {
      game.cpuRunning = false;
      return;
    }
    if (game.state.movePoints[game.cpu.slot] <= 0) {
      // Out of MP. If the human has passed, we must pass too or the round
      // deadlocks. Otherwise wait — the human's next spend will refill us
      // and wsHub will re-trigger maybeRunCpuTurn from the action handler.
      const human: typeof game.cpu.slot = game.cpu.slot === "p1" ? "p2" : "p1";
      if (game.state.passed[human]) {
        const r = applyAction(game.state, game.cpu.slot, { type: "endTurn" });
        if (r.ok) broadcast(game, r.events);
      }
      game.cpuRunning = false;
      return;
    }
    step++;
    if (step > CPU_MAX_STEPS) {
      // Safety net: end the turn so we never loop forever.
      const r = applyAction(game.state, game.cpu.slot, { type: "endTurn" });
      broadcast(game, r.events);
      game.cpuRunning = false;
      return;
    }
    const action = chooseCpuAction(game.state, game.cpu.slot, game.cpu.difficulty);
    let result;
    try {
      result = applyAction(game.state, game.cpu.slot, action ?? { type: "endTurn" });
    } catch (err) {
      logger.warn({ err }, "cpu action threw");
      const e = applyAction(game.state, game.cpu.slot, { type: "endTurn" });
      broadcast(game, e.events);
      game.cpuRunning = false;
      return;
    }
    if (!result.ok) {
      // Couldn't apply our chosen action (e.g. a same-tick re-hit on an
      // already-wounded royal returns blocked). Try one more action before
      // giving up — the AI may have other valid moves left and we don't
      // want to forfeit the rest of the turn over a single bad pick.
      const retry = chooseCpuAction(game.state, game.cpu.slot, game.cpu.difficulty);
      let retryResult: ReturnType<typeof applyAction> | null = null;
      if (retry !== null) {
        try {
          retryResult = applyAction(game.state, game.cpu.slot, retry);
        } catch (err) {
          logger.warn({ err }, "cpu retry threw");
        }
      }
      if (retryResult && retryResult.ok) {
        broadcast(game, retryResult.events, retryResult.lastPath);
        setTimeout(tick, CPU_STEP_DELAY_MS);
        return;
      }
      const e = applyAction(game.state, game.cpu.slot, { type: "endTurn" });
      broadcast(game, e.events);
      game.cpuRunning = false;
      return;
    }
    broadcast(game, result.events, result.lastPath);

    // Simultaneous play with feedback-refill: continue ticking as long as
    // we still have MP and haven't passed. If our endTurn was the second
    // one, the engine just advanced turnNumber, refilled both budgets, and
    // cleared both passed flags — so we resume on the new turn.
    if (game.state.passed[game.cpu.slot]) {
      game.cpuRunning = false;
      return;
    }
    if (game.state.movePoints[game.cpu.slot] <= 0) {
      const human: typeof game.cpu.slot = game.cpu.slot === "p1" ? "p2" : "p1";
      if (game.state.passed[human]) {
        const r = applyAction(game.state, game.cpu.slot, { type: "endTurn" });
        if (r.ok) broadcast(game, r.events);
      }
      game.cpuRunning = false;
      return;
    }
    setTimeout(tick, CPU_STEP_DELAY_MS);
  };

  setTimeout(tick, CPU_STEP_DELAY_MS);
}

const ABANDON_GRACE_MS = 2 * 60 * 1000; // 2 minutes with zero sockets → destroy game

const sessions = new Map<string, Session>(); // token -> session
const sessionsByUserId = new Map<string, Session>();
const lobbyGames = new Map<string, LobbyGame>();
const activeGames = new Map<string, ActiveGame>();

export class DisplayNameTakenError extends Error {
  constructor(public readonly name: string) {
    super(`display name "${name}" is already in use`);
    this.name = "DisplayNameTakenError";
  }
}

function isNameTaken(name: string, exceptUserId?: string): boolean {
  const norm = name.trim().toLowerCase();
  for (const s of sessions.values()) {
    if (exceptUserId && s.userId === exceptUserId) continue;
    if (s.name.trim().toLowerCase() === norm) return true;
  }
  return false;
}

export function createSession(rawName: string): Session {
  const name = rawName.trim().slice(0, 24) || "Player";
  if (isNameTaken(name)) throw new DisplayNameTakenError(name);
  const userId = nanoid(12);
  const token = nanoid(32);
  const session: Session = { token, userId, name, createdAt: Date.now() };
  sessions.set(token, session);
  sessionsByUserId.set(userId, session);
  return session;
}

export function getSessionByToken(token: string | undefined | null): Session | null {
  if (!token) return null;
  return sessions.get(token) ?? null;
}

export function listLobby(): LobbyGame[] {
  return Array.from(lobbyGames.values()).sort((a, b) => b.createdAt - a.createdAt);
}

export function createLobbyGame(host: Session): LobbyGame {
  // One waiting game per user — drop any prior waiting game they had.
  for (const [id, g] of lobbyGames) {
    if (g.hostUserId === host.userId) lobbyGames.delete(id);
  }
  const game: LobbyGame = {
    id: nanoid(10),
    hostUserId: host.userId,
    hostName: host.name,
    createdAt: Date.now(),
  };
  lobbyGames.set(game.id, game);
  return game;
}

export function cancelLobbyGame(gameId: string, userId: string): boolean {
  const g = lobbyGames.get(gameId);
  if (!g || g.hostUserId !== userId) return false;
  lobbyGames.delete(gameId);
  return true;
}

export type JoinResult =
  | { kind: "ok"; game: ActiveGame }
  | { kind: "alreadyInGame"; game: ActiveGame }
  | { kind: "notFound" }
  | { kind: "selfJoin" };

export function joinLobbyGame(gameId: string, joiner: Session): JoinResult {
  const existing = getActiveGameForUser(joiner.userId);
  if (existing) return { kind: "alreadyInGame", game: existing };

  const lobby = lobbyGames.get(gameId);
  if (!lobby) return { kind: "notFound" };
  if (lobby.hostUserId === joiner.userId) return { kind: "selfJoin" };
  const host = sessionsByUserId.get(lobby.hostUserId);
  if (!host) {
    lobbyGames.delete(gameId);
    return { kind: "notFound" };
  }
  // Defensive: if the host somehow already has an active game, refuse the join
  // (the lobby slot is stale).
  const hostActive = getActiveGameForUser(host.userId);
  if (hostActive) {
    lobbyGames.delete(gameId);
    return { kind: "notFound" };
  }

  lobbyGames.delete(gameId);
  const settings: GameSettings = {
    turnDuration: 60,
    soundEnabled: true,
    p1Name: host.name,
    p2Name: joiner.name,
  };
  // PvP games start in the map-pick phase. The server still seeds a
  // fully-formed default board so the GameState invariants hold; the
  // client overlays the picker UI and engine actions other than
  // `pickMap` are rejected until one of the two players chooses a map.
  const state = createInitialState(settings, { mapPickPhase: true });
  recomputeFog(state, "p1");
  recomputeFog(state, "p2");

  const game: ActiveGame = {
    id: lobby.id,
    players: {
      p1: { userId: host.userId, name: host.name },
      p2: { userId: joiner.userId, name: joiner.name },
    },
    state,
    sockets: new Map(),
    startedAt: Date.now(),
    abandonTimer: null,
    cpu: null,
    cpuRunning: false,
  };
  activeGames.set(game.id, game);
  scheduleAbandon(game);
  return { kind: "ok", game };
}

export function getActiveGame(gameId: string): ActiveGame | null {
  return activeGames.get(gameId) ?? null;
}

export function getActiveGameForUser(userId: string): ActiveGame | null {
  for (const g of activeGames.values()) {
    if (g.players.p1.userId === userId || g.players.p2.userId === userId) return g;
  }
  return null;
}

export function playerSlotForUser(game: ActiveGame, userId: string): PlayerId | null {
  if (game.players.p1.userId === userId) return "p1";
  if (game.players.p2.userId === userId) return "p2";
  return null;
}

export interface SnapshotMessage {
  type: "snapshot";
  game: WireGameState;
  players: ActiveGame["players"];
  events: ClientEvent[];
  lastPath?: { unitId: string; path: { x: number; y: number }[] };
}

export interface RoomClosedMessage {
  type: "roomClosed";
  reason: string;
}

export type ServerMessage = SnapshotMessage | RoomClosedMessage;

/**
 * Build a snapshot tailored for one player: redact enemy units/boats hidden
 * by fog of war, and only send that player's fog array.
 */
export function snapshotFor(
  game: ActiveGame,
  slot: PlayerId,
  events: ClientEvent[] = [],
  lastPath?: SnapshotMessage["lastPath"],
): SnapshotMessage {
  const fog = slot === "p1" ? game.state.fogP1 : game.state.fogP2;
  const visibleUnits: Record<string, Unit> = {};
  const visibleUnitsByNum: Record<number, string> = {};
  for (const u of Object.values(game.state.units)) {
    if (u.playerId === slot) {
      visibleUnits[u.id] = u;
      visibleUnitsByNum[u.numericId] = u.id;
      continue;
    }
    // Enemy unit: visible only when the viewer currently has line-of-sight
    // to ANY cell of the unit's tile (or, if embarked, any of the boat's
    // BOAT_LENGTH footprint cells). Fog values are 0=never seen,
    // 1=explored-no-LOS, 2=currently in LOS.
    const inBoat = u.inBoat ? game.state.boats[u.inBoat] : undefined;
    let visible = false;
    if (inBoat) {
      for (let i = 0; i < BOAT_LENGTH && !visible; i++) {
        const cx = inBoat.pos.x + i;
        if (cx < 0 || cx >= MAP_WIDTH) continue;
        if (fog[posKey(cx, inBoat.pos.y)] >= 2) visible = true;
      }
    } else {
      visible = fog[posKey(u.pos.x, u.pos.y)] >= 2;
    }
    if (visible) {
      visibleUnits[u.id] = u;
      visibleUnitsByNum[u.numericId] = u.id;
    }
  }
  const visibleBoats: Record<string, Boat> = {};
  const visibleBoatsByNum: Record<number, string> = {};
  for (const b of Object.values(game.state.boats)) {
    let boatVisible = b.playerId === slot;
    if (!boatVisible) {
      for (let i = 0; i < BOAT_LENGTH && !boatVisible; i++) {
        const cx = b.pos.x + i;
        if (cx < 0 || cx >= MAP_WIDTH) continue;
        if (fog[posKey(cx, b.pos.y)] >= 2) boatVisible = true;
      }
    }
    if (boatVisible) {
      visibleBoats[b.id] = b;
      visibleBoatsByNum[b.numericId] = b.id;
    }
  }
  const len = game.state.positionGrid.length;
  const positionGrid = new Int32Array(len);
  const boatGrid = new Int32Array(len);
  for (let i = 0; i < len; i++) {
    const n = game.state.positionGrid[i];
    positionGrid[i] = n !== -1 && visibleUnitsByNum[n] !== undefined ? n : -1;
    const m = game.state.boatGrid[i];
    boatGrid[i] = m !== -1 && visibleBoatsByNum[m] !== undefined ? m : -1;
  }
  const blankFog = new Uint8Array(len);
  const filtered: GameState = {
    ...game.state,
    units: visibleUnits,
    unitsByNumericId: visibleUnitsByNum,
    boats: visibleBoats,
    boatsByNumericId: visibleBoatsByNum,
    positionGrid,
    boatGrid,
    fogP1: slot === "p1" ? game.state.fogP1 : blankFog,
    fogP2: slot === "p2" ? game.state.fogP2 : blankFog,
  };
  return {
    type: "snapshot",
    game: serializeGame(filtered),
    players: game.players,
    events,
    lastPath,
  };
}

export function broadcast(
  game: ActiveGame,
  events: ClientEvent[] = [],
  lastPath?: SnapshotMessage["lastPath"],
) {
  for (const [userId, ws] of game.sockets) {
    if (ws.readyState !== ws.OPEN) continue;
    const slot = playerSlotForUser(game, userId);
    if (!slot) continue;
    try {
      ws.send(JSON.stringify(snapshotFor(game, slot, events, lastPath)));
    } catch (err) {
      logger.warn({ err }, "broadcast send failed");
    }
  }
}

function scheduleAbandon(game: ActiveGame) {
  if (game.abandonTimer) return;
  game.abandonTimer = setTimeout(() => {
    // Only destroy if still abandoned.
    if (game.sockets.size === 0) {
      destroyActiveGame(game.id, "Both players left the game");
    }
  }, ABANDON_GRACE_MS);
}

function clearAbandon(game: ActiveGame) {
  if (game.abandonTimer) {
    clearTimeout(game.abandonTimer);
    game.abandonTimer = null;
  }
}

export function attachSocket(game: ActiveGame, userId: string, ws: WebSocket) {
  const prev = game.sockets.get(userId);
  if (prev && prev !== ws && prev.readyState === prev.OPEN) {
    try {
      prev.close(4000, "replaced by newer connection");
    } catch {
      /* ignore */
    }
  }
  game.sockets.set(userId, ws);
  clearAbandon(game);
}

export function detachSocket(game: ActiveGame, userId: string, ws: WebSocket) {
  const cur = game.sockets.get(userId);
  if (cur === ws) game.sockets.delete(userId);
  if (game.sockets.size === 0) scheduleAbandon(game);
}

export function applyClientAction(game: ActiveGame, userId: string, action: ActionRequest) {
  const slot = playerSlotForUser(game, userId);
  if (!slot) return { ok: false, events: [] as ClientEvent[] };
  // The CPU pseudo-user must never accept actions over the wire.
  if (slot === game.cpu?.slot) return { ok: false, events: [] as ClientEvent[] };
  // Map-pick is a special transition: the engine just records the
  // chosen theme and clears the lock, but we want the actual playable
  // board (units, fog, RNG-scattered trees/rocks) to be regenerated
  // *with* the new theme baked in so the client's terrain-bake key
  // (board reference identity) flips and rebakes the right palette.
  // First-write-wins is enforced by the engine guard on mapPickPhase.
  if (action.type === "pickMap" && game.state.mapPickPhase) {
    const r = applyAction(game.state, slot, action);
    if (!r.ok) return r;
    const fresh = createInitialState(game.state.settings, { theme: action.theme, mapPickPhase: false });
    recomputeFog(fresh, "p1");
    recomputeFog(fresh, "p2");
    game.state = fresh;
    return r;
  }
  return applyAction(game.state, slot, action);
}

export function destroyActiveGame(gameId: string, reason: string) {
  const game = activeGames.get(gameId);
  if (!game) return;
  clearAbandon(game);
  const payload = JSON.stringify({ type: "roomClosed", reason } as RoomClosedMessage);
  for (const ws of game.sockets.values()) {
    try {
      if (ws.readyState === ws.OPEN) ws.send(payload);
      ws.close(4001, reason);
    } catch {
      /* ignore */
    }
  }
  activeGames.delete(gameId);
}
