/**
 * After a registered sign-in, send onboarded users to their working area instead of
 * forcing `/onboarding/roles` again. New users (no saved roles) still start onboarding.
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
 * Working area for saved roles.
 * - Only Manufacturer and/or Visionary: as before (Manufacturer first; its details form once;
 *   the Manufacturer Dashboard and the Visionary projects link to each other).
 * - A single role in pilot: that role's Currently in Pilot page.
 * - Several roles including a pilot role: the workspace page, where the user picks which
 *   role to open (no automatic Manufacturer Dashboard).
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
 * Prefer an explicit deep-link. For generic return URLs (home / onboarding), load
 * `GET /identity/me` and route by saved roles. On API failure, keep `requestedPath`
 * (the roles page then loads the saved roles itself and never saves an unknown state).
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
    return destinationForIdentity(normalizeIdentity(await response.json()));
  } catch {
    return fallback;
  }
}
