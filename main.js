const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  nativeImage,
  nativeTheme,
  ipcMain,
  screen,
  shell,
} = require("electron");
// Small transparent flyouts should not compete with fullscreen game swapchains.
app.disableHardwareAcceleration();
app.userAgentFallback = `LucentWeather/${app.getVersion()} (+https://github.com/dain12344321/lucent-weather)`;
const fs = require("node:fs");
const {tileBounds} = require("./placement");
const {
  MIN_TASKBAR_WIDTH,
  MIN_EXPOSED_HEIGHT,
  exposedHeight,
  geometryDecision,
  boundsClose,
} = require("./geometry");
const {recoverRenderer} = require("./renderer-recovery");
const {createVisibilityGate} = require("./visibility");
const primaryVisibility = createVisibilityGate();
const { json, fetchWeather, validPlace, normalizeConfig } = require("./weather-service.cjs");
const path = require("node:path");
const { spawn, execFile } = require("node:child_process");
const qa = process.argv.find((a) => a.startsWith("--qa-output="))?.slice(12);
// Keep the original profile across the Lucent Weather rebrand.
app.setPath("userData", qa ? path.join(qa, "qa-profile") : path.join(app.getPath("appData"), "clear-weather"));
const REFRESH_INTERVAL_MS = 15 * 60 * 1000;
const WEATHER_RETRY_DELAYS = [10000, 30000, 60000, 300000];
const ALLOWED_EXTERNAL_HOSTS = new Set(["www.openstreetmap.org", "openstreetmap.org", "leafletjs.com"]);
let win,
  dock,
  tray,
  observer,
  geometry,
  config = {},
  last = null,
  busy = false,
  timer,
  weatherRetryTimer,
  resumeRefreshTimer,
  weatherFailures = 0,
  observerRetry,
  watchdog,
  panelOpenedAt = 0,
  panelBlurHiddenAt = 0,
  panelBlurTimer,
  lastGeometryAt = 0,
  observerFailures = 0,
  suspended = false,
  taskbarTheme = null;
