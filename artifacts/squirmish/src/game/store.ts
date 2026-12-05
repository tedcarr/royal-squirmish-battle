import { create } from 'zustand';
import { enableMapSet } from 'immer';
import { immer } from 'zustand/middleware/immer';
import {
  GameState,
  Position,
  GameSettings,
  PlayerId,
  ActionRequest,
  MapTheme,
  ClientEvent,
  createInitialState,
  posKey,
  recomputeFog,
  deserializeGame,
  bfsBoatReachable,
  closestBoatCell,
  chebyshev,
  BOAT_LENGTH,
  MAP_WIDTH,
  MAP_HEIGHT,
} from '@workspace/squirmish-engine';
import { effects } from './effects';
import { audio } from './audio';
import {
  GameSocket,
  PlayersInfo,
  SessionInfo,
  ServerMessage,
  loadSession,
  saveSession,
  clearStoredSession,
  leaveActiveGame,
} from './multiplayer';

enableMapSet();

export type GamePhase = 'login' | 'lobby' | 'waiting' | 'connecting' | 'playing' | 'roomClosed';

interface NetInfo {
  gameId: string;
  slot: PlayerId;
  players: PlayersInfo | null;
  status: 'connecting' | 'open' | 'closed';
}

interface StoreState {
  // Session / phase
  session: SessionInfo | null;
  phase: GamePhase;
  net: NetInfo | null;
  roomClosedReason: string | null;
  waitingGameId: string | null;
  awaitingServer: boolean;

  // Local UI state
  game: GameState;
  selectedUnitId: string | null;
  // When the player shift-drags a rectangle, every friendly unit inside the
  // rect gets selected. The single-unit selection (selectedUnitId) tracks
  // the "primary" of the group — used for things that only make sense for
  // one piece (attacks, boarding, etc). When a single unit is selected,
  // selectedUnitIds === [selectedUnitId].
  selectedUnitIds: string[];
  selectedBoatId: string | null;
  hoveredCell: Position | null;
  lastPaths: Record<string, Position[]>;
  // When non-null, a modal explains why the attack the player just tried
  // to perform is illegal (e.g. queens can't kill, king already used his
  // one shot). Cleared by the user dismissing the modal.
  attackBlockMessage: string | null;

  // Auth/lobby orchestration
  setSession: (s: SessionInfo | null) => void;
  goToLobby: () => void;
  setWaiting: (gameId: string | null) => void;
  enterGame: (gameId: string, slot: PlayerId) => void;
  leaveGame: () => void;
  dismissRoomClosed: () => void;

  // Local-only UI actions
  selectUnit: (id: string | null) => void;
  selectMultipleUnits: (ids: string[]) => void;
  selectBoat: (id: string | null) => void;
  setHovered: (pos: Position | null) => void;

  // Online game actions (these send over WS; preserving the legacy boolean signature)
  moveSelectedTo: (target: Position) => boolean;
  // When an army (>= 2 units) is selected, walking is dispatched as one
  // `move` per unit. Each unit pays its own MP, so groups eat steps fast.
  moveSelectedGroupTo: (target: Position) => boolean;
  moveBoatTo: (target: Position) => boolean;
  disembarkAt: (target: Position) => boolean;
  attack: (targetUnitId: string) => boolean;
  attackBoat: (targetBoatId: string) => boolean;
  // Pre-game map vote. First click that reaches the server wins; the
  // loser's call is silently no-op'd by the engine guard.
  pickMap: (theme: MapTheme) => boolean;
  boatAttackUnit: (targetUnitId: string) => boolean;
  boatAttackBoat: (targetBoatId: string) => boolean;
  endTurn: () => void;
  dismissAttackBlock: () => void;

  // Legacy stubs preserved for backward compat with existing components
  newGame: (settings: GameSettings) => void;
  startPlaying: () => void;
  tickTimer: () => void;
}

let socket: GameSocket | null = null;

// Returns a player-facing reason the chosen attacker can't attack, or null
// if the attack should proceed to the server. Mirrors the engine guards in
// `applyAttack`/`applyAttackBoat` for queens and one-shot kings.
function blockMessageFor(game: GameState, attackerId: string): string | null {
  const u = game.units[attackerId];
  if (!u) return null;
  if (u.type === 'queen') return "Your queen can't kill!";
  if (u.type === 'king' && u.hasAttackedEverGame) {
    return "Your king already used his one killer attack!";
  }
  return null;
}

