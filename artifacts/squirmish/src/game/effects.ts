import { Position } from './types';

export type Effect =
  | { type: 'popup'; cell: Position; text: string; color: string }
  | { type: 'death'; cell: Position; color: string }
  | { type: 'shake'; magnitude: number; duration: number }
  | { type: 'hitstop'; duration: number }
  | { type: 'pulse'; unitId: string; duration: number };

const listeners = new Set<(e: Effect) => void>();

export const effects = {
  emit(e: Effect) {
    listeners.forEach((l) => l(e));
  },
  on(l: (e: Effect) => void) {
    listeners.add(l);
    return () => listeners.delete(l);
  },
};