function log(event, details = {}) {
  try {
    const p = path.join(app.getPath("userData"), "stability.log");
    fs.mkdirSync(path.dirname(p), { recursive: true });
    if (fs.existsSync(p) && fs.statSync(p).size > 512000)
      fs.renameSync(p, p + ".previous");
    fs.appendFileSync(
      p,
      JSON.stringify({ time: new Date().toISOString(), event, ...details }) +
        "\n",
    );
  } catch {}
}
const secondary = require("./secondary")(
  () => config,
  () => last,
  () => win,
  log,
  () => taskbarTheme,
);
let secondaryBars = [];
let selectedDock = null;
let testBlurDismiss = false;
function diagnostics() {
  return {
    version: app.getVersion(),
    position: config.position ?? "tray",
    screens: config.screens ?? "primary",
    taskbarTheme,
    secondary: secondary.diagnostics(),
    visible: dock && !dock.isDestroyed() ? dock.isVisible() : false,
    panelVisible: win && !win.isDestroyed() ? win.isVisible() : false,
    panelFocused: win && !win.isDestroyed() ? win.isFocused() : false,
    panelMinimized: win && !win.isDestroyed() ? win.isMinimized() : false,
    topmost: dock && !dock.isDestroyed() ? dock.isAlwaysOnTop() : false,
    bounds: dock && !dock.isDestroyed() ? dock.getBounds() : null,
    helperPid: observer?.pid,
    geometry,
    lastGeometryAt,
    weatherUpdated: last?.updated,
    visibilityState: primaryVisibility.state,
    visibilityReason: primaryVisibility.lastReason,
  };
}
function publish(s) {
  if (win && !win.isDestroyed()) win.webContents.send("weather", s);
  if (dock && !dock.isDestroyed()) dock.webContents.send("weather", s);
  secondary.publish(s);
}
function publishTaskbarTheme(next) {
  if (next !== "light" && next !== "dark") return;
  taskbarTheme = next;
  if (dock && !dock.isDestroyed()) dock.webContents.send("taskbar-theme", next);
  secondary.setTaskbarTheme(next);
}
function refreshTaskbarTheme() {
  if (process.platform !== "win32") return;
  execFile(
    "reg.exe",
    [
      "query",
      "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize",
      "/v",
      "SystemUsesLightTheme",
    ],
    { windowsHide: true, timeout: 3000 },
    (error, stdout) => {
      if (error || typeof stdout !== "string") return;
      const match = /SystemUsesLightTheme\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(stdout);
      if (!match) return;
      const value = Number.parseInt(match[1], 16);
      publishTaskbarTheme(value === 1 ? "light" : "dark");
    },
  );
}
function openAllowedExternal(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "https:" && ALLOWED_EXTERNAL_HOSTS.has(parsed.hostname)) {
      shell.openExternal(parsed.href).catch(() => {});
      return true;
    }
  } catch {}
  return false;
}
const configPath = () => path.join(app.getPath("userData"), "settings.json");
function save(value = config) {
  fs.mkdirSync(app.getPath("userData"), { recursive: true });
  const serialized = JSON.stringify(value, null, 2);
  const temp = configPath() + ".tmp";
  fs.writeFileSync(temp, serialized);
  try {
    fs.renameSync(temp, configPath());
  } catch (error) {
    if (error && (error.code === "EPERM" || error.code === "EBUSY")) {
      fs.writeFileSync(configPath(), serialized);
      try { fs.unlinkSync(temp); } catch {}
    } else {
      throw error;
    }
  }
}
function label(p) {
  return [p.name, p.admin1, p.country].filter(Boolean).join(", ");
}
function resetRefreshInterval() {
  if (qa) return;
  clearInterval(timer);
  timer = setInterval(refresh, REFRESH_INTERVAL_MS);
}
function scheduleWeatherRetry() {
  if (qa || app.quitting || suspended || !config.place) return;
  clearTimeout(weatherRetryTimer);
  const delay = WEATHER_RETRY_DELAYS[Math.min(weatherFailures, WEATHER_RETRY_DELAYS.length - 1)];
  weatherFailures += 1;
  weatherRetryTimer = setTimeout(() => {
    weatherRetryTimer = null;
    if (!app.quitting && !suspended) refresh();
  }, delay);
}
function refresh() {
  if (busy || !config.place) return;
  clearTimeout(weatherRetryTimer);
  weatherRetryTimer = null;
  return updateWeather(config, false);
}
async function updateWeather(requested, selection) {
  busy = true;
  publish({ loading: true });
  try {
    const data = await fetchWeather(requested);
    if (app.quitting) return;
    if (selection) {
      const next = {...config, place: requested.place, unit: requested.unit};
      save(next);
      config = next;
    }
    weatherFailures = 0;
    clearTimeout(weatherRetryTimer);
    weatherRetryTimer = null;
    resetRefreshInterval();
    last = {
      data,
      place: config.place,
      unit: config.unit,
      updated: Date.now(),
    };
    tray?.setToolTip(
      `${config.place.name}: ${Math.round(data.current.temperature_2m)}°${config.unit}`,
    );
    publish(last);
    // A renderer restart must not mark a successful forecast as failed.
    try {
      if (win && !win.isDestroyed()) {
        const icon = await win.webContents.executeJavaScript(
          `window.trayImage(${JSON.stringify(Math.round(data.current.temperature_2m))})`,
        );
        if (!app.quitting) tray?.setImage(nativeImage.createFromDataURL(icon));
      }
    } catch (e) { log("tray-render-error", {message:e.message}); }
  } catch (e) {
    if (app.quitting) return;
    log("weather-error", { message: e.message });
    publish({ error: e.message, last, selectionFailed: selection });
    if (selection) throw e;
    tray?.setToolTip("Lucent Weather — update unavailable");
    scheduleWeatherRetry();
  } finally {
    busy = false;
  }
}
function show() {
  if (!win || win.isDestroyed()) return;
  const anchor = selectedDock && !selectedDock.isDestroyed() ? selectedDock : (dock && !dock.isDestroyed() ? dock : null);
  const d = anchor ? screen.getDisplayMatching(anchor.getBounds()) : screen.getPrimaryDisplay(),
    w = d.workArea;
  const height = Math.max(360, Math.min(790, w.height - 24));
  const width = Math.min(430, Math.max(320, w.width - 24));
  const anchorX = anchor ? anchor.getBounds().x : w.x + w.width - width - 12;
  const targetX = config.position !== "left"
    ? Math.max(w.x + 12, Math.min(w.x + w.width - width - 12, anchorX + 204 - width))
    : w.x + 12;
  const targetY = Math.max(w.y + 8, w.y + w.height - height - 10);
  win.setBounds({
    x: Math.round(targetX),
    y: Math.round(targetY),
    width: Math.round(width),
    height: Math.round(height),
  });
  clearTimeout(panelBlurTimer);
  panelBlurHiddenAt = 0;
  panelOpenedAt = Date.now();
  log("panel-open");
  if (win.isMinimized()) win.restore();
  win.showInactive();
  win.focus();
  win.webContents.send("tick");
}
function observeTaskbar() {
  if (app.quitting || !dock || dock.isDestroyed()) return;
  clearTimeout(observerRetry);
  primaryVisibility.reset();
  const child = spawn(
    path.join(process.resourcesPath, "Geometry.exe"),
    [
      String(process.pid),
      dock.getNativeWindowHandle().readBigUInt64LE().toString(),
    ],
    { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
  );
  observer = child;
  lastGeometryAt = Date.now();
  let buffer = "",
    lastDecision;
  log("observer-start", { pid: child.pid });
  let finished = false;
  const recover = (reason) => {
    if (finished) return;
    finished = true;
    if (observer !== child) return;
    observer = null;
    primaryVisibility.reset();
    if (dock && !dock.isDestroyed() && dock.isVisible()) dock.hide();
    if (app.quitting) return;
    observerFailures++;
    log("observer-restart", { reason });
    observerRetry = setTimeout(
      observeTaskbar,
      Math.min(1000 * observerFailures, 10000),
    );
  };
  child._recover = recover;
  child.stdout.on("data", (chunk) => {
    if (observer !== child || app.quitting || !dock || dock.isDestroyed()) return;
    buffer += chunk.toString();
    if (buffer.length > 65536) {
      buffer = "";
      log("observer-buffer-reset");
      return;
    }
    const lines = buffer.split("\n");
    buffer = lines.pop();
    for (const line of lines) {
      if (observer !== child || app.quitting || !dock || dock.isDestroyed()) return;
      if (!line.trim()) continue;
      try {
        const g = JSON.parse(line),
          r = screen.screenToDipRect(null, g.bar),
          f = screen.screenToDipRect(null, g.front),
          bb = g.blockerBounds ? screen.screenToDipRect(null, g.blockerBounds) : null,
          display = screen.getDisplayMatching(r),
          b = display.bounds;
        secondaryBars = g.secondaryBars || [];
        secondary.sync(secondaryBars);
        lastGeometryAt = Date.now();
        observerFailures = 0;
        geometry = {
          taskbar: r,
          tray: g.tray ? screen.screenToDipRect(null, g.tray) : null,
          display: b,
          foreground: f,
          blockerBounds: bb,
          frontClass: g.frontClass,
          blockerClass: g.blockerClass,
          foregroundHandle: g.foregroundHandle,
          taskbarAbove: g.taskbarAbove,
          widgetMinimized: g.widgetMinimized,
          fullscreenBlocked: g.fullscreenBlocked,
        };
        const decision = geometryDecision({...g, bar: r}, b);
        const reason = decision.reason;
        if (decision.shown && r.width >= MIN_TASKBAR_WIDTH && exposedHeight(r, b) >= MIN_EXPOSED_HEIGHT) {
          const bounds = tileBounds(r, geometry.tray, config.position);
          if (!boundsClose(bounds, dock.getBounds(), 1)) dock.setBounds(bounds);
        }
        if (reason !== lastDecision) {
          log("visibility", { reason, frontClass: g.frontClass, blockerClass: g.blockerClass });
          lastDecision = reason;
        }
        const transition = primaryVisibility.observe(decision.shown, reason);
        if (transition.action) {
          log("tile-transition", {
            action: transition.action,
            reason,
            foreground: f,
            frontClass: g.frontClass,
            blockerClass: g.blockerClass,
          });
        }
        if (primaryVisibility.state === "hidden") {
          if (dock.isVisible()) dock.hide();
          continue;
        }
        if (!decision.shown) continue;
        if (primaryVisibility.state === "shown") {
          if (dock.isMinimized() || g.widgetMinimized) dock.restore();
          if (!dock.isVisible()) {
            dock.setAlwaysOnTop(true, "screen-saver");
            dock.showInactive();
          } else if (g.taskbarAbove) {
            dock.setAlwaysOnTop(true, "screen-saver");
          }
        }
      } catch (e) {
        log("observer-sample-error", { message: e.message });
      }
    }
  });
  child.on("error", (e) => recover(e.message));
  child.stderr.on("data", (data) =>
    log("observer-stderr", { message: data.toString().slice(0, 200) }),
  );
  child.on("exit", (code) => recover("exit " + code));
}
if (!app.requestSingleInstanceLock() || process.argv.includes("--quit")) app.quit();
else {
  app.on("second-instance", (_, argv) => {
    const report = argv.find((a) => a.startsWith("--diagnostics="));
    if (report) {
      fs.mkdirSync(path.dirname(report.slice(14)), {recursive: true});
      fs.writeFileSync(
        report.slice(14),
        JSON.stringify(diagnostics(), null, 2),
      );
      return;
    }
    if (argv.includes("--quit")) app.quit();
    else if (win && !win.isDestroyed() && dock && !dock.isDestroyed()) show();
  });
  app.whenReady().then(async () => {
    app.setAppUserModelId("LucentWeather.Desktop");
    const { session, powerMonitor } = require("electron");
    session.defaultSession.setPermissionRequestHandler((_web, _permission, callback) => callback(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    powerMonitor.on("suspend", () => {
      suspended = true;
      clearTimeout(weatherRetryTimer);
      clearTimeout(resumeRefreshTimer);
      secondary.setSuspended(true);
    });
    powerMonitor.on("resume", () => {
      suspended = false;
      lastGeometryAt = Date.now();
      secondary.setSuspended(false);
      refreshTaskbarTheme();
      clearTimeout(resumeRefreshTimer);
      // Give the OS network stack a few seconds to reconnect after wake before refreshing.
      if (!qa && config.place && (!last || Date.now() - last.updated > 5 * 60000)) {
        resumeRefreshTimer = setTimeout(() => {
          resumeRefreshTimer = null;
          if (!app.quitting && !suspended && !busy) refresh();
        }, 4000);
      }
    });
    nativeTheme.on("updated", refreshTaskbarTheme);
    screen.on("display-metrics-changed", refreshTaskbarTheme);
    try {
      config = JSON.parse(fs.readFileSync(configPath(), "utf8"));
    } catch {}
    config = normalizeConfig(config);
    win = new BrowserWindow({
      width: 430,
      height: 790,
      minWidth: 320,
      minHeight: 360,
      frame: false,
      skipTaskbar: true,
      resizable: false,
      show: false,
      title: "Lucent Weather",
      icon: path.join(__dirname, "LucentWeather.ico"),
      backgroundColor: "#172f54",
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(__dirname, "preload.js"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    win.on("blur", () => {
      log("panel-blur");
      if (qa && !testBlurDismiss) return;
      clearTimeout(panelBlurTimer);
      panelBlurTimer = setTimeout(
        () => {
          if (!win.isDestroyed() && win.isVisible() && !win.isFocused()) {
            panelBlurHiddenAt = Date.now();
            log("panel-dismiss-blur");
            win.hide();
          }
        },
        Math.max(350, 900 - (Date.now() - panelOpenedAt)),
      );
    });
    win.on("focus", () => {
      clearTimeout(panelBlurTimer);
      log("panel-focus");
    });
    win.on("hide", () => {
      clearTimeout(panelBlurTimer);
      log("panel-hide");
    });
    win.on("close", (e) => {
      if (!app.quitting) {
        e.preventDefault();
        win.hide();
      }
    });
    win.webContents.setWindowOpenHandler(({ url }) => {
      openAllowedExternal(url);
      return { action: "deny" };
    });
    win.webContents.on("will-navigate", (e, url) => {
      e.preventDefault();
      openAllowedExternal(url);
    });
    win.setAlwaysOnTop(true, "pop-up-menu");
    await win.loadFile("index.html");
    dock = new BrowserWindow({
      width: 204,
      height: 44,
      frame: false,
      transparent: true,
      show: false,
      skipTaskbar: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      type: "toolbar",
      // Allow an explicit click to transfer focus from Start to our flyout.
      // A non-activating tile lets the fullscreen game regain focus in between.
      focusable: true,
      hasShadow: false,
      icon: path.join(__dirname, "LucentWeather.ico"),
      webPreferences: {
        preload: path.join(__dirname, "preload.js"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    dock.setAlwaysOnTop(true, "screen-saver");
    dock.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    dock.webContents.on("will-navigate", (e) => e.preventDefault());
    await dock.loadFile("dock.html");
    refreshTaskbarTheme();
    observeTaskbar();
    watchdog = setInterval(() => {
      if (suspended || !observer || Date.now() - lastGeometryAt <= 8000) return;
      const stalled = observer;
      log("observer-stalled");
      stalled._recover?.("observer-stalled");
      try { stalled.kill(); } catch {}
    }, 2000);
    recoverRenderer(dock, app, log, "dock");
    dock.webContents.on("did-finish-load", () => {
      if (dock.isDestroyed()) return;
      if (taskbarTheme) dock.webContents.send("taskbar-theme", taskbarTheme);
      if (last) dock.webContents.send("weather", last);
    });
    recoverRenderer(win, app, log, "panel");
    win.webContents.on("did-finish-load", () => {
      if (!win.isDestroyed() && last) win.webContents.send("weather", last);
    });
    const image = await win.webContents.executeJavaScript(
      "window.trayImage(null)",
    );
    tray = new Tray(nativeImage.createFromDataURL(image));
    tray.setToolTip("Lucent Weather");
    updateTrayMenu();
    tray.on("click", () => {
      if (!win || win.isDestroyed()) return;
      if (win.isVisible()) return win.hide();
      if (Date.now() - panelBlurHiddenAt < 600) {
        panelBlurHiddenAt = 0;
        return;
      }
      selectedDock = dock;
      show();
    });
    if (qa) {
      await require("./qa.cjs")({
        qa, win, dock, secondary, json, label, show, refresh, setPosition,
        setScreens, configPath, diagnostics,
        get config() { return config; }, get last() { return last; },
        get geometry() { return geometry; }, get secondaryBars() { return secondaryBars; },
        get selectedDock() { return selectedDock; },
        enableBlurTest(value) { testBlurDismiss = value; },
        setConfig(value) { config = value; }, setSelectedDock(value) { selectedDock = value; },
      });
    } else {
      if (!config.place) show();
      await refresh();
      resetRefreshInterval();
    }
  }).catch(e => { log("startup-error", {message:e.stack}); app.exit(1); });
  app.on("before-quit", () => {
    app.quitting = true;
    clearInterval(timer);
    clearInterval(watchdog);
    clearTimeout(panelBlurTimer);
    clearTimeout(observerRetry);
    clearTimeout(weatherRetryTimer);
    clearTimeout(resumeRefreshTimer);
    secondary.close();
    observer?.kill();
  });
}
function handle(channel, listener) {
  ipcMain.handle(channel, (event, ...args) => {
    const frame = event.senderFrame;
    const allowed = ["index.html", "dock.html"].map(file => require("node:url").pathToFileURL(path.join(__dirname, file)).href);
    if (!frame || frame !== event.sender.mainFrame || !allowed.includes(frame.url)) throw Error("Unsupported request source.");
    return listener(event, ...args);
  });
}
handle("settings", () => config);
handle("search", async (_, q) => {
  if (typeof q !== "string" || q.trim().length < 2 || q.length > 120)
    throw Error("Enter at least two characters.");
  const r = await json(
    "https://geocoding-api.open-meteo.com/v1/search?" +
      new URLSearchParams({
        name: q.trim(),
        count: "8",
        language: "en",
        format: "json",
      }),
  );
  return (r.results || []).map((p) => ({
    name: p.name,
    label: label(p),
    latitude: p.latitude,
    longitude: p.longitude,
    timezone: p.timezone,
  }));
});
handle("select", async (_, p, unit) => {
  if (busy) throw Error("Please wait for the current update.");
  if (!validPlace(p)) throw Error("Choose a location from search results.");
  const next = normalizeConfig({...config, place: p, unit});
  await updateWeather(next, true);
  return config;
});
handle("refresh", refresh);

handle("toggle", (event) => {
  if (!win || win.isDestroyed()) return;
  const target = BrowserWindow.fromWebContents(event.sender);
  const same = (selectedDock && !selectedDock.isDestroyed() ? selectedDock : dock) === target;
  selectedDock = target;
  if (win.isVisible() && same) {
    win.hide();
    return;
  }
  if (!win.isVisible() && same && Date.now() - panelBlurHiddenAt < 600) {
    panelBlurHiddenAt = 0;
    return;
  }
  show();
});
handle("hide", () => {
  if (win && !win.isDestroyed()) win.hide();
});
function placementMenu() {
  return { label:"Position", submenu:[
    {label:"Left corner",type:"radio",checked:config.position==="left",click:()=>setPosition("left")},
    {label:"Beside system tray",type:"radio",checked:config.position!=="left",click:()=>setPosition("tray")},
  ]};
}
function contextMenu(fromTray = false) {
  return Menu.buildFromTemplate([
    {label:"Open weather",click:()=>{ if (fromTray) selectedDock = dock; show(); }},
    {label:"Refresh",click:refresh},
    placementMenu(),
    {label:"Screens",submenu:[
      {label:"Primary screen only",type:"radio",checked:config.screens!=="all",click:()=>setScreens("primary")},
      {label:"All screens",type:"radio",checked:config.screens==="all",click:()=>setScreens("all")}
    ]},
    {type:"separator"},
    {label:"Quit Lucent Weather",click:()=>app.quit()},
  ]);
}
function updateTrayMenu() { tray?.setContextMenu(contextMenu(true)); }
function setPosition(position) {
  config.position = position === "tray" ? "tray" : "left";
  save();
  if (
    dock && !dock.isDestroyed() &&
    geometry?.taskbar &&
    geometry.taskbar.width >= MIN_TASKBAR_WIDTH &&
    exposedHeight(geometry.taskbar, geometry.display) >= MIN_EXPOSED_HEIGHT
  ) {
    dock.setBounds(tileBounds(geometry.taskbar, geometry.tray, config.position));
  }
  secondary.reposition();
  if (win && !win.isDestroyed() && win.isVisible()) show();
  updateTrayMenu();
}
function setScreens(mode) {
  config.screens = mode;
  save();
  secondary.sync(secondaryBars);
  updateTrayMenu();
}
handle("menu", (event) => {
  selectedDock = BrowserWindow.fromWebContents(event.sender);
  const target = selectedDock;
  return new Promise(resolve => {
    const menu = contextMenu(false);
    if (qa) setTimeout(() => menu.closePopup(target), 400);
    menu.popup({window: target, callback: resolve});
  });
});
