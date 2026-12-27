// Each window owns one retry, even if Chromium reports a burst of exits.
const MAX_CONSECUTIVE_RETRIES = 8;

function recoverRenderer(window, app, log, surface) {
  let timer;
  let delay = 750;
  let lastRetry = 0;
  let retries = 0;
  let recovered = false;

  window.webContents.on("did-finish-load", () => {
    recovered = true;
  });

  window.webContents.on("render-process-gone", (_, details) => {
    if (timer || app.quitting || window.isDestroyed()) return;
    if (Date.now() - lastRetry > 30000) {
      delay = 750;
      retries = 0;
    }
    if (retries >= MAX_CONSECUTIVE_RETRIES) {
      log(surface + "-renderer-halted", {reason: details.reason, exitCode: details.exitCode, retries});
      return;
    }
    recovered = false;
    const reason = details?.reason;
    const checkCrashedFlag = reason === "crashed" || reason === "oom" || reason === "killed";
    log(surface + "-renderer-restart", {reason, exitCode: details?.exitCode, delay});
    timer = setTimeout(() => {
      timer = null;
      if (app.quitting || window.isDestroyed() || recovered) return;
      if (checkCrashedFlag && typeof window.webContents.isCrashed === "function" && !window.webContents.isCrashed()) {
        return;
      }
      lastRetry = Date.now();
      retries += 1;
      delay = Math.min(delay * 2, 10000);
      window.reload();
    }, delay);
  });
  window.once("closed", () => clearTimeout(timer));
}

module.exports = {recoverRenderer, MAX_CONSECUTIVE_RETRIES};
