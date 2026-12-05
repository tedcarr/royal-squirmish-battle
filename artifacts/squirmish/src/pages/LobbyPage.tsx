import React, { useCallback, useEffect, useState } from 'react';
import { useGameStore } from '../game/store';
import {
  createCpuGame,
  createGame,
  CpuDifficulty,
  fetchLobby,
  fetchMyGame,
  joinGame,
  LobbyGameSummary,
} from '../game/multiplayer';
import { Button } from '../components/ui/button';
import { Swords, RefreshCw, LogOut, Users, Bot } from 'lucide-react';

export default function LobbyPage() {
  const session = useGameStore(s => s.session);
  const setSession = useGameStore(s => s.setSession);
  const setWaiting = useGameStore(s => s.setWaiting);
  const enterGame = useGameStore(s => s.enterGame);

  const [games, setGames] = useState<LobbyGameSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!session) return;
    setLoading(true);
    setErr(null);
    try {
      // Resume mid-game first if server says we're already in one.
      const mine = await fetchMyGame(session.token);
      if (mine.kind === 'active') {
        enterGame(mine.gameId, mine.slot);
        return;
      }
      if (mine.kind === 'waiting') {
        setWaiting(mine.gameId);
        return;
      }
      const list = await fetchLobby(session.token);
      setGames(list);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg === 'unauthorized') { setSession(null); return; }
      setErr('Could not load lobby');
    } finally {
      setLoading(false);
    }
  }, [session, setSession, setWaiting, enterGame]);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 5000);
    return () => clearInterval(t);
  }, [refresh]);

  if (!session) return null;

  const onCreate = async () => {
    try {
      const r = await createGame(session.token);
      if (r.kind === 'active') enterGame(r.gameId, r.slot);
      else setWaiting(r.gameId);
    } catch {
      setErr('Could not create game');
    }
  };

  const onJoin = async (id: string) => {
    try {
      const r = await joinGame(session.token, id);
      enterGame(r.gameId, r.slot);
    } catch {
      setErr('That game is no longer available');
      refresh();
    }
  };

  const onPlayCpu = async (difficulty: CpuDifficulty) => {
    try {
      const r = await createCpuGame(session.token, difficulty);
      enterGame(r.gameId, r.slot);
    } catch {
      setErr('Could not start a game against the computer');
    }
  };

  return (
    <div className="min-h-screen w-screen bg-gradient-to-b from-stone-900 via-stone-800 to-stone-950 text-stone-100 p-4 md:p-8">
      <div className="max-w-3xl mx-auto flex flex-col gap-6">
        <header className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <Swords className="w-8 h-8 text-amber-400" />
            <h1 className="text-3xl font-black tracking-widest uppercase">Lobby</h1>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-stone-300 text-sm">Signed in as <b className="text-amber-300">{session.name}</b></span>
            <Button variant="outline" size="sm" onClick={() => setSession(null)} className="border-stone-600 text-stone-100 hover:bg-stone-800" data-testid="button-signout">
              <LogOut className="w-4 h-4 mr-1" /> Sign out
            </Button>
          </div>
        </header>

        <div className="flex items-center gap-3">
          <Button onClick={onCreate} size="lg" className="h-14 text-lg font-bold uppercase tracking-wider bg-amber-500 text-stone-950 hover:bg-amber-400 flex-1" data-testid="button-create-game">
            <Swords className="w-5 h-5 mr-2" /> Start a New Game
          </Button>
          <Button variant="outline" onClick={refresh} className="h-14 border-stone-600 text-stone-100 hover:bg-stone-800" disabled={loading} data-testid="button-refresh">
            <RefreshCw className={`w-5 h-5 ${loading ? 'animate-spin' : ''}`} />
          </Button>
        </div>

        {err && <div className="text-red-400 text-sm">{err}</div>}

        <div className="flex flex-col gap-3 rounded-lg border border-stone-700 bg-stone-900/60 p-4">
          <div className="flex items-center gap-2 text-stone-300 text-sm uppercase tracking-wider">
            <Bot className="w-4 h-4" /> Play vs Computer
          </div>
          <div className="grid grid-cols-3 gap-2">
            <Button
              onClick={() => onPlayCpu('easy')}
              className="h-12 bg-emerald-600 text-stone-50 hover:bg-emerald-500 font-bold uppercase tracking-wider"
              data-testid="button-cpu-easy"
            >
              Easy
            </Button>
            <Button
              onClick={() => onPlayCpu('medium')}
              className="h-12 bg-amber-600 text-stone-50 hover:bg-amber-500 font-bold uppercase tracking-wider"
              data-testid="button-cpu-medium"
            >
              Medium
            </Button>
            <Button
              onClick={() => onPlayCpu('hard')}
              className="h-12 bg-red-600 text-stone-50 hover:bg-red-500 font-bold uppercase tracking-wider"
              data-testid="button-cpu-hard"
            >
              Hard
            </Button>
          </div>
        </div>

        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-2 text-stone-300 text-sm uppercase tracking-wider">
            <Users className="w-4 h-4" /> Open Games ({games.length})
          </div>
          {games.length === 0 ? (
            <div className="rounded-lg border border-dashed border-stone-700 p-8 text-center text-stone-400">
              No games waiting. Start one above and someone will join you.
            </div>
          ) : (
            <ul className="flex flex-col gap-2">
              {games.map((g) => (
                <li key={g.id} className="flex items-center justify-between rounded-lg border border-stone-700 bg-stone-900/60 p-4">
                  <div className="flex flex-col">
                    <span className="font-bold text-stone-100">{g.hostName}'s game</span>
                    <span className="text-xs text-stone-400">waiting for opponent</span>
                  </div>
                  <Button onClick={() => onJoin(g.id)} className="bg-emerald-500 text-stone-950 hover:bg-emerald-400 font-bold uppercase tracking-wider" data-testid={`button-join-${g.id}`}>
                    Join
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
