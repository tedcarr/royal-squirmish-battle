import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useGameStore } from "@/game/store";
import LoginPage from "@/pages/LoginPage";
import LobbyPage from "@/pages/LobbyPage";
import WaitingPage from "@/pages/WaitingPage";
import Game from "@/pages/Game";
import { Button } from "@/components/ui/button";

const queryClient = new QueryClient();

function RoomClosedBanner() {
  const reason = useGameStore(s => s.roomClosedReason);
  const dismiss = useGameStore(s => s.dismissRoomClosed);
  if (!reason) return null;
  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/80 backdrop-blur-sm">
      <div className="bg-stone-900 border border-stone-700 text-stone-100 rounded-xl p-8 max-w-md mx-4 flex flex-col gap-4 items-center text-center">
        <h2 className="text-2xl font-black uppercase tracking-wider">Game Ended</h2>
        <p className="text-stone-300">{reason}</p>
        <Button onClick={dismiss} className="bg-amber-400 text-stone-950 hover:bg-amber-300 font-bold uppercase">
          Back to Lobby
        </Button>
      </div>
    </div>
  );
}

function PhaseRouter() {
  const phase = useGameStore(s => s.phase);
  switch (phase) {
    case 'login': return <LoginPage />;
    case 'lobby': return <LobbyPage />;
    case 'waiting': return <WaitingPage />;
    case 'connecting':
    case 'playing':
    case 'roomClosed':
      return <Game />;
  }
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <PhaseRouter />
        <RoomClosedBanner />
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
