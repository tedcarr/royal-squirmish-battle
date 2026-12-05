import {
  GameState,
  Position,
  PlayerId,
  Unit,
  Boat,
  Facing,
  MAP_WIDTH,
  MAP_HEIGHT,
  UNIT_STATS,
  CASTLE_P1_Y,
  CASTLE_P2_Y,
  BOAT_CAPACITY,
  BOAT_LENGTH,
  BOAT_MAX_HP,
  MAX_MOVE_POINTS,
  MAX_MOVE_PER_ACTION,
} from './types';
import { posKey } from './state';
import {
  bfsReachable,
  bfsBoatReachable,
  bfsPath,
  inAttackRange,
  hasLineOfSight,
  recomputeFog,
  chebyshev,
  closestBoatCell,
  boatTouchingShore,
} from './rules';

/**
 * FEEDBACK-REFILL RULE: when one player spends K MP on an action, the OTHER
 * player's MP is refunded by K (capped at MAX_MOVE_POINTS). This keeps both
 * sides engaged — the more your opponent acts, the more steps you get to
 * act in response. All MP-spending actions MUST go through this helper so
 * the refill stays consistent.
 */
function spendMP(state: GameState, playerId: PlayerId, amount: number): void {
  if (amount <= 0) return;
  const other: PlayerId = playerId === 'p1' ? 'p2' : 'p1';
  state.movePoints[playerId] -= amount;
  if (state.movePoints[playerId] < 0) state.movePoints[playerId] = 0;
  // Don't refill an opponent who's already passed — they're done for this
  // turn either way, and refilling them would be misleading on the HUD.
  if (!state.passed[other]) {
    state.movePoints[other] = Math.min(MAX_MOVE_POINTS, state.movePoints[other] + amount);
  }
}

export type ActionRequest =
  | { type: 'move'; unitId: string; target: Position }
  | { type: 'moveBoat'; boatId: string; target: Position }
  | { type: 'disembark'; boatId: string; target: Position }
  | { type: 'attack'; attackerId: string; targetUnitId: string }
  | { type: 'attackBoat'; attackerId: string; targetBoatId: string }
  | { type: 'boatAttackUnit'; attackerBoatId: string; targetUnitId: string }
  | { type: 'boatAttackBoat'; attackerBoatId: string; targetBoatId: string }
  // Pre-game map pick. First successful apply locks the choice for the
  // whole match (subsequent picks are no-ops). The server is responsible
  // for actually rebuilding the GameState with the new theme — this
  // action only validates the request and records the chosen theme so
  // the lock is part of the engine state rather than ad-hoc server flags.
  | { type: 'pickMap'; theme: import('./types').MapTheme }
  | { type: 'endTurn' };

/**
 * Pick the passenger inside `boat` who has the most attacks remaining.
 * Returns null if no eligible shooter exists (queen-only crew, kings who
 * already used their lifetime attack, and soldiers who already attacked
 * 5 times this turn are all ineligible).
 *
 * Tiebreak: prefer the passenger with the longest attack range so a boat
 * that contains both an archer and an infantryman fires the archer.
 */
function pickBoatShooter(state: GameState, boat: { passengers: string[] }): Unit | null {
  let best: Unit | null = null;
  let bestRemaining = 0;
  let bestRange = -1;
  for (const pid of boat.passengers) {
    const p = state.units[pid];
    if (!p) continue;
    if (p.type === 'queen') continue;
    if (p.type === 'king' && p.hasAttackedEverGame) continue;
    const remaining = UNIT_STATS[p.type].maxAttacksPerTurn - p.attacksThisTurn;
    if (remaining <= 0) continue;
    const range = UNIT_STATS[p.type].range;
    if (
      remaining > bestRemaining ||
      (remaining === bestRemaining && range > bestRange)
    ) {
      best = p;
      bestRemaining = remaining;
      bestRange = range;
    }
  }
  return best;
}

export type ClientEvent =
  | { type: 'effect.popup'; cell: Position; text: string; color: string }
  | { type: 'effect.death'; cell: Position; color: string }
  | { type: 'effect.shake'; magnitude: number; duration: number }
  | { type: 'effect.hitstop'; duration: number }
  | { type: 'effect.pulse'; unitId: string; duration: number }
  | { type: 'audio.hit' }
  | { type: 'audio.boatRow' }
  | { type: 'audio.boardBoat' }
  | { type: 'audio.gameOver' };

export interface ActionResult {
  ok: boolean;
  events: ClientEvent[];
  /** Step-by-step path so the client can animate walking around obstacles. */
  lastPath?: { unitId: string; path: Position[] };
}

function getFacing(from: Position, to: Position): Facing {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (dx === 0 && dy < 0) return 'N';
  if (dx === 0 && dy > 0) return 'S';
  if (dx > 0 && dy === 0) return 'E';
  if (dx < 0 && dy === 0) return 'W';
  if (dx > 0 && dy < 0) return 'NE';
  if (dx < 0 && dy < 0) return 'NW';
  if (dx > 0 && dy > 0) return 'SE';
  if (dx < 0 && dy > 0) return 'SW';
  return 'S';
}

