import type { LedgerPlayerRow, ProjectedRoomState, ZeroSumLedgerSnapshot } from '@noir-holdem/shared';

export function resolveDisplayLedger(
  ledger: ZeroSumLedgerSnapshot | null,
  roomState: ProjectedRoomState | null
): ZeroSumLedgerSnapshot {
  if (ledger) return ledger;

  // Fallback initial preview before first buy-in transaction arrives
  const rows: LedgerPlayerRow[] = [];
  if (roomState) {
    for (const seat of roomState.seats) {
      if (!seat) continue;
      const totalAccounted = seat.stack + seat.pendingRebuy;
      rows.push({
        playerId: seat.playerId,
        nickname: seat.nickname,
        totalBuyIn: totalAccounted,
        currentStack: seat.stack,
        pendingRebuy: seat.pendingRebuy,
        cashedOut: 0,
        netProfit: 0,
        handsPlayed: 0,
        handsWon: 0,
      });
    }
  }
  const sum = rows.reduce((acc, r) => acc + r.totalBuyIn, 0);
  return {
    roomCode: roomState?.roomCode ?? '------',
    isZeroSumValid: true,
    totalBuyInSum: sum,
    totalAccountedSum: sum,
    players: rows,
  };
}

export function formatSignedProfit(n: number): string {
  if (n > 0) return `+${n}`;
  return `${n}`;
}

/**
 * Formats an aligned plain-text Zero-Sum Bill ready to paste directly into WeChat group chat.
 */
export function buildWeChatBillText(
  snapshot: ZeroSumLedgerSnapshot,
  roomState: ProjectedRoomState | null
): string {
  const sorted = [...snapshot.players].sort((a, b) => b.netProfit - a.netProfit);
  const nowStr = new Date().toLocaleString('zh-CN', { hour12: false });
  const blinds = roomState
    ? `${roomState.config.smallBlind}/${roomState.config.bigBlind}`
    : '-';
  const handCount = roomState?.handNumber ?? 0;

  const lines: string[] = [
    `🎩 Noir Speakeasy 德扑对账单`,
    `包间: #${snapshot.roomCode}  |  盲注: ${blinds}  |  手数: ${handCount}`,
    `时间: ${nowStr}`,
    `────────────────────────`,
  ];

  if (sorted.length === 0) {
    lines.push('暂无已入账牌客记录');
  } else {
    sorted.forEach((row, idx) => {
      const medal = idx === 0 && row.netProfit > 0 ? '👑 ' : `${idx + 1}. `;
      const tablePlusPending = row.currentStack + row.pendingRebuy;
      const signStr = formatSignedProfit(row.netProfit);
      lines.push(
        `${medal}${row.nickname.padEnd(8, ' ')} | 净盈亏 ${signStr.padStart(5, ' ')} (带入:${row.totalBuyIn} / 桌码:${tablePlusPending} / 退码:${row.cashedOut})`
      );
    });
  }

  lines.push(`────────────────────────`);
  lines.push(
    `⚖ 零和校验: ${
      snapshot.isZeroSumValid ? '通过 ✓' : '异常 ✕'
    } (∑桌码+退码 ${snapshot.totalAccountedSum} = ∑总带入 ${snapshot.totalBuyInSum})`
  );

  return lines.join('\n');
}

/**
 * Renders a crisp 2x Retina 1920s Art-Deco Noir Gold & Obsidian Velvet PNG Battle Report
 * using HTML5 2D <canvas> and triggers browser download.
 */
