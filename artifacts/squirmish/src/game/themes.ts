import type { MapTheme } from '@workspace/squirmish-engine';

/**
 * Per-map visual palette used by the canvas board and the map picker.
 * The engine doesn't know about colours — only theme IDs — so this table
 * lives client-side. Add a new theme by extending MapTheme in the engine
 * and adding a matching entry here; everything else is automatic.
 */
export interface MapPalette {
  // Terrain
  grassR: number; grassG: number; grassB: number; // base RGB scaled per-cell
  grassTones: [string, string, string, string];   // 4 blotch tones
  dirt: string;                                    // dirt patch base
  dirtTones: [string, string, string, string];
  river0: string; river1: string;                  // gradient top/bottom
  riverShimmer: string;                            // wave streak (rgba ok)
  riverDeep: string;                               // dark depth speck
  // Animated water overlay tints (drawn every frame on river tiles).
  waterStreakBright: string; waterStreakDim: string;
  waterChevron: string; waterFoam: string;
  beachSand: string;                               // sandy water-edge
  beachShadow: string;
  bridgePlank: string;                             // bridge wood/stone
  bridgePlankLight: string;
  bridgePlankDark: string;
  // Trees & rocks (the canopy main tones; outline kept dark across themes)
  oakCanopy: [string, string, string, string];    // outermost → innermost
  pineLayers: [string, string, string];           // bottom → top triangle
  rock: string; rockShadow: string; rockHighlight: string; rockHighlight2: string;
  // Castle (walls only — banner uses each player's team colour)
  castleStone: string; castleStoneLight: string; castleStoneDark: string;
  castleMortar: string;
  // Boats
  boatHull: string; boatHullDark: string; boatPlankLight: string; boatPlankMid: string; boatPlankDark: string;
  // Soldier accent (helmet steel + bright blade metal)
  helmetSteel: string;
  metalBlade: string;
  metalDark: string;
  // Map-picker swatches
  cardSky: string;     // top of the card thumbnail
  cardGround: string;  // bottom of the card thumbnail
  accentText: string;  // small text under the title
}