function isOnEnemyCastle(unit: Unit, game: GameState): boolean {
  if (unit.inBoat) return false;
  // Conquest now triggers when the royal stands ON or DIRECTLY ADJACENT
  // to any cell of the enemy castle (any of the 8 surrounding tiles —
  // front, back, left, right, or any diagonal). Pushing onto the
  // fortress proper still counts; you no longer have to fight your way
  // to the front face to claim the keep.
  const enemyCastleY = unit.playerId === 'p1' ? CASTLE_P2_Y : CASTLE_P1_Y;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const nx = unit.pos.x + dx;
      const ny = unit.pos.y + dy;
      if (ny !== enemyCastleY) continue;
      const cell = game.board[ny]?.[nx];
      if (cell && cell.terrain === 'castle') return true;
    }
  }
  return false;
}

function checkWinConditions(game: GameState): { winner: PlayerId; conquestType?: 'king' | 'queen' } | null {
  const royals: Record<PlayerId, { king: Unit | null; queen: Unit | null }> = {
    p1: { king: null, queen: null },
    p2: { king: null, queen: null },
  };
  for (const u of Object.values(game.units)) {
    if (u.type === 'king') royals[u.playerId].king = u;
    else if (u.type === 'queen') royals[u.playerId].queen = u;
  }
  const result: Record<PlayerId, { won: boolean; conquestType?: 'king' | 'queen' }> = {
    p1: { won: false },
    p2: { won: false },
  };
  for (const player of ['p1', 'p2'] as PlayerId[]) {
    const enemy: PlayerId = player === 'p1' ? 'p2' : 'p1';
    const slaughter = !royals[enemy].king && !royals[enemy].queen;
    const myK = royals[player].king;
    const myQ = royals[player].queen;
    // Conquest victory: EITHER royal storming the enemy castle wins the
    // game (no longer requires both king AND queen to make the trip).
    let conquestType: 'king' | 'queen' | undefined;
    if (myK && isOnEnemyCastle(myK, game)) conquestType = 'king';
    else if (myQ && isOnEnemyCastle(myQ, game)) conquestType = 'queen';
    result[player] = { won: slaughter || !!conquestType, conquestType };
  }
  if (result.p1.won && result.p2.won) {
    return { winner: game.currentPlayer, conquestType: result[game.currentPlayer].conquestType };
  }
  if (result.p1.won) return { winner: 'p1', conquestType: result.p1.conquestType };
  if (result.p2.won) return { winner: 'p2', conquestType: result.p2.conquestType };
  return null;
}

/**
 * Per-turn tick counter. In simultaneous play both players act during the
 * same turnNumber, so the tick is just the turn number itself. Used to
 * enforce the royal wounding rule: a royal wounded this turn can only be
 * killed by a hit that lands on a *later* turn.
 */
export function turnTick(state: GameState): number {
  return state.turnNumber;
}

/**
 * Royals (king & queen) require two attacking turns to kill.
 *  - First hit on an unwounded royal: wounds them (no kill), MP consumed.
 *  - Second hit on the SAME half-turn: blocked (returns 'blocked' so the
 *    caller can refund and bail without spending MP).
 *  - Hit on a LATER half-turn while still wounded: kills.
 * For non-royals this is a no-op that returns 'kill'.
 */
type RoyalDamageOutcome = 'kill' | 'wound' | 'blocked';
function resolveRoyalDamage(state: GameState, target: Unit): RoyalDamageOutcome {
  if (target.type !== 'king' && target.type !== 'queen') return 'kill';
  const tick = turnTick(state);
  if (target.woundedAtTurn !== undefined) {
    if (target.woundedAtTurn === tick) return 'blocked';
    return 'kill';
  }
  target.woundedAtTurn = tick;
  return 'wound';
}

function applyWinCheck(game: GameState, events: ClientEvent[]): boolean {
  if (game.status === 'game-over') return true;
  const result = checkWinConditions(game);
  if (result) {
    game.status = 'game-over';
    game.winner = result.winner;
    // Conquest takes priority for narration if it triggered the end. Otherwise
    // any slaughter reason recorded at the kill site stays in place.
    if (result.conquestType) {
      game.winReason = { kind: 'conquest', royalType: result.conquestType };
    } else if (!game.winReason) {
      game.winReason = { kind: 'slaughter', killed: [] };
    }
    events.push({ type: 'audio.gameOver' });
    return true;
  }
  return false;
}

/**
 * Record that a royal just died. Appends to the running slaughter reason so
 * a king + queen taken out in the same boat-blast both show up in the
 * narration. Conquest victories overwrite this in applyWinCheck.
 */
function recordRoyalDeath(game: GameState, target: Unit, inBoat: boolean): void {
  if (target.type !== 'king' && target.type !== 'queen') return;
  const existing = game.winReason;
  if (existing && existing.kind === 'slaughter') {
    existing.killed.push({ type: target.type, inBoat });
  } else {
    game.winReason = {
      kind: 'slaughter',
      killed: [{ type: target.type, inBoat }],
    };
  }
}