function freshGame(): GameState {
  const state = createInitialState({ turnDuration: 60, soundEnabled: false, p1Name: 'P1', p2Name: 'P2' });
  recomputeFog(state, 'p1');
  recomputeFog(state, 'p2');
  return state;
}

function applyEvents(events: ClientEvent[]) {
  for (const e of events) {
    switch (e.type) {
      case 'effect.popup': effects.emit({ type: 'popup', cell: e.cell, text: e.text, color: e.color }); break;
      case 'effect.death': effects.emit({ type: 'death', cell: e.cell, color: e.color }); break;
      case 'effect.shake': effects.emit({ type: 'shake', magnitude: e.magnitude, duration: e.duration }); break;
      case 'effect.hitstop': effects.emit({ type: 'hitstop', duration: e.duration }); break;
      case 'effect.pulse': effects.emit({ type: 'pulse', unitId: e.unitId, duration: e.duration }); break;
      case 'audio.hit': audio.playHit(); break;
      case 'audio.boatRow': audio.playBoatRow(); break;
      case 'audio.boardBoat': audio.playBoardBoat(); break;
      case 'audio.gameOver': audio.playGameOver(); break;
    }
  }
}

function teardownSocket() {
  if (socket) { socket.dispose(); socket = null; }
}

export const useGameStore = create<StoreState>()(
  immer((set, get) => {
    // Restore persisted session (if any) so refresh keeps the player logged in.
    const restored = typeof window !== 'undefined' ? loadSession() : null;

    function send(action: ActionRequest): boolean {
      const s = get();
      if (!s.net || s.net.status !== 'open') return false;
      if (!socket) return false;
      const ok = socket.send(action);
      if (ok) set((state) => { state.awaitingServer = true; });
      return ok;
    }

    /**
     * In simultaneous play either player can act anytime, gated on:
     *   1. They haven't passed yet for this turn, AND
     *   2. They still have MP available (opponent activity may refill).
     * Returning true when there's no net session keeps offline/single-
     * player code paths working unchanged.
     */
    function canAct(): boolean {
      const s = get();
      if (!s.net) return true;
      if (s.game.passed[s.net.slot]) return false;
      return s.game.movePoints[s.net.slot] > 0;
    }

    return {
      session: restored,
      phase: restored ? 'lobby' : 'login',
      net: null,
      roomClosedReason: null,
      waitingGameId: null,
      awaitingServer: false,

      game: freshGame(),
      selectedUnitId: null,
      selectedUnitIds: [],
      selectedBoatId: null,
      hoveredCell: null,
      lastPaths: {},
      attackBlockMessage: null,

      setSession: (s) => set((state) => {
        state.session = s;
        if (s) { saveSession(s); state.phase = 'lobby'; }
        else { clearStoredSession(); state.phase = 'login'; teardownSocket(); state.net = null; }
      }),

      goToLobby: () => set((state) => {
        teardownSocket();
        state.net = null;
        state.waitingGameId = null;
        state.roomClosedReason = null;
        state.phase = 'lobby';
        state.selectedUnitId = null;
        state.selectedUnitIds = [];
        state.selectedBoatId = null;
      }),

      setWaiting: (gameId) => set((state) => {
        state.waitingGameId = gameId;
        state.phase = gameId ? 'waiting' : 'lobby';
      }),

      enterGame: (gameId, slot) => {
        const sess = get().session;
        if (!sess) return;
        teardownSocket();
        set((state) => {
          state.net = { gameId, slot, players: null, status: 'connecting' };
          state.phase = 'connecting';
          state.waitingGameId = null;
          state.selectedUnitId = null;
          state.selectedUnitIds = [];
          state.selectedBoatId = null;
          state.lastPaths = {};
        });

        // Capture the gameId locally so handlers from a stale socket can be
        // ignored if the user has since switched/left the game.
        const expectedGameId = gameId;
        const isCurrent = () => get().net?.gameId === expectedGameId;

        const onMessage = (msg: ServerMessage) => {
          if (!isCurrent()) return;
          if (msg.type === 'snapshot') {
            set((state) => {
              const wasPlaying = state.phase === 'playing';
              const prevGame = state.game;
              const newGameState = deserializeGame(msg.game);
              // The server never ticks the per-turn clock between actions
              // (it only resets it on endTurn). If we let every snapshot
              // overwrite our locally-ticked timeLeft, the timer would
              // snap back to its full value after every move. Preserve
              // the client's countdown unless the turn actually changed
              // (different active player or turn number), in which case
              // we accept the server's fresh value.
              if (
                wasPlaying &&
                prevGame.turnNumber === newGameState.turnNumber
              ) {
                newGameState.timeLeft = Math.min(prevGame.timeLeft, newGameState.timeLeft);
              }
              state.game = newGameState;
              if (state.net) state.net.players = msg.players;
              state.phase = 'playing';
              state.awaitingServer = false;
              if (msg.lastPath && msg.lastPath.path.length > 0) {
                state.lastPaths[msg.lastPath.unitId] = msg.lastPath.path;
              }
              if (state.selectedUnitId && !newGameState.units[state.selectedUnitId]) {
                state.selectedUnitId = null;
              }
              // Drop any group members that died, boarded, or otherwise
              // vanished from the latest snapshot so the army stays accurate.
              if (state.selectedUnitIds.length > 0) {
                state.selectedUnitIds = state.selectedUnitIds.filter((id) => {
                  const u = newGameState.units[id];
                  return !!u && !u.inBoat;
                });
              }
              // Always normalise the selection invariant: if a group still
              // has members, the primary must be one of them; otherwise it
              // must be null. This keeps the single-select fallback path
              // (selectedUnitId-driven) working when only one army member
              // survives an exchange.
              if (state.selectedUnitIds.length > 0) {
                if (!state.selectedUnitId || !state.selectedUnitIds.includes(state.selectedUnitId)) {
                  state.selectedUnitId = state.selectedUnitIds[0];
                }
              } else if (state.selectedUnitId && !newGameState.units[state.selectedUnitId]) {
                state.selectedUnitId = null;
              }
              if (state.selectedBoatId && !newGameState.boats[state.selectedBoatId]) {
                state.selectedBoatId = null;
              }
              // If our selected unit just boarded a boat, transfer the
              // selection to that boat so the next click sails it instead
              // of being a no-op on a hidden passenger.
              if (state.selectedUnitId) {
                const su = newGameState.units[state.selectedUnitId];
                if (su && su.inBoat && newGameState.boats[su.inBoat]) {
                  state.selectedBoatId = su.inBoat;
                  state.selectedUnitId = null;
                }
              }
              // Auto-select a soldier on the first snapshot of a fresh
              // game so the player can click the map immediately and have
              // their unit move. We only do this on the transition into
              // 'playing' (not every snapshot) so we don't override the
              // player's deliberate deselects mid-game.
              if (
                !wasPlaying &&
                !state.selectedUnitId &&
                !state.selectedBoatId &&
                state.net
              ) {
                const slot = state.net.slot;
                // Prefer infantry; fall back to any non-royal unit.
                let pick = Object.values(newGameState.units).find(
                  (u) => u.playerId === slot && u.type === 'infantry' && !u.inBoat,
                );
                if (!pick) {
                  pick = Object.values(newGameState.units).find(
                    (u) => u.playerId === slot && u.type !== 'king' && u.type !== 'queen' && !u.inBoat,
                  );
                }
                if (pick) {
                  state.selectedUnitId = pick.id;
                  state.selectedUnitIds = [pick.id];
                }
              }
            });
            applyEvents(msg.events);
          } else if (msg.type === 'roomClosed') {
            set((state) => {
              state.phase = 'roomClosed';
              state.roomClosedReason = msg.reason;
              state.net = null;
            });
            teardownSocket();
          }
        };

        const onStatus = (status: 'connecting' | 'open' | 'closed') => {
          if (!isCurrent()) return;
          set((state) => { if (state.net) state.net.status = status; });
        };

        socket = new GameSocket(sess.token, gameId, { onMessage, onStatus });
      },

      leaveGame: () => {
        // Tell the server to forfeit/destroy our active game so the lobby's
        // resume-active-game logic doesn't immediately put us back in. We
        // wait for the request (with a short timeout inside leaveActiveGame)
        // before flipping phase to 'lobby' so LobbyPage's mount fetch sees
        // the post-destroy state.
        const sess = get().session;
        teardownSocket();
        const finish = () => set((state) => {
          state.net = null;
          state.phase = 'lobby';
          state.waitingGameId = null;
          state.roomClosedReason = null;
          state.selectedUnitId = null;
          state.selectedUnitIds = [];
          state.selectedBoatId = null;
        });
        if (sess) {
          void leaveActiveGame(sess.token).finally(finish);
        } else {
          finish();
        }
      },

      dismissRoomClosed: () => set((state) => {
        state.roomClosedReason = null;
        state.phase = 'lobby';
      }),

      selectUnit: (id) => set((state) => {
        state.selectedUnitId = id;
        state.selectedUnitIds = id ? [id] : [];
        state.selectedBoatId = null;
      }),
      selectMultipleUnits: (ids) => set((state) => {
        state.selectedUnitIds = ids.slice();
        state.selectedUnitId = ids[0] ?? null;
        state.selectedBoatId = null;
      }),
      selectBoat: (id) => set((state) => {
        state.selectedBoatId = id;
        state.selectedUnitId = null;
        state.selectedUnitIds = [];
      }),
      setHovered: (pos) => set((state) => { state.hoveredCell = pos; }),

      moveSelectedTo: (target) => {
        const s = get();
        if (!canAct()) return false;
        const unitId = s.selectedUnitId;
        const boatId = s.selectedBoatId;
        if (unitId) {
          return send({ type: 'move', unitId, target });
        }
        if (boatId) {
          // When a boat is selected, treat clicks on land as either disembark
          // (if the click is on a shore tile already adjacent to the ship) or
          // a "sail toward" — find the reachable anchor that brings any of
          // our hull segments closest to the clicked land cell, and send a
          // moveBoat there. Clicks on river just forward the target as-is.
          const terrain = s.game.board[target.y]?.[target.x]?.terrain;
          const boat = s.game.boats[boatId];
          if (boat && boat.passengers.length > 0 && (terrain === 'land' || terrain === 'bridge')) {
            const isAdjacentToShip = chebyshev(closestBoatCell(boat, target), target) <= 1;
            if (isAdjacentToShip) {
              return send({ type: 'disembark', boatId, target });
            }
            // Sail-toward: pick the cheapest anchor that minimises the
            // chebyshev distance from any hull cell to the target.
            const myMp = s.net ? s.game.movePoints[s.net.slot] : s.game.movePoints[boat.playerId];
            const reachable = bfsBoatReachable(s.game, boat, myMp);
            let bestAnchor: Position | null = null;
            let bestDist = Infinity;
            let bestCost = Infinity;
            for (const [k, cost] of reachable) {
              const ax = k % MAP_WIDTH;
              const ay = (k - ax) / MAP_WIDTH;
              // Closest hull segment of the candidate footprint to the click.
              let d = Infinity;
              for (let i = 0; i < BOAT_LENGTH; i++) {
                const dx = Math.abs(ax + i - target.x);
                const dy = Math.abs(ay - target.y);
                const cd = Math.max(dx, dy);
                if (cd < d) d = cd;
              }
              if (d < bestDist || (d === bestDist && cost < bestCost)) {
                bestDist = d;
                bestCost = cost;
                bestAnchor = { x: ax, y: ay };
              }
            }
            // Don't bother sailing if no anchor actually gets us closer than
            // we already are — that would just spend MP for nothing.
            const currentDist = (() => {
              let d = Infinity;
              for (let i = 0; i < BOAT_LENGTH; i++) {
                const dx = Math.abs(boat.pos.x + i - target.x);
                const dy = Math.abs(boat.pos.y - target.y);
                const cd = Math.max(dx, dy);
                if (cd < d) d = cd;
              }
              return d;
            })();
            if (!bestAnchor || bestDist >= currentDist) return false;
            return send({ type: 'moveBoat', boatId, target: bestAnchor });
          }
          return send({ type: 'moveBoat', boatId, target });
        }
        return false;
      },

      // Walk a whole army toward `target`. Each unit aims for an offset
      // around `target` that preserves the group's current formation, so
      // they don't all stack on a single tile. Each unit's move is a
      // separate engine action, so each pays its own MP — formations of
      // 5+ pieces eat steps fast.
      moveSelectedGroupTo: (target) => {
        const s = get();
        if (!canAct()) return false;
        const ids = s.selectedUnitIds.filter((id) => {
          const u = s.game.units[id];
          return !!u && !u.inBoat;
        });
        if (ids.length === 0) return false;
        if (ids.length === 1) return send({ type: 'move', unitId: ids[0], target });

        // Centroid of the group's current positions; each unit aims for
        // (target + (its pos - centroid)) so the formation drifts as a
        // whole rather than collapsing onto one cell.
        let cx = 0, cy = 0;
        for (const id of ids) {
          const u = s.game.units[id];
          cx += u.pos.x;
          cy += u.pos.y;
        }
        cx /= ids.length;
        cy /= ids.length;

        const claimed = new Set<string>();
        let dispatched = false;
        const clampX = (n: number) => Math.max(0, Math.min(MAP_WIDTH - 1, n));
        const clampY = (n: number) => Math.max(0, Math.min(MAP_HEIGHT - 1, n));
        for (const id of ids) {
          const u = s.game.units[id];
          let tx = clampX(Math.round(target.x + (u.pos.x - cx)));
          let ty = clampY(Math.round(target.y + (u.pos.y - cy)));
          // Defer to engine's pathing for blocked cells; we just want
          // distinct tiles per unit. If two units mapped to the same
          // formation slot, nudge one of them. Both axes must stay
          // in-bounds — otherwise the engine's BFS rejects the target
          // outright and that unit silently no-ops.
          let key = `${tx},${ty}`;
          if (claimed.has(key)) {
            const offsets = [[1,0],[-1,0],[0,1],[0,-1],[1,1],[-1,-1],[1,-1],[-1,1]];
            for (const [dx, dy] of offsets) {
              const nx = clampX(tx + dx);
              const ny = clampY(ty + dy);
              const nkey = `${nx},${ny}`;
              if (!claimed.has(nkey)) { tx = nx; ty = ny; key = nkey; break; }
            }
          }
          claimed.add(key);
          if (send({ type: 'move', unitId: id, target: { x: tx, y: ty } })) {
            dispatched = true;
          }
        }
        return dispatched;
      },

      moveBoatTo: (target) => {
        const s = get();
        if (!canAct()) return false;
        const boatId = s.selectedBoatId;
        if (!boatId) return false;
        return send({ type: 'moveBoat', boatId, target });
      },

      disembarkAt: (target) => {
        const s = get();
        if (!canAct()) return false;
        const boatId = s.selectedBoatId;
        if (!boatId) return false;
        return send({ type: 'disembark', boatId, target });
      },

      attack: (targetUnitId) => {
        const s = get();
        if (!canAct()) return false;
        const attackerId = s.selectedUnitId;
        if (!attackerId) return false;
        const block = blockMessageFor(s.game, attackerId);
        if (block) {
          set((state) => { state.attackBlockMessage = block; });
          return false;
        }
        return send({ type: 'attack', attackerId, targetUnitId });
      },

      attackBoat: (targetBoatId) => {
        const s = get();
        if (!canAct()) return false;
        const attackerId = s.selectedUnitId;
        if (!attackerId) return false;
        const block = blockMessageFor(s.game, attackerId);
        if (block) {
          set((state) => { state.attackBlockMessage = block; });
          return false;
        }
        return send({ type: 'attackBoat', attackerId, targetBoatId });
      },

      boatAttackUnit: (targetUnitId) => {
        const s = get();
        if (!canAct()) return false;
        const attackerBoatId = s.selectedBoatId;
        if (!attackerBoatId) return false;
        return send({ type: 'boatAttackUnit', attackerBoatId, targetUnitId });
      },

      boatAttackBoat: (targetBoatId) => {
        const s = get();
        if (!canAct()) return false;
        const attackerBoatId = s.selectedBoatId;
        if (!attackerBoatId) return false;
        if (attackerBoatId === targetBoatId) return false;
        return send({ type: 'boatAttackBoat', attackerBoatId, targetBoatId });
      },

      endTurn: () => {
        // Always forward — the engine no-ops if this player is already at
        // 0 MP and the other still has steps to spend.
        send({ type: 'endTurn' });
      },

      pickMap: (theme) => {
        // Only meaningful while we're still in the picker phase. Sending
        // outside of it is harmless — the server will reject it — but we
        // skip the round-trip when we already know it's stale.
        const s = get();
        if (!s.game.mapPickPhase) return false;
        return send({ type: 'pickMap', theme });
      },

      dismissAttackBlock: () => set((state) => { state.attackBlockMessage = null; }),

      newGame: () => { /* no-op in online mode; kept for component compat */ },
      startPlaying: () => { /* no-op */ },

      // Per-move timer was removed — the game is fully continuous now.
      // Kept as a no-op so any straggling caller in the codebase still
      // compiles, but nothing should be invoking it.
      tickTimer: () => { /* no-op */ },
    };
  })
);
