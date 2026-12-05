import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useGameStore } from '../game/store';
import { MAP_WIDTH, MAP_HEIGHT, UNIT_STATS, CASTLE_P1_Y, CASTLE_P2_Y, CASTLE_X_START, CASTLE_X_END } from '../game/types';
import { posKey, unitAt, boatAt } from '../game/state';
import { bfsReachable, bfsBoatReachable, inAttackRange, hasLineOfSight, chebyshev, closestBoatCell } from '../game/rules';
import { BOAT_LENGTH, BOAT_MAX_HP, MAX_MOVE_PER_ACTION } from '@workspace/squirmish-engine';
import { THEMES, type MapPalette } from '../game/themes';
import { effects } from '../game/effects';
import { audio } from '../game/audio';

// Sample a unit's animated position along its waypoint path. Cubic ease-out
// per segment so each step feels weighted, like the unit is actually walking.
function visualPosition(
  interp: { points: Array<{ x: number, y: number }>, startedAt: number, msPerSegment: number },
  time: number,
): { x: number, y: number } {
  const points = interp.points;
  if (points.length === 1) return points[0];
  const elapsed = Math.max(0, time - interp.startedAt);
  const totalMs = interp.msPerSegment * (points.length - 1);
  if (elapsed >= totalMs) return points[points.length - 1];
  const segIdx = Math.min(points.length - 2, Math.floor(elapsed / interp.msPerSegment));
  const segT = (elapsed - segIdx * interp.msPerSegment) / interp.msPerSegment;
  const ep = 1 - Math.pow(1 - segT, 3);
  const a = points[segIdx];
  const b = points[segIdx + 1];
  return { x: a.x + (b.x - a.x) * ep, y: a.y + (b.y - a.y) * ep };
}

