/**
 * t172：本機玩家出牌提示橫額。
 * 只喺輪到自己出牌（phase 為 discard，並且可以打牌）時顯示喺場中央。
 * 出牌之後、等食牌／碰／上／槓／胡、或者輪到別人時必須隱藏。
 * 顯示邏輯集中喺呢個模組，唔好把大段判斷寫進 HTML。
 */

export const DISCARD_PROMPT_SRC = "assets/ui/discard-prompt.png";

/**
 * @param {object|null} view 當前座位視圖
 * @param {{ mySeat?: number, dealing?: boolean }} [options]
 */
export function isLocalDiscardTurn(view, options = {}) {
  if (!view || options.dealing || options.isSpectator || view.isSpectator) return false;
  if (view.phase !== "discard") return false;
  if (view.currentTurn !== options.mySeat) return false;
  if (view.selfActions && view.selfActions.canDiscard === false) return false;
  return true;
}

/**
 * 按視圖顯示或隱藏 #discard-prompt。
 * 若中央同時有「最新出牌」紅框，加上 is-above-tile，令橫額貼喺紅框上方。
 * @returns {boolean} 而家係咪顯示緊
 */
export function syncDiscardPrompt(view, options = {}) {
  const el = typeof document !== "undefined" ? document.getElementById("discard-prompt") : null;
  if (!el) return false;
  const show = isLocalDiscardTurn(view, options);
  el.hidden = !show;
  el.setAttribute("aria-hidden", show ? "false" : "true");
  el.classList.toggle("is-above-tile", !!(show && options.latestDiscardVisible));
  return show;
}
