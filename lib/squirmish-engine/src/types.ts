export type PlayerId = 'p1' | 'p2';

export type UnitClass = 'infantry' | 'archer' | 'scout' | 'cavalry' | 'cannon' | 'king' | 'queen';

export type Facing = 'N' | 'S' | 'E' | 'W' | 'NE' | 'NW' | 'SE' | 'SW';

export interface Position {
  x: number;
  y: number;
}

export interface Unit {
  id: string;
  numericId: number;
  playerId: PlayerId;
  type: UnitClass;
  pos: Position;
  facing: Facing;
  attacksThisTurn: number;
  hasAttackedEverGame: boolean;
  inBoat?: string;
  /**
   * Royal wounding tracker (king & queen only). Stores the half-turn tick
   * (see actions.ts `turnTick`) on which this royal was first wounded.
   * Royals can't be killed in a single turn — the first hit wounds them
   * (sets this), a second hit on the same half-turn is blocked, and any hit
   * on a later half-turn finishes them off. `undefined` means unwounded.
   */
  woundedAtTurn?: number;
}

export interface Boat {
  id: string;
  numericId: number;
  playerId: PlayerId;
  pos: Position;
  passengers: string[];
  /**
   * Hull integrity. Each successful enemy attack on the boat shaves one
   * hit off; when it reaches 0 the long-ship sinks instantly, drowning
   * every passenger still aboard. Starts at BOAT_MAX_HP.
   */
  hp: number;
  /**
   * Wall-clock timestamp (Date.now() ms) of the most recent hit on this
   * hull. Purely cosmetic — the renderer flashes the ship for a beat
   * after it's struck. Undefined means the ship has never been hit.
   */
  lastHitAt?: number;
}

export interface Cell {
  x: number;
  y: number;
  terrain: 'land' | 'river' | 'bridge' | 'tree' | 'rock' | 'castle';
}

export interface GameSettings {
  turnDuration: number;
  soundEnabled: boolean;
  p1Name: string;
  p2Name: string;
}

/**
 * Available map themes. Each is a fully named "place" with its own
 * terrain palette, castle styling, boat livery, and unit accent. The
 * river slicing the board in half is universal to every theme.
 */
export type MapTheme = 'verdant' | 'sahari' | 'frostfell' | 'ember';

export interface MapInfo {
  id: MapTheme;
  /** Short name shown in the picker card. */
  name: string;
  /** One-liner describing the place. */
  blurb: string;
}

export const MAPS: MapInfo[] = [
  { id: 'verdant',   name: 'Verdant Vale',     blurb: 'Lush green plains split by a clear blue river.' },
  { id: 'sahari',    name: 'Sahari Crossing',  blurb: 'Sun-baked dunes and a slow muddy ford.' },
  { id: 'frostfell', name: 'Frostfell',        blurb: 'Snowbound tundra with an iron-grey winter river.' },
  { id: 'ember',     name: 'Ember Reach',      blurb: 'Charred ash flats torn by a glowing lava channel.' },
];

export interface ChatMessage {
  id: string;
  text: string;
  sender: 'system' | 'p1' | 'p2';
  timestamp: number;
}

/**
 * Why the game ended. Captured at the kill / castle-arrival site so the
 * UI can narrate exactly what just happened ("you killed the king and
 * queen in his boat", "your queen stormed the castle", etc.).
 */
export type WinReason =
  | { kind: 'slaughter'; killed: Array<{ type: 'king' | 'queen'; inBoat: boolean }>; }
  | { kind: 'conquest'; royalType: 'king' | 'queen'; }
  | { kind: 'forfeit' };

