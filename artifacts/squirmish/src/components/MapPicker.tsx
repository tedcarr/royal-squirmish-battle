import React, { useState } from 'react';
import { MAPS, type MapTheme } from '@workspace/squirmish-engine';
import { useGameStore } from '../game/store';
import { THEMES, type MapPalette } from '../game/themes';

/**
 * Pre-game map vote. Both players see the same four cards; the FIRST
 * click that reaches the server commits the choice for everyone. The
 * loser of the race just sees the picker disappear and the chosen map
 * load — no error UI needed because the engine guard makes the second
 * click a silent no-op.
 */
export default function MapPicker() {
  const pickMap = useGameStore((s) => s.pickMap);
  const players = useGameStore((s) => s.net?.players ?? null);
  const [chosen, setChosen] = useState<MapTheme | null>(null);

  const onPick = (id: MapTheme) => {
    if (chosen) return;
    // Only lock the local UI if the send actually queued — otherwise a
    // transient socket hiccup would freeze every button until remount.
    if (pickMap(id)) setChosen(id);
  };

  return (
    <div className="absolute inset-0 z-40 flex items-center justify-center bg-stone-950/90 backdrop-blur-sm overflow-auto p-4">
      <div className="max-w-5xl w-full flex flex-col items-center gap-6">
        <div className="text-center">
          <h1 className="text-3xl md:text-4xl font-black tracking-widest uppercase text-amber-300 drop-shadow">
            Choose Your Battlefield
          </h1>
          <p className="mt-2 text-stone-300 text-sm md:text-base">
            {players
              ? `${players.p1.name} vs ${players.p2.name} — first click locks the map.`
              : 'First click locks the map for both players.'}
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 w-full">
          {MAPS.map((m) => {
            const pal = THEMES[m.id];
            const isChosen = chosen === m.id;
            const isDisabled = !!chosen && !isChosen;
            return (
              <button
                key={m.id}
                type="button"
                disabled={!!chosen}
                onClick={() => onPick(m.id)}
                data-testid={`button-pick-map-${m.id}`}
                className={[
                  'group relative rounded-xl overflow-hidden border-2 transition-all text-left',
                  'focus:outline-none focus:ring-2 focus:ring-amber-300',
                  isChosen
                    ? 'border-amber-300 scale-[1.02] shadow-2xl shadow-amber-300/30'
                    : isDisabled
                    ? 'border-stone-700 opacity-40 cursor-not-allowed'
                    : 'border-stone-700 hover:border-amber-300 hover:scale-[1.02] cursor-pointer',
                ].join(' ')}
              >
                <MapThumbnail palette={pal} />
                <div className="p-3 bg-stone-900/95">
                  <div className="text-lg font-black tracking-wider uppercase text-stone-100">
                    {m.name}
                  </div>
                  <div className="text-xs text-amber-400/80 uppercase tracking-widest mt-0.5">
                    {pal.accentText}
                  </div>
                  <div className="text-sm text-stone-400 mt-1.5 leading-snug">
                    {m.blurb}
                  </div>
                </div>
                {isChosen && (
                  <div className="absolute top-2 right-2 px-2 py-1 rounded bg-amber-300 text-stone-950 text-xs font-bold uppercase tracking-wider">
                    Locked in
                  </div>
                )}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/**
 * Tiny canvas-free thumbnail that previews the map's palette: top half is
 * the "land" tone, bottom half the "water" tone, with a castle silhouette
 * and a sail to hint at the boat colour. Pure CSS so it costs nothing.
 */
function MapThumbnail({ palette }: { palette: MapPalette }) {
  return (
    <div className="relative h-36 w-full overflow-hidden">
      {/* land top */}
      <div
        className="absolute inset-x-0 top-0 h-2/3"
        style={{ background: `linear-gradient(180deg, ${palette.cardSky}, ${palette.cardGround})` }}
      />
      {/* river band */}
      <div
        className="absolute inset-x-0"
        style={{
          top: '38%',
          height: '24%',
          background: `linear-gradient(180deg, ${palette.river0}, ${palette.river1})`,
          boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.18), inset 0 -1px 0 rgba(0,0,0,0.35)',
        }}
      />
      {/* land bottom */}
      <div
        className="absolute inset-x-0 bottom-0 h-2/5"
        style={{ background: `linear-gradient(180deg, ${palette.cardGround}, ${palette.cardSky})` }}
      />
      {/* castle silhouette */}
      <div
        className="absolute left-1/2 -translate-x-1/2 top-2 w-20 h-6 rounded-sm"
        style={{
          background: palette.castleStone,
          boxShadow: `inset 0 -2px 0 ${palette.castleStoneDark}, inset 0 1px 0 ${palette.castleStoneLight}`,
        }}
      />
      {/* boat sail in the middle of the river */}
      <div
        className="absolute left-1/2 -translate-x-1/2 w-10 h-4"
        style={{
          top: '46%',
          background: palette.boatHull,
          borderTop: `2px solid ${palette.boatPlankLight}`,
          boxShadow: `0 -6px 0 ${palette.cardSky}`,
          borderRadius: 2,
        }}
      />
    </div>
  );
}
