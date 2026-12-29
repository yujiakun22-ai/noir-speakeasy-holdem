import { Suspense, type JSX } from 'react';
import { Canvas } from '@react-three/fiber';
import * as THREE from 'three';
import { CommunityBoard } from './CommunityBoard';
import { FirstPersonRig } from './FirstPersonRig';
import { InteractiveChipsAndFelt } from './InteractiveChipsAndFelt';
import { NoirAvatars } from './NoirAvatars';
import { PeekableHoleCards } from './PeekableHoleCards';
import { PerfMonitor, PerfMonitorOverlay } from './PerfMonitor';
import { SpeakeasyEnvironment } from './SpeakeasyEnvironment';
import { SPECTATOR_CAMERA_POSE } from './tableGeometry';

/**
 * Primary First-Person Web 3D Speakeasy Scene Canvas mounted full-viewport behind the Noir HUD.
 */
export function SpeakeasyCanvas(): JSX.Element {
  return (
    <div className="relative h-full w-full select-none overflow-hidden bg-[#09070a]">
      <Canvas
        shadows
        dpr={[1, 1.75]}
        camera={{
          fov: 58,
          near: 0.04,
          far: 26,
          position: [
            SPECTATOR_CAMERA_POSE.eyePos[0],
            SPECTATOR_CAMERA_POSE.eyePos[1],
            SPECTATOR_CAMERA_POSE.eyePos[2],
          ],
        }}
        gl={{
          antialias: true,
          powerPreference: 'high-performance',
          toneMapping: THREE.ACESFilmicToneMapping,
          toneMappingExposure: 1.1,
        }}
        onContextMenu={(e) => e.preventDefault()}
      >
        <color attach="background" args={['#09070a']} />
        <fog attach="fog" args={['#09070a', 4.6, 11.2]} />

        <Suspense fallback={null}>
          <FirstPersonRig />
          <SpeakeasyEnvironment />
          <CommunityBoard />
          <InteractiveChipsAndFelt />
          <PeekableHoleCards />
          <NoirAvatars />
          <PerfMonitor />
        </Suspense>
      </Canvas>
      <PerfMonitorOverlay />
    </div>
  );
}