function applyMove(state: GameState, playerId: PlayerId, unitId: string, target: Position): ActionResult {
  const events: ClientEvent[] = [];
  const unit = state.units[unitId];
  if (!unit || unit.playerId !== playerId) {
    return { ok: false, events };
  }

  // Disembarking — passenger may step onto any free land/bridge cell that is
  // a chebyshev-1 neighbour of ANY of the boat's BOAT_LENGTH footprint cells.
  if (unit.inBoat) {
    const boat = state.boats[unit.inBoat];
    if (boat) {
      const closest = closestBoatCell(boat, target);
      if (chebyshev(closest, target) <= 1) {
        const terrain = state.board[target.y][target.x].terrain;
        if (terrain === 'land' || terrain === 'bridge') {
          if (state.positionGrid[posKey(target.x, target.y)] === -1 && state.movePoints[playerId] >= 1) {
            boat.passengers = boat.passengers.filter((id) => id !== unit.id);
            unit.inBoat = undefined;
            unit.pos = target;
            state.positionGrid[posKey(target.x, target.y)] = unit.numericId;
            spendMP(state, playerId, 1);
            recomputeFog(state, playerId);
            events.push({ type: 'effect.popup', cell: target, text: '-1', color: '#fff' });
            return { ok: true, events };
          }
        }
      }
    }
    return { ok: false, events };
  }

  // Boarding shortcut — clicking any cell of a friendly long-ship boards it,
  // walking the unit to whichever shore tile next to the ship is cheapest to
  // reach. The ship must have a shore neighbour somewhere along its length.
  const bId = state.boatGrid[posKey(target.x, target.y)];
  if (bId !== -1) {
    const boat = state.boats[state.boatsByNumericId[bId]];
    if (
      boat &&
      boat.playerId === unit.playerId &&
      boat.passengers.length < BOAT_CAPACITY &&
      boatTouchingShore(state, boat)
    ) {
      const clickBudget = Math.min(state.movePoints[playerId], MAX_MOVE_PER_ACTION);
      const reachable = bfsReachable(state, unit, clickBudget);
      let approachPos: Position | null = null;
      let approachCost = Infinity;
      // If the unit is already adjacent to any ship cell, no walking needed.
      if (chebyshev(closestBoatCell(boat, unit.pos), unit.pos) <= 1) {
        approachPos = unit.pos;
        approachCost = 0;
      } else {
        // Scan the 8-neighbours of EVERY ship cell for the cheapest reachable
        // empty land/bridge approach tile. A Set dedupes since adjacent ship
        // cells share neighbours.
        const seen = new Set<number>();
        for (let i = 0; i < BOAT_LENGTH; i++) {
          const bx = boat.pos.x + i;
          const by = boat.pos.y;
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              if (dx === 0 && dy === 0) continue;
              const nx = bx + dx;
              const ny = by + dy;
              if (nx < 0 || nx >= MAP_WIDTH || ny < 0 || ny >= MAP_HEIGHT) continue;
              const k = posKey(nx, ny);
              if (seen.has(k)) continue;
              seen.add(k);
              if (state.positionGrid[k] !== -1) continue;
              if (state.boatGrid[k] !== -1) continue;
              const c = reachable.get(k);
              if (c !== undefined && c < approachCost) {
                approachCost = c;
                approachPos = { x: nx, y: ny };
              }
            }
          }
        }
      }
      if (approachPos && approachCost + 1 <= clickBudget && approachCost + 1 <= state.movePoints[playerId]) {
        const path: Position[] = [];
        if (approachPos.x !== unit.pos.x || approachPos.y !== unit.pos.y) {
          const walkPath = bfsPath(state, unit, approachPos, clickBudget);
          if (walkPath) path.push(...walkPath);
          state.positionGrid[posKey(unit.pos.x, unit.pos.y)] = -1;
          unit.facing = getFacing(unit.pos, approachPos);
          unit.pos = approachPos;
        }
        // Visually walk the final step onto the clicked ship cell, then
        // logically place the unit at the boat's anchor (so all passengers
        // share boat.pos).
        path.push(target);
        state.positionGrid[posKey(unit.pos.x, unit.pos.y)] = -1;
        unit.inBoat = boat.id;
        unit.pos = { x: boat.pos.x, y: boat.pos.y };
        boat.passengers.push(unit.id);
        spendMP(state, playerId, approachCost + 1);
        recomputeFog(state, playerId);
        events.push({ type: 'audio.boardBoat' });
        events.push({ type: 'effect.popup', cell: target, text: `-${approachCost + 1}`, color: '#fff' });
        return { ok: true, events, lastPath: { unitId: unit.id, path } };
      }
    }
  }

  // Normal Movement. Cap the per-click walk distance at MAX_MOVE_PER_ACTION
  // so a single click never spends more than half a turn's budget — the
  // remaining MP stays available for the next click (move or attack).
  const clickBudget = Math.min(state.movePoints[playerId], MAX_MOVE_PER_ACTION);
  const reachable = bfsReachable(state, unit, clickBudget);
  const directCost = reachable.get(posKey(target.x, target.y));
  const targetEmpty =
    state.positionGrid[posKey(target.x, target.y)] === -1 &&
    state.boatGrid[posKey(target.x, target.y)] === -1;

  let finalTarget: Position = target;
  let finalCost: number | undefined = directCost;
  const okDirect = directCost !== undefined && directCost <= clickBudget && targetEmpty;
  if (!okDirect) {
    let bestDist = Infinity;
    let bestCost = Infinity;
    let bestKey: number | null = null;
    for (const [k, c] of reachable) {
      if (c === 0) continue;
      if (c > clickBudget) continue;
      if (state.positionGrid[k] !== -1) continue;
      if (state.boatGrid[k] !== -1) continue;
      const cx = k % MAP_WIDTH;
      const cy = (k - cx) / MAP_WIDTH;
      const dist = Math.max(Math.abs(cx - target.x), Math.abs(cy - target.y));
      if (dist < bestDist || (dist === bestDist && c < bestCost)) {
        bestDist = dist;
        bestCost = c;
        bestKey = k;
      }
    }
    if (bestKey !== null) {
      const fx = bestKey % MAP_WIDTH;
      const fy = (bestKey - fx) / MAP_WIDTH;
      finalTarget = { x: fx, y: fy };
      finalCost = bestCost;
    } else {
      finalCost = undefined;
    }
  }

  if (finalCost !== undefined && finalCost > 0 && finalCost <= clickBudget) {
    const path = bfsPath(state, unit, finalTarget, clickBudget) ?? [];
    state.positionGrid[posKey(unit.pos.x, unit.pos.y)] = -1;
    unit.facing = getFacing(unit.pos, finalTarget);
    unit.pos = finalTarget;
    state.positionGrid[posKey(finalTarget.x, finalTarget.y)] = unit.numericId;
    spendMP(state, playerId, finalCost);
    recomputeFog(state, playerId);
    events.push({ type: 'effect.popup', cell: finalTarget, text: `-${finalCost}`, color: '#fff' });
    applyWinCheck(state, events);
    return { ok: true, events, lastPath: { unitId: unit.id, path } };
  }
  return { ok: false, events };
}

