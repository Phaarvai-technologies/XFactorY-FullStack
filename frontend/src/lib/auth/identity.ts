"use client";

/**
 * Saved marketplace roles of the signed-in user for navigation (GET /identity/me).
 * The database is the only source of truth: nothing here is kept in browser storage.
 */

import { useAuth } from "@clerk/nextjs";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { normalizeIdentity, type IdentitySummary } from "@/lib/auth/postLoginDestination";

// One request per signed-in user per page load; replaced when that user saves new roles.
const cache = new Map<string, Promise<IdentitySummary>>();

export function primeSavedIdentity(userId: string, identity: IdentitySummary): void {
  cache.set(userId, Promise.resolve(identity));
}

export function resetSavedIdentityCache(): void {
  cache.clear();
}

/**
 * Saved roles for navigation links (null while unknown or when the lookup failed, so callers
 * simply show nothing extra). `enabled` lets a menu wait until it is opened.
 */
export function useSavedIdentity(enabled = true): IdentitySummary | null {
  const { isLoaded, isSignedIn, userId, getToken } = useAuth();
  const [identity, setIdentity] = useState<IdentitySummary | null>(null);

  useEffect(() => {
    if (!enabled || !isLoaded || !isSignedIn || !userId) return;
    let cancelled = false;
    let request = cache.get(userId);
    if (!request) {
      request = (async () => {
        const token = await getToken();
        if (!token) throw new Error("No session token");
        return normalizeIdentity(await api<unknown>("/identity/me", token));
      })();
      cache.set(userId, request);
      request.catch(() => cache.delete(userId));
    }
    request.then(
      (value) => {
        if (!cancelled) setIdentity(value);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [enabled, isLoaded, isSignedIn, userId, getToken]);

  return isSignedIn ? identity : null;
}
