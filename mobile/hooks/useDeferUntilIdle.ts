import { useEffect, useState } from "react";

type IdleHost = typeof globalThis & {
  requestIdleCallback?: (
    callback: () => void,
    options?: { timeout: number },
  ) => number;
  cancelIdleCallback?: (id: number) => void;
};

/**
 * Schedule work once the JS thread is idle (via `requestIdleCallback` with a
 * `setTimeout` fallback for environments where it is unavailable).
 */
export function scheduleIdleTask(
  callback: () => void,
  timeoutMs = 1500,
): () => void {
  const host = globalThis as IdleHost;
  if (typeof host.requestIdleCallback === "function") {
    const id = host.requestIdleCallback(callback, { timeout: timeoutMs });
    return () => {
      host.cancelIdleCallback?.(id);
    };
  }

  const timer = setTimeout(callback, 0);
  return () => {
    clearTimeout(timer);
  };
}

/**
 * Stay false until the browser is idle so profile-only visits can paint
 * before groups, rates, and notification work starts.
 * Pass false to resolve on the first render.
 */
export function useDeferUntilIdle(defer: boolean): boolean {
  const [ready, setReady] = useState(() => !defer);

  useEffect(() => {
    if (!defer) {
      setReady(true);
      return;
    }
    if (ready) return;

    let cancelled = false;
    const cancelIdle = scheduleIdleTask(() => {
      if (!cancelled) setReady(true);
    });

    return () => {
      cancelled = true;
      cancelIdle();
    };
  }, [defer, ready]);

  return ready;
}
