import { useEffect, useRef, type JSX } from 'react';
import { createPortal } from 'react-dom';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { useGameStore } from '../store/useGameStore';

interface PerfDomBridge {
  fpsEl: HTMLSpanElement | null;
  callsEl: HTMLSpanElement | null;
  trisEl: HTMLSpanElement | null;
  lightsEl: HTMLSpanElement | null;
  lastFps: number;
  lastCalls: number;
  lastTriangles: number;
  lastLights: number;
}

const perfDomBridge: PerfDomBridge = {
  fpsEl: null,
  callsEl: null,
  trisEl: null,
  lightsEl: null,
  lastFps: 60,
  lastCalls: 0,
  lastTriangles: 0,
  lastLights: 2,
};

function syncPerfDomNodes(): void {
  if (perfDomBridge.fpsEl) {
    const fps = perfDomBridge.lastFps;
    perfDomBridge.fpsEl.textContent = String(fps);
    perfDomBridge.fpsEl.style.color =
      fps >= 55 ? '#6ee7b7' : fps >= 40 ? '#fcd34d' : '#fca5a5';
  }
  if (perfDomBridge.callsEl) {
    perfDomBridge.callsEl.textContent = String(perfDomBridge.lastCalls);
  }
  if (perfDomBridge.trisEl) {
    perfDomBridge.trisEl.textContent = perfDomBridge.lastTriangles.toLocaleString();
  }
  if (perfDomBridge.lightsEl) {
    perfDomBridge.lightsEl.textContent = `${perfDomBridge.lastLights} / 2`;
  }
}

/**
 * Renderless R3F `useFrame` sampler mounted inside `<Canvas>`.
 * Samples live FPS, Draw Calls (`gl.info.render.calls`), Triangles (`gl.info.render.triangles`),
 * and active scene Light count at 4 Hz with zero React state re-renders.
 */
export function PerfMonitor(): null {
  const showPerfHud = useGameStore((s) => s.showPerfHud);
  const { gl, scene } = useThree();

  const statsRef = useRef({
    frames: 0,
    elapsed: 0,
  });

  useFrame((_, rawDelta) => {
    const st = statsRef.current;
    st.frames += 1;
    st.elapsed += rawDelta;

    if (st.elapsed >= 0.25) {
      perfDomBridge.lastFps = Math.round(st.frames / st.elapsed);
      st.frames = 0;
      st.elapsed = 0;

      perfDomBridge.lastCalls = gl.info.render.calls;
      perfDomBridge.lastTriangles = gl.info.render.triangles;

      let lightCount = 0;
      scene.traverse((obj) => {
        if ((obj as THREE.Light).isLight) {
          lightCount += 1;
        }
      });
      perfDomBridge.lastLights = lightCount;

      if (showPerfHud) {
        syncPerfDomNodes();
      }
    }
  });

  return null;
}

/**
 * Viewport-pinned DOM Performance HUD rendered via `react-dom` `createPortal(..., document.body)`
 * outside R3F's `<Canvas>` CSS 3D transform tree so `fixed right-4 top-24` is never clipped.
 */
export function PerfMonitorOverlay(): JSX.Element | null {
  const showPerfHud = useGameStore((s) => s.showPerfHud);

  useEffect(() => {
    if (showPerfHud) {
      syncPerfDomNodes();
    }
  }, [showPerfHud]);

  if (!showPerfHud || typeof document === 'undefined') return null;

  return createPortal(
    <div className="pointer-events-none select-none fixed right-4 top-24 z-30 min-w-[186px] rounded-lg border border-amber-400/45 bg-zinc-950/92 px-3 py-2 font-mono text-[11px] text-amber-100 shadow-2xl backdrop-blur-md">
      <div className="mb-1 flex items-center justify-between border-b border-amber-500/25 pb-1 text-[10px] font-bold uppercase tracking-widest text-amber-300">
        <span>3D Perf HUD</span>
        <span className="text-zinc-400">[F3]</span>
      </div>
      <div className="flex justify-between py-0.5">
        <span className="text-zinc-400">FPS:</span>
        <span
          ref={(el) => {
            perfDomBridge.fpsEl = el;
          }}
          className="font-bold text-emerald-300"
        >
          {perfDomBridge.lastFps}
        </span>
      </div>
      <div className="flex justify-between py-0.5">
        <span className="text-zinc-400">Draw Calls:</span>
        <span
          ref={(el) => {
            perfDomBridge.callsEl = el;
          }}
          className="font-semibold text-amber-200"
        >
          {perfDomBridge.lastCalls}
        </span>
      </div>
      <div className="flex justify-between py-0.5">
        <span className="text-zinc-400">Triangles:</span>
        <span
          ref={(el) => {
            perfDomBridge.trisEl = el;
          }}
          className="font-semibold text-amber-200"
        >
          {perfDomBridge.lastTriangles.toLocaleString()}
        </span>
      </div>
      <div className="flex justify-between py-0.5">
        <span className="text-zinc-400">Lights:</span>
        <span
          ref={(el) => {
            perfDomBridge.lightsEl = el;
          }}
          className="font-semibold text-emerald-300"
        >
          {perfDomBridge.lastLights} / 2
        </span>
      </div>
    </div>,
    document.body,
  );
}
