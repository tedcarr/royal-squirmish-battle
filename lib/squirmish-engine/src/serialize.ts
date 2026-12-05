import { GameState, MAP_WIDTH, MAP_HEIGHT } from './types';

/**
 * GameState contains TypedArray fields (positionGrid, boatGrid, fogP1, fogP2)
 * that don't survive plain JSON. These helpers convert to/from a wire format
 * where typed arrays become plain number[].
 */
export interface WireGameState extends Omit<GameState, 'positionGrid' | 'boatGrid' | 'fogP1' | 'fogP2'> {
  positionGrid: number[];
  boatGrid: number[];
  fogP1: number[];
  fogP2: number[];
}

export function serializeGame(game: GameState): WireGameState {
  return {
    ...game,
    positionGrid: Array.from(game.positionGrid),
    boatGrid: Array.from(game.boatGrid),
    fogP1: Array.from(game.fogP1),
    fogP2: Array.from(game.fogP2),
  };
}

export function deserializeGame(wire: WireGameState): GameState {
  const expected = MAP_WIDTH * MAP_HEIGHT;
  const positionGrid = new Int32Array(expected);
  const boatGrid = new Int32Array(expected);
  const fogP1 = new Uint8Array(expected);
  const fogP2 = new Uint8Array(expected);
  for (let i = 0; i < expected; i++) {
    positionGrid[i] = wire.positionGrid[i] ?? -1;
    boatGrid[i] = wire.boatGrid[i] ?? -1;
    fogP1[i] = wire.fogP1[i] ?? 0;
    fogP2[i] = wire.fogP2[i] ?? 0;
  }
  return {
    ...wire,
    positionGrid,
    boatGrid,
    fogP1,
    fogP2,
  };
}