function applyMoveBoat(state: GameState, playerId: PlayerId, boatId: string, target: Position): ActionResult {
  const events: ClientEvent[] = [];
  const boat = state.boats[boatId];
  if (!boat || boat.playerId !== playerId) {
    return { ok: false, events };
  }
  // A boat needs a crew to row — empty boats stay put.
  if (boat.passengers.length === 0) return { ok: false, events };
  const reachable = bfsBoatReachable(state, boat, state.movePoints[playerId]);
  const cost = reachable.get(posKey(target.x, target.y));
  if (cost === undefined) return { ok: false, events };

  // Clear ALL of the ship's old footprint cells, then mark the new ones. The
  // BFS guarantees every new footprint cell is river and free of other boats.
  for (let i = 0; i < BOAT_LENGTH; i++) {
    state.boatGrid[posKey(boat.pos.x + i, boat.pos.y)] = -1;
  }
  boat.pos = target;
  for (let i = 0; i < BOAT_LENGTH; i++) {
    state.boatGrid[posKey(boat.pos.x + i, boat.pos.y)] = boat.numericId;
  }
  spendMP(state, playerId, cost);

  boat.passengers.forEach((pId) => {
    const p = state.units[pId];
    if (p) p.pos = { x: boat.pos.x, y: boat.pos.y };
  });

  recomputeFog(state, playerId);
  events.push({ type: 'audio.boatRow' });
  events.push({ type: 'effect.popup', cell: target, text: `-${cost}`, color: '#fff' });
  return { ok: true, events };
}

function applyDisembark(state: GameState, playerId: PlayerId, boatId: string, target: Position): ActionResult {
  const events: ClientEvent[] = [];
  const boat = state.boats[boatId];
  if (!boat || boat.playerId !== playerId) {
    return { ok: false, events };
  }
  if (boat.passengers.length === 0) return { ok: false, events };
  if (state.movePoints[playerId] < 1) return { ok: false, events };

  // Target must be adjacent to ANY of the long-ship's BOAT_LENGTH footprint
  // cells AND must itself be a free land/bridge cell — the "primary"
  // disembark direction. All remaining passengers will spill out onto the
  // other free land/bridge cells around the boat via BFS below.
  const closest = closestBoatCell(boat, target);
  const isAdjacent = chebyshev(closest, target) === 1;
  if (!isAdjacent) return { ok: false, events };
  const targetTerrain = state.board[target.y]?.[target.x]?.terrain;
  if (targetTerrain !== 'land' && targetTerrain !== 'bridge') return { ok: false, events };
  if (state.positionGrid[posKey(target.x, target.y)] !== -1) return { ok: false, events };
  if (state.boatGrid[posKey(target.x, target.y)] !== -1) return { ok: false, events };

  // BFS outward from the clicked target through connected free land/bridge
  // cells. We collect enough cells to seat every passenger so the entire
  // crew (up to BOAT_CAPACITY=10) disembarks evenly fanned out across the
  // shore in a single click.
  const needed = boat.passengers.length;
  const dropCells: Position[] = [];
  const visited = new Set<number>();
  const queue: Position[] = [{ x: target.x, y: target.y }];
  visited.add(posKey(target.x, target.y));
  while (queue.length > 0 && dropCells.length < needed) {
    const cur = queue.shift()!;
    // Track which positions get occupied as we go so two passengers don't
    // race for the same cell.
    const occupiedDuringScan = new Set(dropCells.map((c) => posKey(c.x, c.y)));
    if (
      state.positionGrid[posKey(cur.x, cur.y)] === -1 &&
      state.boatGrid[posKey(cur.x, cur.y)] === -1 &&
      !occupiedDuringScan.has(posKey(cur.x, cur.y))
    ) {
      dropCells.push(cur);
      if (dropCells.length >= needed) break;
    }
    // Expand to 8-neighbors, but only walk through land/bridge cells.
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = cur.x + dx;
        const ny = cur.y + dy;
        if (nx < 0 || nx >= MAP_WIDTH || ny < 0 || ny >= MAP_HEIGHT) continue;
        const k = posKey(nx, ny);
        if (visited.has(k)) continue;
        const dt = state.board[ny][nx].terrain;
        if (dt !== 'land' && dt !== 'bridge') continue;
        visited.add(k);
        queue.push({ x: nx, y: ny });
      }
    }
  }

  // Drop passengers in boarding order (FIFO) onto the available cells.
  // If we run out of cells, leftover passengers stay aboard for next turn.
  const passengerOrder = [...boat.passengers];
  const dropped: { passenger: typeof state.units[string]; cell: Position }[] = [];
  for (let i = 0; i < passengerOrder.length && i < dropCells.length; i++) {
    const passenger = state.units[passengerOrder[i]];
    if (!passenger) continue;
    const cell = dropCells[i];
    passenger.inBoat = undefined;
    passenger.pos = { x: cell.x, y: cell.y };
    passenger.facing = getFacing(boat.pos, cell);
    state.positionGrid[posKey(cell.x, cell.y)] = passenger.numericId;
    dropped.push({ passenger, cell });
  }
  if (dropped.length === 0) return { ok: false, events };

  // Remove the dropped passengers from the boat manifest.
  const droppedIds = new Set(dropped.map((d) => d.passenger.id));
  boat.passengers = boat.passengers.filter((id) => !droppedIds.has(id));

  // Whole landing maneuver costs a flat 1 MP, regardless of how many
  // passengers stepped ashore.
  spendMP(state, playerId, 1);
  recomputeFog(state, playerId);
  events.push({ type: 'effect.popup', cell: target, text: `-1`, color: '#fff' });
  for (const d of dropped) {
    events.push({ type: 'effect.popup', cell: d.cell, text: 'OUT', color: '#ffe066' });
  }
  return {
    ok: true,
    events,
    lastPath: { unitId: dropped[0].passenger.id, path: [dropped[0].cell] },
  };
}

