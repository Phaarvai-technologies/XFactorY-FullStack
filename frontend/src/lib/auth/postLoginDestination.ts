/**
 * After a registered sign-in / sign-up: land on the home page unless the user followed an
 * explicit deep-link (e.g. Manufacturer invite → dashboard). New users with no saved roles
 * still start onboarding. Role "Continue" uses destinationForIdentity separately.
 * Saved roles always come from the backend (GET /identity/me).
 */

import { MANUFACTURER_ROLE } from "@/lib/auth/manufacturerAccess";
import { sortRolesInPersonaOrder } from "@/lib/auth/roles";
import { backendFetch } from "@/lib/auth/registration";
import { isPilotRole, portalPathFor, WORKSPACES_PATH } from "@/lib/roles/portals";
import { isPersonaId, type PersonaId } from "@/types/personas";

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000/api/v1";

export type IdentitySummary = {
  roles: PersonaId[];
  manufacturerAccountExists: boolean;
};

/** Backend answer -> known persona ids in catalog order (unknown values are dropped). */
export function normalizeIdentity(payload: unknown): IdentitySummary {
  const body = (payload ?? {}) as { roles?: unknown; manufacturerAccountExists?: unknown };
  const roles = Array.isArray(body.roles)
    ? body.roles.filter((role): role is PersonaId => typeof role === "string" && isPersonaId(role))
    : [];
  return {
    roles: sortRolesInPersonaOrder(roles),
    manufacturerAccountExists: body.manufacturerAccountExists === true,
  };
}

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

/**
 * Working area when the user chooses a role (Roles page Continue / workspace links).
 * - Only Manufacturer and/or Visionary: Manufacturer first; its details form once.
 * - A single role in pilot: that role's Currently in Pilot page.
 * - Several roles including a pilot role: the workspace page.
 */
export function destinationForIdentity(identity: IdentitySummary): string {
  const roles = sortRolesInPersonaOrder(identity.roles);
  if (roles.length === 0) return "/onboarding/roles";
  if (roles.some(isPilotRole)) {
    return roles.length === 1 ? portalPathFor(roles[0], identity.manufacturerAccountExists) : WORKSPACES_PATH;
  }
  if (roles.includes(MANUFACTURER_ROLE)) return portalPathFor(MANUFACTURER_ROLE, identity.manufacturerAccountExists);
  return portalPathFor("visionary", identity.manufacturerAccountExists);
}

type Fetch = typeof fetch;

/**
 * Prefer an explicit deep-link. For generic return URLs (home / onboarding / /app), go to
 * the site home after sign-in so Manufacturer / Visionary dashboards open only when chosen.
 * Accounts with no roles still start onboarding. On identity API failure, keep `requestedPath`.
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
    const identity = normalizeIdentity(await response.json());
    if (identity.roles.length === 0) return "/onboarding/roles";
    return "/";
  } catch {
    return fallback;
  }
}
