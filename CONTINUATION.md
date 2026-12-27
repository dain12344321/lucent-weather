# Lucent Weather development handoff

## 2026-12-27 · Gemini (Antigravity) · Full triage and taskbar visibility fixes (`gemini/triage-fixes`)

- Fixed taskbar tile visibility and z-order bugs in `Geometry.cs`, `geometry.js`, `placement.js`, `main.js`, and `secondary.js`: replaced the one-shot `raised` latch with bounded cooldown retries and `SWP_ASYNCWINDOWPOS`, widened `IsAbove` z-order walk, enabled Per-Monitor V2 DPI awareness, prevented `Win+D`/Alt+Tab issues via `type: "toolbar"` + `minimizable: false` + `isMinimized()` self-heal, excluded alpha-0 layered overlays and Windows 11 shell hosts, avoided false fullscreen hides under auto-hide taskbars for standard maximized windows, added level-triggered hiding, absorbed 1 DIP fractional-DPI rounding drift, and fixed secondary-monitor taskbar fallback placement and dead-entry cleanup.
- Fixed sleep/resume and lifecycle bugs in `main.js`, `secondary.js`, `weather-service.cjs`, and `renderer-recovery.js`: paused helper stall watchdogs across suspend/resume, delayed post-wake weather refresh with exponential retry backoff on transient errors, capped optional hourly/air wait after core forecast arrives, prevented click-to-close blur re-open races, clamped panel height on compact work areas, fixed tray menu monitor anchoring, and added non-crashed exit recovery plus a retry circuit breaker.
- Fixed forecast UI, radar, theme, and installer bugs in `daylight.js`, `solar.js`, `renderer.js`, `radar.js`, `dock.js`, `dock.css`, `refinement.css`, and `Install-LucentWeather.ps1`: aligned nighttime arc labels and previous-evening sunset, reported the true peak hourly rain chance, unlocked no-op refresh clicks, prevented background refreshes and scroll-snap from disrupting location search, added stale daily-list fallback, fixed radar stall on mid-fetch abort/re-entry and zero-sized WMS overlays, synced tile theme to Windows `SystemUsesLightTheme`, forwarded allowed map attribution links externally, and made the Windows installer stop running instances before swapping folders.
- Verified all 49 automated tests pass (`npm test`), compiled `Geometry.exe` (`npm run build:helper`), verified alpha-0 layered exclusion vs. opaque fullscreen detection natively, and checked `Install-LucentWeather.ps1` PowerShell syntax.

## 2026-12-15 · Gemini (Antigravity) · Public repo hygiene (`gemini/public-hygiene`)

- Replaced hardcoded `/home/dain0` path in `LUCENTWEATHER-WSL-MAP.md` with `$HOME` and sanitized owner/machine wording in `AGENTS.md` per public-repo hygiene rules.
- Verified `node --test geometry.test.cjs` passes.
- Rollback: `git revert` this merge.

## 2026-12-10 · Codex · Taskbar visibility and renderer recovery, v1.1.1

- The native helper excludes Explorer's full-monitor XAML host in both foreground and background coverage checks. Diagnostics identify the window class that actually blocked the taskbar.
- The panel and tiles coalesce duplicate renderer exits and back off repeated reloads. A recovered or closed window skips its pending reload.
- All 41 automated tests passed. Comparing both helpers with the same native windows reproduced the old false hide, confirmed the fix, and kept a real fullscreen-sized window behind the overlay classified as covered.
- On the available taskbar, native QA passed 36 ordinary switching samples with zero hides, fullscreen video and borderless hide/restore, five reopen cycles, live weather and radar, and renderer/helper recovery. Multi-monitor and exclusive games were outside this run.

## 2026-11-23 · Codex · Forecast wheel scrolling

- Added a vertical scrollbar to the Seven Days Ahead card. Wheel scrolling over the card, dragging the thumb, and keyboard navigation can reach all seven days.
- The Next 24 Hours strip shown in the reference also accepts the vertical wheel to move between hours. Horizontal gestures still work directly, and wheel events pass through at the end of the strip.
- Passed all 40 automated tests. Verified real mouse-wheel input, dragging and keyboard input in an isolated Windows Electron fixture at 430 × 790 and 320 × 660. The change is ready for release review.

## 2026-11-18 · Codex · Release v1.1.0

- Promoted the approved forecast and taskbar design to v1.1.0 and updated the Windows distribution notes.
- Verified all 40 automated tests, a fresh Windows x64 package, and native QA including live forecasts, NOAA radar, recovery, and fullscreen behavior on two displays.
- The v1.1.0 tag builds and publishes the Windows ZIP through the GitHub release workflow. The Windows workspace keeps the deployment receipt and v1.0.1 rollback materials.

## 2026-11-18 · Codex · Approved forecast design

- Integrated the approved forecast typography, spacing, weather panels, selected-hour readings, and seven-day rows. The taskbar and forecast share the approved weather glyphs, including the rain-mark correction. Sunrise, sunset, overnight progress, lunar phases, and unavailable or continuous daylight states use the same visual system.
- Verified all 40 automated tests and the Windows x64 package. Ran the packaged app with isolated settings and verified live forecast, NOAA radar, hour selection, close and reopen, renderer and helper recovery, and simulated fullscreen behavior on two displays.
- Compared six packaged captures at matched sizes with the design references. Verified the layout with 320 px and 360 px viewports, a 430 px short window, and a wider viewport.
- The recovery point is `abc478f970be8e5b0e470301fd0fd515b8068525`. The Windows candidate is ready for release review on this branch.
