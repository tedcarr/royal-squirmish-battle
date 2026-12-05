import type {
  ActionRequest,
  ClientEvent,
  PlayerId,
  Position,
  WireGameState,
} from '@workspace/squirmish-engine';

// API base path: in dev and prod the global proxy routes /api to the api-server.
const API = '/api';

export interface SessionInfo {
  token: string;
  userId: string;
  name: string;
}

export interface LobbyGameSummary {
  id: string;
  hostUserId: string;
  hostName: string;
  createdAt: number;
}

export interface PlayersInfo {
  p1: { userId: string; name: string };
  p2: { userId: string; name: string };
}

export interface SnapshotMessage {
  type: 'snapshot';
  game: WireGameState;
  players: PlayersInfo;
  events: ClientEvent[];
  lastPath?: { unitId: string; path: Position[] };
}

export interface RoomClosedMessage {
  type: 'roomClosed';
  reason: string;
}

export type ServerMessage = SnapshotMessage | RoomClosedMessage;

const SESSION_KEY = 'squirmish.session.v1';

export function loadSession(): SessionInfo | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as SessionInfo;
  } catch {
    return null;
  }
}

export function saveSession(s: SessionInfo) {
  try { localStorage.setItem(SESSION_KEY, JSON.stringify(s)); } catch { /* ignore */ }
}

export function clearStoredSession() {
  try { localStorage.removeItem(SESSION_KEY); } catch { /* ignore */ }
}

function authHeaders(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
}

export async function loginByName(name: string): Promise<SessionInfo> {
  const res = await fetch(`${API}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
  if (!res.ok) {
    let msg = `login failed: ${res.status}`;
    try {
      const body = await res.json();
      if (body && typeof body.error === 'string') msg = body.error;
    } catch {}
    const err = new Error(msg) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return await res.json();
}

export async function fetchLobby(token: string): Promise<LobbyGameSummary[]> {
  const res = await fetch(`${API}/lobby/games`, { headers: authHeaders(token) });
  if (res.status === 401) throw new Error('unauthorized');
  if (!res.ok) throw new Error(`lobby fetch failed: ${res.status}`);
  const data = await res.json();
  return data.games as LobbyGameSummary[];
}

export type CreateGameResult =
  | { kind: 'waiting'; gameId: string }
  | { kind: 'active'; gameId: string; slot: PlayerId };

export async function createGame(token: string): Promise<CreateGameResult> {
  const res = await fetch(`${API}/lobby/games`, { method: 'POST', headers: authHeaders(token) });
  if (!res.ok) throw new Error(`createGame failed: ${res.status}`);
  return await res.json();
}

export type CpuDifficulty = 'easy' | 'medium' | 'hard';

export async function createCpuGame(
  token: string,
  difficulty: CpuDifficulty,
): Promise<{ kind: 'active'; gameId: string; slot: PlayerId }> {
  const res = await fetch(`${API}/lobby/games/cpu`, {
    method: 'POST',
    headers: authHeaders(token),
    body: JSON.stringify({ difficulty }),
  });
  if (!res.ok) throw new Error(`createCpuGame failed: ${res.status}`);
  return await res.json();
}

export async function joinGame(token: string, gameId: string): Promise<{ kind: 'active'; gameId: string; slot: PlayerId }> {
  const res = await fetch(`${API}/lobby/games/${encodeURIComponent(gameId)}/join`, {
    method: 'POST', headers: authHeaders(token),
  });
  if (!res.ok) throw new Error(`joinGame failed: ${res.status}`);
  return await res.json();
}

export async function cancelGame(token: string, gameId: string): Promise<void> {
  await fetch(`${API}/lobby/games/${encodeURIComponent(gameId)}`, { method: 'DELETE', headers: authHeaders(token) });
}

/**
 * Forfeit / leave whichever active game the current user is in. We give the
 * server a short window to acknowledge so the lobby's "resume my active game"
 * check on the next page doesn't race against the destroy. If the request
 * never lands, the abandon timer cleans the room up server-side anyway.
 */
export async function leaveActiveGame(token: string): Promise<void> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 2000);
  try {
    await fetch(`${API}/lobby/me/leave`, {
      method: 'POST',
      headers: authHeaders(token),
      signal: ctrl.signal,
    });
  } catch {
    /* ignore — best effort */
  } finally {
    clearTimeout(t);
  }
}

export type MyGameResult =
  | { kind: 'none' }
  | { kind: 'waiting'; gameId: string }
  | { kind: 'active'; gameId: string; slot: PlayerId };

export async function fetchMyGame(token: string): Promise<MyGameResult> {
  const res = await fetch(`${API}/lobby/me/game`, { headers: authHeaders(token) });
  if (!res.ok) return { kind: 'none' };
  return await res.json();
}

/**
 * Thin WebSocket client. Created when entering a game; reconnects on close
 * until told to dispose.
 */
export class GameSocket {
  private ws: WebSocket | null = null;
  private disposed = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly token: string,
    private readonly gameId: string,
    private readonly callbacks: {
      onMessage: (msg: ServerMessage) => void;
      onStatus: (status: 'connecting' | 'open' | 'closed') => void;
    },
  ) {
    this.connect();
  }

  private wsUrl(): string {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = new URL(`${proto}//${location.host}${API}/ws`);
    url.searchParams.set('token', this.token);
    url.searchParams.set('gameId', this.gameId);
    return url.toString();
  }

  private connect() {
    if (this.disposed) return;
    this.callbacks.onStatus('connecting');
    const ws = new WebSocket(this.wsUrl());
    this.ws = ws;
    ws.onopen = () => {
      this.callbacks.onStatus('open');
    };
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : '');
        this.callbacks.onMessage(msg);
      } catch {
        /* ignore */
      }
    };
    ws.onclose = () => {
      this.ws = null;
      this.callbacks.onStatus('closed');
      if (!this.disposed) {
        this.reconnectTimer = setTimeout(() => this.connect(), 1000);
      }
    };
    ws.onerror = () => { /* close handler covers it */ };
  }

  send(action: ActionRequest) {
    const ws = this.ws;
    if (!ws || ws.readyState !== ws.OPEN) return false;
    ws.send(JSON.stringify({ type: 'action', action }));
    return true;
  }

  dispose() {
    this.disposed = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    if (this.ws) {
      try { this.ws.close(); } catch { /* ignore */ }
    }
    this.ws = null;
  }
}
