import React, { useState } from 'react';
import { useGameStore } from '../game/store';
import { loginByName } from '../game/multiplayer';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Swords } from 'lucide-react';

export default function LoginPage() {
  const setSession = useGameStore(s => s.setSession);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) { setErr('Pick a name first'); return; }
    setBusy(true);
    setErr(null);
    try {
      const session = await loginByName(trimmed);
      setSession(session);
    } catch (e) {
      const msg = e instanceof Error ? e.message : '';
      setErr(msg && !msg.startsWith('login failed') ? msg : 'Could not sign in. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen w-screen flex items-center justify-center bg-gradient-to-b from-stone-900 via-stone-800 to-stone-950 text-stone-100">
      <form onSubmit={submit} className="w-full max-w-md mx-4 p-8 rounded-xl bg-stone-900/80 border border-stone-700 shadow-2xl flex flex-col gap-6">
        <div className="flex items-center gap-3">
          <Swords className="w-10 h-10 text-amber-400" />
          <h1 className="text-4xl font-black tracking-widest uppercase">Riverline</h1>
        </div>
        <p className="text-stone-300 text-sm">
          Pick a name to enter the lobby. No password — just a handle other players will see.
        </p>
        <Input
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Your name"
          maxLength={24}
          className="h-12 text-lg bg-stone-800 border-stone-600 text-stone-100"
          data-testid="input-name"
        />
        {err && <div className="text-red-400 text-sm">{err}</div>}
        <Button type="submit" disabled={busy} size="lg" className="h-12 text-lg font-bold uppercase tracking-wider bg-amber-500 text-stone-950 hover:bg-amber-400" data-testid="button-enter">
          {busy ? 'Entering…' : 'Enter Lobby'}
        </Button>
      </form>
    </div>
  );
}
