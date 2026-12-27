const {test} = require("node:test");
const assert = require("node:assert/strict");
const {EventEmitter} = require("node:events");
const {recoverRenderer, MAX_CONSECUTIVE_RETRIES} = require("./renderer-recovery");

test("a burst of renderer exits schedules one reload and backs off until stable", t => {
  t.mock.timers.enable({apis: ["setTimeout", "Date"], now: 60000});
  const win = new EventEmitter();
  win.webContents = new EventEmitter();
  win.webContents.isCrashed = () => true;
  win.isDestroyed = () => false;
  let reloads = 0;
  win.reload = () => { reloads++; };
  const delays = [];
  recoverRenderer(win, {}, (_, details) => delays.push(details.delay), "panel");
  const crash = () => win.webContents.emit("render-process-gone", {}, {reason: "crashed", exitCode: 1});
  crash();
  crash();
  t.mock.timers.tick(750);
  assert.equal(reloads, 1);
  crash();
  t.mock.timers.tick(1499);
  assert.equal(reloads, 1);
  t.mock.timers.tick(1);
  assert.equal(reloads, 2);
  t.mock.timers.tick(31000);
  crash();
  win.webContents.isCrashed = () => false;
  t.mock.timers.tick(750);
  assert.equal(reloads, 2);
  assert.deepEqual(delays, [750, 1500, 750]);
  win.webContents.isCrashed = () => true;
  crash();
  win.emit("closed");
  t.mock.timers.tick(30000);
  assert.equal(reloads, 2);
});

test("non-crashed renderer exits still reload unless recovered, and loops halt after retry cap", t => {
  t.mock.timers.enable({apis: ["setTimeout", "Date"], now: 60000});
  const win = new EventEmitter();
  win.webContents = new EventEmitter();
  win.webContents.isCrashed = () => false;
  win.isDestroyed = () => false;
  let reloads = 0;
  const events = [];
  win.reload = () => { reloads++; };
  recoverRenderer(win, {}, (event) => events.push(event), "dock");

  win.webContents.emit("render-process-gone", {}, {reason: "launch-failed", exitCode: -1});
  t.mock.timers.tick(750);
  assert.equal(reloads, 1);

  win.webContents.emit("render-process-gone", {}, {reason: "launch-failed", exitCode: -1});
  win.webContents.emit("did-finish-load");
  t.mock.timers.tick(2000);
  assert.equal(reloads, 1);

  for (let i = 0; i < MAX_CONSECUTIVE_RETRIES + 2; i++) {
    win.webContents.emit("render-process-gone", {}, {reason: "abnormal-exit", exitCode: 1});
    t.mock.timers.tick(10000);
  }
  assert.equal(reloads, MAX_CONSECUTIVE_RETRIES);
  assert.ok(events.includes("dock-renderer-halted"));
});
