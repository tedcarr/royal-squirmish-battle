import { GameState, GameSettings, MAP_WIDTH, MAP_HEIGHT, Unit, Boat, Position, PlayerId, Cell, BOAT_LENGTH, BOAT_MAX_HP, CASTLE_X_START, CASTLE_X_END, CASTLE_P1_Y, CASTLE_P2_Y, RIVER_START_Y, RIVER_END_Y, MAX_MOVE_POINTS, MapTheme } from './types';

/**
 * The set of grid cells a long-ship physically occupies. boat.pos is the
 * leftmost (anchor) tile; the ship extends BOAT_LENGTH cells to the east
 * along the same row.
 */
export function boatCells(boat: Boat): Position[] {
  const cells: Position[] = [];
  for (let i = 0; i < BOAT_LENGTH; i++) {
    cells.push({ x: boat.pos.x + i, y: boat.pos.y });
  }
  return cells;
}

export function posKey(x: number, y: number): number {
  return y * MAP_WIDTH + x;
}

export function unitAt(state: GameState, x: number, y: number): Unit | null {
  if (x < 0 || x >= MAP_WIDTH || y < 0 || y >= MAP_HEIGHT) return null;
  const numId = state.positionGrid[posKey(x, y)];
  if (numId === -1) return null;
  const strId = state.unitsByNumericId[numId];
  return strId ? state.units[strId] : null;
}

export function boatAt(state: GameState, x: number, y: number): Boat | null {
  if (x < 0 || x >= MAP_WIDTH || y < 0 || y >= MAP_HEIGHT) return null;
  const numId = state.boatGrid[posKey(x, y)];
  if (numId === -1) return null;
  const strId = state.boatsByNumericId[numId];
  return strId ? state.boats[strId] : null;
}