function applyAttack(state: GameState, playerId: PlayerId, attackerId: string, targetUnitId: string): ActionResult {
  const events: ClientEvent[] = [];
  const attacker = state.units[attackerId];
  const target = state.units[targetUnitId];
  if (!attacker || !target || attacker.playerId !== playerId) {
    return { ok: false, events };
  }
  if (target.playerId === playerId) return { ok: false, events };
  // Attacks are FREE of move-point cost — the per-turn attack cap
  // (UNIT_STATS[type].maxAttacksPerTurn, 5 for soldiers) is the real limit.
  // Move points were halved to 50/turn so charging MP for attacks would
  // make 5 kills/turn impossible after a couple of move-clicks.
  if (attacker.type === 'queen') return { ok: false, events };
  if (attacker.type === 'king' && attacker.hasAttackedEverGame) return { ok: false, events };
  if (attacker.attacksThisTurn >= UNIT_STATS[attacker.type].maxAttacksPerTurn) return { ok: false, events };
  if (attacker.inBoat && !target.inBoat) return { ok: false, events };
  // Swimmers can't swing a sword while treading water.
  if (!attacker.inBoat && state.board[attacker.pos.y][attacker.pos.x].terrain === 'river') {
    return { ok: false, events };
  }

  const range = UNIT_STATS[attacker.type].range;
  if (!inAttackRange(attacker.pos, target.pos, range)) return { ok: false, events };
  if (!hasLineOfSight(state, attacker.pos, target.pos)) return { ok: false, events };

  const targetPos = { ...target.pos };
  const targetColor = target.playerId === 'p1' ? 'hsl(210, 50%, 35%)' : 'hsl(360, 53%, 35%)';

  // Royals can't be one-shot — see resolveRoyalDamage.
  const outcome = resolveRoyalDamage(state, target);
  if (outcome === 'blocked') return { ok: false, events };

  if (outcome === 'wound') {
    // Wound, no kill. The royal stays on the board; attack is free.
    attacker.attacksThisTurn += 1;
    if (attacker.type === 'king') attacker.hasAttackedEverGame = true;
    events.push({ type: 'effect.shake', magnitude: 2, duration: 80 });
    events.push({ type: 'effect.popup', cell: targetPos, text: 'WOUNDED', color: '#ffaa00' });
    events.push({ type: 'audio.hit' });
    return { ok: true, events };
  }

  const targetWasInBoat = !!target.inBoat;
  if (target.inBoat) {
    const boat = state.boats[target.inBoat];
    if (boat) boat.passengers = boat.passengers.filter((id) => id !== targetUnitId);
  } else {
    state.positionGrid[posKey(target.pos.x, target.pos.y)] = -1;
  }
  recordRoyalDeath(state, target, targetWasInBoat);
  delete state.units[targetUnitId];
  delete state.unitsByNumericId[target.numericId];

  attacker.attacksThisTurn += 1;
  if (attacker.type === 'king') attacker.hasAttackedEverGame = true;

  // A defender's unit just died — under simultaneous play the defender may
  // be staring at a stale fog snapshot until they themselves act, so
  // recompute fog for BOTH sides (the killed unit's old LOS bubble has
  // collapsed for the defender; the attacker may now see freshly-revealed
  // cells where the body was).
  recomputeFog(state, 'p1');
  recomputeFog(state, 'p2');
  applyWinCheck(state, events);

  events.push({ type: 'effect.shake', magnitude: 3, duration: 100 });
  events.push({ type: 'effect.hitstop', duration: 50 });
  events.push({ type: 'effect.popup', cell: targetPos, text: 'K.O.', color: '#ff4444' });
  events.push({ type: 'effect.death', cell: targetPos, color: targetColor });
  events.push({ type: 'audio.hit' });

  return { ok: true, events };
}

