import type { PersonaId } from "@/types/personas";
import { isPersonaId, PERSONAS } from "@/types/personas";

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

export function toggleRole(roles: PersonaId[], roleId: PersonaId): PersonaId[] {
  const next = roles.includes(roleId)
    ? roles.filter((id) => id !== roleId)
    : [...roles, roleId];
  return sortRolesInPersonaOrder(next);
}
