import React, { useId } from 'react';
import type { AvatarConfig } from '@noir-holdem/shared';

export interface NoirSilhouetteSvgProps {
  avatar: AvatarConfig;
  size?: number;
  speaking?: boolean;
  className?: string;
}

const SUIT_PALETTES: Record<
  AvatarConfig['suitColor'],
  { primary: string; lapel: string; accent: string; pinstripe: boolean }
> = {
  charcoal: {
    primary: '#232228',
    lapel: '#151419',
    accent: '#8c2332',
    pinstripe: false,
  },
  burgundy: {
    primary: '#4e1624',
    lapel: '#280b13',
    accent: '#d4af37',
    pinstripe: false,
  },
  navy: {
    primary: '#16243b',
    lapel: '#0d1626',
    accent: '#c5a03f',
    pinstripe: false,
  },
  pinstripe: {
    primary: '#1d1d22',
    lapel: '#111115',
    accent: '#d4af37',
    pinstripe: true,
  },
};

export const NoirSilhouetteSvg: React.FC<NoirSilhouetteSvgProps> = ({
  avatar,
  size = 180,
  speaking = false,
  className = '',
}) => {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const suit = SUIT_PALETTES[avatar.suitColor] ?? SUIT_PALETTES.charcoal;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 200 200"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={`select-none ${className}`}
      aria-label="Noir Speakeasy Silhouette"
    >
      <defs>
        <radialGradient id={`halo-${uid}`} cx="50%" cy="40%" r="55%">
          <stop offset="0%" stopColor="#d4af37" stopOpacity="0.28" />
          <stop offset="65%" stopColor="#302414" stopOpacity="0.1" />
          <stop offset="100%" stopColor="#09080a" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={`face-${uid}`} x1="65" y1="60" x2="135" y2="135" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#352f38" />
          <stop offset="55%" stopColor="#1e1b22" />
          <stop offset="100%" stopColor="#100e13" />
        </linearGradient>
        <linearGradient id={`gold-${uid}`} x1="0" y1="0" x2="200" y2="200" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#f3d98b" />
          <stop offset="50%" stopColor="#d4af37" />
          <stop offset="100%" stopColor="#8f6f17" />
        </linearGradient>
        <pattern
          id={`stripe-${uid}`}
          width="8"
          height="8"
          patternUnits="userSpaceOnUse"
        >
          <rect width="8" height="8" fill={suit.primary} />
          <line x1="2" y1="0" x2="2" y2="8" stroke="#d4af37" strokeOpacity="0.22" strokeWidth="0.9" />
        </pattern>
      </defs>

      {/* Speakeasy Art-Deco Halo */}
      <circle cx="100" cy="100" r="94" fill={`url(#halo-${uid})`} />
      <circle
        cx="100"
        cy="100"
        r="92"
        stroke={speaking ? '#f3d98b' : '#d4af37'}
        strokeOpacity={speaking ? '0.9' : '0.35'}
        strokeWidth={speaking ? '2.6' : '1.2'}
      />
      <circle
        cx="100"
        cy="100"
        r="86"
        stroke="#d4af37"
        strokeOpacity="0.18"
        strokeDasharray="4 4"
        strokeWidth="0.9"
      />

      {/* Tailored 1920s Suit Shoulders & Torso */}
      <path
        d="M32 192C35 156 56 139 100 139C144 139 165 156 168 192H32Z"
        fill={suit.pinstripe ? `url(#stripe-${uid})` : suit.primary}
        stroke="#d4af37"
        strokeOpacity="0.28"
        strokeWidth="1.2"
      />

      {/* Crisp Dress Shirt V & Tie */}
      <polygon points="84,138 100,176 116,138" fill="#dfd5c5" />
      <polygon points="96,143 104,143 107,168 100,179 93,168" fill={suit.accent} />
      <rect x="95" y="154" width="10" height="2.2" rx="1" fill={`url(#gold-${uid})`} />

      {/* Suit Lapels & Gold Pocket Square */}
      <polygon points="73,140 85,137 100,177 82,175" fill={suit.lapel} />
      <polygon points="127,140 115,137 100,177 118,175" fill={suit.lapel} />
      <polygon points="128,167 141,163 139,170" fill="#f3d98b" opacity="0.85" />

      {/* Neck & Chiaroscuro Head Silhouette */}
      <rect x="88" y="121" width="24" height="21" rx="6" fill="#18151c" />
      <path
        d="M72 82C72 63 84 53 100 53C116 53 128 63 128 82V98C128 116 115 129 100 129C85 129 72 116 72 98V82Z"
        fill={`url(#face-${uid})`}
        stroke="#d4af37"
        strokeOpacity="0.22"
        strokeWidth="1"
      />

      {/* Slicked Noir Hair when hat === 'none' */}
      {avatar.hat === 'none' && (
        <path
          d="M71 83C71 61 84 49 101 49C118 49 129 60 129 82C125 69 115 63 100 63C85 63 75 70 71 83Z"
          fill="#110f14"
          stroke="#d4af37"
          strokeOpacity="0.25"
          strokeWidth="0.9"
        />
      )}

      {/* Mask Layer */}
      {avatar.mask === 'half' && (
        <path
          d="M73 78C79 71 91 70 100 74V118C88 118 75 108 73 94V78Z"
          fill="#2d2633"
          stroke={`url(#gold-${uid})`}
          strokeWidth="1.3"
        />
      )}
      {avatar.mask === 'domino' && (
        <path
          d="M69 83C76 75 90 76 100 81C110 76 124 75 131 83C132 92 124 99 113 98C106 97 103 93 100 93C97 93 94 97 87 98C76 99 68 92 69 83Z"
          fill="#141118"
          stroke={`url(#gold-${uid})`}
          strokeWidth="1.3"
        />
      )}

      {/* Glasses Layer */}
      {avatar.glasses === 'aviator' && (
        <g>
          <path
            d="M74 85H96C97 94 92 101 84 101C77 101 73 94 74 85Z"
            fill="#0b0a0e"
            stroke={`url(#gold-${uid})`}
            strokeWidth="1.6"
          />
          <path
            d="M104 85H126C127 94 123 101 116 101C108 101 103 94 104 85Z"
            fill="#0b0a0e"
            stroke={`url(#gold-${uid})`}
            strokeWidth="1.6"
          />
          <line x1="95" y1="86" x2="105" y2="86" stroke={`url(#gold-${uid})`} strokeWidth="1.5" />
          <line x1="78" y1="89" x2="86" y2="96" stroke="#f3d98b" strokeOpacity="0.38" strokeWidth="1.4" />
          <line x1="108" y1="89" x2="116" y2="96" stroke="#f3d98b" strokeOpacity="0.38" strokeWidth="1.4" />
        </g>
      )}

      {avatar.glasses === 'round' && (
        <g>
          <circle
            cx="85"
            cy="91"
            r="10"
            fill="#0b0a0e"
            stroke={`url(#gold-${uid})`}
            strokeWidth="1.8"
          />
          <circle
            cx="115"
            cy="91"
            r="10"
            fill="#0b0a0e"
            stroke={`url(#gold-${uid})`}
            strokeWidth="1.8"
          />
          <path d="M95 91Q100 88 105 91" stroke={`url(#gold-${uid})`} strokeWidth="1.5" />
          <line x1="80" y1="87" x2="87" y2="94" stroke="#f3d98b" strokeOpacity="0.35" strokeWidth="1.3" />
          <line x1="110" y1="87" x2="117" y2="94" stroke="#f3d98b" strokeOpacity="0.35" strokeWidth="1.3" />
        </g>
      )}

      {avatar.glasses === 'clubmaster' && (
        <g>
          <rect
            x="74"
            y="85"
            width="22"
            height="13"
            rx="4"
            fill="#0c0b10"
            stroke={`url(#gold-${uid})`}
            strokeWidth="1.3"
          />
          <rect
            x="104"
            y="85"
            width="22"
            height="13"
            rx="4"
            fill="#0c0b10"
            stroke={`url(#gold-${uid})`}
            strokeWidth="1.3"
          />
          <path d="M72 86H97" stroke="#2c1d14" strokeWidth="3.4" strokeLinecap="round" />
          <path d="M103 86H128" stroke="#2c1d14" strokeWidth="3.4" strokeLinecap="round" />
          <line x1="96" y1="88" x2="104" y2="88" stroke={`url(#gold-${uid})`} strokeWidth="1.6" />
        </g>
      )}

      {/* Hat Layer */}
      {avatar.hat === 'fedora' && (
        <g>
          <path
            d="M67 66L75 39C78 34 87 37 100 37C113 37 122 34 125 39L133 66H67Z"
            fill="#1a1720"
            stroke="#d4af37"
            strokeOpacity="0.35"
            strokeWidth="1.1"
          />
          <rect x="69" y="59" width="62" height="6.5" fill="#3a2614" />
          <rect x="82" y="59" width="8" height="6.5" stroke={`url(#gold-${uid})`} strokeWidth="1.2" fill="none" />
          <ellipse
            cx="100"
            cy="67"
            rx="50"
            ry="7.5"
            fill="#141118"
            stroke={`url(#gold-${uid})`}
            strokeOpacity="0.55"
            strokeWidth="1.1"
          />
        </g>
      )}

      {avatar.hat === 'bowler' && (
        <g>
          <path
            d="M70 65C70 41 83 32 100 32C117 32 130 41 130 65H70Z"
            fill="#19161f"
            stroke="#d4af37"
            strokeOpacity="0.35"
            strokeWidth="1.1"
          />
          <rect x="70" y="59" width="60" height="5.5" fill="#4e1624" />
          <ellipse
            cx="100"
            cy="66"
            rx="41"
            ry="6.5"
            fill="#131017"
            stroke={`url(#gold-${uid})`}
            strokeOpacity="0.55"
            strokeWidth="1.2"
          />
        </g>
      )}

      {avatar.hat === 'flatcap' && (
        <g>
          <path
            d="M66 67C65 49 82 41 104 42C123 43 135 53 134 66H66Z"
            fill="#28232c"
            stroke="#d4af37"
            strokeOpacity="0.35"
            strokeWidth="1.1"
          />
          <path
            d="M62 67C76 62 119 62 139 69C123 73 77 72 62 67Z"
            fill="#141218"
            stroke={`url(#gold-${uid})`}
            strokeOpacity="0.5"
            strokeWidth="1.1"
          />
        </g>
      )}
    </svg>
  );
};