function applyAttackBoat(state: GameState, playerId: PlayerId, attackerId: string, targetBoatId: string): ActionResult {
  const events: ClientEvent[] = [];
  const attacker = state.units[attackerId];
  const target = state.boats[targetBoatId];
  if (!attacker || !target) return { ok: false, events };
  if (attacker.playerId !== playerId) return { ok: false, events };
  if (target.playerId === playerId) return { ok: false, events };
  // If the attacker is firing from inside a boat, that boat must have a
  // crew aboard (which is trivially true when the attacker is itself the
  // passenger, but enforced explicitly here as a safety net).
  if (attacker.inBoat) {
    const fromBoat = state.boats[attacker.inBoat];
    if (!fromBoat || fromBoat.passengers.length === 0) return { ok: false, events };
  }
  // Attacks are free of MP cost — see applyAttack for rationale.
  if (attacker.type === 'queen') return { ok: false, events };
  if (attacker.type === 'king' && attacker.hasAttackedEverGame) return { ok: false, events };
  if (attacker.attacksThisTurn >= UNIT_STATS[attacker.type].maxAttacksPerTurn) return { ok: false, events };
  // Swimmers can't fire on a ship while treading water.
  if (!attacker.inBoat && state.board[attacker.pos.y][attacker.pos.x].terrain === 'river') {
    return { ok: false, events };
  }

  const range = UNIT_STATS[attacker.type].range;
  // Long-ship target: check range/LOS to the closest hull segment, not just
  // the anchor — otherwise an archer next to the bow can't hit a stern-anchored
  // ship even though the bow is point-blank.
  const targetCell = closestBoatCell(target, attacker.pos);
  if (!inAttackRange(attacker.pos, targetCell, range)) return { ok: false, events };
  if (!hasLineOfSight(state, attacker.pos, targetCell)) return { ok: false, events };

  const targetPos = { ...target.pos };

  // Land a hit. Boats now sink by attrition (BOAT_MAX_HP hits) instead
  // of a real-time burn timer.
  damageBoat(state, target, events);

  attacker.attacksThisTurn += 1;
  if (attacker.type === 'king') attacker.hasAttackedEverGame = true;

  recomputeFog(state, playerId);
  if (!state.boats[target.id]) {
    // It just sank — recompute the other side's fog too so passenger
    // vision loss propagates immediately.
    recomputeFog(state, playerId === 'p1' ? 'p2' : 'p1');
  }

  events.push({ type: 'effect.shake', magnitude: 3, duration: 120 });
  events.push({ type: 'effect.popup', cell: targetPos, text: `HIT ${target.hp}/${BOAT_MAX_HP}`, color: '#ff8833' });
  events.push({ type: 'audio.hit' });

  return { ok: true, events };
}

function applyBoatAttackUnit(
  state: GameState,
  playerId: PlayerId,
  attackerBoatId: string,
  targetUnitId: string,
): ActionResult {
  const events: ClientEvent[] = [];
  const boat = state.boats[attackerBoatId];
  const target = state.units[targetUnitId];
  if (!boat || !target) return { ok: false, events };
  if (boat.playerId !== playerId) return { ok: false, events };
  if (target.playerId === playerId) return { ok: false, events };
  if (state.movePoints[playerId] < 5) return { ok: false, events };
  const shooter = pickBoatShooter(state, boat);
  if (!shooter) return { ok: false, events };

  // Long-ships fire from whichever segment has the best shot at the target,
  // not always from the bow anchor.
  const fireFrom = closestBoatCell(boat, target.pos);
  const range = UNIT_STATS[shooter.type].range;
  if (!inAttackRange(fireFrom, target.pos, range)) return { ok: false, events };
  if (!hasLineOfSight(state, fireFrom, target.pos)) return { ok: false, events };

  const targetPos = { ...target.pos };
  const targetColor = target.playerId === 'p1' ? 'hsl(210, 50%, 35%)' : 'hsl(360, 53%, 35%)';

  // Royals can't be one-shot — see resolveRoyalDamage.
  const outcome = resolveRoyalDamage(state, target);
  if (outcome === 'blocked') return { ok: false, events };

  if (outcome === 'wound') {
    spendMP(state, playerId, 5);
    shooter.attacksThisTurn += 1;
    if (shooter.type === 'king') shooter.hasAttackedEverGame = true;
    events.push({ type: 'effect.shake', magnitude: 2, duration: 80 });
    events.push({ type: 'effect.popup', cell: targetPos, text: 'WOUNDED', color: '#ffaa00' });
    events.push({ type: 'effect.popup', cell: fireFrom, text: '-5 MP', color: '#fff' });
    events.push({ type: 'audio.hit' });
    return { ok: true, events };
  }

  const targetWasInBoat = !!target.inBoat;
  if (target.inBoat) {
    const tboat = state.boats[target.inBoat];
    if (tboat) tboat.passengers = tboat.passengers.filter((id) => id !== targetUnitId);
  } else {
    state.positionGrid[posKey(target.pos.x, target.pos.y)] = -1;
  }
  recordRoyalDeath(state, target, targetWasInBoat);
  delete state.units[targetUnitId];
  delete state.unitsByNumericId[target.numericId];

  spendMP(state, playerId, 5);
  shooter.attacksThisTurn += 1;
  if (shooter.type === 'king') shooter.hasAttackedEverGame = true;

  // Defender's unit died — recompute both fogs so the defender's view
  // reflects their lost vision under simultaneous play (see applyAttack).
  recomputeFog(state, 'p1');
  recomputeFog(state, 'p2');
  applyWinCheck(state, events);

  events.push({ type: 'effect.shake', magnitude: 3, duration: 100 });
  events.push({ type: 'effect.hitstop', duration: 50 });
  events.push({ type: 'effect.popup', cell: targetPos, text: 'K.O.', color: '#ff4444' });
  events.push({ type: 'effect.popup', cell: fireFrom, text: '-5 MP', color: '#fff' });
  events.push({ type: 'effect.death', cell: targetPos, color: targetColor });
  events.push({ type: 'audio.hit' });
  return { ok: true, events };
}