export function downloadNoirBattleReportPng(
  snapshot: ZeroSumLedgerSnapshot,
  roomState: ProjectedRoomState | null
): void {
  if (typeof document === 'undefined') return;

  const sorted = [...snapshot.players].sort((a, b) => b.netProfit - a.netProfit);
  const rowCount = Math.max(1, sorted.length);
  const width = 920;
  const headerH = 215;
  const tableHeaderH = 46;
  const rowH = 54;
  const footerH = 100;
  const height = headerH + tableHeaderH + rowCount * rowH + footerH;
  const dpr = 2;

  const canvas = document.createElement('canvas');
  canvas.width = width * dpr;
  canvas.height = height * dpr;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.scale(dpr, dpr);

  // 1. Obsidian velvet background + warm speakeasy radial spotlight
  ctx.fillStyle = '#09080a';
  ctx.fillRect(0, 0, width, height);

  const grad = ctx.createRadialGradient(width * 0.5, 110, 20, width * 0.5, 220, width * 0.7);
  grad.addColorStop(0, 'rgba(212, 175, 55, 0.16)');
  grad.addColorStop(0.55, 'rgba(34, 24, 38, 0.35)');
  grad.addColorStop(1, 'rgba(9, 8, 10, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  // 2. Art-Deco double gold frame
  ctx.strokeStyle = 'rgba(212, 175, 55, 0.65)';
  ctx.lineWidth = 2;
  ctx.strokeRect(18, 18, width - 36, height - 36);

  ctx.strokeStyle = 'rgba(212, 175, 55, 0.25)';
  ctx.lineWidth = 1;
  ctx.strokeRect(25, 25, width - 50, height - 50);

  // 3. Title & Metadata
  ctx.textAlign = 'center';
  ctx.fillStyle = '#d4af37';
  ctx.font = '600 13px Georgia, serif';
  ctx.fillText('❖  1928 UNDERGROUND PARLOR · BATTLE LEDGER  ❖', width / 2, 58);

  ctx.fillStyle = '#f3d98b';
  ctx.font = 'bold 30px Georgia, serif';
  ctx.fillText("NOIR SPEAKEASY HOLD'EM · 零和战报账单", width / 2, 98);

  const blinds = roomState
    ? `${roomState.config.smallBlind} / ${roomState.config.bigBlind}`
    : '-';
  const handCount = roomState?.handNumber ?? 0;
  const nowStr = new Date().toLocaleString('zh-CN', { hour12: false });

  ctx.fillStyle = '#cfc5b4';
  ctx.font = '14px sans-serif';
  ctx.fillText(
    `私密包间 #${snapshot.roomCode}    ·    盲注 ${blinds}    ·    累计第 ${handCount} 手    ·    ${nowStr}`,
    width / 2,
    130
  );

  // MVP & Zero-Sum Pill Strip
  const mvp = sorted[0];
  const mvpLabel =
    mvp && mvp.netProfit > 0
      ? `👑 全场 MVP: ${mvp.nickname} (${formatSignedProfit(mvp.netProfit)})`
      : '🎩 牌局实时结算快照';

  ctx.fillStyle = 'rgba(212, 175, 55, 0.12)';
  ctx.fillRect(46, 152, width - 92, 42);
  ctx.strokeStyle = 'rgba(212, 175, 55, 0.35)';
  ctx.strokeRect(46, 152, width - 92, 42);

  ctx.textAlign = 'left';
  ctx.fillStyle = '#f3d98b';
  ctx.font = 'bold 14px sans-serif';
  ctx.fillText(mvpLabel, 64, 178);

  ctx.textAlign = 'right';
  ctx.fillStyle = snapshot.isZeroSumValid ? '#6ee7b7' : '#fca5a5';
  ctx.font = 'bold 13px Consolas, monospace';
  ctx.fillText(
    `ZERO-SUM ${snapshot.isZeroSumValid ? 'VERIFIED ✓' : 'MISMATCH !'}  ∑桌码+退码(${snapshot.totalAccountedSum}) === ∑总带入(${snapshot.totalBuyInSum})`,
    width - 64,
    178
  );

  // 4. Table Header
  const tableX = 46;
  const tableW = width - 92;
  const cols = [
    { label: '牌客昵称', x: tableX + 20, align: 'left' as const },
    { label: '总带入', x: tableX + 280, align: 'right' as const },
    { label: '桌码+待补', x: tableX + 410, align: 'right' as const },
    { label: '已退码', x: tableX + 525, align: 'right' as const },
    { label: '手数 / 胜场', x: tableX + 665, align: 'right' as const },
    { label: '净盈亏 (+/-)', x: tableX + tableW - 22, align: 'right' as const },
  ];

  const thY = headerH;
  ctx.fillStyle = '#1b1622';
  ctx.fillRect(tableX, thY, tableW, tableHeaderH);
  ctx.strokeStyle = 'rgba(212, 175, 55, 0.45)';
  ctx.beginPath();
  ctx.moveTo(tableX, thY + tableHeaderH);
  ctx.lineTo(tableX + tableW, thY + tableHeaderH);
  ctx.stroke();

  ctx.fillStyle = '#d4af37';
  ctx.font = 'bold 13px sans-serif';
  for (const col of cols) {
    ctx.textAlign = col.align;
    ctx.fillText(col.label, col.x, thY + 28);
  }

  // 5. Player Rows
  if (sorted.length === 0) {
    const ry = thY + tableHeaderH;
    ctx.fillStyle = '#121015';
    ctx.fillRect(tableX, ry, tableW, rowH);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#8e8475';
    ctx.font = '14px sans-serif';
    ctx.fillText('暂无已批准带入的牌客账目', width / 2, ry + 32);
  } else {
    sorted.forEach((row, idx) => {
      const ry = thY + tableHeaderH + idx * rowH;
      ctx.fillStyle = idx % 2 === 0 ? 'rgba(23, 19, 28, 0.85)' : 'rgba(16, 13, 20, 0.85)';
      ctx.fillRect(tableX, ry, tableW, rowH);

      ctx.strokeStyle = 'rgba(212, 175, 55, 0.12)';
      ctx.beginPath();
      ctx.moveTo(tableX, ry + rowH);
      ctx.lineTo(tableX + tableW, ry + rowH);
      ctx.stroke();

      const textY = ry + 33;

      // Nickname
      ctx.textAlign = 'left';
      ctx.fillStyle = '#f5efe6';
      ctx.font = 'bold 15px sans-serif';
      const crown = idx === 0 && row.netProfit > 0 ? '👑 ' : `${idx + 1}. `;
      ctx.fillText(`${crown}${row.nickname}`, cols[0]!.x, textY);

      // Numeric columns
      ctx.font = '14px Consolas, monospace';
      ctx.textAlign = 'right';
      ctx.fillStyle = '#d4cab8';
      ctx.fillText(`${row.totalBuyIn}`, cols[1]!.x, textY);
      ctx.fillText(`${row.currentStack + row.pendingRebuy}`, cols[2]!.x, textY);
      ctx.fillText(`${row.cashedOut}`, cols[3]!.x, textY);
      ctx.fillStyle = '#a89e8d';
      ctx.fillText(`${row.handsPlayed} / ${row.handsWon}`, cols[4]!.x, textY);

      // Net Profit
      ctx.font = 'bold 16px Consolas, monospace';
      ctx.fillStyle =
        row.netProfit > 0 ? '#f3d98b' : row.netProfit < 0 ? '#f87171' : '#bdb4a5';
      ctx.fillText(formatSignedProfit(row.netProfit), cols[5]!.x, textY);
    });
  }

  // 6. Footer Signature
  const footerY = thY + tableHeaderH + rowCount * rowH + 48;
  ctx.textAlign = 'center';
  ctx.fillStyle = '#8b8070';
  ctx.font = '12px sans-serif';
  ctx.fillText(
    "Noir Speakeasy Hold'em · 权威零信任状态机与 SQLite WAL 实时零和记分认证",
    width / 2,
    footerY
  );

  // Trigger download
  const dataUrl = canvas.toDataURL('image/png');
  const link = document.createElement('a');
  link.download = `noir-holdem-report-${snapshot.roomCode}.png`;
  link.href = dataUrl;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}
