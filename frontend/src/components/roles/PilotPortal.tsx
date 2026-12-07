import type { Metadata } from "next";
import { Footer } from "@/components/layout/Footer";
import { Header } from "@/components/layout/Header";
import { PilotStrip } from "@/components/layout/PilotStrip";
import { OtherRoleLinks } from "@/components/roles/RolePortalLinks";
import { Button } from "@/components/ui/Button";
import { ROLE_PORTALS } from "@/lib/roles/portals";
import type { PersonaId } from "@/types/personas";

export const PILOT_STATUS = "Currently in Pilot";
export const PILOT_MESSAGE =
  "We are currently developing and piloting this part of the XFactorY platform. This role is not yet fully available. We are working to bring you the tools and opportunities needed to participate in the XFactorY ecosystem.";
export const PILOT_THANKS =
  "Thank you for your interest in joining XFactorY. Stay tuned for updates as we expand the platform.";
/** The home page's role catalog, where Manufacturer and Visionary can be opened. */
export const EXPLORE_ROLES_HREF = "/#explore";

export function pilotPortalTitle(role: PersonaId): string {
  return `Welcome to XFactorY ${ROLE_PORTALS[role].portalName} Portal`;
}

export function pilotPortalMetadata(role: PersonaId): Metadata {
  return {
    title: `${ROLE_PORTALS[role].portalName} Portal — XfactorY`,
    description: "This part of the XfactorY platform is currently in pilot.",
  };
}

/**
 * Landing page of a role that is not yet available (status "pilot" in lib/roles/portals.ts).
 * Shared by the role's signed-in portal route and its public Explore page.
 */
export function PilotPortal({ role }: { role: PersonaId }) {
  return (
    <>
      <PilotStrip />
      <Header />
      <main className="app-shell pilot-portal">
        <div className="wrap">
          <section className="pilot-portal-card" aria-labelledby="pilot-portal-title">
            <div className="footer-pilot-badge pilot-portal-status">
              <span className="pilot-dot" aria-hidden="true" /> {PILOT_STATUS}
            </div>
            <h1 id="pilot-portal-title">{pilotPortalTitle(role)}</h1>
            <p>{PILOT_MESSAGE}</p>
            <p>{PILOT_THANKS}</p>
            <div className="role-actions">
              <Button href="/" variant="primary">
                Back to Home
              </Button>
              <Button href={EXPLORE_ROLES_HREF} variant="ghost">
                Explore Other Available Roles
              </Button>
            </div>
          </section>
          <OtherRoleLinks current={role} />
        </div>
      </main>
      <Footer />
    </>
  );
}
