import {
  GameState,
  Position,
  PlayerId,
  Unit,
  UNIT_STATS,
  MAP_WIDTH,
  CASTLE_X_START,
  CASTLE_X_END,
  CASTLE_P1_Y,
  CASTLE_P2_Y,
} from './types';
import { boatCells, posKey } from './state';
import { bfsReachable, chebyshev, closestBoatCell, hasLineOfSight, inAttackRange } from './rules';
import type { ActionRequest } from './actions';
import { turnTick } from './actions';

// Cap how much MP the AI is allowed to spend on a single move action.
// Without this, units like scouts (0.5 MP/cell) can teleport 20+ cells in one
// "step", which both feels broken and lets the bot rush opposing royals on
// turn one. Multi-step moves still happen — they just take multiple ticks.
const AI_MOVE_BUDGET_CAP = 4;

export type Difficulty = 'easy' | 'medium' | 'hard';

interface AttackOption {
  attackerId: string;
  target: { kind: 'unit'; id: string } | { kind: 'boat'; id: string };
  score: number;
}

function unitCanAttack(unit: Unit): boolean {
  if (unit.type === 'queen') return false;
  if (unit.type === 'king' && unit.hasAttackedEverGame) return false;
  return unit.attacksThisTurn < UNIT_STATS[unit.type].maxAttacksPerTurn;
}

function targetScore(type: string): number {
  switch (type) {
    case 'queen': return 1000;
    case 'king': return 700;
    case 'cannon': return 80;
    case 'cavalry': return 60;
    case 'archer': return 50;
    case 'infantry': return 40;
    case 'scout': return 30;
    default: return 10;
  }
}

function fogFor(state: GameState, slot: PlayerId): Uint8Array {
  return slot === 'p1' ? state.fogP1 : state.fogP2;
}

function isVisibleTo(state: GameState, slot: PlayerId, pos: Position): boolean {
  // Fog values: 0 = never seen, 1 = previously explored (stale), 2 = currently
  // in line of sight. The AI must only act on currently-visible information,
  // otherwise it cheats by remembering where royals were when last spotted.
  return fogFor(state, slot)[posKey(pos.x, pos.y)] === 2;
}

function findAttacks(state: GameState, slot: PlayerId): AttackOption[] {
  const attackers = Object.values(state.units).filter(
    (u) => u.playerId === slot && unitCanAttack(u) && !u.inBoat,
  );
  // Fog of war: only consider enemies the AI can actually see. Also skip
  // royals already wounded on THIS half-turn — a follow-up hit on the same
  // tick is blocked by the engine (returns ok:false), which would waste a
  // CPU step and fall through to endTurn. The bot must wait for its next
  // turn to land the killing blow.
  const tick = turnTick(state);
  const enemyUnits = Object.values(state.units).filter((u) => {
    if (u.playerId === slot) return false;
    if (!isVisibleTo(state, slot, u.pos)) return false;
    if ((u.type === 'king' || u.type === 'queen') && u.woundedAtTurn === tick) return false;
    return true;
  });
  // A long-ship is visible to the AI if ANY of its footprint cells are in
  // its current LOS — not just the anchor.
  const enemyBoats = Object.values(state.boats).filter(
    (b) => b.playerId !== slot && boatCells(b).some((c) => isVisibleTo(state, slot, c)),
  );
  const out: AttackOption[] = [];
  for (const a of attackers) {
    const range = UNIT_STATS[a.type].range;
    for (const t of enemyUnits) {
      if (!inAttackRange(a.pos, t.pos, range)) continue;
      if (!hasLineOfSight(state, a.pos, t.pos)) continue;
      out.push({ attackerId: a.id, target: { kind: 'unit', id: t.id }, score: targetScore(t.type) });
    }
    for (const b of enemyBoats) {
      // Aim at the closest hull segment so the AI can shoot the bow of a
      // long-ship even when its anchor (stern) is out of range / LOS.
      const tCell = closestBoatCell(b, a.pos);
      if (!inAttackRange(a.pos, tCell, range)) continue;
      if (!hasLineOfSight(state, a.pos, tCell)) continue;
      // Boats with passengers are valuable.
      out.push({ attackerId: a.id, target: { kind: 'boat', id: b.id }, score: 80 + b.passengers.length * 25 });
    }
  }
  return out;
}

function enemyAnchors(state: GameState, slot: PlayerId): Position[] {
  // Targets to march toward. The AI must respect fog of war: it can only
  // chase enemy units it has actually seen. If no enemies are visible, it
  // marches toward the enemy castle (which is fixed terrain — known to all).
  const enemy: PlayerId = slot === 'p1' ? 'p2' : 'p1';
  const visibleEnemies = Object.values(state.units).filter(
    (u) => u.playerId === enemy && isVisibleTo(state, slot, u.pos),
  );
  const royals = visibleEnemies.filter((u) => u.type === 'king' || u.type === 'queen');
  if (royals.length > 0) return royals.map((u) => u.pos);
  if (visibleEnemies.length > 0) return visibleEnemies.map((u) => u.pos);
  const cy = enemy === 'p1' ? CASTLE_P1_Y : CASTLE_P2_Y;
  const cx = Math.floor((CASTLE_X_START + CASTLE_X_END) / 2);
  return [{ x: cx, y: cy }];
}

