import React from 'react';
import { SpeakeasyCanvas } from './scene/SpeakeasyCanvas';
import { useGameStore } from './store/useGameStore';
import { DualTrackActionHud } from './ui/DualTrackActionHud';
import { HighlightsOverlay } from './ui/HighlightsOverlay';
import { HostAndLedgerDrawer } from './ui/HostAndLedgerDrawer';
import { LobbyScreen } from './ui/LobbyScreen';
import { TopBar } from './ui/TopBar';

export const App: React.FC = () => {
  const roomState = useGameStore((s) => s.roomState);
  const connectionStatus = useGameStore((s) => s.connectionStatus);

  const isInRoom = roomState !== null;

  if (!isInRoom) {
    return (
      <>
        <LobbyScreen />
        {connectionStatus === 'connecting' && (
          <div className="pointer-events-none fixed bottom-4 right-4 z-50 rounded-xl border border-noir-gold/50 bg-noir-panel/95 px-4 py-2 text-xs text-noir-goldLight shadow-xl backdrop-blur-md">
            ✦ 正在连接地下私密牌桌…
          </div>
        )}
      </>
    );
  }

  return (
    <div
      className="relative h-screen w-screen overflow-hidden bg-noir-bg select-none"
      onContextMenu={(e) => e.preventDefault()}
    >
      {/* Full-Viewport First-Person 3D Speakeasy Scene (@scene3d) */}
      <div className="fixed inset-0 z-0">
        <SpeakeasyCanvas />
      </div>

      {/* 2D Noir Black-Gold HUD Overlay (pointer-events-none root so 3D table gestures pass right through) */}
      <div className="pointer-events-none fixed inset-0 z-10 flex flex-col justify-between">
        <TopBar />
        <HighlightsOverlay />
        <HostAndLedgerDrawer />
        <DualTrackActionHud />
      </div>
    </div>
  );
};

export default App;