function applyBoatAttackBoat(
  state: GameState,
  playerId: PlayerId,
  attackerBoatId: string,
  targetBoatId: string,
): ActionResult {
  const events: ClientEvent[] = [];
  const boat = state.boats[attackerBoatId];
  const target = state.boats[targetBoatId];
  if (!boat || !target) return { ok: false, events };
  if (boat.playerId !== playerId) return { ok: false, events };
  if (target.playerId === playerId) return { ok: false, events };
  if (state.movePoints[playerId] < 5) return { ok: false, events };
  const shooter = pickBoatShooter(state, boat);
  if (!shooter) return { ok: false, events };

  // Use the closest pair of (firing-ship segment, target-ship segment) so
  // wide ships engaging side-by-side count even when only the bows or
  // sterns are within range/LOS.
  const range = UNIT_STATS[shooter.type].range;
  let bestFire: Position | null = null;
  let bestTarget: Position | null = null;
  let bestDist = Infinity;
  for (let i = 0; i < BOAT_LENGTH; i++) {
    const aCell: Position = { x: boat.pos.x + i, y: boat.pos.y };
    const tCell = closestBoatCell(target, aCell);
    const d = chebyshev(aCell, tCell);
    if (d < bestDist) {
      bestDist = d;
      bestFire = aCell;
      bestTarget = tCell;
    }
  }
  if (!bestFire || !bestTarget) return { ok: false, events };
  const fireFrom = bestFire;
  const targetCell = bestTarget;
  if (!inAttackRange(fireFrom, targetCell, range)) return { ok: false, events };
  if (!hasLineOfSight(state, fireFrom, targetCell)) return { ok: false, events };

  const targetPos = { ...target.pos };

  // Boat-on-boat broadside chips at hull integrity, same hit budget as
  // unit-vs-boat fire.
  damageBoat(state, target, events);

  spendMP(state, playerId, 5);
  shooter.attacksThisTurn += 1;
  if (shooter.type === 'king') shooter.hasAttackedEverGame = true;

  recomputeFog(state, playerId);
  if (!state.boats[target.id]) {
    recomputeFog(state, playerId === 'p1' ? 'p2' : 'p1');
  }

  events.push({ type: 'effect.shake', magnitude: 3, duration: 120 });
  events.push({ type: 'effect.popup', cell: targetPos, text: `HIT ${target.hp}/${BOAT_MAX_HP}`, color: '#ff8833' });
  events.push({ type: 'effect.popup', cell: fireFrom, text: '-5 MP', color: '#fff' });
  events.push({ type: 'audio.hit' });
  return { ok: true, events };
}

/**
 * Apply one hit of damage to a long-ship: decrement its hp, flash the
 * hull, and — if the hit knocks hp to zero — sink it (drowning every
 * passenger still aboard, clearing its boatGrid footprint, and running
 * a win-check in case a royal went down with the ship).
 *
 * Used by every flavour of attack-on-boat (unit-on-boat, boat-on-boat).
 * Returns true if the boat was sunk by this hit.
 */
function damageBoat(state: GameState, boat: Boat, events: ClientEvent[]): boolean {
  boat.hp -= 1;
  boat.lastHitAt = Date.now();
  if (boat.hp > 0) return false;
  // SINK
  const sinkPos = { ...boat.pos };
  const teamColor = boat.playerId === 'p1' ? 'hsl(210, 50%, 35%)' : 'hsl(360, 53%, 35%)';
  for (const passengerId of boat.passengers) {
    const p = state.units[passengerId];
    if (!p) continue;
    recordRoyalDeath(state, p, true);
    delete state.units[passengerId];
    delete state.unitsByNumericId[p.numericId];
  }
  for (let i = 0; i < BOAT_LENGTH; i++) {
    state.boatGrid[posKey(boat.pos.x + i, boat.pos.y)] = -1;
  }
  delete state.boatsByNumericId[boat.numericId];
  delete state.boats[boat.id];
  events.push({ type: 'effect.shake', magnitude: 4, duration: 140 });
  events.push({ type: 'effect.popup', cell: sinkPos, text: 'SUNK', color: '#ffaa33' });
  events.push({ type: 'effect.death', cell: sinkPos, color: teamColor });
  events.push({ type: 'audio.hit' });
  applyWinCheck(state, events);
  return true;
}

