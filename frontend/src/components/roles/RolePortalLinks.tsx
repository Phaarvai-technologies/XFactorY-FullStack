"use client";

import Link from "next/link";
import { useSavedIdentity } from "@/lib/auth/identity";
import type { IdentitySummary } from "@/lib/auth/postLoginDestination";
import { portalPathFor, ROLE_PORTALS } from "@/lib/roles/portals";
import type { PersonaId } from "@/types/personas";

/** One card per saved role, each opening that role's portal (or its Currently in Pilot page). */
export function RolePortalLinks({ identity, roles }: { identity: IdentitySummary; roles: PersonaId[] }) {
  return (
    <ul className="role-portal-list">
      {roles.map((role) => {
        const portal = ROLE_PORTALS[role];
        const pilot = portal.status === "pilot";
        return (
          <li key={role} className="role-portal-item">
            <div>
              <h3>{portal.name}</h3>
              <span className={`role-portal-status${pilot ? " pilot" : ""}`}>
                {pilot ? "Currently in Pilot" : "Available"}
              </span>
            </div>
            <Link
              className={`btn ${pilot ? "btn-ghost" : "btn-primary"}`}
              href={portalPathFor(role, identity.manufacturerAccountExists)}
            >
              Open {portal.portalLabel}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/** On a role's page: the signed-in user's other saved roles (nothing for visitors or single-role accounts). */
export function OtherRoleLinks({ current }: { current: PersonaId }) {
  const identity = useSavedIdentity();
  const others = identity?.roles.filter((role) => role !== current) ?? [];
  if (!identity || others.length === 0) return null;
  return (
    <section className="role-portal-others" aria-labelledby="other-roles-title">
      <h2 id="other-roles-title">Your other roles</h2>
      <RolePortalLinks identity={identity} roles={others} />
    </section>
  );
}
