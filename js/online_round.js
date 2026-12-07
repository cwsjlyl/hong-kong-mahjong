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
export const STARTING_SCORES = [0, 0, 0, 0];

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

/** 斷線幾耐由電腦暫代（唔再強制全體離房；原玩家重新輸入房號可繼續牌局）。 */
export const AI_TAKEOVER_SEC = 15;

export function findTakeoverHumans(view) {
  const players = Array.isArray(view && view.players) ? view.players : [];
  return players.filter((player) => (
    isHumanPlayer(player) && (player.aiTakeover === true || player.connected === false)
  ));
}

export function aiTakeoverMessage(players) {
  const names = (players || []).map((player) => player && player.name).filter(Boolean);
  if (names.length === 1) {
    return `「${names[0]}」暫時斷線，已由電腦暫代；重新輸入房號即可返嚟繼續牌局。`;
  }
  if (names.length > 1) {
    return `「${names.join("、")}」暫時斷線，已由電腦暫代；重新輸入房號即可返嚟繼續牌局。`;
  }
  return "有玩家暫時斷線，已由電腦暫代；重新輸入房號即可返嚟繼續牌局。";
}

export function isRoomTerminatedError(message) {
  const text = String(message || "");
  return /找不到房間|找不到呢個房號|牌局已終止|房間已關閉|你唔喺呢間房/i.test(text);
}

/** 流動數據可能丟 Realtime 推送；定期拉 view 補漏。遠短過斷線 10 秒，唔好當心跳失敗。 */
export const VIEW_POLL_MS = 2500;
export const VIEW_POLL_RETRY_MS = 1000;

export function isSameOnlineView(prev, next) {
  if (!prev || !next) return false;
  return Number(prev.eventSeq) === Number(next.eventSeq)
    && prev.phase === next.phase
    && prev.status === next.status
    && Number(prev.version || 0) === Number(next.version || 0)
    && Number(prev.roundNumber || 0) === Number(next.roundNumber || 0);
}

/**
 * 輪詢結果。拉失敗只重試，唔當正式斷線，以免誤觸 t153 10 秒離房。
 * @param {object|null} prev
 * @param {object|null} next
 * @param {{ failed?: boolean, retryMs?: number, intervalMs?: number }} [options]
 */
export function describeViewPoll(prev, next, options = {}) {
  const failed = options.failed === true || !next;
  if (failed) {
    return {
      apply: false,
      retry: true,
      retryMs: options.retryMs != null ? Number(options.retryMs) : VIEW_POLL_RETRY_MS,
      closeSettlement: false,
      playDice: false,
      eventSeqReset: false,
      enterNextHand: false,
      skippedUnchanged: false,
      treatAsDisconnect: false,
    };
  }
  const transition = describeOnlineViewTransition(prev, next);
  const unchanged = isSameOnlineView(prev, next)
    && !transition.enterNextHand
    && !transition.closeSettlement;
  return {
    apply: !unchanged,
    retry: false,
    retryMs: options.intervalMs != null ? Number(options.intervalMs) : VIEW_POLL_MS,
    skippedUnchanged: unchanged,
    treatAsDisconnect: false,
    closeSettlement: transition.closeSettlement,
    playDice: transition.playDice,
    eventSeqReset: transition.eventSeqReset,
    enterNextHand: transition.enterNextHand,
  };
}

/**
 * 模擬兩個客戶端：一個已係新一局，另一個仲停在結算，第一次 refresh 失敗後再跟上。
 * @param {object} settlementView
 * @param {object} nextHandView
 * @param {{ failFirst?: boolean }} [options]
 */
export function laggingClientFollowNextRound(settlementView, nextHandView, options = {}) {
  const host = describeOnlineViewTransition(settlementView, nextHandView);
  const steps = [];
  let laggingView = settlementView;
  if (options.failFirst !== false) {
    const failed = describeViewPoll(laggingView, null, { failed: true });
    steps.push({ name: "first-refresh-failed", poll: failed, view: laggingView });
  }
  const caught = describeViewPoll(laggingView, nextHandView);
  if (caught.apply && (caught.closeSettlement || caught.enterNextHand)) {
    laggingView = nextHandView;
  }
  steps.push({ name: "retry-follows", poll: caught, view: laggingView });
  return {
    host,
    steps,
    laggingFollowed: !!(caught.apply && caught.closeSettlement && caught.enterNextHand),
    laggingStillSettled: !!(laggingView && (laggingView.phase === "settlement" || laggingView.status === "settlement")),
    treatAsDisconnect: steps.some((step) => step.poll && step.poll.treatAsDisconnect),
  };
}