export interface GameState {
  status: 'menu' | 'playing' | 'pass-device' | 'game-over';
  settings: GameSettings;
  /**
   * The chosen map. Always set — when the game is in the picking phase
   * the server still seeds a default board so existing engine invariants
   * hold; the client just covers it with the picker UI.
   */
  theme: MapTheme;
  /**
   * True while both players are sitting on the map-picker card. The
   * engine still has a fully-formed board underneath (so units, fog,
   * etc. are valid), but no actions other than `pickMap` are allowed.
   * Flips to false the moment one player commits a map.
   */
  mapPickPhase: boolean;
  currentPlayer: PlayerId;
  turnNumber: number;
  /**
   * Per-player remaining move points for the current turn. In simultaneous
   * play both players act in parallel, each spending from their own budget.
   * IMPORTANT: when one player spends K MP, the OTHER player's MP is
   * refunded by K (capped at MAX_MOVE_POINTS). This "feedback refill" rule
   * means an active opponent keeps your budget topped up — the more they
   * play, the more steps you get to play in response.
   */
  movePoints: { p1: number; p2: number };
  /**
   * Whether each player has explicitly passed (clicked "End Turn") on the
   * current turn. Once you've passed you can't act again until the global
   * turn advances. The turn advances when BOTH players have passed — at
   * which point movePoints refills to MAX, both flags clear, and
   * turnNumber increments.
   */
  passed: { p1: boolean; p2: boolean };
  timeLeft: number;
  winner: PlayerId | null;
  winReason: WinReason | null;

  board: Cell[][];
  positionGrid: Int32Array;
  boatGrid: Int32Array;

  fogP1: Uint8Array;
  fogP2: Uint8Array;

  units: Record<string, Unit>;
  unitsByNumericId: Record<number, string>;
  boats: Record<string, Boat>;
  boatsByNumericId: Record<number, string>;

  chat: ChatMessage[];
}

export const MAP_WIDTH = 40;
export const MAP_HEIGHT = 64;
export const RIVER_START_Y = 27;
export const RIVER_HEIGHT = 10;
export const RIVER_END_Y = RIVER_START_Y + RIVER_HEIGHT - 1;
export const BRIDGE_START_X = 38;
export const BRIDGE_WIDTH = 2;
export const CASTLE_X_START = 16;
export const CASTLE_X_END = 23;
export const CASTLE_P1_Y = 2;
export const CASTLE_P2_Y = MAP_HEIGHT - 3;

export const UNIT_STATS: Record<UnitClass, { range: number; moveCost: number; sight: number; maxAttacksPerTurn: number }> = {
  infantry: { range: 10, moveCost: 1, sight: 5, maxAttacksPerTurn: 5 },
  archer: { range: 12, moveCost: 1, sight: 8, maxAttacksPerTurn: 5 },
  scout: { range: 8, moveCost: 0.5, sight: 10, maxAttacksPerTurn: 5 },
  cavalry: { range: 6, moveCost: 2, sight: 6, maxAttacksPerTurn: 5 },
  // Long-range siege cannon: 3x the range of standard troops, slow as a tank,
  // and can only fire ONCE per turn. Devastating but ponderous.
  cannon: { range: 30, moveCost: 3, sight: 8, maxAttacksPerTurn: 1 },
  king: { range: 10, moveCost: 1, sight: 6, maxAttacksPerTurn: 1 },
  queen: { range: 0, moveCost: 1, sight: 4, maxAttacksPerTurn: 0 },
};

export const BOAT_CAPACITY = 10;
/**
 * Boats are long ships occupying BOAT_LENGTH consecutive horizontal tiles
 * along the river. boat.pos is the LEFTMOST (smallest x) anchor cell; the
 * footprint is { (pos.x, pos.y), (pos.x+1, pos.y), ..., (pos.x+BOAT_LENGTH-1, pos.y) }.
 */
export const BOAT_LENGTH = 4;
/**
 * How long (in real-world milliseconds) a boat burns before it sinks
 * and kills any remaining passengers. The server ticks burning boats
 * once a second so this resolves regardless of whose turn it is.
 */
/**
 * How many hits a long-ship can absorb before its hull breaks open and
 * it sinks. Replaces the old real-time burn timer — boats now go down
 * by attrition, not by clock.
 */
export const BOAT_MAX_HP = 10;
export const MAX_MOVE_POINTS = 50;
// Per-click walk cap. A unit can spend at most this many MP in a single move
// action — half of MAX_MOVE_POINTS — so the same turn's full budget always
// requires at least two clicks. Keeps individual hops from telegraphing the
// whole turn across the map.
export const MAX_MOVE_PER_ACTION = 25;
