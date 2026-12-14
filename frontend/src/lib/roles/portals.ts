/**
 * Where each marketplace role works, in one place. "available" roles have a working portal;
 * "pilot" roles open the shared Currently in Pilot page (components/roles/PilotPortal.tsx).
 *
 * Activating a pilot role: build its dashboard at `portalPath`, then set `status: "available"`.
 * Navigation (sign-in, role selection, the workspace page, menus) follows this table.
 */

import {
  MANUFACTURER_ACCOUNT_PATH,
  MANUFACTURER_DASHBOARD_PATH,
  MANUFACTURER_OVERVIEW_PATH,
} from "@/lib/auth/manufacturerAccess";
import { VISIONARY_FLOW_PATH, VISIONARY_OVERVIEW_PATH } from "@/lib/visionary/paths";
import { PERSONAS, type PersonaId } from "@/types/personas";

export type PortalStatus = "available" | "pilot";

export interface RolePortal {
  role: PersonaId;
  /** Role name as users read it ("Legal Writer / Auditor"). */
  name: string;
  /** "Welcome to XFactorY {portalName} Portal". */
  portalName: string;
  status: PortalStatus;
  /** Link text for the working area ("Manufacturer Dashboard", "Vendor Portal"). */
  portalLabel: string;
  /** Signed-in working area of the role. */
  portalPath: string;
  /** Public page about the role (home page "Explore role"). */
  explorePath: string;
}

export const WORKSPACES_PATH = "/app";

export const ROLE_PORTALS: Record<PersonaId, RolePortal> = {
  manufacturer: {
    role: "manufacturer",
    name: "Manufacturer",
    portalName: "Manufacturer",
    status: "available",
    portalLabel: "Manufacturer Dashboard",
    portalPath: MANUFACTURER_DASHBOARD_PATH,
    explorePath: MANUFACTURER_OVERVIEW_PATH,
  },
  visionary: {
    role: "visionary",
    name: "Visionary",
    portalName: "Visionary",
    status: "available",
    portalLabel: "Visionary Projects",
    portalPath: VISIONARY_FLOW_PATH,
    explorePath: VISIONARY_OVERVIEW_PATH,
  },
  vendor: {
    role: "vendor",
    name: "Vendor",
    portalName: "Vendor",
    status: "pilot",
    portalLabel: "Vendor Portal",
    portalPath: "/vendor/dashboard",
    explorePath: "/explore/vendor",
  },
  logistics_provider: {
    role: "logistics_provider",
    name: "Logistics Provider",
    portalName: "Logistics Provider",
    status: "pilot",
    portalLabel: "Logistics Provider Portal",
    portalPath: "/logistics-provider/dashboard",
    explorePath: "/explore/logistics-supplier",
  },
  labour_supplier: {
    role: "labour_supplier",
    name: "Labour Supplier",
    portalName: "Labour Supplier",
    status: "pilot",
    portalLabel: "Labour Supplier Portal",
    portalPath: "/labour-supplier/dashboard",
    explorePath: "/explore/labour-supplier",
  },
  legal_writer: {
    role: "legal_writer",
    name: "Legal Writer / Auditor",
    portalName: "Legal Writer / Auditor",
    status: "pilot",
    portalLabel: "Legal Writer / Auditor Portal",
    portalPath: "/legal-services/dashboard",
    explorePath: "/explore/legal-auditor",
  },
  investor: {
    role: "investor",
    name: "Investor",
    portalName: "Investor",
    status: "pilot",
    portalLabel: "Investor Portal",
    portalPath: "/investor/dashboard",
    explorePath: "/explore/investor",
  },
  market_lead: {
    role: "market_lead",
    name: "Market Lead",
    portalName: "Market Lead",
    status: "pilot",
    portalLabel: "Market Lead Portal",
    portalPath: "/market-lead/dashboard",
    explorePath: "/explore/market-lead",
  },
};

/** All roles in the fixed catalog order. */
export const ALL_PORTALS: RolePortal[] = PERSONAS.map((persona) => ROLE_PORTALS[persona.id]);

export function isPilotRole(role: PersonaId): boolean {
  return ROLE_PORTALS[role].status === "pilot";
}

/** Working area of one saved role. Manufacturer needs its details form once before the dashboard. */
export function portalPathFor(role: PersonaId, manufacturerAccountExists: boolean): string {
  if (role === "manufacturer" && !manufacturerAccountExists) return MANUFACTURER_ACCOUNT_PATH;
  return ROLE_PORTALS[role].portalPath;
}
