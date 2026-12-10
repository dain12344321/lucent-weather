// Each window owns one retry, even if Chromium reports a burst of exits.
function recoverRenderer(window, app, log, surface) {
  let timer;
  let delay = 750;
  let lastRetry = 0;
  window.webContents.on("render-process-gone", (_, details) => {
    if (timer || app.quitting || window.isDestroyed()) return;
    if (Date.now() - lastRetry > 30000) delay = 750;
    log(surface + "-renderer-restart", {reason: details.reason, exitCode: details.exitCode, delay});
    timer = setTimeout(() => {
      timer = null;
      if (app.quitting || window.isDestroyed() || !window.webContents.isCrashed()) return;
      lastRetry = Date.now();
      delay = Math.min(delay * 2, 10000);
      window.reload();
    }, delay);
  });
  window.once("closed", () => clearTimeout(timer));
}

module.exports = {recoverRenderer};
