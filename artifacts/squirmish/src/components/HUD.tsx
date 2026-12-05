import React from 'react';
import { useGameStore } from '../game/store';
import { Button } from './ui/button';
import { Progress } from './ui/progress';
import { Shield, ShieldAlert, Swords, Anchor } from 'lucide-react';
import { audio } from '../game/audio';
import { UNIT_STATS } from '../game/types';

export default function HUD() {
  const game = useGameStore(s => s.game);
  const selectedUnitId = useGameStore(s => s.selectedUnitId);
  const selectedBoatId = useGameStore(s => s.selectedBoatId);
  const leaveGame = useGameStore(s => s.leaveGame);
  const net = useGameStore(s => s.net);

  // Simultaneous play with feedback-refill: each player has their own MP
  // budget. Spending K MP refunds K to the opponent (capped at 50), so an
  // active opponent keeps your budget topped up. The turn only advances
  // when BOTH players have explicitly passed (clicked "End Turn").
  const mySlot = net?.slot ?? 'p1';
  const oppSlot: 'p1' | 'p2' = mySlot === 'p1' ? 'p2' : 'p1';
  const myMp = game.movePoints[mySlot];
  const oppMp = game.movePoints[oppSlot];
  const canAct = myMp > 0;
  void canAct;

  const selectedUnit = selectedUnitId ? game.units[selectedUnitId] : null;
  const selectedBoat = selectedBoatId ? game.boats[selectedBoatId] : null;

  const myName = mySlot === 'p1' ? game.settings.p1Name : game.settings.p2Name;
  const oppName = oppSlot === 'p1' ? game.settings.p1Name : game.settings.p2Name;
  const isP1 = mySlot === 'p1';
  const playerColorClass = isP1 ? 'bg-primary text-primary-foreground' : 'bg-secondary text-secondary-foreground';

  const handleInteract = () => {
    audio.init();
  };

  const handleHover = () => {
    audio.playHoverTick();
  };

  return (
    <div className="flex flex-col gap-4 p-4 h-full w-full max-w-sm bg-card border-l border-border font-sans" onPointerDown={handleInteract}>
      <div className={`p-4 rounded shadow-sm text-center font-bold text-2xl uppercase tracking-widest ${playerColorClass}`}>
        {myName}
        <div className="text-xs opacity-80 mt-1">simultaneous play</div>
      </div>

      <div className="flex flex-col gap-2 p-4 bg-background border border-border">
        <div className="text-sm font-bold uppercase tracking-wider text-muted-foreground">Your steps</div>
        <div className="flex items-baseline justify-between">
          <div className={`text-6xl font-bold font-mono tracking-tighter ${myMp < 5 ? 'text-red-500' : myMp < 20 ? 'text-amber-500' : 'text-foreground'}`}>
            {myMp}
          </div>
          <div className="text-xl font-bold text-muted-foreground">/ 50 MP</div>
        </div>
        <Progress value={(myMp / 50) * 100} className="h-4" />
        <div className="flex items-center justify-between text-xs text-muted-foreground mt-1">
          <span>{oppName}'s steps left</span>
          <span className="font-mono font-bold">{oppMp} / 50</span>
        </div>
        {myMp <= 0 && (
          <div className="text-xs font-bold uppercase tracking-wider text-amber-500 text-center mt-1">
            Out of steps — wait for {oppName} to act
          </div>
        )}
        <div className="text-[10px] text-muted-foreground text-center mt-1 italic">
          Each step {oppName} takes refills you — capped at 50.
        </div>
      </div>

      {selectedUnit ? (
        <div className="flex flex-col gap-3 p-4 bg-background border border-border">
          <div className="flex justify-between items-center border-b border-border pb-2">
            <span className="font-bold text-lg uppercase flex items-center gap-2">
              <Shield className="w-5 h-5" /> {selectedUnit.type}
            </span>
            <span className="font-mono bg-muted px-2 py-1 text-xs">
              [{selectedUnit.pos.x}, {selectedUnit.pos.y}]
            </span>
          </div>

          <div className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">Move Cost: {UNIT_STATS[selectedUnit.type].moveCost} MP / step</span>
            <span className="text-muted-foreground">Attack Range: {UNIT_STATS[selectedUnit.type].range}</span>
            {selectedUnit.inBoat && (
              <span className="text-blue-500 font-bold">In Boat (Move adjacent to land to disembark)</span>
            )}

            {selectedUnit.type === 'queen' && (
              <span className="text-muted-foreground flex items-center gap-2 mt-2"><ShieldAlert className="w-4 h-4"/> Cannot attack — protect her</span>
            )}
            {selectedUnit.type === 'king' && (
              <span className={`flex items-center gap-2 font-bold mt-2 ${selectedUnit.hasAttackedEverGame ? 'text-destructive' : 'text-primary'}`}>
                <Swords className="w-4 h-4"/>
                {selectedUnit.hasAttackedEverGame ? 'Royal attack: SPENT' : 'Royal attack: AVAILABLE (5 MP)'}
              </span>
            )}
            {selectedUnit.type !== 'king' && selectedUnit.type !== 'queen' && (
              <span className={`flex items-center gap-2 font-bold mt-2 ${selectedUnit.attacksThisTurn >= 5 ? 'text-muted-foreground' : 'text-primary'}`}>
                <Swords className="w-4 h-4"/>
                {selectedUnit.attacksThisTurn >= 5
                  ? 'No attacks left this turn'
                  : `Attacks left: ${5 - selectedUnit.attacksThisTurn} (5 MP each)`}
              </span>
            )}
          </div>
        </div>
      ) : selectedBoat ? (
        <div className="flex flex-col gap-3 p-4 bg-background border border-border">
          <div className="flex justify-between items-center border-b border-border pb-2">
            <span className="font-bold text-lg uppercase flex items-center gap-2">
              <Anchor className="w-5 h-5" /> Boat
            </span>
            <span className="font-mono bg-muted px-2 py-1 text-xs">
              [{selectedBoat.pos.x}, {selectedBoat.pos.y}]
            </span>
          </div>

          <div className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">Move Cost: 2 MP / step (River only)</span>
            <span className="text-primary font-bold">Passengers: {selectedBoat.passengers.length} / 10</span>
          </div>
        </div>
      ) : (
        <div className="flex-grow p-4 bg-background border border-border flex items-center justify-center text-muted-foreground text-center text-sm border-dashed">
          Select a unit to view details
        </div>
      )}

      <div className="mt-auto flex flex-col gap-2">
        <Button
          variant="outline"
          onClick={leaveGame}
          onMouseEnter={handleHover}
          className="w-full"
        >
          Leave Game
        </Button>
      </div>
    </div>
  );
}
