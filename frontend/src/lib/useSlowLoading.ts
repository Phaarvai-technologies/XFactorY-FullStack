"use client";

import { useEffect, useState } from "react";

export const SLOW_LOADING_MESSAGE =
  "Still loading. Our server may be starting up, which can take up to a minute. Please wait, there is no need to refresh.";

/** How long a load may take before SLOW_LOADING_MESSAGE is shown (tests lower it). */
export const SLOW_LOADING = { delayMs: 4000 };

/** True once `active` has stayed true for SLOW_LOADING.delayMs (false again as soon as it ends). */
export function useSlowLoading(active: boolean): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!active) return;
    const timer = window.setTimeout(() => setSlow(true), SLOW_LOADING.delayMs);
    return () => {
      window.clearTimeout(timer);
      setSlow(false);
    };
  }, [active]);
  return active && slow;
}
