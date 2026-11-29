/**
 * 連線局「下一局」畫面同步邏輯。
 * 只描述客戶端收到新 view 之後應該做嘅轉換，唔接觸網路或後端密鑰。
 */

function isSettledView(view) {
  if (!view) return false;
  if (view.phase === "settlement") return true;
  if (view.status === "settlement") return true;
  return false;
}

function hasDiceEvent(view) {
  return Array.isArray(view && view.recentEvents)
    && view.recentEvents.some((event) => event && event.type === "dice");
}

/**
 * @param {object|null} prev  客戶端而家嘅 netView（下一局前可能仍係結算）
 * @param {object|null} next  剛拉到嘅新 get_game_view
 */
export function describeOnlineViewTransition(prev, next) {
  const empty = {
    closeSettlement: false,
    playDice: false,
    eventSeqReset: false,
    enterNextHand: false,
  };
  if (!next) return empty;
  const nextSettled = isSettledView(next) && !!next.settlement;
  const wasSettled = isSettledView(prev);
  const prevSeq = prev && Number.isFinite(Number(prev.eventSeq)) ? Number(prev.eventSeq) : null;
  const nextSeq = Number.isFinite(Number(next.eventSeq)) ? Number(next.eventSeq) : null;
  const eventSeqReset = prevSeq != null && nextSeq != null && nextSeq < prevSeq;
  const dice = hasDiceEvent(next);
  const sameRoomNextHand = !nextSettled && (wasSettled || eventSeqReset);
  const enterNextHand = sameRoomNextHand;
  const closeSettlement = enterNextHand || (!nextSettled && wasSettled);
  const playDice = enterNextHand && (dice || eventSeqReset || !prev);
  return { closeSettlement, playDice, eventSeqReset, enterNextHand };
}

/** 新開房／重新開枱用嘅四人基數；同一場「下一局」唔好用呢個去覆蓋。 */
export const STARTING_SCORES = [1000, 1000, 1000, 1000];

export function isNewMatchResetRequired(kind) {
  return kind === "new-game" || kind === "new-room" || kind === "reopen";
}
