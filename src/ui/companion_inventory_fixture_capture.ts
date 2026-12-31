export const INVENTORY_CAPTURE_MS = 8_000;

/** Fixture-only. Completing the hold lets the existing transport retire its subscription. */
export function createInventoryCapture(
  reveal: () => void,
  visible: () => boolean,
  finish: (completed: boolean) => void,
  nextFrame: (callback: (timestamp: number) => void) => () => void,
) {
  let cancelFrame: (() => void) | undefined;
  let firstVisibleFrame: number | undefined;
  let started = false;
  let ended = false;
  function cancel() {
    ended = true;
    cancelFrame?.();
    cancelFrame = undefined;
  }
  function complete(completed: boolean) {
    cancel();
    finish(completed);
  }
  function frame(timestamp: number) {
    if (ended) return;
    cancelFrame = undefined;
    if (!visible()) { complete(false); return; }
    firstVisibleFrame ??= timestamp;
    if (timestamp - firstVisibleFrame >= INVENTORY_CAPTURE_MS) complete(true);
    else cancelFrame = nextFrame(frame);
  }
  return {
    cancel,
    observe(matches: boolean) {
      if (ended) return;
      if (started) {
        if (!matches) complete(false);
      } else if (matches) {
        started = true;
        reveal();
        cancelFrame = nextFrame(frame);
      }
    },
  };
}
