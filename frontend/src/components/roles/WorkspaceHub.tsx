"use client";

import { useAuth } from "@clerk/nextjs";
import { useEffect, useState } from "react";
import { RolePortalLinks } from "@/components/roles/RolePortalLinks";
import { Button } from "@/components/ui/Button";
import { api, ApiError } from "@/lib/api";
import { primeSavedIdentity } from "@/lib/auth/identity";
import { normalizeIdentity, type IdentitySummary } from "@/lib/auth/postLoginDestination";

type Load = { state: "loading" } | { state: "error"; message: string } | { state: "ready"; identity: IdentitySummary };

/**
 * Workspace page (/app) for accounts with several roles: every saved role (GET /identity/me),
 * each opening its own portal or Currently in Pilot page. Nothing is chosen automatically.
 */
export function WorkspaceHub() {
  const { isLoaded, isSignedIn, userId, getToken } = useAuth();
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!isLoaded) return;
    let cancelled = false;
    (async () => {
      try {
        const token = isSignedIn ? await getToken() : null;
        if (!token) throw new Error("Please sign in to see your roles.");
        const identity = normalizeIdentity(await api<unknown>("/identity/me", token));
        if (cancelled) return;
        if (userId) primeSavedIdentity(userId, identity);
        setLoad({ state: "ready", identity });
      } catch (caught) {
        if (cancelled) return;
        const message =
          caught instanceof ApiError || caught instanceof Error ? caught.message : "Couldn’t load your roles.";
        setLoad({ state: "error", message });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [getToken, isLoaded, isSignedIn, userId, attempt]);

  return (
    <div className="wrap workspace-hub">
      <div className="section-head">
        <h2>Choose a workspace</h2>
        <p className="desc">Your account has the roles below. Open the one you want to work in.</p>
      </div>
      {load.state === "loading" ? (
        <p className="role-status" role="status">
          Loading your roles…
        </p>
      ) : null}
      {load.state === "error" ? (
        <>
          <p className="role-status" role="alert">
            {load.message}
          </p>
          <div className="role-actions">
            <Button
              variant="primary"
              onClick={() => {
                setLoad({ state: "loading" });
                setAttempt((current) => current + 1);
              }}
            >
              Try again
            </Button>
          </div>
        </>
      ) : null}
      {load.state === "ready" && load.identity.roles.length === 0 ? (
        <p className="role-status">You have not chosen a role yet.</p>
      ) : null}
      {load.state === "ready" && load.identity.roles.length > 0 ? (
        <RolePortalLinks identity={load.identity} roles={load.identity.roles} />
      ) : null}
      {load.state !== "error" ? (
        <div className="role-actions">
          <Button href="/onboarding/roles" variant="ghost">
            {load.state === "ready" && load.identity.roles.length === 0 ? "Choose roles" : "Manage roles"}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
