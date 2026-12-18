import test from "node:test";
import assert from "node:assert/strict";
import { createOrganizerScheduler } from "./organizer-scheduler.mjs";

test("capture schedules one delayed organizer run and coalesces more captures", async () => {
  const timers = [];
  const calls = [];
  const scheduler = createOrganizerScheduler({
    delayMs: 1_800_000,
    setTimeoutFn: (fn, delay) => {
      timers.push({ fn, delay });
      return timers.at(-1);
    },
    clearTimeoutFn: (timer) => timers.splice(timers.indexOf(timer), 1),
    runJob: async (env, options) => calls.push({ env, options }),
  });
  const env = { OVQ_ORGANIZE: "1" };
  const options = { enabled: true, reviewMode: "organized", persist: true };

  assert.equal(scheduler.schedule(env, options), true);
  assert.equal(scheduler.schedule(env, options), false);
  assert.equal(timers.length, 1);
  assert.equal(timers[0].delay, 1_800_000);

  await timers[0].fn();
  assert.deepEqual(calls, [{ env, options }]);
  assert.equal(scheduler.schedule(env, options), true);
});

test("organizer failure is contained and a later capture can retry", async () => {
  const timers = [];
  const errors = [];
  let attempts = 0;
  const scheduler = createOrganizerScheduler({
    setTimeoutFn: (fn) => {
      const timer = { fn };
      timers.push(timer);
      return timer;
    },
    clearTimeoutFn: () => {},
    runJob: async () => {
      attempts++;
      throw Error("model unavailable");
    },
    onError: (error) => errors.push(error.message),
  });
  const options = { enabled: true, reviewMode: "organized", persist: true };
  scheduler.schedule({ OVQ_ORGANIZE: "1" }, options);
  await timers[0].fn();
  assert.equal(attempts, 1);
  assert.deepEqual(errors, ["model unavailable"]);
  assert.equal(scheduler.schedule({ OVQ_ORGANIZE: "1" }, options), true);
});

test("cancel prevents a pending organizer run", async () => {
  let called = false;
  const timers = [];
  const scheduler = createOrganizerScheduler({
    setTimeoutFn: (fn) => {
      const timer = { fn, cancelled: false };
      timers.push(timer);
      return timer;
    },
    clearTimeoutFn: (timer) => {
      timer.cancelled = true;
    },
    runJob: async () => {
      called = true;
    },
  });
  const options = { enabled: true, reviewMode: "organized", persist: true };
  scheduler.schedule({ OVQ_ORGANIZE: "1" }, options);
  assert.equal(scheduler.cancel(), true);
  assert.equal(scheduler.cancel(), false);
  if (!timers[0].cancelled) await timers[0].fn();
  assert.equal(called, false);
});
