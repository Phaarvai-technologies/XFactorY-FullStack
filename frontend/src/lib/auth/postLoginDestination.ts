/**
 * After a registered sign-in, send onboarded users to their working area instead of
 * forcing `/onboarding/roles` again. New users (no saved roles) still start onboarding.
 */

import {
  MANUFACTURER_ACCOUNT_PATH,
  MANUFACTURER_DASHBOARD_PATH,
  MANUFACTURER_ROLE,
} from "@/lib/auth/manufacturerAccess";
import { sortRolesInPersonaOrder, writeSelectedRoles } from "@/lib/auth/roles";
import { backendFetch } from "@/lib/auth/registration";
import { VISIONARY_FLOW_PATH } from "@/lib/visionary/paths";
import type { PersonaId } from "@/types/personas";

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000/api/v1";

export type IdentitySummary = {
  roles: PersonaId[];
  manufacturerAccountExists: boolean;
};

/** Paths that mean "pick a sensible home" rather than a deliberate deep-link. */
const GENERIC_POST_LOGIN_PATHS = new Set([
  "/",
  "/app",
  "/onboarding/roles",
  "/onboarding/organization",
  "/onboarding/profile",
  "/account/verify",
]);

export function isGenericPostLoginPath(path: string): boolean {
  if (!path) return true;
  const normalized = path.split("?")[0]?.split("#")[0] || "/";
  return GENERIC_POST_LOGIN_PATHS.has(normalized);
}

/** Dashboard / next step for an identity that already has (or lacks) saved roles. */
export function destinationForIdentity(identity: IdentitySummary): string {
  const roles = sortRolesInPersonaOrder(identity.roles);
  if (roles.length === 0) return "/onboarding/roles";
  if (roles.includes(MANUFACTURER_ROLE)) {
    return identity.manufacturerAccountExists
      ? MANUFACTURER_DASHBOARD_PATH
      : MANUFACTURER_ACCOUNT_PATH;
  }
  if (roles.includes("visionary")) return VISIONARY_FLOW_PATH;
  return "/onboarding/organization";
}

type Fetch = typeof fetch;

/**
 * Prefer an explicit deep-link. For generic return URLs (home / onboarding), load
 * `GET /identity/me` and route by saved roles. On API failure, keep `requestedPath`.
 */
export async function resolvePostLoginDestination(
  token: string | null | undefined,
  requestedPath: string,
  fetchImpl: Fetch = fetch,
): Promise<string> {
  const fallback = requestedPath || "/";
  if (!isGenericPostLoginPath(fallback)) return fallback;
  if (!token) return fallback;

  try {
    const response = await backendFetch(fetchImpl, `${API_URL}/identity/me`, {
      method: "GET",
      cache: "no-store",
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!response.ok) return fallback;
    const payload = (await response.json()) as Partial<IdentitySummary> | null;
    const roles = sortRolesInPersonaOrder(
      Array.isArray(payload?.roles) ? (payload.roles as PersonaId[]) : [],
    );
    const identity: IdentitySummary = {
      roles,
      manufacturerAccountExists: Boolean(payload?.manufacturerAccountExists),
    };
    writeSelectedRoles(identity.roles);
    return destinationForIdentity(identity);
  } catch {
    return fallback;
  }
}