function pickBestMove(state: GameState, unit: Unit, anchors: Position[]): { target: Position; cost: number } | null {
  const budget = Math.min(state.movePoints[unit.playerId], AI_MOVE_BUDGET_CAP);
  const reach = bfsReachable(state, unit, budget);
  let best: { target: Position; cost: number; score: number } | null = null;
  for (const [k, cost] of reach) {
    if (cost === 0) continue;
    if (cost > budget) continue;
    if (state.positionGrid[k] !== -1) continue;
    if (state.boatGrid[k] !== -1) continue;
    const x = k % MAP_WIDTH;
    const y = (k - x) / MAP_WIDTH;
    let dist = Infinity;
    for (const a of anchors) {
      const d = chebyshev({ x, y }, a);
      if (d < dist) dist = d;
    }
    // Prefer cells closer to enemy royals; tiebreak on cost (cheaper first).
    const score = -dist * 100 - cost;
    if (!best || score > best.score) {
      best = { target: { x, y }, cost, score };
    }
  }
  if (!best) return null;
  return { target: best.target, cost: best.cost };
}

function pickRandomMove(state: GameState, unit: Unit): { target: Position; cost: number } | null {
  const reach = bfsReachable(state, unit, Math.min(state.movePoints[unit.playerId], AI_MOVE_BUDGET_CAP));
  const opts: { x: number; y: number; cost: number }[] = [];
  for (const [k, cost] of reach) {
    if (cost === 0) continue;
    if (cost > AI_MOVE_BUDGET_CAP) continue;
    if (state.positionGrid[k] !== -1) continue;
    if (state.boatGrid[k] !== -1) continue;
    const x = k % MAP_WIDTH;
    const y = (k - x) / MAP_WIDTH;
    opts.push({ x, y, cost });
  }
  if (opts.length === 0) return null;
  const pick = opts[Math.floor(Math.random() * opts.length)];
  return { target: { x: pick.x, y: pick.y }, cost: pick.cost };
}

export function chooseCpuAction(state: GameState, slot: PlayerId, difficulty: Difficulty): ActionRequest | null {
  if (state.status !== 'playing') return null;
  // Already passed for this turn — wait for the global advance.
  if (state.passed[slot]) return null;
  if (state.movePoints[slot] < 1) return null;

  const myUnits = Object.values(state.units).filter((u) => u.playerId === slot && !u.inBoat);
  if (myUnits.length === 0) return null;

  // ------- ATTACK PHASE -------
  if (state.movePoints[slot] >= 5) {
    const attacks = findAttacks(state, slot);
    if (attacks.length > 0) {
      let chosen: AttackOption;
      if (difficulty === 'easy') {
        // Easy: only sometimes attack, and randomly.
        if (Math.random() < 0.55) {
          chosen = attacks[Math.floor(Math.random() * attacks.length)];
          return chosen.target.kind === 'unit'
            ? { type: 'attack', attackerId: chosen.attackerId, targetUnitId: chosen.target.id }
            : { type: 'attackBoat', attackerId: chosen.attackerId, targetBoatId: chosen.target.id };
        }
      } else {
        attacks.sort((a, b) => b.score - a.score);
        chosen = attacks[0];
        return chosen.target.kind === 'unit'
          ? { type: 'attack', attackerId: chosen.attackerId, targetUnitId: chosen.target.id }
          : { type: 'attackBoat', attackerId: chosen.attackerId, targetBoatId: chosen.target.id };
      }
    }
  }

  // ------- MOVE PHASE -------
  if (difficulty === 'easy') {
    // Pick a random unit, move it somewhere random reachable.
    const shuffled = [...myUnits].sort(() => Math.random() - 0.5);
    for (const u of shuffled) {
      const m = pickRandomMove(state, u);
      if (m) return { type: 'move', unitId: u.id, target: m.target };
    }
    return null;
  }

  const anchors = enemyAnchors(state, slot);

  // For medium/hard: try to advance the unit that gains the most ground
  // toward enemy royals.
  let bestPlan: { unitId: string; target: Position; gain: number } | null = null;
  for (const u of myUnits) {
    // Hard mode pushes royals forward more aggressively (their gain is amplified).
    const royalBonus = difficulty === 'hard' && (u.type === 'king' || u.type === 'queen') ? 1.5 : 1;
    const currentDist = Math.min(...anchors.map((a) => chebyshev(u.pos, a)));
    const m = pickBestMove(state, u, anchors);
    if (!m) continue;
    const newDist = Math.min(...anchors.map((a) => chebyshev(m.target, a)));
    const gain = (currentDist - newDist) * royalBonus - m.cost * 0.1;
    if (!bestPlan || gain > bestPlan.gain) {
      bestPlan = { unitId: u.id, target: m.target, gain };
    }
  }
  if (bestPlan && bestPlan.gain > -2) {
    return { type: 'move', unitId: bestPlan.unitId, target: bestPlan.target };
  }
  // Nothing useful left — end the turn.
  return null;
}
