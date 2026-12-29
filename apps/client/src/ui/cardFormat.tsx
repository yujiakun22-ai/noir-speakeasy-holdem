import React from 'react';
import type { CardCode, MaskedCard } from '@noir-holdem/shared';

const SUIT_META: Record<string, { symbol: string; isRed: boolean; name: string }> = {
  s: { symbol: '♠', isRed: false, name: '黑桃' },
  h: { symbol: '♥', isRed: true, name: '红桃' },
  d: { symbol: '♦', isRed: true, name: '方片' },
  c: { symbol: '♣', isRed: false, name: '梅花' },
};

export function parseCardDisplay(card: MaskedCard): {
  hidden: boolean;
  rankLabel: string;
  suitSymbol: string;
  isRed: boolean;
} {
  if (card === 'HIDDEN' || typeof card !== 'string' || card.length < 2) {
    return { hidden: true, rankLabel: '?', suitSymbol: '❖', isRed: false };
  }
  const rawRank = card.slice(0, card.length - 1).toUpperCase();
  const rawSuit = card.slice(card.length - 1).toLowerCase();
  const rankLabel = rawRank === 'T' ? '10' : rawRank;
  const meta = SUIT_META[rawSuit] ?? { symbol: '♠', isRed: false, name: '' };
  return {
    hidden: false,
    rankLabel,
    suitSymbol: meta.symbol,
    isRed: meta.isRed,
  };
}

export interface MiniCardBadgeProps {
  card: MaskedCard | CardCode;
  ghost?: boolean;
  highlighted?: boolean;
  size?: 'sm' | 'md' | 'lg';
}

export const MiniCardBadge: React.FC<MiniCardBadgeProps> = ({
  card,
  ghost = false,
  highlighted = false,
  size = 'md',
}) => {
  const info = parseCardDisplay(card);

  const dims =
    size === 'sm'
      ? 'w-7 h-10 text-xs'
      : size === 'lg'
        ? 'w-11 h-16 text-base'
        : 'w-9 h-12 text-sm';

  if (info.hidden) {
    return (
      <span
        className={`inline-flex flex-col items-center justify-center rounded border border-noir-gold/50 bg-gradient-to-br from-[#1d1624] to-[#0c0a10] text-noir-gold/75 shadow-inner select-none ${dims}`}
        title="暗扣底牌"
      >
        <span className="text-[11px] leading-none">❖</span>
      </span>
    );
  }

  return (
    <span
      className={`inline-flex flex-col items-center justify-center rounded font-mono font-bold select-none transition-transform ${dims} ${
        ghost
          ? 'border border-dashed border-noir-gold/70 bg-noir-gold/15 text-noir-goldLight backdrop-blur-sm shadow-[0_0_12px_rgba(212,175,55,0.22)]'
          : 'border border-[#d8ccb8] bg-[#f8f2e6] shadow-md'
      } ${highlighted ? 'ring-2 ring-noir-gold -translate-y-0.5' : ''}`}
    >
      <span
        className={`leading-none ${
          ghost ? 'text-noir-goldLight' : info.isRed ? 'text-[#b91c1c]' : 'text-[#141418]'
        }`}
      >
        {info.rankLabel}
      </span>
      <span
        className={`leading-none mt-0.5 ${
          ghost ? 'text-noir-gold' : info.isRed ? 'text-[#b91c1c]' : 'text-[#141418]'
        }`}
      >
        {info.suitSymbol}
      </span>
    </span>
  );
};