export const THEMES: Record<MapTheme, MapPalette> = {
  verdant: {
    grassR: 122, grassG: 138, grassB: 63,
    grassTones: ['#6f7e36', '#8b9a4a', '#9aa856', '#5e6c2c'],
    dirt: '#8a7048',
    dirtTones: ['#7a623c', '#9a8056', '#5d4a2c', '#a89368'],
    river0: '#2d5a7a', river1: '#1e4060',
    riverShimmer: 'rgba(160,210,230,0.22)',
    riverDeep: 'rgba(10,30,60,0.5)',
    waterStreakBright: 'rgba(220,238,250,1)', waterStreakDim: 'rgba(210,232,245,1)',
    waterChevron: 'rgba(190,220,235,0.35)', waterFoam: 'rgba(245,252,255,0.65)',
    beachSand: '#a89368', beachShadow: 'rgba(120,98,62,0.6)',
    bridgePlank: '#8a5a2b', bridgePlankLight: '#a86d35', bridgePlankDark: '#5b3b1c',
    oakCanopy: ['#1f3010', '#2f4a18', '#3e6020', '#557a2b'],
    pineLayers: ['#1d3010', '#2a4a16', '#3a651c'],
    rock: '#6b6157', rockShadow: '#4a4239', rockHighlight: '#7a7066', rockHighlight2: '#d8cdb0',
    castleStone: '#8c8579', castleStoneLight: '#b3aa97', castleStoneDark: '#605849',
    castleMortar: '#4f4839',
    boatHull: '#7a4a1f', boatHullDark: '#1a0d05',
    boatPlankLight: '#c4884a', boatPlankMid: '#a86d35', boatPlankDark: '#5b3b1c',
    helmetSteel: '#5b6470', metalBlade: '#cfd2d6', metalDark: '#5a5e66',
    cardSky: '#7faa4a', cardGround: '#3d6a1f',
    accentText: 'Lush green plains',
  },
  sahari: {
    grassR: 200, grassG: 170, grassB: 95,
    grassTones: ['#c9a466', '#d8b878', '#a88848', '#e6c98a'],
    dirt: '#9a7a3c',
    dirtTones: ['#a88350', '#c79a5e', '#7a5d2c', '#d6b07a'],
    river0: '#7a5a2a', river1: '#4a3818',
    riverShimmer: 'rgba(220,190,120,0.28)',
    riverDeep: 'rgba(40,28,10,0.55)',
    waterStreakBright: 'rgba(245,220,150,1)', waterStreakDim: 'rgba(220,190,120,1)',
    waterChevron: 'rgba(220,180,110,0.35)', waterFoam: 'rgba(250,235,180,0.55)',
    beachSand: '#e8cd8a', beachShadow: 'rgba(160,120,60,0.6)',
    bridgePlank: '#a87842', bridgePlankLight: '#c79a5e', bridgePlankDark: '#6b4a22',
    oakCanopy: ['#3a5a1a', '#5a7a26', '#7a9a36', '#9bb84a'], // palm-frond green
    pineLayers: ['#3a5a1a', '#5a7a26', '#7a9a36'],
    rock: '#8a7a5a', rockShadow: '#5a4d36', rockHighlight: '#a89878', rockHighlight2: '#e8d8a8',
    castleStone: '#c9a060', castleStoneLight: '#e6c08a', castleStoneDark: '#8a6a30',
    castleMortar: '#6a4d20',
    boatHull: '#8a5a28', boatHullDark: '#1f0f04',
    boatPlankLight: '#d6a060', boatPlankMid: '#b88040', boatPlankDark: '#6a4220',
    helmetSteel: '#a88a4a', metalBlade: '#e6d090', metalDark: '#7a5a26',
    cardSky: '#d8b878', cardGround: '#8a6a30',
    accentText: 'Sun-baked desert',
  },
  frostfell: {
    grassR: 215, grassG: 225, grassB: 235,
    grassTones: ['#cad8e2', '#dde8f0', '#a8b8c4', '#eef4f8'],
    dirt: '#6a7a8a',
    dirtTones: ['#7a8a98', '#94a4b2', '#566370', '#a4b4c0'],
    river0: '#a8c8d8', river1: '#5a7a8c', // pale frozen
    riverShimmer: 'rgba(255,255,255,0.45)',
    riverDeep: 'rgba(40,60,80,0.55)',
    waterStreakBright: 'rgba(255,255,255,1)', waterStreakDim: 'rgba(220,235,245,1)',
    waterChevron: 'rgba(180,200,220,0.35)', waterFoam: 'rgba(255,255,255,0.7)',
    beachSand: '#e0e8ee', beachShadow: 'rgba(120,140,160,0.5)',
    bridgePlank: '#5a4a3a', bridgePlankLight: '#7a6a5a', bridgePlankDark: '#3a2e22',
    oakCanopy: ['#1c2e1a', '#26402a', '#365838', '#a8c8a0'], // snow-dusted
    pineLayers: ['#1c2e1a', '#26402a', '#365838'],
    rock: '#8898a8', rockShadow: '#566472', rockHighlight: '#a8b8c8', rockHighlight2: '#f0f6fa',
    castleStone: '#c8d2dc', castleStoneLight: '#e8eef4', castleStoneDark: '#7a8896',
    castleMortar: '#5a6876',
    boatHull: '#3a4a5a', boatHullDark: '#0a1218',
    boatPlankLight: '#7a8a9a', boatPlankMid: '#566472', boatPlankDark: '#2a3440',
    helmetSteel: '#8a9aac', metalBlade: '#eef4fa', metalDark: '#4a5868',
    cardSky: '#cadbe6', cardGround: '#6a808e',
    accentText: 'Frozen tundra',
  },
  ember: {
    grassR: 70, grassG: 55, grassB: 50,
    grassTones: ['#4a3a36', '#5e4a44', '#36282a', '#6e5852'],
    dirt: '#3a2820',
    dirtTones: ['#4a342a', '#5e463a', '#2a1c14', '#6e5240'],
    river0: '#ff8a2a', river1: '#a8281a', // lava
    riverShimmer: 'rgba(255,225,140,0.55)',
    riverDeep: 'rgba(120,20,10,0.65)',
    waterStreakBright: 'rgba(255,240,160,1)', waterStreakDim: 'rgba(255,180,80,1)',
    waterChevron: 'rgba(255,150,60,0.45)', waterFoam: 'rgba(255,220,140,0.7)',
    beachSand: '#7a2a18', beachShadow: 'rgba(40,8,4,0.7)',
    bridgePlank: '#1a0a08', bridgePlankLight: '#3a1a14', bridgePlankDark: '#0a0404',
    oakCanopy: ['#1a0e08', '#2a160e', '#3a201a', '#5a2e22'], // charred
    pineLayers: ['#1a0e08', '#2a160e', '#3a201a'],
    rock: '#2a1e1c', rockShadow: '#100808', rockHighlight: '#4a3632', rockHighlight2: '#a8867a',
    castleStone: '#3a2a26', castleStoneLight: '#5a4640', castleStoneDark: '#1a100e',
    castleMortar: '#0a0604',
    boatHull: '#2a1612', boatHullDark: '#080404',
    boatPlankLight: '#5a2e22', boatPlankMid: '#3a1a14', boatPlankDark: '#1a0a08',
    helmetSteel: '#3a2a26', metalBlade: '#ff9a3a', metalDark: '#1a0e0a',
    cardSky: '#a8281a', cardGround: '#2a1612',
    accentText: 'Volcanic ashlands',
  },
};
