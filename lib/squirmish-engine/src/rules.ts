import { GameState, Position, MAP_WIDTH, MAP_HEIGHT, UNIT_STATS, Unit, Boat, PlayerId, BOAT_LENGTH } from './types';
import { posKey, boatAt } from './state';

/**
 * Pick the cell of a long-ship's footprint that is closest (chebyshev) to a
 * given target. Used by boat-as-attacker code so the ship can fire from
 * whichever segment has the best line on the target instead of always
 * shooting from the bow anchor.
 */
export function closestBoatCell(boat: Boat, target: Position): Position {
  let best: Position = { x: boat.pos.x, y: boat.pos.y };
  let bestD = chebyshev(best, target);
  for (let i = 1; i < BOAT_LENGTH; i++) {
    const c: Position = { x: boat.pos.x + i, y: boat.pos.y };
    const d = chebyshev(c, target);
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  return best;
}

/**
 * True if any of the long-ship's footprint cells has at least one 8-neighbour
 * that is land or bridge — i.e. the ship is hugging shore somewhere. Boats
 * adrift in open water cannot be boarded.
 */
export function boatTouchingShore(state: GameState, boat: Boat): boolean {
  for (let i = 0; i < BOAT_LENGTH; i++) {
    const bx = boat.pos.x + i;
    const by = boat.pos.y;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = bx + dx;
        const ny = by + dy;
        if (nx < 0 || nx >= MAP_WIDTH || ny < 0 || ny >= MAP_HEIGHT) continue;
        const t = state.board[ny][nx].terrain;
        if (t === 'land' || t === 'bridge') return true;
      }
    }
  }
  return false;
}

export function chebyshev(a: Position, b: Position): number {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
}

export function inAttackRange(from: Position, to: Position, range: number): boolean {
  return chebyshev(from, to) <= range;
}

export function hasLineOfSight(state: GameState, from: Position, to: Position): boolean {
  let x0 = from.x;
  let y0 = from.y;
  const x1 = to.x;
  const y1 = to.y;

  const dx = Math.abs(x1 - x0);
  const dy = Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx - dy;

  while (true) {
    if (x0 === x1 && y0 === y1) break;
    if (x0 !== from.x || y0 !== from.y) {
      const terrain = state.board[y0][x0].terrain;
      if (terrain === 'tree' || terrain === 'rock' || terrain === 'castle') {
        return false;
      }
    }
    const e2 = 2 * err;
    if (e2 > -dy) {
      err -= dy;
      x0 += sx;
    }
    if (e2 < dx) {
      err += dx;
      y0 += sy;
    }
  }
  return true;
}

/**
 * Reconstruct the actual step-by-step BFS path from `unit.pos` to `target`,
 * respecting unit blocking and terrain rules. Returns the ordered list of
 * waypoints (excluding the starting cell, including `target`) or null if the
 * target is unreachable within `maxCost`. Used by the animation layer so a
 * moving piece visibly walks AROUND other units instead of flying through them
 * in a straight line.
 */
export function bfsPath(state: GameState, unit: Unit, target: Position, maxCost: number): Position[] | null {
  const startKey = posKey(unit.pos.x, unit.pos.y);
  const targetKey = posKey(target.x, target.y);
  if (startKey === targetKey) return [];

  const costs = new Map<number, number>();
  const parent = new Map<number, number>();
  costs.set(startKey, 0);

  const DIRS = [
    { dx: -1, dy: -1 }, { dx: 0, dy: -1 }, { dx: 1, dy: -1 },
    { dx: -1, dy: 0 },                     { dx: 1, dy: 0 },
    { dx: -1, dy: 1 },  { dx: 0, dy: 1 },  { dx: 1, dy: 1 },
  ];
  const baseCost = UNIT_STATS[unit.type].moveCost;

  const queue: { pos: Position; cost: number }[] = [{ pos: unit.pos, cost: 0 }];
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++];
    if (cur.cost >= maxCost) continue;
    for (const d of DIRS) {
      const nx = cur.pos.x + d.dx;
      const ny = cur.pos.y + d.dy;
      if (nx < 0 || nx >= MAP_WIDTH || ny < 0 || ny >= MAP_HEIGHT) continue;
      const k = posKey(nx, ny);
      const terrain = state.board[ny][nx].terrain;
      if (terrain === 'rock' || terrain === 'tree') continue;
      if (terrain === 'castle' && unit.type !== 'king' && unit.type !== 'queen') continue;
      // Units can no longer swim — the river is impassable on foot.
      // Cross via bridges or board a long-ship instead.
      if (terrain === 'river') continue;
      if (state.positionGrid[k] !== -1 && k !== targetKey) continue;
      const newCost = cur.cost + baseCost;
      if (newCost > maxCost) continue;
      const prev = costs.get(k);
      if (prev === undefined || prev > newCost) {
        costs.set(k, newCost);
        parent.set(k, posKey(cur.pos.x, cur.pos.y));
        queue.push({ pos: { x: nx, y: ny }, cost: newCost });
      }
    }
  }

  if (!parent.has(targetKey)) return null;
  const path: Position[] = [];
  let curK: number | undefined = targetKey;
  while (curK !== undefined && curK !== startKey) {
    const x = curK % MAP_WIDTH;
    const y = (curK - x) / MAP_WIDTH;
    path.push({ x, y });
    curK = parent.get(curK);
  }
  path.reverse();
  return path;
}

