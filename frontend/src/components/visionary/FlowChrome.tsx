"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { FactoryMark } from "@/components/layout/Logo";
import { useSavedIdentity } from "@/lib/auth/identity";
import {
  MANUFACTURER_ACCOUNT_PATH,
  MANUFACTURER_DASHBOARD_PATH,
  MANUFACTURER_ROLE,
} from "@/lib/auth/manufacturerAccess";
import { isPilotRole, WORKSPACES_PATH } from "@/lib/roles/portals";
import { SLOW_LOADING_MESSAGE, useSlowLoading } from "@/lib/useSlowLoading";
import { visionaryHomeHref } from "@/lib/visionary/paths";

export function FlowHeader() {
  const identity = useSavedIdentity();
  const manufacturer = identity?.roles.includes(MANUFACTURER_ROLE) ?? false;
  const pilotRoles = identity?.roles.some(isPilotRole) ?? false;

  return (
    <header className="header">
      <div className="wrap">
        <Link href={visionaryHomeHref()} className="xy-logo" aria-label="XfactorY home">
          <FactoryMark className="factory-mark" />
          <span>XfactorY</span>
        </Link>
        {manufacturer || pilotRoles ? (
          <nav className="nav" aria-label="Your workspaces">
            {manufacturer ? (
              <Link
                href={identity?.manufacturerAccountExists ? MANUFACTURER_DASHBOARD_PATH : MANUFACTURER_ACCOUNT_PATH}
              >
                Manufacturer Dashboard
              </Link>
            ) : null}
            {pilotRoles ? <Link href={WORKSPACES_PATH}>All my roles</Link> : null}
          </nav>
        ) : null}
      </div>
    </header>
  );
}

export function Progress({
  label,
  step,
}: {
  label: string;
  step: 1 | 2 | 3 | 4;
}) {
  return (
    <div className="progress" aria-label="Progress">
      <div className="progress-top">
        <span>{label}</span>
        <span>Step {step} of 4</span>
      </div>
      <div className="bars">
        <i className={step >= 1 ? "on" : undefined} />
        <i className={step >= 2 ? "on" : undefined} />
        <i className={step >= 3 ? "on" : undefined} />
        <i className={step >= 4 ? "on" : undefined} />
      </div>
    </div>
  );
}

export function VisionaryToast({ message, shown }: { message: string; shown: boolean }) {
  return (
    <div className={`toast${shown ? " show" : ""}`} role="status" aria-live="polite">
      {message}
    </div>
  );
}

/** Placeholder bars (shimmer) while content loads. */
export function Bone({ size }: { size?: "lg" | "md" | "sm" | "field" }) {
  return <span className={`sk${size ? ` ${size}` : ""}`} aria-hidden="true" />;
}

export function SlowLoadingNote({ active }: { active: boolean }) {
  const slow = useSlowLoading(active);
  return slow ? (
    <p className="slow-note" role="status">
      {SLOW_LOADING_MESSAGE}
    </p>
  ) : null;
}

/**
 * Shown while the flow loads the Visionary's saved data (GET /visionary/me) instead of a blank
 * page: the header, a page-shaped skeleton and, if it takes long, why.
 */
export function VisionaryLoading({ label = "Loading your project…" }: { label?: string }) {
  return (
    <div className="view active" id="v-load" aria-busy="true">
      <FlowHeader />
      <main>
        <div className="sk-card" role="status" aria-live="polite">
          <span className="sr-only">{label}</span>
          <Bone size="lg" />
          <Bone size="md" />
          <Bone size="field" />
          <Bone size="field" />
          <Bone size="sm" />
        </div>
        <SlowLoadingNote active />
      </main>
    </div>
  );
}

export function useVisionaryToast(duration = 2400) {
  const [message, setMessage] = useState("");
  const [shown, setShown] = useState(false);

  useEffect(() => {
    if (!shown) return;
    const timer = window.setTimeout(() => setShown(false), duration);
    return () => window.clearTimeout(timer);
  }, [shown, message, duration]);

  function show(next: string) {
    setMessage(next);
    setShown(true);
  }

  return { message, shown, show };
}
