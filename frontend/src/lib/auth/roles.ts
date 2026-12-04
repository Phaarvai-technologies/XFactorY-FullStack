import type { PersonaId } from "@/types/personas";
import { isPersonaId, PERSONAS, type SelectedRolesState } from "@/types/personas";

const STORAGE_KEY = "xy.selectedRoles";

const PERSONA_ORDER = new Map(PERSONAS.map((persona, index) => [persona.id, index]));

/**
 * Keep selected roles in the fixed PERSONAS catalog order so ordering never
 * depends on click order, selected_at, or page refresh.
 */
export function sortRolesInPersonaOrder(roles: PersonaId[]): PersonaId[] {
  const unique = [...new Set(roles.filter(isPersonaId))];
  return unique.sort(
    (a, b) => (PERSONA_ORDER.get(a) ?? Number.MAX_SAFE_INTEGER) - (PERSONA_ORDER.get(b) ?? Number.MAX_SAFE_INTEGER),
  );
}

/**
 * Client-side role persistence for the MVP.
 * Replace with Clerk metadata / backend claims later — never hardcode permissions here.
 */
export function readSelectedRoles(): PersonaId[] {
  if (typeof window === "undefined") {
    return [];
  }

  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return [];
    }

    const parsed = JSON.parse(raw) as SelectedRolesState;
    if (!Array.isArray(parsed.roles)) {
      return [];
    }

    return sortRolesInPersonaOrder(parsed.roles.filter(isPersonaId));
  } catch {
    return [];
  }
}

export function writeSelectedRoles(roles: PersonaId[]): SelectedRolesState {
  const state: SelectedRolesState = {
    roles: sortRolesInPersonaOrder(roles),
    updatedAt: new Date().toISOString(),
  };

  if (typeof window !== "undefined") {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  }

  return state;
}

export function toggleRole(roles: PersonaId[], roleId: PersonaId): PersonaId[] {
  const next = roles.includes(roleId)
    ? roles.filter((id) => id !== roleId)
    : [...roles, roleId];
  return sortRolesInPersonaOrder(next);
}
