const DEFAULT_DELAY_MS = 30 * 60 * 1000;

export function createOrganizerScheduler({
  delayMs = DEFAULT_DELAY_MS,
  runJob,
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
  onError = () => {},
} = {}) {
  if (typeof runJob !== "function") throw Error("runJob required");
  let timer = null;

  const schedule = (env, options) => {
    if (
      timer ||
      options?.enabled !== true ||
      options.reviewMode !== "organized" ||
      options.persist !== true ||
      env?.OVQ_ORGANIZE !== "1"
    )
      return false;
    timer = setTimeoutFn(async () => {
      timer = null;
      try {
        await runJob(env, options);
      } catch (error) {
        onError(error);
      }
    }, delayMs);
    timer?.unref?.();
    return true;
  };

  const cancel = () => {
    if (!timer) return false;
    clearTimeoutFn(timer);
    timer = null;
    return true;
  };

  return { schedule, cancel, get pending() { return !!timer; } };
}
