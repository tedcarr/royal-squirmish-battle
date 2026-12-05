import React from 'react';
import Board from '../components/Board';
import HUD from '../components/HUD';
import MapPicker from '../components/MapPicker';
import { useGameStore } from '../game/store';
import { Button } from '../components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '../components/ui/dialog';
import { Trophy, WifiOff } from 'lucide-react';

function AttackBlockedModal() {
  const message = useGameStore(s => s.attackBlockMessage);
  const dismiss = useGameStore(s => s.dismissAttackBlock);
  return (
    <Dialog open={!!message} onOpenChange={(open) => { if (!open) dismiss(); }}>
      <DialogContent className="sm:max-w-md" data-testid="dialog-attack-blocked">
        <DialogHeader>
          <DialogTitle className="text-2xl text-center" data-testid="text-attack-blocked-message">
            {message}
          </DialogTitle>
        </DialogHeader>
        <DialogFooter>
          <Button onClick={dismiss} className="w-full" data-testid="button-dismiss-attack-blocked">
            Got it
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function describeWinReason(game: ReturnType<typeof useGameStore.getState>['game'], youWon: boolean): string | null {
  const reason = game.winReason;
  if (!reason) return null;
  // Whose royals were affected (always the LOSER's royals).
  const loserPossessive = youWon ? 'his' : 'your';
  if (reason.kind === 'conquest') {
    const royal = reason.royalType === 'king' ? 'king' : 'queen';
    const winnerPossessive = youWon ? 'Your' : 'The enemy';
    return `${winnerPossessive} ${royal} stormed the castle.`;
  }
  if (reason.kind === 'forfeit') {
    return youWon ? 'Your opponent surrendered.' : 'You surrendered.';
  }
  // Slaughter — list royals killed and where.
  const killed = reason.killed;
  if (killed.length === 0) {
    return youWon ? `You wiped out ${loserPossessive} royal line.` : `Your royal line was wiped out.`;
  }
  const verb = youWon ? 'You killed' : 'The enemy killed';
  const allInBoat = killed.every(k => k.inBoat);
  const noneInBoat = killed.every(k => !k.inBoat);
  const royalsList = killed.length === 2
    ? `the king and queen`
    : `the ${killed[0].type}`;
  let where: string;
  if (allInBoat) where = ` in ${loserPossessive} boat`;
  else if (noneInBoat) where = '';
  else {
    const parts = killed.map(k => `the ${k.type}${k.inBoat ? ` in ${loserPossessive} boat` : ' on land'}`);
    return `${verb} ${parts.join(' and ')}.`;
  }
  return `${verb} ${royalsList}${where}.`;
}

function GameOverBanner() {
  const game = useGameStore(s => s.game);
  const net = useGameStore(s => s.net);
  const leaveGame = useGameStore(s => s.leaveGame);
  const youWon = !!(net && game.winner === net.slot);
  const winnerName = game.winner === 'p1' ? game.settings.p1Name : game.settings.p2Name;
  const playerColorClass = youWon ? 'bg-emerald-600 text-stone-50' : 'bg-stone-800 text-stone-100';
  const explanation = describeWinReason(game, youWon);

  return (
    <div className="absolute inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-md">
      <div className={`p-8 md:p-12 rounded-xl shadow-2xl flex flex-col items-center gap-6 max-w-xl w-full ${playerColorClass} border-4 border-amber-400`}>
        <Trophy className="w-24 h-24 mb-2 animate-bounce" />
        <h1 className="text-5xl md:text-7xl font-black tracking-widest text-center uppercase drop-shadow-lg">
          {winnerName}
        </h1>
        <h2 className="text-3xl md:text-4xl font-bold tracking-wider text-center uppercase">
          {youWon ? 'YOU WIN' : 'WINS THE WAR'}
        </h2>
        {explanation && (
          <p
            className="text-lg md:text-xl text-center font-semibold leading-snug px-2"
            data-testid="text-win-reason"
          >
            {explanation}
          </p>
        )}
        <Button
          size="lg"
          onClick={leaveGame}
          className="mt-4 w-full h-16 text-xl font-bold uppercase tracking-widest bg-amber-400 text-stone-950 hover:bg-amber-300"
          data-testid="button-back-to-lobby"
        >
          Back to Lobby
        </Button>
      </div>
    </div>
  );
}

function ConnectingOverlay() {
  return (
    <div className="absolute inset-0 z-50 flex items-center justify-center bg-black/85 backdrop-blur-sm">
      <div className="px-8 py-6 rounded-lg bg-stone-900 border border-stone-700 text-stone-100 flex items-center gap-4">
        <WifiOff className="w-6 h-6 text-amber-400 animate-pulse" />
        <span className="text-lg font-bold tracking-wider uppercase">Reconnecting…</span>
      </div>
    </div>
  );
}

function NotYourTurnRibbon() {
  // Removed: there is no manual "pass" — round advance is purely
  // timer-driven. Players who are out of steps just wait for the
  // opponent's actions to refill them.
  return null;
}

export default function Game() {
  const game = useGameStore(s => s.game);
  const net = useGameStore(s => s.net);
  // No per-move timer anymore — the game is fully continuous. Players
  // act as fast as they can; their MP refills via opponent activity.

  return (
    <div className="flex flex-col md:flex-row h-screen w-screen bg-muted overflow-hidden relative">
      <div className="flex-1 relative overflow-hidden bg-card border-r border-border min-h-0">
        <Board />
        <NotYourTurnRibbon />
      </div>
      <div className="w-full md:w-96 flex-shrink-0 bg-card z-10 shadow-xl relative">
        <HUD />
      </div>

      {game.status === 'game-over' && <GameOverBanner />}
      {/* Pre-game map vote: covers the board (which the server seeded
          with a placeholder map) until either player commits. */}
      {game.mapPickPhase && net && net.status === 'open' && <MapPicker />}
      {net && net.status !== 'open' && game.status !== 'game-over' && <ConnectingOverlay />}
      <AttackBlockedModal />
    </div>
  );
}