function mulberry32(a: number) {
  return function() {
    var t = a += 0x6D2B79F5;
    t = Math.imul(t ^ t >>> 15, t | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  }
}

let nextUnitId = 1;
let nextBoatId = 1;

function createUnit(
  playerId: PlayerId,
  type: Unit['type'],
  x: number,
  y: number,
  units: Record<string, Unit>,
  unitsByNumericId: Record<number, string>,
  positionGrid: Int32Array
) {
  const numId = nextUnitId++;
  const id = `u_${numId}`;
  const unit: Unit = {
    id,
    numericId: numId,
    playerId,
    type,
    pos: { x, y },
    facing: playerId === 'p1' ? 'S' : 'N',
    attacksThisTurn: 0,
    hasAttackedEverGame: false,
  };
  units[id] = unit;
  unitsByNumericId[numId] = id;
  positionGrid[posKey(x, y)] = numId;
}

function createBoat(
  playerId: PlayerId,
  x: number,
  y: number,
  boats: Record<string, Boat>,
  boatsByNumericId: Record<number, string>,
  boatGrid: Int32Array,
  board?: Cell[][],
) {
  const numId = nextBoatId++;
  const id = `b_${numId}`;
  const boat: Boat = {
    id,
    numericId: numId,
    playerId,
    pos: { x, y },
    passengers: [],
    hp: BOAT_MAX_HP,
  };
  boats[id] = boat;
  boatsByNumericId[numId] = id;
  // Mark every footprint cell so boatGrid lookups (clicks, collision checks,
  // visibility) work no matter which segment of the long-ship is queried.
  // Also clear any tree/rock that might have been scattered onto the boat's
  // dock row by the random terrain pass.
  for (let i = 0; i < BOAT_LENGTH; i++) {
    const cx = x + i;
    if (cx < 0 || cx >= MAP_WIDTH) continue;
    boatGrid[posKey(cx, y)] = numId;
    if (board) {
      const t = board[y][cx].terrain;
      if (t === 'tree' || t === 'rock') board[y][cx].terrain = 'land';
    }
  }
}

export function createInitialState(
  settings: GameSettings,
  options: { theme?: MapTheme; mapPickPhase?: boolean } = {},
): GameState {
  const theme: MapTheme = options.theme ?? 'verdant';
  const mapPickPhase = options.mapPickPhase ?? false;
  const positionGrid = new Int32Array(MAP_WIDTH * MAP_HEIGHT).fill(-1);
  const boatGrid = new Int32Array(MAP_WIDTH * MAP_HEIGHT).fill(-1);
  const units: Record<string, Unit> = {};
  const unitsByNumericId: Record<number, string> = {};
  const boats: Record<string, Boat> = {};
  const boatsByNumericId: Record<number, string> = {};

  const board: Cell[][] = [];
  const rng = mulberry32(1337);

  // Generate map
  for (let y = 0; y < MAP_HEIGHT; y++) {
    const row: Cell[] = [];
    for (let x = 0; x < MAP_WIDTH; x++) {
      let terrain: Cell['terrain'] = 'land';

      if (y >= RIVER_START_Y && y <= RIVER_END_Y) {
        terrain = 'river';
      }

      // Castles on each player's back row.
      if ((y === CASTLE_P1_Y || y === CASTLE_P2_Y) && x >= CASTLE_X_START && x <= CASTLE_X_END) {
        terrain = 'castle';
      }

      row.push({ x, y, terrain });
    }
    board.push(row);
  }

  // Scatter trees
  let treesPlaced = 0;
  while (treesPlaced < 40) {
    const x = Math.floor(rng() * MAP_WIDTH);
    const y = Math.floor(rng() * MAP_HEIGHT);
    if (y < 2 || y > 47) continue; // avoid start rows
    if (y >= RIVER_START_Y && y <= RIVER_END_Y) continue; // avoid river
    if (board[y][x].terrain === 'land') {
      board[y][x].terrain = 'tree';
      treesPlaced++;
    }
  }

  // Scatter rocks
  let rocksPlaced = 0;
  while (rocksPlaced < 15) {
    const x = Math.floor(rng() * MAP_WIDTH);
    const y = Math.floor(rng() * MAP_HEIGHT);
    if (y < 2 || y > 47) continue;
    if (y >= RIVER_START_Y && y <= RIVER_END_Y) continue;
    if (board[y][x].terrain === 'land') {
      board[y][x].terrain = 'rock';
      rocksPlaced++;
    }
  }

  // Single line of units standing in front of each castle.
  // Castle now sits at y=CASTLE_P1_Y (2) and y=CASTLE_P2_Y so there are 2
  // empty buffer rows behind each castle for breathing space.
  // Units stand directly in front of their castle (CASTLE_P1_Y+1, CASTLE_P2_Y-1).
  const archerXs = [4, 10, 16, 23, 29, 35];
  const scoutXs = [2, 8, 14, 25, 31, 37];
  const cavXs = [18, 21];
  // One siege cannon per side, planted symmetrically near the wings.
  const cannonXs = [12, 27];
  const spawnRow = (playerId: PlayerId, y: number) => {
    // King and Queen anchor the centre, in front of the castle middle.
    createUnit(playerId, 'king', 19, y, units, unitsByNumericId, positionGrid);
    createUnit(playerId, 'queen', 20, y, units, unitsByNumericId, positionGrid);
    // Skip every other non-royal slot for a ~50% army reduction (half as
    // many soldiers as a fully-packed row). Royals are never skipped so
    // the win conditions stay reachable.
    let slot = 0;
    for (let x = 0; x < MAP_WIDTH; x++) {
      if (x === 19 || x === 20) continue;
      const skip = (slot % 2) === 1;
      slot++;
      if (skip) continue;
      if (cannonXs.includes(x)) createUnit(playerId, 'cannon', x, y, units, unitsByNumericId, positionGrid);
      else if (archerXs.includes(x)) createUnit(playerId, 'archer', x, y, units, unitsByNumericId, positionGrid);
      else if (scoutXs.includes(x)) createUnit(playerId, 'scout', x, y, units, unitsByNumericId, positionGrid);
      else if (cavXs.includes(x)) createUnit(playerId, 'cavalry', x, y, units, unitsByNumericId, positionGrid);
      else createUnit(playerId, 'infantry', x, y, units, unitsByNumericId, positionGrid);
    }
  };
  spawnRow('p1', CASTLE_P1_Y + 1);
  spawnRow('p2', CASTLE_P2_Y - 1);

  // Boats — anchored INSIDE the river one row in from each player's bank.
  // Each boat is a long-ship occupying BOAT_LENGTH (=4) consecutive cells
  // east of its anchor. 7 ships per shore (was 10), spaced ~6 apart with
  // 2-cell open-water gaps between them so disembark targets are easier
  // to read along each bank.
  const boatXs = [0, 6, 12, 18, 24, 30, 36];
  for (const x of boatXs) {
    // Anchored on each player's shore row (the top/bottom row of the river)
    // so soldiers on the adjacent land tile can step right in.
    createBoat('p1', x, RIVER_START_Y, boats, boatsByNumericId, boatGrid, board);
    createBoat('p2', x, RIVER_END_Y, boats, boatsByNumericId, boatGrid, board);
  }

  return {
    status: 'playing', // Starts in playing directly per instructions
    settings,
    theme,
    mapPickPhase,
    // Coin flip for who opens the game — 50/50 between the two slots.
    currentPlayer: Math.random() < 0.5 ? 'p1' : 'p2',
    turnNumber: 1,
    movePoints: { p1: MAX_MOVE_POINTS, p2: MAX_MOVE_POINTS },
    passed: { p1: false, p2: false },
    timeLeft: settings.turnDuration,
    winner: null,
    winReason: null,
    board,
    positionGrid,
    boatGrid,
    fogP1: new Uint8Array(MAP_WIDTH * MAP_HEIGHT),
    fogP2: new Uint8Array(MAP_WIDTH * MAP_HEIGHT),
    units,
    unitsByNumericId,
    boats,
    boatsByNumericId,
    chat: []
  };
}
