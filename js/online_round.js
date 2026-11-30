/**
 * 連線局「下一局」畫面同步邏輯，同斷線離房通知。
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

/** 連線局心跳間隔；一定要明顯短過 HUMAN_DISCONNECT_SEC，唔好再出現 20 秒先 touch 一次。 */
export const PRESENCE_HEARTBEAT_MS = 4000;

/** 真人斷線幾耐先通知全體離開房間。 */
export const HUMAN_DISCONNECT_SEC = 10;

export function isHumanPlayer(player) {
  return !!(player && !player.isAi && !player.isEmpty);
}

/**
 * 找出已經斷線、需要通知大家離開嘅真人。
 * 優先用 view.players[].connected（資料庫部署 t153 後以 10 秒計）；
 * 若帶 lastSeenAgeSec，亦以 10 秒為準。
 */
export function findDroppedHumans(view, options = {}) {
  const threshold = options.thresholdSec != null ? Number(options.thresholdSec) : HUMAN_DISCONNECT_SEC;
  const players = Array.isArray(view && view.players) ? view.players : [];
  return players.filter((player) => {
    if (!isHumanPlayer(player)) return false;
    if (player.connected === false) return true;
    const age = Number(player.lastSeenAgeSec);
    return Number.isFinite(age) && age >= threshold;
  });
}

export function shouldNotifyLeaveAfterDisconnect(view, options = {}) {
  const phase = view && view.phase;
  if (!phase || phase === "waiting") return false;
  return findDroppedHumans(view, options).length > 0;
}

export function disconnectLeaveMessage(dropped, options = {}) {
  const seconds = options.seconds != null ? Number(options.seconds) : HUMAN_DISCONNECT_SEC;
  const names = (dropped || []).map((player) => player && player.name).filter(Boolean);
  if (names.length === 1) {
    return `「${names[0]}」因為網絡問題，等了 ${seconds} 秒都未能返嚟。呢局要停止，請大家離開房間。`;
  }
  if (names.length > 1) {
    return `有同學（${names.join("、")}）因為網絡問題，等了 ${seconds} 秒都未能返嚟。呢局要停止，請大家離開房間。`;
  }
  return `有同學因為網絡問題，等了 ${seconds} 秒都未能返嚟。呢局要停止，請大家離開房間。`;
}
