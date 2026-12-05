import React, { useCallback, useEffect } from 'react';
import { useGameStore } from '../game/store';
import { cancelGame, fetchMyGame } from '../game/multiplayer';
import { Button } from '../components/ui/button';
import { Hourglass, X } from 'lucide-react';

export default function WaitingPage() {
  const session = useGameStore(s => s.session);
  const waitingGameId = useGameStore(s => s.waitingGameId);
  const setWaiting = useGameStore(s => s.setWaiting);
  const enterGame = useGameStore(s => s.enterGame);

  const tick = useCallback(async () => {
    if (!session) return;
    const r = await fetchMyGame(session.token);
    if (r.kind === 'active') enterGame(r.gameId, r.slot);
    else if (r.kind === 'none') setWaiting(null);
  }, [session, enterGame, setWaiting]);

  useEffect(() => {
    tick();
    const t = setInterval(tick, 1500);
    return () => clearInterval(t);
  }, [tick]);

  const onCancel = async () => {
    if (!session || !waitingGameId) { setWaiting(null); return; }
    await cancelGame(session.token, waitingGameId);
    setWaiting(null);
  };

  return (
    <div className="min-h-screen w-screen bg-gradient-to-b from-stone-900 via-stone-800 to-stone-950 text-stone-100 flex items-center justify-center">
      <div className="max-w-md w-full mx-4 p-8 rounded-xl bg-stone-900/80 border border-stone-700 shadow-2xl flex flex-col items-center gap-6 text-center">
        <Hourglass className="w-12 h-12 text-amber-400 animate-pulse" />
        <h1 className="text-3xl font-black tracking-widest uppercase">Waiting for opponent</h1>
        <p className="text-stone-300">
          Your game is up in the lobby. As soon as someone joins, the battle begins.
        </p>
        <Button variant="outline" onClick={onCancel} className="border-stone-600 text-stone-100 hover:bg-stone-800" data-testid="button-cancel-waiting">
          <X className="w-4 h-4 mr-1" /> Cancel and return to lobby
        </Button>
      </div>
    </div>
  );
}