export function bfsReachable(state: GameState, unit: Unit, maxCost: number): Map<number, number> {
  const costs = new Map<number, number>();
  const start = unit.pos;
  const queue: { pos: Position; cost: number }[] = [{ pos: start, cost: 0 }];
  costs.set(posKey(start.x, start.y), 0);

  const DIRS = [
    { dx: -1, dy: -1 }, { dx: 0, dy: -1 }, { dx: 1, dy: -1 },
    { dx: -1, dy: 0 },                     { dx: 1, dy: 0 },
    { dx: -1, dy: 1 },  { dx: 0, dy: 1 },  { dx: 1, dy: 1 }
  ];

  const baseCost = UNIT_STATS[unit.type].moveCost;

  let head = 0;
  while (head < queue.length) {
    const current = queue[head++];

    if (current.cost >= maxCost) continue;

    for (const d of DIRS) {
      const nx = current.pos.x + d.dx;
      const ny = current.pos.y + d.dy;

      if (nx < 0 || nx >= MAP_WIDTH || ny < 0 || ny >= MAP_HEIGHT) continue;

      const key = posKey(nx, ny);
      const terrain = state.board[ny][nx].terrain;

      // Trees and rocks are solid obstacles — units must walk around them.
      if (terrain === 'rock' || terrain === 'tree') continue;
      // Castle tiles are stone fortresses: only royals (king & queen) may enter.
      if (terrain === 'castle' && unit.type !== 'king' && unit.type !== 'queen') continue;

      const cellCost = baseCost;

      // No swimming: the river is a hard barrier. Cross via bridges or
      // board a long-ship to traverse the water.
      if (terrain === 'river') continue;

      // Check if blocked by another unit
      const uId = state.positionGrid[key];
      if (uId !== -1) continue; // Blocked by any unit

      const newCost = current.cost + cellCost;

      if (!costs.has(key) || costs.get(key)! > newCost) {
        if (newCost <= maxCost) {
          costs.set(key, newCost);
          queue.push({ pos: { x: nx, y: ny }, cost: newCost });
        }
      }
    }
  }

  // Add boarding positions
  // Check adjacent cells for friendly boats with capacity
  for (const d of DIRS) {
    const nx = start.x + d.dx;
    const ny = start.y + d.dy;
    if (nx < 0 || nx >= MAP_WIDTH || ny < 0 || ny >= MAP_HEIGHT) continue;
    const bId = state.boatGrid[posKey(nx, ny)];
    if (bId !== -1) {
      const boatStr = state.boatsByNumericId[bId];
      if (boatStr) {
        const boat = state.boats[boatStr];
        if (boat.playerId === unit.playerId && boat.passengers.length < 10) {
          // Can board, cost is 1 MP
          if (1 <= maxCost) {
            costs.set(posKey(nx, ny), 1);
          }
        }
      }
    }
  }

  return costs;
}

/**
 * BFS over candidate ANCHOR cells for a long-ship. A new anchor (ax, ay) is
 * legal when every cell in its BOAT_LENGTH-wide footprint is in bounds, is
 * river terrain, and is not occupied by some OTHER boat (the ship's own
 * current footprint doesn't block its movement). Bridge tiles are not water
 * and so are excluded — boats sail under the bridge by going around it.
 */