function applyEndTurn(state: GameState, playerId: PlayerId): ActionResult {
  const events: ClientEvent[] = [];

  // Already passed — nothing to do, but report ok so the network round-trip
  // doesn't error out on duplicate end-turn signals.
  if (state.passed[playerId]) return { ok: true, events };

  // Mark THIS player as having passed for the current simultaneous turn.
  // They keep whatever MP they had (it's frozen), but they can't act again
  // until both sides have passed and the global turn advances.
  state.passed[playerId] = true;
  recomputeFog(state, playerId);

  const other: PlayerId = playerId === 'p1' ? 'p2' : 'p1';
  if (!state.passed[other]) {
    // Other player still hasn't passed — no global turn advance yet. This
    // side just sits and waits for them to either spend out or pass.
    return { ok: true, events };
  }

  // Both players have passed — advance the full turn.
  state.turnNumber += 1;
  state.movePoints.p1 = MAX_MOVE_POINTS;
  state.movePoints.p2 = MAX_MOVE_POINTS;
  state.passed.p1 = false;
  state.passed.p2 = false;
  state.timeLeft = state.settings.turnDuration;
  // Decorative: keep currentPlayer toggling so any legacy tiebreak logic
  // (e.g. checkWinConditions on a simultaneous double-victory) still has
  // a deterministic value to fall back on.
  state.currentPlayer = state.currentPlayer === 'p1' ? 'p2' : 'p1';

  // Boats now sink by hit-attrition (see damageBoat); turn advances
  // only re-check win conditions in case a flagship just went down.
  applyWinCheck(state, events);

  Object.values(state.units).forEach((u) => {
    u.attacksThisTurn = 0;
  });
  for (const slot of ['p1', 'p2'] as PlayerId[]) {
    let king: Unit | undefined;
    let queen: Unit | undefined;
    for (const u of Object.values(state.units)) {
      if (u.playerId !== slot) continue;
      if (u.type === 'king') king = u;
      else if (u.type === 'queen') queen = u;
    }
    if (king) events.push({ type: 'effect.pulse', unitId: king.id, duration: 2000 });
    if (queen) events.push({ type: 'effect.pulse', unitId: queen.id, duration: 2000 });
  }

  state.status = 'playing';
  recomputeFog(state, 'p1');
  recomputeFog(state, 'p2');
  return { ok: true, events };
}

export function applyAction(state: GameState, playerId: PlayerId, action: ActionRequest): ActionResult {
  // A passed player can't take any further action this turn (other than
  // a duplicate endTurn, which is treated as a no-op). Without this gate
  // a passed player with leftover MP could keep playing — the visible MP
  // is frozen at pass time, but the engine wouldn't otherwise stop them.
  if (state.passed[playerId] && action.type !== 'endTurn') {
    return { ok: false, events: [] };
  }
  // While the match is still on the map-picker card, the only legal
  // engine action is `pickMap`. Everything else is rejected so a stale
  // queued action from one client can't slip through and mutate the
  // placeholder board before the chosen map is built.
  if (state.mapPickPhase && action.type !== 'pickMap') {
    return { ok: false, events: [] };
  }
  let result: ActionResult;
  switch (action.type) {
    case 'pickMap':
      // Engine only records the choice + clears the lock; the server
      // sees `mapPickPhase` flip from true→false on a successful apply
      // and rebuilds the full GameState with createInitialState(theme).
      if (!state.mapPickPhase) { result = { ok: false, events: [] }; break; }
      state.theme = action.theme;
      state.mapPickPhase = false;
      result = { ok: true, events: [] };
      break;
    case 'move':
      result = applyMove(state, playerId, action.unitId, action.target);
      break;
    case 'moveBoat':
      result = applyMoveBoat(state, playerId, action.boatId, action.target);
      break;
    case 'disembark':
      result = applyDisembark(state, playerId, action.boatId, action.target);
      break;
    case 'attack':
      result = applyAttack(state, playerId, action.attackerId, action.targetUnitId);
      break;
    case 'attackBoat':
      result = applyAttackBoat(state, playerId, action.attackerId, action.targetBoatId);
      break;
    case 'boatAttackUnit':
      result = applyBoatAttackUnit(state, playerId, action.attackerBoatId, action.targetUnitId);
      break;
    case 'boatAttackBoat':
      result = applyBoatAttackBoat(state, playerId, action.attackerBoatId, action.targetBoatId);
      break;
    case 'endTurn':
      result = applyEndTurn(state, playerId);
      break;
  }

  // Auto-pass the active player's turn ONLY when they have no MP left AND
  // the opponent has already passed (so there's no chance their MP will
  // refill via the feedback rule). Otherwise we keep them in the round so
  // future opponent activity can refund them MP and let them keep playing.
  if (
    result.ok &&
    action.type !== 'endTurn' &&
    state.status === 'playing' &&
    state.movePoints[playerId] < 0.5 &&
    state.passed[playerId === 'p1' ? 'p2' : 'p1']
  ) {
    const auto = applyEndTurn(state, playerId);
    if (auto.ok) {
      result.events.push(...auto.events);
    }
  }
  return result;
}
