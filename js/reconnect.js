export const RECONNECT_BUFFER_MS = 10000;

/**
 * 流動數據短暫斷線時，約 10 秒內不停重試，唔即刻當正式斷線。
 * 10 秒後仍失敗先走正式斷線處理。唔改資料庫 schema，唔動金鑰。
 */
export function createReconnectBuffer(options = {}) {
  const bufferMs = options.bufferMs != null ? options.bufferMs : RECONNECT_BUFFER_MS;
  const intervalMs = options.intervalMs != null ? options.intervalMs : 1000;
  let downSince = 0;
  let formal = false;
  let tries = 0;
  let timer = 0;
  const state = () => ({
    downSince,
    formal,
    tries,
    retrying: !!(downSince && !formal),
  });
  const clearTimer = () => {
    if (timer) {
      const clear = options.clearTimeoutFn || clearTimeout;
      clear(timer);
      timer = 0;
    }
  };
  const api = {
    state,
    noteSuccess() {
      downSince = 0;
      formal = false;
      tries = 0;
      clearTimer();
      if (options.onRecovered) options.onRecovered();
    },
    noteFailure(now = (options.now ? options.now() : Date.now())) {
      if (formal) return state();
      if (!downSince) downSince = now;
      tries += 1;
      const elapsed = now - downSince;
      if (elapsed >= bufferMs) {
        formal = true;
        clearTimer();
        if (options.onFormalDisconnect) options.onFormalDisconnect({ elapsed, tries });
        return state();
      }
      if (options.onRetrying) options.onRetrying({ elapsed, tries, remain: bufferMs - elapsed });
      clearTimer();
      const wait = Math.max(200, Math.min(intervalMs, bufferMs - elapsed));
      const set = options.setTimeoutFn || setTimeout;
      timer = set(() => {
        timer = 0;
        if (options.retry) options.retry();
      }, wait);
      return state();
    },
    reset() {
      downSince = 0;
      formal = false;
      tries = 0;
      clearTimer();
    },
  };
  return api;
}

