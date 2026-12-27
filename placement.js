/* All coordinates are device-independent pixels. */
function tileBounds(bar, tray, position, options = {}) {
  const left = bar.x + 8, right = bar.x + bar.width - 212;
  const trayValid = tray && tray.width > 0 && tray.x > bar.x && tray.x < bar.x + bar.width;
  // Secondary Windows 11 taskbars use a XAML clock without TrayNotifyWnd, so keep
  // a compact clock margin instead of pushing the tile into the middle of narrow screens.
  const fallbackMargin = options.secondary ? 316 : 524;
  const target = trayValid ? tray.x - 212 : bar.x + bar.width - fallbackMargin;
  return {
    x: Math.round(position === "tray" ? Math.max(left, Math.min(right, target)) : left),
    y: Math.round(bar.y + (bar.height - 44) / 2),
    width: 204,
    height: 44,
  };
}
module.exports = {tileBounds};