// Per-class figure renderer. Draws a small "person" silhouette inside the cell box.
// Uses cellSize=18 baseline; sized off (w,h).
function drawSoldier(
  ctx: CanvasRenderingContext2D,
  type: string,
  px: number, py: number, w: number, h: number,
  teamCol: string, teamLight: string, teamDark: string,
  // Optional theme tint for the metal/helmet bits — lets soldiers feel
  // bronzed in the desert, frosted in Frostfell, charred in Ember Reach.
  accent?: { helmetSteel: string; metalBlade: string; metalDark: string },
) {
  const cx = px + w / 2;
  const bottom = py + h;
  const skin = '#e8c39e';
  const metal = accent?.metalBlade ?? '#cfd2d6';      // bright steel — only for blade tips / spear heads
  const helmetSteel = accent?.helmetSteel ?? '#5b6470'; // darker steel for helmets so they don't read as a white square at small zoom
  const metalDark = accent?.metalDark ?? '#5a5e66';
  const wood = '#6b4824';
  const gold = '#FFD700';
  const goldDark = '#8a6d00';
  const cape = '#a8222b';
  const dark = '#2a1d10';

  // Soft elliptical drop shadow under the unit (1 tile wide, ~0.3 tile tall)
  // so figures feel grounded on the AoE2-style terrain.
  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  ctx.beginPath();
  ctx.ellipse(cx, bottom - 1.5, w * 0.46, w * 0.14, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = 'rgba(0,0,0,0.25)';
  ctx.beginPath();
  ctx.ellipse(cx, bottom - 1.5, w * 0.55, w * 0.18, 0, 0, Math.PI * 2);
  ctx.fill();
  // Slim team-colored ring on top of the shadow so allegiance reads at a glance.
  ctx.fillStyle = teamCol;
  ctx.globalAlpha = 0.65;
  ctx.beginPath();
  ctx.ellipse(cx, bottom - 1.5, w * 0.36, w * 0.11, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = 1;

  if (type === 'cannon') {
    // Siege cannon: low, squat tank silhouette with a long forward barrel.
    // Pointed sideways (east) so the long barrel reads as range from across
    // the board even at small zoom levels.
    const baseY = bottom - 3;
    // Wheel/treads
    ctx.fillStyle = dark;
    ctx.fillRect(cx - 7, baseY, 14, 3);
    ctx.fillStyle = '#222';
    ctx.beginPath();
    ctx.arc(cx - 5, baseY + 3, 1.5, 0, Math.PI * 2);
    ctx.arc(cx, baseY + 3, 1.5, 0, Math.PI * 2);
    ctx.arc(cx + 5, baseY + 3, 1.5, 0, Math.PI * 2);
    ctx.fill();
    // Hull body (team color so allegiance reads at a glance)
    ctx.fillStyle = teamCol;
    ctx.beginPath();
    ctx.moveTo(cx - 6, baseY);
    ctx.lineTo(cx + 6, baseY);
    ctx.lineTo(cx + 5, baseY - 4);
    ctx.lineTo(cx - 5, baseY - 4);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = teamDark;
    ctx.lineWidth = 0.6;
    ctx.stroke();
    // Iron banding across the hull
    ctx.fillStyle = metalDark;
    ctx.fillRect(cx - 5, baseY - 2, 10, 1);
    // Barrel — long, forward-pointing, the signature silhouette
    ctx.fillStyle = metal;
    ctx.fillRect(cx - 1, baseY - 9, 11, 3);
    ctx.strokeStyle = metalDark;
    ctx.lineWidth = 0.6;
    ctx.strokeRect(cx - 1, baseY - 9, 11, 3);
    // Muzzle ring at the tip
    ctx.fillStyle = metalDark;
    ctx.fillRect(cx + 9, baseY - 10, 2, 5);
    // Cannonball stack on the deck
    ctx.fillStyle = '#1a1a1a';
    ctx.beginPath();
    ctx.arc(cx - 4, baseY - 5, 1.2, 0, Math.PI * 2);
    ctx.arc(cx - 2.5, baseY - 5, 1.2, 0, Math.PI * 2);
    ctx.arc(cx - 3.2, baseY - 6.5, 1.2, 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  if (type === 'cavalry') {
    const hbY = bottom - 8;
    ctx.fillStyle = '#6b4824';
    ctx.fillRect(cx - 6, hbY, 11, 4);
    ctx.beginPath();
    ctx.moveTo(cx + 5, hbY);
    ctx.lineTo(cx + 7, hbY + 1);
    ctx.lineTo(cx + 7, hbY + 4);
    ctx.lineTo(cx + 5, hbY + 4);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = dark;
    ctx.fillRect(cx - 5, bottom - 4, 2, 4);
    ctx.fillRect(cx + 2, bottom - 4, 2, 4);
    // Rider body
    ctx.fillStyle = teamCol;
    ctx.beginPath();
    ctx.moveTo(cx - 3, hbY - 6);
    ctx.lineTo(cx + 3, hbY - 6);
    ctx.lineTo(cx + 4, hbY);
    ctx.lineTo(cx - 4, hbY);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = teamDark;
    ctx.lineWidth = 0.5;
    ctx.stroke();
    // Rider head + helmet
    ctx.fillStyle = skin;
    ctx.beginPath();
    ctx.arc(cx, hbY - 8, 2.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = helmetSteel;
    ctx.beginPath();
    ctx.arc(cx, hbY - 8.5, 2.7, Math.PI, 0);
    ctx.closePath();
    ctx.fill();
    // Lance
    ctx.strokeStyle = wood;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx + 5, py);
    ctx.lineTo(cx - 1, hbY);
    ctx.stroke();
    ctx.fillStyle = metal;
    ctx.beginPath();
    ctx.moveTo(cx + 5, py);
    ctx.lineTo(cx + 7, py + 1);
    ctx.lineTo(cx + 5, py + 2);
    ctx.closePath();
    ctx.fill();
    return;
  }

  // Foot soldier base: legs + tunic + head
  ctx.fillStyle = dark;
  ctx.fillRect(cx - 3, bottom - 4, 2, 4);
  ctx.fillRect(cx + 1, bottom - 4, 2, 4);
  ctx.fillStyle = teamCol;
  ctx.beginPath();
  ctx.moveTo(cx - 3.5, py + 7);
  ctx.lineTo(cx + 3.5, py + 7);
  ctx.lineTo(cx + 4.5, bottom - 4);
  ctx.lineTo(cx - 4.5, bottom - 4);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = teamDark;
  ctx.lineWidth = 0.5;
  ctx.stroke();
  ctx.fillStyle = dark;
  ctx.fillRect(cx - 4, bottom - 6, 8, 1);
  ctx.fillStyle = skin;
  ctx.beginPath();
  ctx.arc(cx, py + 5, 2.7, 0, Math.PI * 2);
  ctx.fill();

  if (type === 'infantry') {
    // Helmet
    ctx.fillStyle = helmetSteel;
    ctx.beginPath();
    ctx.arc(cx, py + 4, 3, Math.PI, 0);
    ctx.lineTo(cx + 3.5, py + 5);
    ctx.lineTo(cx - 3.5, py + 5);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = metalDark;
    ctx.lineWidth = 0.5;
    ctx.stroke();
    // Sword
    ctx.fillStyle = metal;
    ctx.fillRect(cx + 5, py + 8, 1, 7);
    ctx.fillStyle = wood;
    ctx.fillRect(cx + 4.5, py + 7, 2, 1);
    // Shield with team emblem
    ctx.fillStyle = wood;
    ctx.beginPath();
    ctx.ellipse(cx - 5.5, py + 10, 1.6, 3, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = teamCol;
    ctx.beginPath();
    ctx.ellipse(cx - 5.5, py + 10, 1, 2, 0, 0, Math.PI * 2);
    ctx.fill();
  } else if (type === 'archer') {
    // Forest hood
    ctx.fillStyle = '#3a6b2a';
    ctx.beginPath();
    ctx.arc(cx, py + 4, 3.1, Math.PI, 0);
    ctx.closePath();
    ctx.fill();
    // Bow
    ctx.strokeStyle = wood;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx - 4, py + 11, 4, -Math.PI / 2.4, Math.PI / 2.4);
    ctx.stroke();
    // Bowstring
    ctx.strokeStyle = '#eee';
    ctx.lineWidth = 0.4;
    ctx.beginPath();
    ctx.moveTo(cx - 5.5, py + 8);
    ctx.lineTo(cx - 5.5, py + 14);
    ctx.stroke();
    // Nocked arrow
    ctx.strokeStyle = '#c0a070';
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    ctx.moveTo(cx - 4, py + 11);
    ctx.lineTo(cx + 2, py + 11);
    ctx.stroke();
  } else if (type === 'scout') {
    // Spearman: leather cap and a tall vertical spear running above the head.
    ctx.fillStyle = '#5a3d20';
    ctx.beginPath();
    ctx.arc(cx, py + 4, 3, Math.PI, 0);
    ctx.closePath();
    ctx.fill();
    // Spear shaft (extends well above the head — distinctive silhouette).
    ctx.strokeStyle = wood;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx + 5, py - 4);
    ctx.lineTo(cx + 5, bottom - 5);
    ctx.stroke();
    // Spear tip (leaf blade).
    ctx.fillStyle = metal;
    ctx.beginPath();
    ctx.moveTo(cx + 5, py - 6);
    ctx.lineTo(cx + 6.5, py - 3);
    ctx.lineTo(cx + 5, py - 1);
    ctx.lineTo(cx + 3.5, py - 3);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = metalDark;
    ctx.lineWidth = 0.5;
    ctx.stroke();
  } else if (type === 'king') {
    // Cape
    ctx.fillStyle = cape;
    ctx.beginPath();
    ctx.moveTo(cx - 5, py + 8);
    ctx.lineTo(cx + 5, py + 8);
    ctx.lineTo(cx + 7, bottom - 3);
    ctx.lineTo(cx - 7, bottom - 3);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#5a1116';
    ctx.lineWidth = 0.5;
    ctx.stroke();
    // Royal tunic — use the standard team color (NOT teamLight) so it doesn't
    // read as a bright white square inside the king at small zoom levels.
    ctx.fillStyle = teamCol;
    ctx.beginPath();
    ctx.moveTo(cx - 4, py + 7);
    ctx.lineTo(cx + 4, py + 7);
    ctx.lineTo(cx + 5, bottom - 4);
    ctx.lineTo(cx - 5, bottom - 4);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = gold;
    ctx.lineWidth = 0.7;
    ctx.stroke();
    // Gold sash
    ctx.fillStyle = gold;
    ctx.fillRect(cx - 4, bottom - 7, 8, 1);
    // Head + beard
    ctx.fillStyle = skin;
    ctx.beginPath();
    ctx.arc(cx, py + 6, 2.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#8a6d4a';
    ctx.fillRect(cx - 2, py + 7, 4, 2);
    // Crown
    ctx.fillStyle = gold;
    ctx.beginPath();
    ctx.moveTo(cx - 4, py + 4);
    ctx.lineTo(cx - 4, py + 2);
    ctx.lineTo(cx - 2, py + 3);
    ctx.lineTo(cx - 1.2, py);
    ctx.lineTo(cx, py + 3);
    ctx.lineTo(cx + 1.2, py);
    ctx.lineTo(cx + 2, py + 3);
    ctx.lineTo(cx + 4, py + 2);
    ctx.lineTo(cx + 4, py + 4);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = goldDark;
    ctx.lineWidth = 0.5;
    ctx.stroke();
    ctx.fillStyle = '#c8102e';
    ctx.beginPath();
    ctx.arc(cx, py + 1.5, 0.9, 0, Math.PI * 2);
    ctx.fill();
    // Scepter
    ctx.strokeStyle = gold;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx + 6, py + 4);
    ctx.lineTo(cx + 6, bottom - 5);
    ctx.stroke();
    ctx.fillStyle = gold;
    ctx.beginPath();
    ctx.arc(cx + 6, py + 4, 1.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#c8102e';
    ctx.beginPath();
    ctx.arc(cx + 6, py + 4, 0.6, 0, Math.PI * 2);
    ctx.fill();
  } else if (type === 'queen') {
    // Wide gown — use teamCol (not teamLight) for the same reason as the king:
    // bright teamLight reads as a white box at small zoom.
    ctx.fillStyle = teamCol;
    ctx.beginPath();
    ctx.moveTo(cx - 3, py + 7);
    ctx.lineTo(cx + 3, py + 7);
    ctx.lineTo(cx + 7, bottom - 3);
    ctx.lineTo(cx - 7, bottom - 3);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = gold;
    ctx.lineWidth = 0.7;
    ctx.stroke();
    // Gold sash
    ctx.fillStyle = gold;
    ctx.fillRect(cx - 5, bottom - 6, 10, 1);
    // Long hair frame
    ctx.fillStyle = '#5a3a1a';
    ctx.beginPath();
    ctx.moveTo(cx - 3, py + 5);
    ctx.lineTo(cx - 4, py + 9);
    ctx.lineTo(cx + 4, py + 9);
    ctx.lineTo(cx + 3, py + 5);
    ctx.closePath();
    ctx.fill();
    // Face
    ctx.fillStyle = skin;
    ctx.beginPath();
    ctx.arc(cx, py + 6, 2.4, 0, Math.PI * 2);
    ctx.fill();
    // Tiara band + jewels
    ctx.fillStyle = gold;
    ctx.fillRect(cx - 3, py + 3, 6, 1);
    ctx.fillStyle = '#c8102e';
    ctx.beginPath();
    ctx.arc(cx - 2, py + 2, 0.7, 0, Math.PI * 2);
    ctx.arc(cx, py + 1, 1, 0, Math.PI * 2);
    ctx.arc(cx + 2, py + 2, 0.7, 0, Math.PI * 2);
    ctx.fill();
    // Royal fan in hand
    ctx.fillStyle = gold;
    ctx.beginPath();
    ctx.moveTo(cx + 5, py + 11);
    ctx.lineTo(cx + 8, py + 8);
    ctx.lineTo(cx + 8, py + 13);
    ctx.closePath();
    ctx.fill();
  }
}

// C&C-style corner brackets for selection.
function drawSelectionBrackets(
  ctx: CanvasRenderingContext2D,
  x: number, y: number, w: number, h: number,
  color: string,
) {
  const len = Math.max(3, Math.min(w, h) * 0.32);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  // Top-left
  ctx.moveTo(x, y + len); ctx.lineTo(x, y); ctx.lineTo(x + len, y);
  // Top-right
  ctx.moveTo(x + w - len, y); ctx.lineTo(x + w, y); ctx.lineTo(x + w, y + len);
  // Bottom-right
  ctx.moveTo(x + w, y + h - len); ctx.lineTo(x + w, y + h); ctx.lineTo(x + w - len, y + h);
  // Bottom-left
  ctx.moveTo(x + len, y + h); ctx.lineTo(x, y + h); ctx.lineTo(x, y + h - len);
  ctx.stroke();
}

export default function Board() {
  // Per-map palette. Computed in render so the bake useEffect's closure
  // sees the current theme; rebake guard below also keys on theme so a
  // mid-game map change (server replaces state on `pickMap`) repaints.
  const theme = useGameStore(s => s.game.theme);
  const palette: MapPalette = useMemo(() => THEMES[theme] ?? THEMES.verdant, [theme]);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const game = useGameStore(s => s.game);
  const net = useGameStore(s => s.net);
  // The slot whose perspective we're rendering. In multiplayer this stays
  // pinned to the local player so the board doesn't black out / re-fog
  // every time the active turn flips to the opponent.
  const viewer = net?.slot ?? game.currentPlayer;
  const selectedUnitId = useGameStore(s => s.selectedUnitId);
  const selectedUnitIds = useGameStore(s => s.selectedUnitIds);
  const selectedBoatId = useGameStore(s => s.selectedBoatId);
  const hoveredCell = useGameStore(s => s.hoveredCell);

  const selectUnit = useGameStore(s => s.selectUnit);
  const selectMultipleUnits = useGameStore(s => s.selectMultipleUnits);
  const selectBoat = useGameStore(s => s.selectBoat);
  const setHovered = useGameStore(s => s.setHovered);
  const moveSelectedTo = useGameStore(s => s.moveSelectedTo);
  const moveSelectedGroupTo = useGameStore(s => s.moveSelectedGroupTo);
  const moveBoatTo = useGameStore(s => s.moveBoatTo);
  const disembarkAt = useGameStore(s => s.disembarkAt);
  const attack = useGameStore(s => s.attack);
  const attackBoat = useGameStore(s => s.attackBoat);
  const boatAttackUnit = useGameStore(s => s.boatAttackUnit);
  const boatAttackBoat = useGameStore(s => s.boatAttackBoat);

  // Live-updating rectangle for shift+drag multi-select. The state copy
  // drives re-renders (so the overlay redraws every frame), but the
  // authoritative latest bounds also live in `marqueeRef` so pointer-up
  // can commit them without racing React's setState batching.
  const [marqueeRect, setMarqueeRect] = useState<{ ax: number; ay: number; bx: number; by: number } | null>(null);
  const marqueeRef = useRef<{
    active: boolean;
    startCell: { x: number; y: number } | null;
    rect: { ax: number; ay: number; bx: number; by: number } | null;
  }>({ active: false, startCell: null, rect: null });

  const containerRef = useRef<HTMLDivElement>(null);
  const [containerSize, setContainerSize] = useState({ w: 720, h: 900 });

  const cellSize = 18;

  // Render the map LARGER than fit-to-screen so individual pieces are easy
  // to read. Players pan with the mouse wheel (vertical), shift+wheel
  // (horizontal), or middle-mouse drag.
  const ZOOM_MUL = 1.5;
  const fitZoom = Math.min(
    containerSize.w / (MAP_WIDTH * cellSize),
    containerSize.h / (MAP_HEIGHT * cellSize)
  );
  const effectiveZoom = fitZoom * ZOOM_MUL;
  const renderedW = MAP_WIDTH * cellSize * effectiveZoom;
  const renderedH = MAP_HEIGHT * cellSize * effectiveZoom;

  const [pan, setPan] = useState({ x: 0, y: 0 });
  const overflowX = Math.max(0, renderedW - containerSize.w);
  const overflowY = Math.max(0, renderedH - containerSize.h);
  const clampedPanX = Math.max(-overflowX / 2, Math.min(overflowX / 2, pan.x));
  const clampedPanY = Math.max(-overflowY / 2, Math.min(overflowY / 2, pan.y));
  const baseOffsetX = (containerSize.w - renderedW) / 2 + clampedPanX;
  const baseOffsetY = (containerSize.h - renderedH) / 2 + clampedPanY;

  // Re-center on the viewer's home castle whenever the viewer changes or
  // the container is first sized.
  const lastFocusRef = useRef<{ viewer: string | null; w: number; h: number }>({
    viewer: null,
    w: 0,
    h: 0,
  });
  useEffect(() => {
    if (containerSize.w <= 1 || containerSize.h <= 1) return;
    const last = lastFocusRef.current;
    if (last.viewer === viewer && last.w === containerSize.w && last.h === containerSize.h) return;
    lastFocusRef.current = { viewer, w: containerSize.w, h: containerSize.h };
    const castleY = viewer === 'p1' ? CASTLE_P1_Y : CASTLE_P2_Y;
    const castleX = (CASTLE_X_START + CASTLE_X_END) / 2;
    const desiredX = containerSize.w / 2 - castleX * cellSize * effectiveZoom;
    const desiredY = containerSize.h / 2 - castleY * cellSize * effectiveZoom;
    setPan({
      x: desiredX - (containerSize.w - renderedW) / 2,
      y: desiredY - (containerSize.h - renderedH) / 2,
    });
  }, [viewer, containerSize.w, containerSize.h, effectiveZoom, renderedW, renderedH]);

  // Mouse-wheel pan (vertical by default, horizontal with shift). Attached
  // via native listener so we can preventDefault — React's onWheel is passive.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (overflowX === 0 && overflowY === 0) return;
      e.preventDefault();
      const dx = e.shiftKey ? e.deltaY : e.deltaX;
      const dy = e.shiftKey ? 0 : e.deltaY;
      setPan(p => ({ x: p.x - dx, y: p.y - dy }));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [overflowX, overflowY]);

  // Middle-mouse drag pan.
  const dragRef = useRef<{ active: boolean; lastX: number; lastY: number }>({
    active: false,
    lastX: 0,
    lastY: 0,
  });

  const visualsRef = useRef({
    shakeUntil: 0,
    shakeMagnitude: 0,
    hitStopUntil: 0,
    popups: [] as Array<{id: number, x: number, y: number, text: string, color: string, startedAt: number}>,
    particles: [] as Array<{x: number, y: number, vx: number, vy: number, color: string, startedAt: number}>,
    pulses: new Map<string, number>(), // unitId -> until time
    // Path-based interpolation: `points` is the full sequence the unit walks
    // (start cell included as points[0]). The animation steps through segments
    // at `msPerSegment` so the figure visibly walks AROUND other units instead
    // of cutting a straight line through them. Single-step or non-pathed
    // updates use a 2-point list and behave like the old straight-line interp.
    unitPositions: new Map<string, {points: Array<{x: number, y: number}>, startedAt: number, msPerSegment: number}>(),
    boatPositions: new Map<string, {fromX: number, fromY: number, toX: number, toY: number, startedAt: number}>(),
    nextPopupId: 1
  });

  const terrainCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const terrainBoardRef = useRef<unknown>(null);
  const terrainThemeRef = useRef<string | null>(null);
  const fogCanvasRef = useRef<HTMLCanvasElement | null>(null);
  // `fog` here is a plain Record<string, number>; we cache the BFS distance
  // array against the object identity, recomputing only when the player's
  // fog reference changes (i.e. on turn change).
  const fogDistRef = useRef<{ current: Uint8Array | null; fog: Uint8Array | null }>({
    current: null,
    fog: null,
  }).current;

  // (Re)bake the static terrain layer when the board OR theme changes.
  // Server replaces the entire state on map-pick, so board ref flips
  // anyway; the theme guard is belt-and-braces for defensive correctness.
  useEffect(() => {
    if (terrainBoardRef.current === game.board && terrainThemeRef.current === theme) return;
    terrainBoardRef.current = game.board;
    terrainThemeRef.current = theme;
    const P = palette;

    const off = document.createElement('canvas');
    off.width = MAP_WIDTH * cellSize;
    off.height = MAP_HEIGHT * cellSize;
    const tctx = off.getContext('2d');
    if (!tctx) return;

    // Deterministic pseudo-random: stable across renders, varied per cell.
    const rnd = (x: number, y: number, salt = 0) => {
      const s = Math.sin(x * 374.91 + y * 113.27 + salt * 9.13) * 43758.5453;
      return s - Math.floor(s);
    };

    const isWater = (x: number, y: number) => {
      if (x < 0 || y < 0 || x >= MAP_WIDTH || y >= MAP_HEIGHT) return false;
      return game.board[y][x].terrain === 'river';
    };

    // Pass 1: base ground (grass + water + bridge)
    for (let y = 0; y < MAP_HEIGHT; y++) {
      for (let x = 0; x < MAP_WIDTH; x++) {
        const t = game.board[y][x].terrain;
        const px = x * cellSize;
        const py = y * cellSize;

        if (t === 'river') {
          // Themed gradient water — verdant teal, sahari muddy, frostfell
          // pale frozen, ember molten lava.
          const g = tctx.createLinearGradient(px, py, px, py + cellSize);
          g.addColorStop(0, P.river0);
          g.addColorStop(1, P.river1);
          tctx.fillStyle = g;
          tctx.fillRect(px, py, cellSize, cellSize);
          // Lighter wave streaks (animated wave shimmer is layered later).
          tctx.fillStyle = P.riverShimmer;
          const off = ((x * 7 + y * 3) % cellSize);
          tctx.fillRect(px + off - 3, py + cellSize * 0.32, cellSize * 0.55, 1);
          tctx.fillRect(px + ((off + 6) % cellSize) - 3, py + cellSize * 0.66, cellSize * 0.45, 1);
          // Tiny darker depth speck so the water doesn't feel flat.
          if (rnd(x, y, 4) > 0.7) {
            tctx.fillStyle = P.riverDeep;
            tctx.fillRect(px + (rnd(x, y, 5) * (cellSize - 2)) | 0, py + (rnd(x, y, 6) * (cellSize - 2)) | 0, 1, 1);
          }
        } else if (t === 'bridge') {
          // Themed bridge planks (stone in Ember, wood elsewhere).
          tctx.fillStyle = P.bridgePlank;
          tctx.fillRect(px, py, cellSize, cellSize);
          tctx.fillStyle = P.bridgePlankLight;
          tctx.fillRect(px, py + 1, cellSize, 4);
          tctx.fillRect(px, py + 9, cellSize, 4);
          tctx.fillStyle = P.bridgePlankDark;
          tctx.fillRect(px, py + 5, cellSize, 1);
          tctx.fillRect(px, py + 13, cellSize, 1);
          // Plank nails
          tctx.fillStyle = '#3a2510';
          tctx.fillRect(px + 2, py + 2, 1, 1);
          tctx.fillRect(px + cellSize - 3, py + 2, 1, 1);
          tctx.fillRect(px + 2, py + 10, 1, 1);
          tctx.fillRect(px + cellSize - 3, py + 10, 1, 1);
        } else {
          // Olive-sage grass with 6 procedural variants + clustered dirt patches.
          // Dirt-patch eligibility: ~8% of grass cells, clustered (so it looks
          // like worn paths rather than uniform speckle). Decoration tiles
          // (tree/rock/castle) still get the grass base behind them.
          // Cluster threshold (0.75) × jitter (0.65) ≈ 8.75% of land tiles
          // become dirt — matches the user's "~8% clustered" spec.
          const dirtCluster = rnd(Math.floor(x / 2), Math.floor(y / 2), 9);
          const dirtJitter = rnd(x, y, 7);
          const dirtCellAllowed = t !== 'tree' && t !== 'rock' && t !== 'castle';
          const isDirt = dirtCellAllowed && dirtCluster > 0.75 && dirtJitter > 0.65;

          if (isDirt) {
            // Dustier dirt patch (still walkable land), themed.
            tctx.fillStyle = P.dirt;
            tctx.fillRect(px, py, cellSize, cellSize);
            const dirtTones = P.dirtTones;
            for (let i = 0; i < 6; i++) {
              const rv = rnd(x, y, 80 + i);
              tctx.fillStyle = dirtTones[i % 4];
              tctx.globalAlpha = 0.35 + rv * 0.3;
              const bx = px + ((rnd(x, y, 90 + i) * cellSize) | 0);
              const by = py + ((rnd(x, y, 100 + i) * cellSize) | 0);
              tctx.fillRect(bx, by, 2, 1);
            }
            tctx.globalAlpha = 1;
            if (rnd(x, y, 120) > 0.55) {
              tctx.fillStyle = '#8a8270';
              tctx.fillRect(px + (cellSize >> 1) - 1, py + (cellSize >> 1), 1, 1);
              tctx.fillStyle = '#cfc5a8';
              tctx.fillRect(px + (cellSize >> 1) - 1, py + (cellSize >> 1), 1, 1);
            }
          } else {
            // Themed ground base — verdant olive, sahari sand, frostfell snow, ember ash.
            const baseTone = 0.92 + rnd(x, y, 1) * 0.16;
            const r = Math.round(P.grassR * baseTone);
            const g = Math.round(P.grassG * baseTone);
            const b = Math.round(P.grassB * baseTone);
            tctx.fillStyle = `rgb(${r},${g},${b})`;
            tctx.fillRect(px, py, cellSize, cellSize);
            // 3-4 themed tone blotches per tile.
            const tones = P.grassTones;
            for (let i = 0; i < 4; i++) {
              const rv = rnd(x, y, 20 + i);
              tctx.fillStyle = tones[(i + Math.floor(rv * 4)) % 4];
              tctx.globalAlpha = 0.22 + rv * 0.22;
              const bx = px + ((rnd(x, y, 30 + i) * cellSize) | 0);
              const by = py + ((rnd(x, y, 40 + i) * cellSize) | 0);
              tctx.fillRect(bx, by, 1 + ((rnd(x, y, 60 + i) * 2) | 0), 1);
            }
            tctx.globalAlpha = 1;
            // Variant detail: 0 plain, 1 tuft-left, 2 tuft-right, 3 flower,
            // 4 pebble scatter, 5 mini dirt patch.
            const variant = Math.floor(rnd(x, y, 2) * 6);
            if (variant === 1) {
              tctx.fillStyle = '#3e4d18';
              tctx.fillRect(px + 3, py + cellSize - 5, 1, 3);
              tctx.fillRect(px + 4, py + cellSize - 6, 1, 4);
              tctx.fillStyle = '#a9bb5d';
              tctx.fillRect(px + 4, py + cellSize - 7, 1, 1);
            } else if (variant === 2) {
              tctx.fillStyle = '#3e4d18';
              tctx.fillRect(px + cellSize - 4, py + cellSize - 5, 1, 3);
              tctx.fillRect(px + cellSize - 5, py + cellSize - 6, 1, 4);
              tctx.fillStyle = '#a9bb5d';
              tctx.fillRect(px + cellSize - 5, py + cellSize - 7, 1, 1);
            } else if (variant === 3) {
              tctx.fillStyle = '#d8c560';
              tctx.fillRect(px + (cellSize >> 1), py + (cellSize >> 1) - 1, 1, 1);
              tctx.fillStyle = '#fff1b0';
              tctx.fillRect(px + (cellSize >> 1) - 1, py + (cellSize >> 1) - 1, 1, 1);
              tctx.fillStyle = '#3e5a18';
              tctx.fillRect(px + (cellSize >> 1), py + (cellSize >> 1), 1, 2);
            } else if (variant === 4) {
              tctx.fillStyle = '#8a8270';
              tctx.fillRect(px + 4, py + cellSize - 5, 1, 1);
              tctx.fillRect(px + cellSize - 5, py + 4, 1, 1);
              tctx.fillStyle = '#cfc5a8';
              tctx.fillRect(px + 4, py + cellSize - 5, 1, 1);
            } else if (variant === 5) {
              tctx.fillStyle = 'rgba(120,98,62,0.32)';
              tctx.beginPath();
              tctx.ellipse(px + cellSize / 2, py + cellSize / 2 + 1, cellSize * 0.30, cellSize * 0.18, 0, 0, Math.PI * 2);
              tctx.fill();
            }
          }
          // 1px depth edges (bottom + right darker, top lighter) — gives every
          // tile the AoE2 "solid block" feel even though we're top-down.
          tctx.fillStyle = 'rgba(0,0,0,0.20)';
          tctx.fillRect(px, py + cellSize - 1, cellSize, 1);
          tctx.fillRect(px + cellSize - 1, py, 1, cellSize);
          tctx.fillStyle = 'rgba(255,255,255,0.06)';
          tctx.fillRect(px, py, cellSize, 1);
        }
      }
    }

    // Pass 2: sandy beach edge on land cells touching water (AoE feel).
    for (let y = 0; y < MAP_HEIGHT; y++) {
      for (let x = 0; x < MAP_WIDTH; x++) {
        const t = game.board[y][x].terrain;
        if (t === 'river' || t === 'bridge') continue;
        const px = x * cellSize;
        const py = y * cellSize;
        const sand = P.beachSand;
        const sandShadow = P.beachShadow;
        if (isWater(x, y - 1)) {
          tctx.fillStyle = sand;
          tctx.fillRect(px, py, cellSize, 2);
          tctx.fillStyle = sandShadow;
          tctx.fillRect(px, py + 2, cellSize, 1);
        }
        if (isWater(x, y + 1)) {
          tctx.fillStyle = sand;
          tctx.fillRect(px, py + cellSize - 2, cellSize, 2);
        }
        if (isWater(x - 1, y)) {
          tctx.fillStyle = sand;
          tctx.fillRect(px, py, 2, cellSize);
        }
        if (isWater(x + 1, y)) {
          tctx.fillStyle = sand;
          tctx.fillRect(px + cellSize - 2, py, 2, cellSize);
        }
      }
    }

    // Pass 3: trees and rocks on top of grass.
    for (let y = 0; y < MAP_HEIGHT; y++) {
      for (let x = 0; x < MAP_WIDTH; x++) {
        const t = game.board[y][x].terrain;
        const px = x * cellSize;
        const py = y * cellSize;

        if (t === 'tree') {
          // Three species in clusters: oak (rounded dark green), pine
          // (layered triangles), dead/autumn (orange-brown). Trees are
          // 2 tiles tall — trunk on this tile, canopy pokes up into the row
          // above (which has already been painted, so this draws on top).
          const treeKindIdx = Math.floor(rnd(x, y, 200) * 3);
          const treeKind = treeKindIdx === 0 ? 'oak' : treeKindIdx === 1 ? 'pine' : 'dead';
          // Soft elliptical shadow, offset slightly bottom-right.
          tctx.fillStyle = 'rgba(0,0,0,0.32)';
          tctx.beginPath();
          tctx.ellipse(px + cellSize * 0.55, py + cellSize - 2, cellSize * 0.42, 2.2, 0, 0, Math.PI * 2);
          tctx.fill();
          tctx.fillStyle = 'rgba(0,0,0,0.18)';
          tctx.beginPath();
          tctx.ellipse(px + cellSize * 0.6, py + cellSize - 1.5, cellSize * 0.55, 2.6, 0, 0, Math.PI * 2);
          tctx.fill();
          // Trunk (dark brown).
          const cx = px + cellSize / 2;
          tctx.fillStyle = '#4a2c17';
          tctx.fillRect(cx - 1.5, py + cellSize - 8, 3, 7);
          tctx.fillStyle = '#2c1a0d';
          tctx.fillRect(cx - 1.5, py + cellSize - 8, 1, 7);
          tctx.fillStyle = '#6a4022';
          tctx.fillRect(cx + 1, py + cellSize - 8, 0.5, 7);
          // Canopy — extends UP into the cell above for the "2 tiles tall" feel.
          const canopyBase = py + cellSize - 5;
          if (treeKind === 'oak') {
            tctx.fillStyle = P.oakCanopy[0];
            tctx.beginPath();
            tctx.ellipse(cx + 1, canopyBase - 4, cellSize * 0.55, cellSize * 0.58, 0, 0, Math.PI * 2);
            tctx.fill();
            tctx.fillStyle = P.oakCanopy[1];
            tctx.beginPath();
            tctx.ellipse(cx, canopyBase - 5, cellSize * 0.46, cellSize * 0.50, 0, 0, Math.PI * 2);
            tctx.fill();
            tctx.fillStyle = P.oakCanopy[2];
            tctx.beginPath();
            tctx.ellipse(cx - 1.5, canopyBase - 6, cellSize * 0.34, cellSize * 0.38, 0, 0, Math.PI * 2);
            tctx.fill();
            tctx.fillStyle = P.oakCanopy[3];
            tctx.beginPath();
            tctx.ellipse(cx - 2.5, canopyBase - 7.5, cellSize * 0.16, cellSize * 0.16, 0, 0, Math.PI * 2);
            tctx.fill();
          } else if (treeKind === 'pine') {
            const drawTri = (cy: number, w: number, h: number, fill: string) => {
              tctx.fillStyle = fill;
              tctx.beginPath();
              tctx.moveTo(cx, cy - h);
              tctx.lineTo(cx - w, cy);
              tctx.lineTo(cx + w, cy);
              tctx.closePath();
              tctx.fill();
            };
            drawTri(canopyBase + 1, cellSize * 0.46, cellSize * 0.55, P.pineLayers[0]);
            drawTri(canopyBase - 3, cellSize * 0.38, cellSize * 0.55, P.pineLayers[1]);
            drawTri(canopyBase - 7, cellSize * 0.30, cellSize * 0.55, P.pineLayers[2]);
            tctx.fillStyle = 'rgba(180,220,120,0.7)';
            tctx.fillRect(cx - 0.5, canopyBase - 12, 1, 3);
          } else {
            // Dead / autumn — sparse orange-brown canopy with a bare branch.
            tctx.fillStyle = '#5a3818';
            tctx.beginPath();
            tctx.ellipse(cx + 1, canopyBase - 4, cellSize * 0.46, cellSize * 0.50, 0, 0, Math.PI * 2);
            tctx.fill();
            tctx.fillStyle = '#a8551c';
            tctx.beginPath();
            tctx.ellipse(cx - 1, canopyBase - 5, cellSize * 0.40, cellSize * 0.42, 0, 0, Math.PI * 2);
            tctx.fill();
            tctx.fillStyle = '#d68a2a';
            tctx.beginPath();
            tctx.ellipse(cx - 2.5, canopyBase - 6, cellSize * 0.20, cellSize * 0.18, 0, 0, Math.PI * 2);
            tctx.fill();
            tctx.strokeStyle = '#3a2410';
            tctx.lineWidth = 1;
            tctx.beginPath();
            tctx.moveTo(cx, canopyBase - 3);
            tctx.lineTo(cx + cellSize * 0.35, canopyBase - 7);
            tctx.stroke();
          }
        } else if (t === 'castle') {
          // Bold stone fortress: full-tile wall with chunky crenellations,
          // a tall arched gate-window, a heraldic shield, and a large team
          // banner streaming high above the wall. Drawing intentionally
          // bleeds upward into the buffer row above so the wall reads as a
          // tall structure rather than a low fence.
          const isP1 = y === CASTLE_P1_Y;
          const flag = isP1 ? '#3a7fc9' : '#d04545';
          const flagDark = isP1 ? '#1f4d80' : '#7a2424';
          const flagLight = isP1 ? '#6aa6e0' : '#e87575';
          // Identify corner towers so we can extend them taller than the
          // mid-wall sections.
          const CASTLE_X_START_LOCAL = 16;
          const CASTLE_X_END_LOCAL = 23;
          const isLeftTower = x === CASTLE_X_START_LOCAL;
          const isRightTower = x === CASTLE_X_END_LOCAL;
          const isCorner = isLeftTower || isRightTower;
          const isCenter = x === 19 || x === 20;
          // The wall extends UPWARD into the empty buffer row above (y-1).
          // For p1 the buffer row sits above (smaller y), for p2 the castle
          // is on row 47 with buffer rows at 48-49 below — but the row above
          // (46) is the unit spawn row, so we still extend UP visually
          // because units render on top of terrain.
          const wallTopOffset = isCorner ? -cellSize - 4 : -8;
          const wallTopY = py + wallTopOffset;
          const wallHeight = py + cellSize - wallTopY;

          // Drop shadow on ground in front of the wall.
          tctx.fillStyle = 'rgba(0,0,0,0.45)';
          tctx.fillRect(px - 1, py + cellSize - 2, cellSize + 2, 3);

          // Dark stone backing (slightly inset shadow on right edge).
          tctx.fillStyle = P.castleStoneDark;
          tctx.fillRect(px, wallTopY + 2, cellSize, wallHeight - 2);
          // Main stone face.
          tctx.fillStyle = P.castleStone;
          tctx.fillRect(px, wallTopY, cellSize, wallHeight - 1);
          // Lit stone (top-left highlight band).
          tctx.fillStyle = P.castleStoneLight;
          tctx.fillRect(px, wallTopY, cellSize - 2, 3);
          tctx.fillRect(px, wallTopY, 2, wallHeight - 4);
          // Right-side shadow.
          tctx.fillStyle = P.castleStoneDark;
          tctx.fillRect(px + cellSize - 2, wallTopY + 2, 2, wallHeight - 3);

          // Stone-block mortar grid — three horizontal courses + offset verticals.
          tctx.fillStyle = P.castleMortar;
          const courseStep = Math.max(5, Math.floor(cellSize * 0.35));
          for (let yy = wallTopY + courseStep; yy < py + cellSize - 1; yy += courseStep) {
            tctx.fillRect(px, yy, cellSize, 1);
          }
          // Offset bricks per course.
          let course = 0;
          for (let yy = wallTopY; yy < py + cellSize - 1; yy += courseStep) {
            const offset = course % 2 === 0 ? 0 : Math.floor(cellSize / 2);
            for (let bx = px + offset; bx < px + cellSize; bx += Math.floor(cellSize / 2)) {
              tctx.fillRect(bx, yy + 1, 1, courseStep - 1);
            }
            course++;
          }

          // Chunky crenellations along the wall top — bigger merlons.
          const merlonW = Math.max(3, Math.floor(cellSize / 4));
          const merlonH = Math.max(4, Math.floor(cellSize * 0.32));
          tctx.fillStyle = P.castleStone;
          for (let i = 0; i < cellSize; i += merlonW * 2) {
            tctx.fillRect(px + i, wallTopY - merlonH, merlonW, merlonH);
            // Highlight on each merlon.
            tctx.fillStyle = P.castleStoneLight;
            tctx.fillRect(px + i, wallTopY - merlonH, merlonW, 2);
            tctx.fillStyle = P.castleStone;
          }

          // Corner towers: taller, with conical/peaked roofs.
          if (isCorner) {
            const towerTop = wallTopY - merlonH - Math.floor(cellSize * 0.7);
            const towerW = cellSize;
            const towerX = px;
            // Tower body extension (above the wall).
            tctx.fillStyle = P.castleStone;
            tctx.fillRect(towerX, towerTop, towerW, wallTopY - towerTop);
            tctx.fillStyle = P.castleStoneLight;
            tctx.fillRect(towerX, towerTop, 2, wallTopY - towerTop);
            tctx.fillStyle = P.castleStoneDark;
            tctx.fillRect(towerX + towerW - 2, towerTop, 2, wallTopY - towerTop);
            // Crenellations on tower top.
            tctx.fillStyle = P.castleStone;
            for (let i = 0; i < towerW; i += merlonW * 2) {
              tctx.fillRect(towerX + i, towerTop - merlonH, merlonW, merlonH);
            }
            tctx.fillStyle = P.castleStoneLight;
            for (let i = 0; i < towerW; i += merlonW * 2) {
              tctx.fillRect(towerX + i, towerTop - merlonH, merlonW, 2);
            }
            // Arrow slit on tower face.
            tctx.fillStyle = '#0a0806';
            tctx.fillRect(towerX + Math.floor(towerW / 2) - 1, towerTop + 4, 2, Math.max(5, Math.floor(cellSize * 0.4)));
            // Mortar courses on tower.
            tctx.fillStyle = P.castleMortar;
            for (let yy = towerTop + courseStep; yy < wallTopY; yy += courseStep) {
              tctx.fillRect(towerX, yy, towerW, 1);
            }
          } else if (isCenter) {
            // Big arched gate window in the center of the wall.
            const gateW = Math.max(6, Math.floor(cellSize * 0.55));
            const gateH = Math.max(8, Math.floor(cellSize * 0.6));
            const gateX = px + Math.floor((cellSize - gateW) / 2);
            const gateY = py + cellSize - gateH - 2;
            // Dark gate opening.
            tctx.fillStyle = '#0d0a07';
            tctx.fillRect(gateX, gateY + 2, gateW, gateH - 2);
            // Arched top (rounded).
            tctx.beginPath();
            tctx.arc(gateX + gateW / 2, gateY + 2, gateW / 2, Math.PI, 0);
            tctx.fillStyle = '#0d0a07';
            tctx.fill();
            // Stone arch frame highlight.
            tctx.strokeStyle = P.castleStoneLight;
            tctx.lineWidth = 1;
            tctx.beginPath();
            tctx.arc(gateX + gateW / 2, gateY + 2, gateW / 2, Math.PI, 0);
            tctx.stroke();
            tctx.fillStyle = P.castleStoneLight;
            tctx.fillRect(gateX - 1, gateY + 2, 1, gateH - 2);
            tctx.fillRect(gateX + gateW, gateY + 2, 1, gateH - 2);
          } else {
            // Mid-wall sections get a tall arrow slit.
            tctx.fillStyle = '#0a0806';
            const slitH = Math.max(8, Math.floor(cellSize * 0.55));
            tctx.fillRect(px + Math.floor(cellSize / 2) - 1, py + 6, 2, slitH);
          }

          // Big team banner — only on the two center cells, towering above
          // the gate. Pole extends well above the wall, with a triangular
          // pennant in team colors.
          if (isCenter) {
            const poleX = px + Math.floor(cellSize / 2);
            const poleTop = wallTopY - merlonH - Math.floor(cellSize * 1.4);
            const poleBottom = wallTopY - merlonH;
            // Pole.
            tctx.fillStyle = '#2a1d10';
            tctx.fillRect(poleX, poleTop, 2, poleBottom - poleTop);
            // Finial (gold ball on top).
            tctx.fillStyle = '#e8c455';
            tctx.fillRect(poleX - 1, poleTop - 2, 4, 3);
            tctx.fillStyle = '#a8852a';
            tctx.fillRect(poleX, poleTop, 2, 1);
            // Banner — large rectangular flag hanging from the pole. Both
            // center cells extend their banner LEFT (toward already-painted
            // cells) so the next column's wall pass cannot overwrite them
            // mid-row. The two banners stack visually side-by-side without
            // either getting clipped.
            const bannerW = Math.max(8, Math.floor(cellSize * 0.95));
            const bannerH = Math.max(10, Math.floor(cellSize * 1.1));
            const onLeft = true;
            const bannerX = poleX - bannerW;
            const bannerY = poleTop + 2;
            // Banner shadow.
            tctx.fillStyle = 'rgba(0,0,0,0.35)';
            tctx.fillRect(bannerX + 1, bannerY + 1, bannerW, bannerH);
            // Main banner.
            tctx.fillStyle = flag;
            tctx.fillRect(bannerX, bannerY, bannerW, bannerH);
            // Highlight stripe.
            tctx.fillStyle = flagLight;
            tctx.fillRect(bannerX, bannerY, bannerW, 2);
            tctx.fillRect(bannerX, bannerY + Math.floor(bannerH / 2), bannerW, 1);
            // Dark trim along bottom + swallowtail notch.
            tctx.fillStyle = flagDark;
            tctx.fillRect(bannerX, bannerY + bannerH - 2, bannerW, 2);
            // Cut a triangular notch at the loose edge to look like a pennant tail.
            const notchW = Math.max(3, Math.floor(bannerW * 0.4));
            const notchEdgeX = onLeft ? bannerX : bannerX + bannerW - notchW;
            tctx.fillStyle = 'rgba(0,0,0,0)';
            // We can't actually cut transparent on an opaque canvas without
            // clearRect — paint the notch in the same color as what was
            // behind (dark stone backing showed at this y, but the safer bet
            // is the grass color from the buffer row). Just leave the notch
            // by painting flag-color triangle and overpainting with banner
            // shadow color so it reads as a fold rather than a cut.
            // Heraldic emblem in the middle of the banner — small castle icon.
            const emX = bannerX + Math.floor(bannerW / 2);
            const emY = bannerY + Math.floor(bannerH / 2) + 2;
            tctx.fillStyle = '#f5e9c0';
            tctx.fillRect(emX - 3, emY, 6, 4);
            tctx.fillRect(emX - 4, emY - 2, 2, 2);
            tctx.fillRect(emX - 1, emY - 2, 2, 2);
            tctx.fillRect(emX + 2, emY - 2, 2, 2);
            // Reference notchEdgeW so unused-var doesn't bite us if we later
            // want to actually cut the notch.
            void notchEdgeX; void notchW;
          }
        } else if (t === 'rock') {
          // Rocky outcrop: 3 clustered stones in warm gray (#6b6157) with
          // cream highlights top-left and shadows bottom-right for 3D form.
          tctx.fillStyle = 'rgba(0,0,0,0.32)';
          tctx.beginPath();
          tctx.ellipse(px + cellSize * 0.55, py + cellSize - 2, cellSize * 0.42, 2.2, 0, 0, Math.PI * 2);
          tctx.fill();
          const stones = [
            { sx: 0.30, sy: 0.55, rx: 0.22, ry: 0.18 },
            { sx: 0.62, sy: 0.50, rx: 0.28, ry: 0.24 },
            { sx: 0.48, sy: 0.72, rx: 0.20, ry: 0.14 },
          ];
          for (const s of stones) {
            const sxp = px + s.sx * cellSize;
            const syp = py + s.sy * cellSize;
            // Body
            tctx.fillStyle = P.rock;
            tctx.beginPath();
            tctx.ellipse(sxp, syp, s.rx * cellSize, s.ry * cellSize, 0, 0, Math.PI * 2);
            tctx.fill();
            // Bottom-right shadow
            tctx.fillStyle = P.rockShadow;
            tctx.beginPath();
            tctx.ellipse(sxp + 1, syp + 1, s.rx * cellSize * 0.85, s.ry * cellSize * 0.7, 0, 0, Math.PI * 2);
            tctx.fill();
            // Lit body (smaller, above the shadow)
            tctx.fillStyle = P.rockHighlight;
            tctx.beginPath();
            tctx.ellipse(sxp - 0.5, syp - 0.5, s.rx * cellSize * 0.85, s.ry * cellSize * 0.75, 0, 0, Math.PI * 2);
            tctx.fill();
            // Cream highlight top-left
            tctx.fillStyle = P.rockHighlight2;
            tctx.beginPath();
            tctx.ellipse(sxp - s.rx * cellSize * 0.4, syp - s.ry * cellSize * 0.5, s.rx * cellSize * 0.35, s.ry * cellSize * 0.22, 0, 0, Math.PI * 2);
            tctx.fill();
          }
        }
      }
    }

    terrainCanvasRef.current = off;
  }, [game.board, theme, palette]);

  useEffect(() => {
    const unsub: () => void = effects.on((e) => {
      const state = visualsRef.current;
      const now = performance.now();

      if (e.type === 'shake') {
        state.shakeMagnitude = e.magnitude;
        state.shakeUntil = now + e.duration;
      } else if (e.type === 'hitstop') {
        state.hitStopUntil = now + e.duration;
      } else if (e.type === 'popup') {
        state.popups.push({
          id: state.nextPopupId++,
          x: e.cell.x * cellSize + cellSize / 2,
          y: e.cell.y * cellSize,
          text: e.text,
          color: e.color,
          startedAt: now
        });
      } else if (e.type === 'death') {
        for (let i = 0; i < 6; i++) {
          const angle = Math.random() * Math.PI * 2;
          const speed = 2 + Math.random() * 3;
          state.particles.push({
            x: e.cell.x * cellSize + cellSize / 2,
            y: e.cell.y * cellSize + cellSize / 2,
            vx: Math.cos(angle) * speed,
            vy: Math.sin(angle) * speed,
            color: e.color,
            startedAt: now
          });
        }
      } else if (e.type === 'pulse') {
        state.pulses.set(e.unitId, now + e.duration);
      }
    });
    return unsub;
  }, []);

  // Update interpolation map when units move
  useEffect(() => {
    const now = performance.now();
    const map = visualsRef.current.unitPositions;
    const lastPaths = useGameStore.getState().lastPaths;
    Object.values(game.units).forEach(u => {
      const current = map.get(u.id);
      const lastPt = current ? current.points[current.points.length - 1] : null;
      if (current && lastPt && lastPt.x === u.pos.x && lastPt.y === u.pos.y) return;

      // Where are we *visually* right now? Carry over so chained moves don't snap.
      let visX: number;
      let visY: number;
      if (current) {
        const v = visualPosition(current, now);
        visX = v.x;
        visY = v.y;
      } else {
        visX = u.pos.x;
        visY = u.pos.y;
      }

      const path = lastPaths[u.id];
      let points: Array<{ x: number, y: number }>;
      if (path && path.length > 0) {
        // Use the actual BFS path so we walk around obstacles. Prepend the
        // current visual position so the first segment eases out from
        // wherever the figure was actually drawn.
        points = [{ x: visX, y: visY }, ...path];
      } else {
        points = [{ x: visX, y: visY }, { x: u.pos.x, y: u.pos.y }];
      }
      const segments = Math.max(1, points.length - 1);
      // ~90ms per tile for foot units; total caps so very long marches still
      // finish in reasonable time but never look teleporty.
      const msPerSegment = Math.max(40, Math.min(110, 600 / segments));
      map.set(u.id, { points, startedAt: now, msPerSegment });
    });
    // Drain consumed paths so the next move recomputes fresh.
    if (Object.keys(lastPaths).length > 0) {
      useGameStore.setState((s) => { s.lastPaths = {}; });
    }
    for (const key of map.keys()) {
      if (!game.units[key]) map.delete(key);
    }

    const bmap = visualsRef.current.boatPositions;
    Object.values(game.boats).forEach(b => {
      const current = bmap.get(b.id);
      if (current) {
        if (current.toX !== b.pos.x || current.toY !== b.pos.y) {
          let cx = current.toX;
          let cy = current.toY;
          if (now - current.startedAt < 150) {
            const p = (now - current.startedAt) / 150;
            cx = current.fromX + (current.toX - current.fromX) * p;
            cy = current.fromY + (current.toY - current.fromY) * p;
          }
          bmap.set(b.id, { fromX: cx, fromY: cy, toX: b.pos.x, toY: b.pos.y, startedAt: now });
        }
      } else {
        bmap.set(b.id, { fromX: b.pos.x, fromY: b.pos.y, toX: b.pos.x, toY: b.pos.y, startedAt: 0 });
      }
    });
    for (const key of bmap.keys()) {
      if (!game.boats[key]) bmap.delete(key);
    }

  }, [game.units, game.boats]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let animFrame: number;

    const render = (time: number) => {
      const visuals = visualsRef.current;
      const isHitStop = time < visuals.hitStopUntil;

      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.save();

      let shakeX = 0, shakeY = 0;
      if (time < visuals.shakeUntil) {
        const p = (visuals.shakeUntil - time) / 100;
        const mag = Math.max(0, visuals.shakeMagnitude * p);
        shakeX = (Math.random() - 0.5) * 2 * mag;
        shakeY = (Math.random() - 0.5) * 2 * mag;
      }

      ctx.translate(baseOffsetX + shakeX, baseOffsetY + shakeY);
      ctx.scale(effectiveZoom, effectiveZoom);

      const fog = viewer === 'p1' ? game.fogP1 : game.fogP2;

      // Cached terrain layer (regenerated only when board changes).
      if (terrainCanvasRef.current) {
        ctx.drawImage(terrainCanvasRef.current, 0, 0);
      } else {
        ctx.fillStyle = '#5fa544';
        ctx.fillRect(0, 0, MAP_WIDTH * cellSize, MAP_HEIGHT * cellSize);
      }

      // Subtle grid (much lighter than before)
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.05)';
      ctx.lineWidth = 1;
      for (let x = 0; x <= MAP_WIDTH; x++) {
        ctx.beginPath(); ctx.moveTo(x * cellSize, 0); ctx.lineTo(x * cellSize, MAP_HEIGHT * cellSize); ctx.stroke();
      }
      for (let y = 0; y <= MAP_HEIGHT; y++) {
        ctx.beginPath(); ctx.moveTo(0, y * cellSize); ctx.lineTo(MAP_WIDTH * cellSize, y * cellSize); ctx.stroke();
      }

      const selectedUnit = selectedUnitId ? game.units[selectedUnitId] : null;
      const selectedBoat = selectedBoatId ? game.boats[selectedBoatId] : null;

      // Reachable overlays are drawn AFTER the fog (see below) so they shine
      // through unseen cells and signal that fog is a fair move target.

      // Draw Boats — long-ships spanning BOAT_LENGTH cells horizontally from
      // the anchor (boat.pos = leftmost cell).
      const shipW = cellSize * BOAT_LENGTH;
      Object.values(game.boats).forEach(boat => {
        // Visibility: the ship reads if ANY of its footprint cells are seen
        // (fv === 2). For currently-out-of-LOS but explored cells (fv === 1)
        // we still show the player's own ships (they know their fleet) but
        // hide enemy ships. If no segment is even explored, the ship is
        // hidden entirely.
        let bestFv = 0;
        for (let i = 0; i < BOAT_LENGTH; i++) {
          const cxk = boat.pos.x + i;
          if (cxk < 0 || cxk >= MAP_WIDTH) continue;
          const v = fog[posKey(cxk, boat.pos.y)];
          if (v > bestFv) bestFv = v;
        }
        if (bestFv === 0) return;
        if (bestFv === 1 && boat.playerId !== viewer) return;

        const interp = visuals.boatPositions.get(boat.id);
        let ux = boat.pos.x, uy = boat.pos.y;
        if (interp && !isHitStop) {
          const p = Math.min(1, (time - interp.startedAt) / 150);
          const ep = 1 - Math.pow(1 - p, 3);
          ux = interp.fromX + (interp.toX - interp.fromX) * ep;
          uy = interp.fromY + (interp.toY - interp.fromY) * ep;
        }

        const px = ux * cellSize;
        const py = uy * cellSize;

        const teamCol = boat.playerId === 'p1' ? '#3a7fc9' : '#d04545';
        const teamColDark = boat.playerId === 'p1' ? '#1f4a7a' : '#7f1f1f';
        const teamColLight = boat.playerId === 'p1' ? '#79b1e6' : '#ec7878';

        // Ship-space helpers — origin at the anchor (leftmost) cell, width
        // spans all BOAT_LENGTH cells.
        const cx = px + shipW / 2;

        // Wake — long parted ripples in front of and behind the full hull.
        ctx.fillStyle = 'rgba(220, 240, 255, 0.55)';
        ctx.beginPath();
        ctx.ellipse(cx, py + cellSize - 1.5, shipW * 0.46, 2, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(220, 240, 255, 0.35)';
        ctx.beginPath();
        ctx.ellipse(cx, py + cellSize * 0.42, shipW * 0.42, 1.5, 0, 0, Math.PI * 2);
        ctx.fill();

        // Strong drop shadow under the hull.
        ctx.fillStyle = 'rgba(0,0,0,0.45)';
        ctx.beginPath();
        ctx.ellipse(cx + 1, py + cellSize - 1, shipW * 0.45, 3, 0, 0, Math.PI * 2);
        ctx.fill();

        // Hull — long viking-longship shape with pointed bow (right) and
        // stern (left) that taper outside the inner plank zone. Dark outline
        // so it pops against the river.
        const hullTop = py + cellSize * 0.32;
        const hullBottom = py + cellSize - 2;
        const hullMidY = py + cellSize * 0.65;
        const tip = cellSize * 0.55; // length of the pointed ends
        const hullLeft = px + tip;
        const hullRight = px + shipW - tip;
        const sternTipX = px + 1;
        const bowTipX = px + shipW - 1;
        // Outline.
        ctx.fillStyle = palette.boatHullDark;
        ctx.beginPath();
        ctx.moveTo(sternTipX, py + cellSize * 0.55);
        ctx.bezierCurveTo(hullLeft - 1, hullTop, hullLeft - 0.5, hullTop - 0.5, hullLeft + 0.5, hullTop - 0.5);
        ctx.lineTo(hullRight - 0.5, hullTop - 0.5);
        ctx.bezierCurveTo(hullRight + 0.5, hullTop - 0.5, hullRight + 1, hullTop, bowTipX, py + cellSize * 0.55);
        ctx.bezierCurveTo(hullRight + 1, hullMidY, hullRight - 1, hullBottom + 0.5, hullRight - 2, hullBottom + 0.5);
        ctx.lineTo(hullLeft + 2, hullBottom + 0.5);
        ctx.bezierCurveTo(hullLeft + 1, hullBottom + 0.5, hullLeft - 1, hullMidY, sternTipX, py + cellSize * 0.55);
        ctx.closePath();
        ctx.fill();
        // Main wood (warm chestnut).
        ctx.fillStyle = palette.boatHull;
        ctx.beginPath();
        ctx.moveTo(sternTipX + 1, py + cellSize * 0.55);
        ctx.bezierCurveTo(hullLeft, hullTop + 1, hullLeft + 0.5, hullTop + 0.5, hullLeft + 1.5, hullTop + 0.5);
        ctx.lineTo(hullRight - 1.5, hullTop + 0.5);
        ctx.bezierCurveTo(hullRight - 0.5, hullTop + 0.5, hullRight, hullTop + 1, bowTipX - 1, py + cellSize * 0.55);
        ctx.bezierCurveTo(hullRight, hullMidY, hullRight - 1.5, hullBottom - 0.5, hullRight - 2.5, hullBottom - 0.5);
        ctx.lineTo(hullLeft + 2.5, hullBottom - 0.5);
        ctx.bezierCurveTo(hullLeft + 1.5, hullBottom - 0.5, hullLeft, hullMidY, sternTipX + 1, py + cellSize * 0.55);
        ctx.closePath();
        ctx.fill();

        // Plank shading along the long inner hull.
        const plankInsetX = tip + 1;
        const plankW = shipW - 2 * (tip + 1);
        ctx.fillStyle = palette.boatPlankLight;
        const plankY = py + cellSize * 0.55;
        ctx.fillRect(px + plankInsetX, plankY - 1, plankW, 1);
        ctx.fillStyle = palette.boatPlankMid;
        ctx.fillRect(px + plankInsetX - 1, plankY + 1, plankW + 2, 1);
        ctx.fillStyle = palette.boatPlankDark;
        ctx.fillRect(px + plankInsetX - 1, plankY + 4, plankW + 2, 1);

        // Team-colored gunwale stripe along the top of the hull.
        ctx.fillStyle = teamCol;
        ctx.fillRect(px + plankInsetX - 1, hullTop + 1, plankW + 2, 2);
        ctx.fillStyle = teamColDark;
        ctx.fillRect(px + plankInsetX - 1, hullTop + 3, plankW + 2, 1);

        // Stylized shield row along the side — one per BOAT_LENGTH cell.
        const shieldY = py + cellSize * 0.50;
        const shieldR = Math.max(2, cellSize * 0.13);
        const shieldCount = BOAT_LENGTH * 2; // two shields per cell
        const shieldStartX = px + plankInsetX + shieldR;
        const shieldEndX = px + shipW - plankInsetX - shieldR;
        const shieldStep = shieldCount > 1 ? (shieldEndX - shieldStartX) / (shieldCount - 1) : 0;
        for (let i = 0; i < shieldCount; i++) {
          const sx = shieldStartX + i * shieldStep;
          ctx.fillStyle = palette.boatHullDark;
          ctx.beginPath();
          ctx.arc(sx, shieldY, shieldR + 0.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = i % 2 === 0 ? teamCol : teamColDark;
          ctx.beginPath();
          ctx.arc(sx, shieldY, shieldR, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = teamColLight;
          ctx.fillRect(sx - shieldR + 0.5, shieldY - 0.5, shieldR, 1);
        }

        // Tall mast at the ship's center.
        const mastTop = py + 1;
        const mastBottom = hullTop + 2;
        ctx.fillStyle = palette.boatHullDark;
        ctx.fillRect(cx - 1, mastTop, 2, mastBottom - mastTop);
        ctx.fillStyle = palette.boatPlankDark;
        ctx.fillRect(cx - 0.5, mastTop, 1, mastBottom - mastTop);

        // Yardarm crossbar — wider since the ship is longer.
        const yardY = py + cellSize * 0.10;
        const yardW = Math.min(shipW * 0.55, cellSize * 2.0);
        ctx.fillStyle = '#3d2914';
        ctx.fillRect(cx - yardW / 2, yardY, yardW, 1);

        // Big rectangular sail in team colors hanging from the yardarm.
        const sailTop = yardY + 1;
        const sailBot = py + cellSize * 0.36;
        const sailH = sailBot - sailTop;
        const sailW = yardW;
        const sailX = cx - sailW / 2;
        ctx.fillStyle = 'rgba(0,0,0,0.30)';
        ctx.fillRect(sailX + 0.5, sailTop + 0.5, sailW, sailH);
        ctx.fillStyle = teamCol;
        ctx.fillRect(sailX, sailTop, sailW, sailH);
        ctx.fillStyle = teamColLight;
        ctx.fillRect(sailX + sailW * 0.20, sailTop, 1, sailH);
        ctx.fillRect(sailX + sailW * 0.45, sailTop, 1, sailH);
        ctx.fillRect(sailX + sailW * 0.70, sailTop, 1, sailH);
        ctx.fillStyle = teamColDark;
        ctx.fillRect(sailX, sailTop, sailW, 1);
        ctx.fillRect(sailX, sailBot - 1, sailW, 1);
        ctx.strokeStyle = palette.boatHullDark;
        ctx.lineWidth = 0.6;
        ctx.strokeRect(sailX, sailTop, sailW, sailH);

        // Tiny pennant fluttering above the yardarm at the masthead.
        ctx.fillStyle = teamCol;
        ctx.beginPath();
        ctx.moveTo(cx, mastTop);
        ctx.lineTo(cx + cellSize * 0.18, mastTop + 1.5);
        ctx.lineTo(cx, mastTop + 3);
        ctx.closePath();
        ctx.fill();

        // HULL DAMAGE — boats now sink by attrition (BOAT_MAX_HP hits).
        // Render a hit-point bar above any boat that's taken damage so
        // both players can see how close it is to going under. The bar
        // sits just above the hull, green→yellow→red as hp drops.
        const hp = boat.hp;
        if (hp < BOAT_MAX_HP) {
          const barW = shipW - 2;
          const barH = Math.max(2, Math.floor(cellSize * 0.12));
          const barX = px + 1;
          const barY = hullTop - barH - 1;
          const frac = Math.max(0, hp / BOAT_MAX_HP);
          ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
          ctx.fillRect(barX, barY, barW, barH);
          const hue = Math.round(120 * frac); // 120 = green, 0 = red
          ctx.fillStyle = `hsl(${hue}, 80%, 50%)`;
          ctx.fillRect(barX, barY, Math.max(0, Math.floor(barW * frac)), barH);
          ctx.strokeStyle = 'rgba(0, 0, 0, 0.7)';
          ctx.lineWidth = 0.5;
          ctx.strokeRect(barX, barY, barW, barH);
        }
        // Hit flash — briefly tint the hull white right after a hit
        // lands, so the strike is unmissable.
        if (boat.lastHitAt != null) {
          const since = Date.now() - boat.lastHitAt;
          if (since < 220) {
            ctx.fillStyle = `rgba(255, 255, 255, ${0.55 * (1 - since / 220)})`;
            ctx.fillRect(px, hullTop, shipW, hullBottom - hullTop);
          }
        }

        // Royal-on-board indicator — a small crown badge above the stern,
        // pinned to the LEFT (opposite end from the passenger-count badge).
        // Only shown to the boat's owner so the opponent can't tell which
        // boat is ferrying the king/queen.
        if (boat.playerId === viewer) {
          const royalAboard = boat.passengers.some((pid) => {
            const p = game.units[pid];
            return p && (p.type === 'king' || p.type === 'queen');
          });
          if (royalAboard) {
            const badgeR = Math.max(5, cellSize * 0.22);
            // Offset to the left of the passenger badge so they don't overlap.
            const bx = px + shipW - badgeR * 3 - 4;
            const by = py + cellSize - badgeR - 0.5;
            // Dark backing ring.
            ctx.fillStyle = palette.boatHullDark;
            ctx.beginPath();
            ctx.arc(bx, by, badgeR + 0.8, 0, Math.PI * 2);
            ctx.fill();
            // Gold disc.
            ctx.fillStyle = '#ffd24a';
            ctx.beginPath();
            ctx.arc(bx, by, badgeR, 0, Math.PI * 2);
            ctx.fill();
            // Crown silhouette — three pointed peaks on a band.
            ctx.fillStyle = '#3a2510';
            const cw2 = badgeR * 1.1;
            const ch2 = badgeR * 0.9;
            const cx0 = bx - cw2 / 2;
            const cy0 = by - ch2 / 2 + 0.5;
            ctx.beginPath();
            // band
            ctx.moveTo(cx0, cy0 + ch2 * 0.65);
            ctx.lineTo(cx0 + cw2, cy0 + ch2 * 0.65);
            ctx.lineTo(cx0 + cw2, cy0 + ch2);
            ctx.lineTo(cx0, cy0 + ch2);
            ctx.closePath();
            ctx.fill();
            // three peaks
            ctx.beginPath();
            ctx.moveTo(cx0, cy0 + ch2 * 0.7);
            ctx.lineTo(cx0 + cw2 * 0.18, cy0);
            ctx.lineTo(cx0 + cw2 * 0.36, cy0 + ch2 * 0.55);
            ctx.lineTo(cx0 + cw2 * 0.50, cy0 + ch2 * 0.05);
            ctx.lineTo(cx0 + cw2 * 0.64, cy0 + ch2 * 0.55);
            ctx.lineTo(cx0 + cw2 * 0.82, cy0);
            ctx.lineTo(cx0 + cw2, cy0 + ch2 * 0.7);
            ctx.closePath();
            ctx.fill();
          }
        }

        // Passenger count badge — pinned above the bow (right tip). Hidden
        // for enemy boats: revealing how many troops are aboard would leak
        // hidden information.
        if (boat.passengers.length > 0 && boat.playerId === viewer) {
          const badgeR = Math.max(5, cellSize * 0.22);
          const bx = px + shipW - badgeR - 1;
          const by = py + cellSize - badgeR - 0.5;
          ctx.fillStyle = palette.boatHullDark;
          ctx.beginPath();
          ctx.arc(bx, by, badgeR + 0.8, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#ffe066';
          ctx.beginPath();
          ctx.arc(bx, by, badgeR, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#3a2510';
          ctx.font = `bold ${Math.floor(cellSize * 0.5)}px monospace`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(boat.passengers.length.toString(), bx, by + 0.5);
        }

        // C&C-style selection brackets — span the full long-ship footprint.
        if (boat.id === selectedBoatId) {
          drawSelectionBrackets(ctx, px - 1, py - 1, shipW + 2, cellSize + 2, '#fff');
        }
      });

      // Draw Units
      Object.values(game.units).forEach(unit => {
        if (unit.inBoat) return; // Hidden inside boat

        const fv = fog[posKey(unit.pos.x, unit.pos.y)];
        if (fv < 2 && unit.playerId !== viewer) return;

        const interp = visuals.unitPositions.get(unit.id);
        let ux = unit.pos.x, uy = unit.pos.y;
        if (interp && !isHitStop) {
          const v = visualPosition(interp, time);
          ux = v.x;
          uy = v.y;
        }

        const px = ux * cellSize;
        const py = uy * cellSize;

        const isRoyal = unit.type === 'king' || unit.type === 'queen';
        const teamCol = unit.playerId === 'p1' ? 'hsl(212, 75%, 50%)' : 'hsl(358, 70%, 50%)';
        const teamLight = unit.playerId === 'p1' ? 'hsl(212, 85%, 62%)' : 'hsl(358, 78%, 62%)';
        const teamDark = unit.playerId === 'p1' ? 'hsl(212, 70%, 30%)' : 'hsl(358, 65%, 30%)';

        // Sizing — royals and cavalry get a slightly taller cell to accommodate crown/lance.
        let ch = cellSize;
        let cw = cellSize;
        let pxOffset = px;
        let pyOffset = py;
        if (unit.type === 'cavalry') {
          ch = cellSize + 4;
          pyOffset = py - 4;
        }
        if (isRoyal) {
          ch = cellSize + 6;
          cw = cellSize + 4;
          pyOffset = py - 4;
          pxOffset = px - 2;
        }

        // Figure
        drawSoldier(ctx, unit.type, pxOffset, pyOffset, cw, ch, teamCol, teamLight, teamDark, {
          helmetSteel: palette.helmetSteel,
          metalBlade: palette.metalBlade,
          metalDark: palette.metalDark,
        });

        let pulseAlpha = 0;
        const pulseUntil = visuals.pulses.get(unit.id);
        if (pulseUntil && time < pulseUntil) {
          pulseAlpha = Math.max(0, Math.sin((time / 150) * Math.PI) * 0.5 + 0.3);
        }

        // (Removed: green/yellow C&C-style attack-availability bar above own
        // units — the user found the line of green pixels visually noisy.
        // Spent units are still indicated by their dimmed body tint elsewhere.)

        const isSelected = unit.id === selectedUnitId;
        const isInGroup = !isSelected && selectedUnitIds.includes(unit.id);
        if (isSelected || isInGroup || pulseAlpha > 0) {
          const pulse = isSelected ? Math.sin(time / 200) * 1 + 1 : (isInGroup ? 0.6 : pulseAlpha * 2);
          // Group members get a slightly dimmer cyan bracket so the
          // "primary" still reads as the foreground unit.
          const color = isSelected
            ? '#ffffff'
            : isInGroup
              ? 'rgba(180,230,255,0.9)'
              : `rgba(255,215,0,${Math.max(0.6, pulseAlpha)})`;
          drawSelectionBrackets(
            ctx,
            pxOffset - 1 - pulse,
            pyOffset - 1 - pulse,
            cw + 2 + pulse * 2,
            ch + 2 + pulse * 2,
            color,
          );
        }

        // Wounded royal indicator: red blood-cross at top-right of the
        // sprite. Royals survive their first hit and only die on a second
        // hit landed in a later turn-tick — this mark warns both players
        // that one more strike will end the game.
        if (isRoyal && unit.woundedAtTurn !== undefined) {
          const cx = pxOffset + cw - 5;
          const cy = pyOffset + 5;
          const r = Math.max(3, cellSize * 0.18);
          ctx.save();
          ctx.fillStyle = 'rgba(0,0,0,0.55)';
          ctx.beginPath();
          ctx.arc(cx, cy, r + 1, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = 'hsl(358, 85%, 50%)';
          ctx.beginPath();
          ctx.arc(cx, cy, r, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = '#fff';
          ctx.lineWidth = Math.max(1, r * 0.35);
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(cx, cy - r * 0.55);
          ctx.lineTo(cx, cy + r * 0.55);
          ctx.moveTo(cx - r * 0.55, cy);
          ctx.lineTo(cx + r * 0.55, cy);
          ctx.stroke();
          ctx.restore();
        }
      });

      // Global warm golden lighting pass — the secret AoE2 sauce. Multiplied
      // over the whole map so it feels like afternoon sunlight, not a
      // neutral game board. Fog (drawn after) stays cool, giving the warm-vs-cool
      // contrast that's half the atmosphere.
      ctx.globalCompositeOperation = 'multiply';
      ctx.fillStyle = 'rgba(255,244,214,0.08)';
      ctx.fillRect(0, 0, MAP_WIDTH * cellSize, MAP_HEIGHT * cellSize);
      ctx.globalCompositeOperation = 'source-over';

      // Animated flowing river — water clearly moving DOWNSTREAM (rightward).
      // Two effect families layered over the river footprint:
      //   1. Tapered light streaks with bright leading pixels and dim trails
      //      so the eye reads them as motion, not just shimmer.
      //   2. Chevron-shaped wave marks (›) pointing downstream, drifting with
      //      the current.
      //   3. Foam crests that drift rightward, looping every few cells.
      // Cost is O(river cells * layers) and bounded by the river footprint.
      const flowSpeeds = [0.045, 0.030, 0.060]; // px/ms per layer (faster than before)
      const flowYs = [0.25, 0.50, 0.78];
      const flowAmps = [0.08, 0.05, 0.07];
      const flowAlphas = [0.32, 0.24, 0.20];
      const flowLens = [0.85, 0.65, 0.55];
      const trailSegments = 4; // # of dimming pixels behind each streak head
      const wrapPeriod = cellSize * 2; // streaks loop every two cells
      for (let layer = 0; layer < 3; layer++) {
        const speed = flowSpeeds[layer] * cellSize;
        const offset = (time * speed) % wrapPeriod;
        const baseAlpha = flowAlphas[layer];
        for (let y = 0; y < MAP_HEIGHT; y++) {
          for (let x = 0; x < MAP_WIDTH; x++) {
            if (game.board[y][x].terrain !== 'river') continue;
            const px = x * cellSize;
            const py = y * cellSize;
            const phase = ((x * 11 + y * 17 + layer * 53) % wrapPeriod);
            const ripple = Math.sin((time / 600) + (x + y) * 0.55 + layer) * flowAmps[layer] * cellSize;
            // Head position = right edge of the streak; trail extends LEFT
            // (upstream) so the bright pixel leads the dim pixels — that's
            // what reads as "moving rightward".
            const headX = px + ((phase + offset) % wrapPeriod) - cellSize * 0.5;
            const sy = py + cellSize * flowYs[layer] + ripple;
            const streakLen = cellSize * flowLens[layer];
            // Bright leading edge — themed (snow on Frostfell, ember sparks on lava).
            ctx.globalAlpha = Math.min(1, baseAlpha * 1.6);
            ctx.fillStyle = palette.waterStreakBright;
            ctx.fillRect(headX, sy, 2, 1);
            // Dim trail (4 fading segments behind the head).
            for (let t = 1; t <= trailSegments; t++) {
              const a = baseAlpha * (1 - t / (trailSegments + 1));
              ctx.globalAlpha = a;
              ctx.fillStyle = palette.waterStreakDim;
              const segLen = streakLen / trailSegments;
              ctx.fillRect(headX - t * segLen, sy, segLen, 1);
              // Wrap so the trail crosses cell borders cleanly.
              ctx.fillRect(headX - t * segLen + wrapPeriod, sy, segLen, 1);
              ctx.fillRect(headX - t * segLen - wrapPeriod, sy, segLen, 1);
            }
          }
        }
      }
      ctx.globalAlpha = 1;
      // Chevron wave marks (›) pointing downstream.
      const chevSpeed = 0.025 * cellSize;
      const chevOff = (time * chevSpeed) % wrapPeriod;
      ctx.fillStyle = palette.waterChevron;
      for (let y = 0; y < MAP_HEIGHT; y++) {
        for (let x = 0; x < MAP_WIDTH; x++) {
          if (game.board[y][x].terrain !== 'river') continue;
          if (((x * 19 + y * 7) % 11) !== 0) continue;
          const phase = ((x * 23 + y * 41) % wrapPeriod);
          const cx = x * cellSize + ((phase + chevOff) % wrapPeriod) - cellSize * 0.5;
          const cy = y * cellSize + (((y * 13 + x * 5) % (cellSize - 4)) + 2);
          // Tiny › shape: two diagonal pixels meeting at a tip on the right.
          ctx.fillRect(cx, cy - 1, 1, 1);
          ctx.fillRect(cx + 1, cy, 1, 1);
          ctx.fillRect(cx, cy + 1, 1, 1);
        }
      }
      // Foam crests drifting rightward.
      const foamSpeed = 0.055 * cellSize;
      const foamOff = (time * foamSpeed) % wrapPeriod;
      ctx.fillStyle = palette.waterFoam;
      for (let y = 0; y < MAP_HEIGHT; y++) {
        for (let x = 0; x < MAP_WIDTH; x++) {
          if (game.board[y][x].terrain !== 'river') continue;
          if (((x * 31 + y * 13) % 17) !== 0) continue;
          const phase = ((x * 7 + y * 19) % wrapPeriod);
          const fx = x * cellSize + ((phase + foamOff) % wrapPeriod) - cellSize * 0.5;
          const fy = y * cellSize + (((y * 5 + x * 3) % (cellSize - 2)) + 1);
          ctx.fillRect(fx, fy, 3, 1);
          ctx.fillRect(fx + 1, fy - 1, 1, 1);
        }
      }

      // Fog of war — navy-purple (#0d0a1f) with radial darkness falloff so the
      // boundary between explored and unseen reads as a smooth gradient
      // rather than a tile-edge stairstep. Previously-explored-but-not-currently
      // -visible tiles keep their terrain visible but desaturated + cool blue.
      // We bake fog into an offscreen canvas and blur it, which dissolves the
      // remaining tile boundaries into a soft veil.
      let fogOff = fogCanvasRef.current;
      if (!fogOff || fogOff.width !== MAP_WIDTH * cellSize || fogOff.height !== MAP_HEIGHT * cellSize) {
        fogOff = document.createElement('canvas');
        fogOff.width = MAP_WIDTH * cellSize;
        fogOff.height = MAP_HEIGHT * cellSize;
        fogCanvasRef.current = fogOff;
      }
      const foctx = fogOff.getContext('2d');
      if (foctx) {
        foctx.clearRect(0, 0, fogOff.width, fogOff.height);
        // Compute distance from each unseen cell to nearest seen-or-explored
        // cell (BFS, 4-neighbour). 1 = adjacent, 2 = two away, 3+ = full fog.
        // The fog Uint8Array is mutated in place by the store (immer doesn't
        // deep-track typed arrays), so identity comparison is unsafe. Instead
        // we recompute every frame — BFS over 2000 cells is negligible — and
        // reuse the existing buffer to avoid allocation churn.
        let fogDist = fogDistRef.current;
        {
          if (!fogDist || fogDist.length !== MAP_WIDTH * MAP_HEIGHT) {
            fogDist = new Uint8Array(MAP_WIDTH * MAP_HEIGHT);
          }
          const queue: number[] = [];
          for (let y = 0; y < MAP_HEIGHT; y++) {
            for (let x = 0; x < MAP_WIDTH; x++) {
              const k = posKey(x, y);
              if (fog[k] >= 1) {
                fogDist[k] = 0;
                queue.push(k);
              } else {
                fogDist[k] = 255; // sentinel "not yet reached"
              }
            }
          }
          for (let qi = 0; qi < queue.length; qi++) {
            const k = queue[qi];
            const cx = k % MAP_WIDTH;
            const cy = (k - cx) / MAP_WIDTH;
            const d = fogDist[k];
            if (d >= 4) continue;
            const neigh = [
              [cx - 1, cy], [cx + 1, cy], [cx, cy - 1], [cx, cy + 1],
            ] as Array<[number, number]>;
            for (const [nx, ny] of neigh) {
              if (nx < 0 || ny < 0 || nx >= MAP_WIDTH || ny >= MAP_HEIGHT) continue;
              const nk = posKey(nx, ny);
              if (fogDist[nk] === 255) {
                fogDist[nk] = d + 1;
                queue.push(nk);
              }
            }
          }
          fogDistRef.current = fogDist;
          fogDistRef.fog = fog;
        }
        // Paint per-cell fog into the offscreen canvas. Visible (fv=2) =
        // transparent. Explored (fv=1) = a faint cool-tint pass. Unseen
        // gets darker with distance from the explored frontier.
        for (let y = 0; y < MAP_HEIGHT; y++) {
          for (let x = 0; x < MAP_WIDTH; x++) {
            const k = posKey(x, y);
            const fv = fog[k];
            const px = x * cellSize;
            const py = y * cellSize;
            if (fv === 2) continue;
            if (fv === 1) {
              // Desaturated + cool blue tint, ~40% darkened — terrain shows
              // through. Drawn straight on the main canvas, NOT the blur layer,
              // so the tint stays crisp and doesn't bleed into visible cells.
              continue;
            }
            // fv === 0 (unseen): radial falloff to navy-purple #0d0a1f.
            const d = fogDist[k];
            let a: number;
            // Match user spec: 60% / 80% / full at distances 1 / 2 / 3+.
            if (d === 1) a = 0.60;
            else if (d === 2) a = 0.80;
            else a = 0.95;
            foctx.fillStyle = `rgba(13,10,31,${a})`;
            foctx.fillRect(px, py, cellSize, cellSize);
          }
        }
        // Blur the fog layer to dissolve the per-tile stairstep into a
        // smooth gradient. Canvas filter is widely supported in modern
        // browsers and is essentially free here (single drawImage).
        const prevFilter = ctx.filter;
        ctx.filter = `blur(${Math.max(2, cellSize * 0.18)}px)`;
        ctx.drawImage(fogOff, 0, 0);
        ctx.filter = prevFilter || 'none';

        // Crisp pass for explored-but-dim cells (cool blue + darken).
        for (let y = 0; y < MAP_HEIGHT; y++) {
          for (let x = 0; x < MAP_WIDTH; x++) {
            const k = posKey(x, y);
            if (fog[k] !== 1) continue;
            const px = x * cellSize;
            const py = y * cellSize;
            ctx.fillStyle = 'rgba(40,55,85,0.32)';
            ctx.fillRect(px, py, cellSize, cellSize);
            ctx.fillStyle = 'rgba(0,0,0,0.28)';
            ctx.fillRect(px, py, cellSize, cellSize);
          }
        }
      }

      // Reachable overlays — drawn AFTER fog so they read clearly, but only
      // on cells the player has actually scouted (fv >= 1). Truly unseen cells
      // stay dark to preserve fog-of-war suspense.
      if (selectedUnit && selectedUnit.playerId === viewer) {
        // Per-click cap mirrors applyMove in the engine — only show cells
        // the unit can actually walk to in a single click.
        const clickBudget = Math.min(game.movePoints[viewer], MAX_MOVE_PER_ACTION);
        const reachable = bfsReachable(game, selectedUnit, clickBudget);
        ctx.fillStyle = 'rgba(80, 255, 110, 0.32)';
        for (const [key] of reachable.entries()) {
          if (fog[key] === 0) continue;
          const x = key % MAP_WIDTH;
          const y = Math.floor(key / MAP_WIDTH);
          ctx.fillRect(x * cellSize, y * cellSize, cellSize, cellSize);
        }

        // (Removed: full-cell yellow boardable highlight that was painting a
        // translucent box over each friendly boat. The user wanted the boat
        // sprite to read clearly without the overlay covering it. Boarding
        // still works the same — just click the boat.)

        const range = UNIT_STATS[selectedUnit.type].range;
        ctx.fillStyle = 'rgba(255, 70, 70, 0.18)';
        for (let x = Math.max(0, selectedUnit.pos.x - range); x <= Math.min(MAP_WIDTH - 1, selectedUnit.pos.x + range); x++) {
          for (let y = Math.max(0, selectedUnit.pos.y - range); y <= Math.min(MAP_HEIGHT - 1, selectedUnit.pos.y + range); y++) {
            if (fog[posKey(x, y)] === 0) continue;
            if (inAttackRange(selectedUnit.pos, {x, y}, range)) {
              ctx.fillRect(x * cellSize, y * cellSize, cellSize, cellSize);
            }
          }
        }
      }

      if (selectedBoat && selectedBoat.playerId === viewer) {
        // Boat-as-attacker range: pick the passenger with the most attacks
        // remaining (queens excluded; kings only if they haven't shot yet
        // this game). Mirrors pickBoatShooter in the engine.
        if (selectedBoat.passengers.length > 0 && game.movePoints[viewer] >= 5) {
          let bestRemaining = 0;
          let bestRange = 0;
          for (const pid of selectedBoat.passengers) {
            const p = game.units[pid];
            if (!p) continue;
            if (p.type === 'queen') continue;
            if (p.type === 'king' && p.hasAttackedEverGame) continue;
            const remaining = p.type === 'king' ? 1 : 5 - p.attacksThisTurn;
            if (remaining <= 0) continue;
            const r = UNIT_STATS[p.type].range;
            if (remaining > bestRemaining || (remaining === bestRemaining && r > bestRange)) {
              bestRemaining = remaining;
              bestRange = r;
            }
          }
          if (bestRange > 0) {
            // The long-ship can fire from whichever segment has the best LOS.
            // Sweep a bounding box around the entire footprint then check
            // each candidate cell against the closest ship segment.
            const minBx = selectedBoat.pos.x;
            const maxBx = selectedBoat.pos.x + BOAT_LENGTH - 1;
            ctx.fillStyle = 'rgba(255, 70, 70, 0.18)';
            for (let x = Math.max(0, minBx - bestRange); x <= Math.min(MAP_WIDTH - 1, maxBx + bestRange); x++) {
              for (let y = Math.max(0, selectedBoat.pos.y - bestRange); y <= Math.min(MAP_HEIGHT - 1, selectedBoat.pos.y + bestRange); y++) {
                if (fog[posKey(x, y)] === 0) continue;
                const fireFrom = closestBoatCell(selectedBoat, { x, y });
                if (!inAttackRange(fireFrom, { x, y }, bestRange)) continue;
                if (!hasLineOfSight(game, fireFrom, { x, y })) continue;
                ctx.fillRect(x * cellSize, y * cellSize, cellSize, cellSize);
              }
            }
          }
        }
        // Empty boats can't sail (no crew to row), so don't show any
        // movement reachables for them — only the disembark/board
        // affordances remain. Use the engine's BFS so the 4-cell footprint
        // validity (river + no other boats) matches the server exactly.
        if (selectedBoat.passengers.length > 0) {
          const reachable = bfsBoatReachable(game, selectedBoat, game.movePoints[viewer]);
          // Pulse the dock-capable anchors so the player sees at a glance
          // which sail destinations actually let them unload on the next click.
          const dockPulse = 0.5 + 0.5 * Math.sin(time * 0.005);
          for (const [k] of reachable.entries()) {
            const ax = k % MAP_WIDTH;
            const ay = Math.floor(k / MAP_WIDTH);
            const fv = fog[posKey(ax, ay)];
            // Would this anchor put any of the 4 hull cells next to a
            // land/bridge tile? If so, this is a "docking spot" — paint it
            // bright yellow-green with a pulse. Otherwise just plain cyan.
            let touchesShore = false;
            outer: for (let i = 0; i < BOAT_LENGTH; i++) {
              const hx = ax + i;
              const hy = ay;
              if (hx >= MAP_WIDTH) break;
              for (let dy = -1; dy <= 1; dy++) {
                for (let dx = -1; dx <= 1; dx++) {
                  if (dx === 0 && dy === 0) continue;
                  const nx = hx + dx;
                  const ny = hy + dy;
                  if (nx < 0 || nx >= MAP_WIDTH || ny < 0 || ny >= MAP_HEIGHT) continue;
                  const dt = game.board[ny][nx].terrain;
                  if (dt === 'land' || dt === 'bridge') {
                    touchesShore = true;
                    break outer;
                  }
                }
              }
            }
            if (touchesShore) {
              const a = (fv === 0 ? 0.22 : 0.55) + dockPulse * 0.20;
              ctx.fillStyle = `rgba(180, 255, 120, ${a})`;
            } else {
              ctx.fillStyle = fv === 0 ? 'rgba(80, 230, 255, 0.18)' : 'rgba(80, 230, 255, 0.45)';
            }
            ctx.fillRect(ax * cellSize, ay * cellSize, cellSize, cellSize);
          }
        }

        // Disembark targets: BFS outward from each adjacent shore cell
        // through connected free land/bridge tiles to find enough room for
        // every passenger. Highlight all such cells in yellow so the player
        // can see exactly where the whole crew will spread out when they
        // click any of the (brighter) primary shore cells.
        if (selectedBoat.passengers.length > 0 && game.movePoints[viewer] >= 1) {
          const needed = selectedBoat.passengers.length;
          // Brighter highlight on the immediate clickable shore cells —
          // 8-neighbours of EVERY footprint cell of the long-ship.
          const primarySet = new Set<number>();
          for (let i = 0; i < BOAT_LENGTH; i++) {
            const bx = selectedBoat.pos.x + i;
            const by = selectedBoat.pos.y;
            for (let dy = -1; dy <= 1; dy++) {
              for (let dx = -1; dx <= 1; dx++) {
                if (dx === 0 && dy === 0) continue;
                const nx = bx + dx;
                const ny = by + dy;
                if (nx < 0 || nx >= MAP_WIDTH || ny < 0 || ny >= MAP_HEIGHT) continue;
                const dt = game.board[ny][nx].terrain;
                if (dt !== 'land' && dt !== 'bridge') continue;
                if (game.positionGrid[posKey(nx, ny)] !== -1) continue;
                if (game.boatGrid[posKey(nx, ny)] !== -1) continue;
                primarySet.add(posKey(nx, ny));
              }
            }
          }
          const primary: number[] = Array.from(primarySet);
          // BFS from any primary cell to forecast where the rest of the
          // crew will end up. Mirrors applyDisembark's logic.
          const allDrops = new Set<number>();
          for (const startKey of primary) {
            if (allDrops.size >= needed) break;
            const sx = startKey % MAP_WIDTH;
            const sy = Math.floor(startKey / MAP_WIDTH);
            const visited = new Set<number>([startKey, ...allDrops]);
            const q: { x: number; y: number }[] = [{ x: sx, y: sy }];
            while (q.length > 0 && allDrops.size < needed) {
              const cur = q.shift()!;
              const ck = posKey(cur.x, cur.y);
              if (
                game.positionGrid[ck] === -1 &&
                game.boatGrid[ck] === -1 &&
                !allDrops.has(ck)
              ) {
                allDrops.add(ck);
                if (allDrops.size >= needed) break;
              }
              for (let dy = -1; dy <= 1; dy++) {
                for (let dx = -1; dx <= 1; dx++) {
                  if (dx === 0 && dy === 0) continue;
                  const nx = cur.x + dx;
                  const ny = cur.y + dy;
                  if (nx < 0 || nx >= MAP_WIDTH || ny < 0 || ny >= MAP_HEIGHT) continue;
                  const k = posKey(nx, ny);
                  if (visited.has(k)) continue;
                  const dt = game.board[ny][nx].terrain;
                  if (dt !== 'land' && dt !== 'bridge') continue;
                  visited.add(k);
                  q.push({ x: nx, y: ny });
                }
              }
            }
          }
          // Dim secondary spread highlight.
          ctx.fillStyle = 'rgba(255, 220, 80, 0.30)';
          allDrops.forEach((k) => {
            if (primary.includes(k)) return;
            const x = k % MAP_WIDTH;
            const y = Math.floor(k / MAP_WIDTH);
            ctx.fillRect(x * cellSize, y * cellSize, cellSize, cellSize);
          });
          // Brighter primary (clickable) cells on top, with a pulsing
          // border + downward arrow so the unload zone really pops.
          const pulse = 0.6 + 0.4 * Math.sin(time * 0.008);
          ctx.fillStyle = `rgba(255, 230, 90, ${0.45 + pulse * 0.35})`;
          for (const k of primary) {
            const x = k % MAP_WIDTH;
            const y = Math.floor(k / MAP_WIDTH);
            ctx.fillRect(x * cellSize, y * cellSize, cellSize, cellSize);
          }
          ctx.strokeStyle = `rgba(255, 200, 30, ${0.7 + pulse * 0.3})`;
          ctx.lineWidth = 2;
          for (const k of primary) {
            const x = k % MAP_WIDTH;
            const y = Math.floor(k / MAP_WIDTH);
            ctx.strokeRect(x * cellSize + 1, y * cellSize + 1, cellSize - 2, cellSize - 2);
          }
          // Tiny black-outlined arrow glyph in the centre of each primary
          // cell pointing AWAY from the boat — visual cue that "your guys
          // step off here". Direction is the side of the river the cell
          // sits on relative to the ship anchor row.
          ctx.fillStyle = '#1a1a1a';
          for (const k of primary) {
            const x = k % MAP_WIDTH;
            const y = Math.floor(k / MAP_WIDTH);
            const cx = x * cellSize + cellSize / 2;
            const cy = y * cellSize + cellSize / 2;
            const dirY = y < selectedBoat.pos.y ? -1 : 1;
            const r = Math.max(2, cellSize * 0.18);
            ctx.beginPath();
            ctx.moveTo(cx - r, cy - dirY * r * 0.3);
            ctx.lineTo(cx + r, cy - dirY * r * 0.3);
            ctx.lineTo(cx, cy + dirY * r);
            ctx.closePath();
            ctx.fill();
          }
        }
      }

      // Permanent dock markers — small anchor pips on shore cells next
      // to ANY friendly long-ship (selected or not). Helps the player
      // see at a glance where their soldiers can step into a boat.
      ctx.fillStyle = 'rgba(255, 220, 80, 0.55)';
      ctx.strokeStyle = 'rgba(20, 20, 20, 0.55)';
      ctx.lineWidth = 0.5;
      const pipR = Math.max(1.2, cellSize * 0.10);
      const seen = new Set<number>();
      for (const boat of Object.values(game.boats)) {
        if (boat.playerId !== viewer) continue;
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
              if (fog[k] === 0) continue;
              const dt = game.board[ny][nx].terrain;
              if (dt !== 'land' && dt !== 'bridge') continue;
              seen.add(k);
              // Tiny anchor pip in the corner closest to the boat.
              const cx = nx * cellSize + cellSize / 2;
              const cy = ny * cellSize + cellSize / 2;
              ctx.beginPath();
              ctx.arc(cx, cy, pipR, 0, Math.PI * 2);
              ctx.fill();
              ctx.stroke();
            }
          }
        }
      }

      // Hover
      if (hoveredCell) {
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.8)';
        ctx.lineWidth = 2;
        ctx.strokeRect(hoveredCell.x * cellSize, hoveredCell.y * cellSize, cellSize, cellSize);
      }

      // Particles
      for (let i = visuals.particles.length - 1; i >= 0; i--) {
        const p = visuals.particles[i];
        const age = time - p.startedAt;
        if (age > 500) {
          visuals.particles.splice(i, 1);
          continue;
        }
        if (!isHitStop) {
          p.x += p.vx;
          p.y += p.vy;
          p.vy += 0.1;
          p.vx *= 0.95;
        }
        const alpha = 1 - (age / 500);
        ctx.globalAlpha = alpha;
        ctx.fillStyle = p.color;
        ctx.fillRect(p.x - 2, p.y - 2, 4, 4);
        ctx.globalAlpha = 1;
      }

      // Popups
      for (let i = visuals.popups.length - 1; i >= 0; i--) {
        const p = visuals.popups[i];
        const age = time - p.startedAt;
        if (age > 600) {
          visuals.popups.splice(i, 1);
          continue;
        }

        let py = p.y;
        if (!isHitStop) py -= (age / 600) * 20;

        const alpha = 1 - (age / 600);
        ctx.globalAlpha = alpha;
        ctx.fillStyle = p.color;
        ctx.font = `bold ${cellSize * 0.8}px sans-serif`;
        ctx.textAlign = 'center';
        ctx.strokeStyle = 'black';
        ctx.lineWidth = 2;
        ctx.strokeText(p.text, p.x, py);
        ctx.fillText(p.text, p.x, py);
        ctx.globalAlpha = 1;
      }

      // Marquee rectangle for shift+drag multi-select. Drawn in the same
      // panned/scaled transform as the rest of the board so the rect lines
      // up cleanly with map cells.
      if (marqueeRect) {
        const minX = Math.min(marqueeRect.ax, marqueeRect.bx);
        const minY = Math.min(marqueeRect.ay, marqueeRect.by);
        const maxX = Math.max(marqueeRect.ax, marqueeRect.bx);
        const maxY = Math.max(marqueeRect.ay, marqueeRect.by);
        const rx = minX * cellSize;
        const ry = minY * cellSize;
        const rw = (maxX - minX + 1) * cellSize;
        const rh = (maxY - minY + 1) * cellSize;
        ctx.save();
        ctx.fillStyle = 'rgba(180,230,255,0.12)';
        ctx.strokeStyle = 'rgba(180,230,255,0.9)';
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 2]);
        ctx.fillRect(rx, ry, rw, rh);
        ctx.strokeRect(rx + 0.5, ry + 0.5, rw - 1, rh - 1);
        ctx.restore();
      }

      ctx.restore();
      animFrame = requestAnimationFrame(render);
    };

    animFrame = requestAnimationFrame(render);
    return () => cancelAnimationFrame(animFrame);
  }, [game, selectedUnitId, selectedUnitIds, selectedBoatId, hoveredCell, marqueeRect, containerSize, baseOffsetX, baseOffsetY, effectiveZoom]);

  // Keep the canvas sized to its container so the board is always fullscreen.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      const r = el.getBoundingClientRect();
      setContainerSize(prev => {
        const w = Math.max(1, Math.floor(r.width));
        const h = Math.max(1, Math.floor(r.height));
        if (prev.w === w && prev.h === h) return prev;
        return { w, h };
      });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const handleInteract = () => {
    audio.init();
  };

  const getCellCoords = (mx: number, my: number) => {
    const x = Math.floor((mx - baseOffsetX) / (cellSize * effectiveZoom));
    const y = Math.floor((my - baseOffsetY) / (cellSize * effectiveZoom));
    return { x, y };
  };

  const handlePointerDown = (e: React.PointerEvent) => {
    handleInteract();
    if (e.button === 1) {
      // Middle-mouse: start a drag-pan.
      dragRef.current = { active: true, lastX: e.clientX, lastY: e.clientY };
      (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
      e.preventDefault();
      return;
    }
    if (e.button === 2) return; // Ignore right clicks.

    const rect = canvasRef.current!.getBoundingClientRect();
    // Normalize to canvas-internal pixels in case the canvas is CSS-scaled
    // by an ancestor (e.g. workspace iframe transform). rect.width/height
    // are the visually-scaled size; containerSize is the canvas pixel size.
    const sx = containerSize.w / rect.width;
    const sy = containerSize.h / rect.height;
    const mx = (e.clientX - rect.left) * sx;
    const my = (e.clientY - rect.top) * sy;
    const cell = getCellCoords(mx, my);

    if (cell.x < 0 || cell.x >= MAP_WIDTH || cell.y < 0 || cell.y >= MAP_HEIGHT) return;

    // Shift+left starts a marquee multi-select. We arm the marquee here
    // and only commit (or fall back to single-piece shift-click) on
    // pointerup, so the user can decide between a quick click and a drag.
    if (e.shiftKey) {
      const initial = { ax: cell.x, ay: cell.y, bx: cell.x, by: cell.y };
      marqueeRef.current = { active: true, startCell: cell, rect: initial };
      setMarqueeRect(initial);
      (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
      return;
    }

    const fog = viewer === 'p1' ? game.fogP1 : game.fogP2;
    const fv = fog[posKey(cell.x, cell.y)];

    const clickedUnit = unitAt(game, cell.x, cell.y);
    const clickedBoat = boatAt(game, cell.x, cell.y);

    // Enemy pieces hiding in fog are invisible — clicking their cell is a "move into fog" instead.
    const visibleClickedUnit = clickedUnit && (clickedUnit.playerId === viewer || fv >= 2) ? clickedUnit : null;
    const visibleClickedBoat = clickedBoat && (clickedBoat.playerId === viewer || fv >= 2) ? clickedBoat : null;
    const selectedUnit = selectedUnitId ? game.units[selectedUnitId] : null;
    const selectedBoat = selectedBoatId ? game.boats[selectedBoatId] : null;

    // (Shift+click is intercepted earlier in handlePointerDown — it starts
    // a marquee multi-select that may either commit a group or fall back
    // to a single-piece select on a quick click. See the marqueeRef block.)

    if (visibleClickedUnit) {
      if (visibleClickedUnit.playerId === viewer) {
        selectUnit(visibleClickedUnit.id);
      } else {
        if (selectedUnit && selectedUnit.playerId === viewer) {
          attack(visibleClickedUnit.id);
        } else if (selectedBoat && selectedBoat.playerId === viewer && selectedBoat.passengers.length > 0) {
          // Boat-as-attacker: engine picks the passenger with the most
          // attacks remaining and uses their range/stats.
          boatAttackUnit(visibleClickedUnit.id);
        }
      }
    } else if (visibleClickedBoat && visibleClickedBoat.playerId === viewer) {
      // Boarding shortcut: any selected non-passenger unit clicks your boat to board.
      // moveSelectedTo handles auto-walking to a free adjacent cell first if needed.
      // If boarding isn't possible (out of MP, no path, etc.), fall back to selecting
      // the boat so the player still gets useful feedback.
      if (selectedUnit && selectedUnit.playerId === viewer && !selectedUnit.inBoat) {
        const boarded = moveSelectedTo(cell);
        if (!boarded) selectBoat(visibleClickedBoat.id);
      } else {
        selectBoat(visibleClickedBoat.id);
      }
    } else if (visibleClickedBoat && visibleClickedBoat.playerId !== viewer) {
      // Enemy boat in plain sight — soldier with attack budget can sink it.
      if (selectedUnit && selectedUnit.playerId === viewer && !selectedUnit.inBoat) {
        attackBoat(visibleClickedBoat.id);
      } else if (selectedBoat && selectedBoat.playerId === viewer && selectedBoat.passengers.length > 0) {
        boatAttackBoat(visibleClickedBoat.id);
      }
    } else {
      // Empty/unknown cell — selected unit(s) or boat may move into it (including fog).
      if (selectedUnitIds.length >= 2) {
        // Group march: each unit pays its own MP and aims for an offset
        // around the click that preserves the formation.
        moveSelectedGroupTo(cell);
      } else if (selectedUnit) {
        moveSelectedTo(cell);
      } else if (selectedBoat) {
        // Land/bridge click with passengers: try to disembark + walk in one motion.
        // If disembark isn't possible (no path within MP), fall through to sailing.
        const terrain = game.board[cell.y]?.[cell.x]?.terrain;
        const isLandLike = terrain === 'land' || terrain === 'bridge';
        if (isLandLike && selectedBoat.passengers.length > 0) {
          const dropped = disembarkAt(cell);
          if (!dropped) moveBoatTo(cell);
        } else {
          moveBoatTo(cell);
        }
      } else {
        selectUnit(null);
        selectBoat(null);
      }
    }
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (dragRef.current.active) {
      const dx = e.clientX - dragRef.current.lastX;
      const dy = e.clientY - dragRef.current.lastY;
      dragRef.current.lastX = e.clientX;
      dragRef.current.lastY = e.clientY;
      setPan(p => ({ x: p.x + dx, y: p.y + dy }));
      return;
    }
    const rect = canvasRef.current!.getBoundingClientRect();
    const sx = containerSize.w / rect.width;
    const sy = containerSize.h / rect.height;
    const mx = (e.clientX - rect.left) * sx;
    const my = (e.clientY - rect.top) * sy;
    const cell = getCellCoords(mx, my);

    // While shift-dragging a marquee, expand the rect to follow the cursor
    // (clamped into the map). Hover is suppressed to avoid distracting
    // tooltips during a drag-select.
    if (marqueeRef.current.active && marqueeRef.current.startCell) {
      const cx = Math.max(0, Math.min(MAP_WIDTH - 1, cell.x));
      const cy = Math.max(0, Math.min(MAP_HEIGHT - 1, cell.y));
      const start = marqueeRef.current.startCell;
      const next = { ax: start.x, ay: start.y, bx: cx, by: cy };
      marqueeRef.current.rect = next;
      setMarqueeRect(next);
      return;
    }

    if (cell.x >= 0 && cell.x < MAP_WIDTH && cell.y >= 0 && cell.y < MAP_HEIGHT) {
      setHovered(cell);
    } else {
      setHovered(null);
    }
  };

  // Finalize a shift-drag marquee selection: pick every friendly unit
  // whose tile lies inside the rect. If the user didn't actually drag
  // (start cell == end cell), fall back to the old "shift-click selects
  // one piece" behavior so quick-taps still feel right.
  const commitMarquee = () => {
    // Read from the ref, not React state — pointer-up can fire before the
    // last `setMarqueeRect` from pointermove has flushed, which would
    // otherwise commit a stale (or merely the start-cell) rectangle.
    const liveRect = marqueeRef.current.rect;
    if (!marqueeRef.current.active || !liveRect) {
      marqueeRef.current = { active: false, startCell: null, rect: null };
      setMarqueeRect(null);
      return;
    }
    const { ax, ay, bx, by } = liveRect;
    const minX = Math.min(ax, bx);
    const minY = Math.min(ay, by);
    const maxX = Math.max(ax, bx);
    const maxY = Math.max(ay, by);
    const isPoint = minX === maxX && minY === maxY;

    if (isPoint) {
      // Treat as a shift-click on the start cell — fog rules match the
      // plain click handler so hidden enemies aren't accidentally selected.
      const fog = viewer === 'p1' ? game.fogP1 : game.fogP2;
      const fv = fog[posKey(minX, minY)];
      const u = unitAt(game, minX, minY);
      const b = boatAt(game, minX, minY);
      const visU = u && (u.playerId === viewer || fv >= 2) ? u : null;
      const visB = b && (b.playerId === viewer || fv >= 2) ? b : null;
      if (visU && visU.playerId === viewer) {
        selectUnit(visU.id);
      } else if (visB && visB.playerId === viewer) {
        selectBoat(visB.id);
      } else {
        selectUnit(null);
        selectBoat(null);
      }
    } else {
      // Box-select all of the viewer's non-boarded units inside the rect.
      const ids: string[] = [];
      for (const u of Object.values(game.units)) {
        if (u.playerId !== viewer) continue;
        if (u.inBoat) continue;
        if (u.pos.x < minX || u.pos.x > maxX) continue;
        if (u.pos.y < minY || u.pos.y > maxY) continue;
        ids.push(u.id);
      }
      if (ids.length > 0) {
        selectMultipleUnits(ids);
      }
    }
    marqueeRef.current = { active: false, startCell: null, rect: null };
    setMarqueeRect(null);
  };

  const cancelMarquee = () => {
    marqueeRef.current = { active: false, startCell: null, rect: null };
    setMarqueeRect(null);
  };

  return (
    <div ref={containerRef} className="absolute inset-0 overflow-hidden">
      <canvas
        ref={canvasRef}
        width={containerSize.w}
        height={containerSize.h}
        className="block cursor-crosshair"
        style={{ width: containerSize.w, height: containerSize.h }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={() => { dragRef.current.active = false; commitMarquee(); }}
        onPointerCancel={() => { dragRef.current.active = false; cancelMarquee(); }}
        onPointerLeave={() => { dragRef.current.active = false; cancelMarquee(); setHovered(null); }}
        onContextMenu={e => e.preventDefault()}
      />
    </div>
  );
}
