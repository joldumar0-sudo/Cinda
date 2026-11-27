import {useEffect} from 'react';

export function useInactivityLock(
  enabled: boolean,
  timeoutMinutes: number,
  onLock: () => void
) {
  useEffect(() => {
    if (!enabled || timeoutMinutes <= 0) return;

    let timer: number | undefined;
    const ms = timeoutMinutes * 60 * 1000;

    const reset = () => {
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(onLock, ms);
    };

    const events = ['pointerdown', 'keydown', 'touchstart', 'scroll'];
    events.forEach((ev) => window.addEventListener(ev, reset, {passive: true}));
    reset();

    return () => {
      if (timer) window.clearTimeout(timer);
      events.forEach((ev) => window.removeEventListener(ev, reset));
    };
  }, [enabled, timeoutMinutes, onLock]);
}