export function bfsBoatReachable(state: GameState, boat: Boat, maxCost: number): Map<number, number> {
  const start = boat.pos;
  const selfId = boat.numericId;
  const costs = new Map<number, number>();
  costs.set(posKey(start.x, start.y), 0);
  const queue: { pos: Position; cost: number }[] = [{ pos: start, cost: 0 }];
  const DIRS = [
    { dx: -1, dy: -1 }, { dx: 0, dy: -1 }, { dx: 1, dy: -1 },
    { dx: -1, dy: 0 },                     { dx: 1, dy: 0 },
    { dx: -1, dy: 1 },  { dx: 0, dy: 1 },  { dx: 1, dy: 1 }
  ];
  const isFootprintValid = (ax: number, ay: number): boolean => {
    if (ay < 0 || ay >= MAP_HEIGHT) return false;
    for (let i = 0; i < BOAT_LENGTH; i++) {
      const cx = ax + i;
      if (cx < 0 || cx >= MAP_WIDTH) return false;
      if (state.board[ay][cx].terrain !== 'river') return false;
      const occ = state.boatGrid[posKey(cx, ay)];
      if (occ !== -1 && occ !== selfId) return false;
    }
    return true;
  };
  let head = 0;
  while (head < queue.length) {
    const current = queue[head++];
    if (current.cost >= maxCost) continue;
    for (const d of DIRS) {
      const nx = current.pos.x + d.dx;
      const ny = current.pos.y + d.dy;
      if (!isFootprintValid(nx, ny)) continue;
      const key = posKey(nx, ny);
      const newCost = current.cost + 2;
      if (newCost > maxCost) continue;
      if (!costs.has(key) || costs.get(key)! > newCost) {
        costs.set(key, newCost);
        queue.push({ pos: { x: nx, y: ny }, cost: newCost });
      }
    }
  }
  costs.delete(posKey(start.x, start.y));
  return costs;
}

export function recomputeFog(state: GameState, playerId: PlayerId) {
  const fog = playerId === 'p1' ? state.fogP1 : state.fogP2;

  // Downgrade 2 -> 1
  for (let i = 0; i < fog.length; i++) {
    if (fog[i] === 2) fog[i] = 1;
  }

  // Cast rays for all friendly units
  const units = Object.values(state.units).filter(u => u.playerId === playerId);
  for (const u of units) {
    const sight = UNIT_STATS[u.type].sight;
    const sx = u.pos.x;
    const sy = u.pos.y;

    for (let r = 1; r <= sight; r++) {
      // Cast a circle of points
      // Simplify: check every cell in bounding box
      for (let y = Math.max(0, sy - sight); y <= Math.min(MAP_HEIGHT - 1, sy + sight); y++) {
        for (let x = Math.max(0, sx - sight); x <= Math.min(MAP_WIDTH - 1, sx + sight); x++) {
          if (chebyshev(u.pos, { x, y }) <= sight) {
             if (hasLineOfSight(state, u.pos, { x, y })) {
               fog[posKey(x, y)] = 2;
             } else {
               // The blocking cell itself should be visible
               // But not things behind it. hasLineOfSight covers the blocking cell?
               // Actually we need Bresenham to mark along the way.
             }
          }
        }
      }
    }
  }

  // Better shadowcasting for fog:
  // For each unit, we check line of sight to all cells in range.
  for (const u of units) {
    const sight = UNIT_STATS[u.type].sight;
    const sx = u.pos.x;
    const sy = u.pos.y;
    fog[posKey(sx, sy)] = 2; // self is visible

    for (let y = Math.max(0, sy - sight); y <= Math.min(MAP_HEIGHT - 1, sy + sight); y++) {
      for (let x = Math.max(0, sx - sight); x <= Math.min(MAP_WIDTH - 1, sx + sight); x++) {
        if (x === sx && y === sy) continue;
        if (chebyshev(u.pos, { x, y }) <= sight) {
          // Cast ray
          let x0 = sx;
          let y0 = sy;
          const x1 = x;
          const y1 = y;
          const dx = Math.abs(x1 - x0);
          const dy = Math.abs(y1 - y0);
          const sxi = x0 < x1 ? 1 : -1;
          const syi = y0 < y1 ? 1 : -1;
          let err = dx - dy;

          let blocked = false;
          while (true) {
            fog[posKey(x0, y0)] = 2;
            if (x0 === x1 && y0 === y1) break;

            const terrain = state.board[y0][x0].terrain;
            if (terrain === 'tree' || terrain === 'rock' || terrain === 'castle') {
              blocked = true;
              break; // The blocking cell IS marked 2, but we stop casting
            }

            const e2 = 2 * err;
            if (e2 > -dy) {
              err -= dy;
              x0 += sxi;
            }
            if (e2 < dx) {
              err += dx;
              y0 += syi;
            }
          }
        }
      }
    }
  }
}
