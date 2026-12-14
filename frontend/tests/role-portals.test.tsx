/**
 * XF-11: every selectable role has a working page. Manufacturer and Visionary keep their
 * portals; the six pilot roles open the shared Currently in Pilot page (signed-in portal route
 * and public Explore page). Accounts with several roles pick the role to open on the workspace
 * page instead of being sent to the Manufacturer Dashboard. Saved roles come from the backend.
 */
import "./setup";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PersonasSection } from "@/components/home/PersonasSection";
import { AccountMenu } from "@/components/manufacturer/AccountMenu";
import { RoleSelection } from "@/components/onboarding/RoleSelection";
import {
  EXPLORE_ROLES_HREF,
  PILOT_MESSAGE,
  PILOT_STATUS,
  PILOT_THANKS,
} from "@/components/roles/PilotPortal";
import { WorkspaceHub } from "@/components/roles/WorkspaceHub";
import { FlowHeader } from "@/components/visionary/FlowChrome";
import { resetSavedIdentityCache } from "@/lib/auth/identity";
import { destinationForIdentity, resolvePostLoginDestination } from "@/lib/auth/postLoginDestination";
import { ALL_PORTALS, isPilotRole, ROLE_PORTALS, WORKSPACES_PATH } from "@/lib/roles/portals";
import { PERSONAS, type PersonaId } from "@/types/personas";
import { session } from "./mocks/clerk";
import { nav } from "./mocks/navigation";

const PAGES = import.meta.glob<{ default: ComponentType }>("../src/app/**/page.tsx");
const pageFile = (path: string) => `../src/app${path}/page.tsx`;

async function renderRoute(path: string) {
  const load = PAGES[pageFile(path)];
  if (!load) throw new Error(`no page for ${path}`);
  const { default: Page } = await load();
  await act(async () => {
    render(<Page />);
  });
}

const PILOTS: [PersonaId, string][] = [
  ["vendor", "Welcome to XFactorY Vendor Portal"],
  ["logistics_provider", "Welcome to XFactorY Logistics Provider Portal"],
  ["labour_supplier", "Welcome to XFactorY Labour Supplier Portal"],
  ["legal_writer", "Welcome to XFactorY Legal Writer / Auditor Portal"],
  ["investor", "Welcome to XFactorY Investor Portal"],
  ["market_lead", "Welcome to XFactorY Market Lead Portal"],
];

let calls: { method: string; url: string; body: unknown }[] = [];
/** Backend stand-in: GET /identity/me answers the saved roles; PUT /identity/me/roles saves them. */
function backend(saved: { roles: string[]; manufacturerAccountExists: boolean } | "down") {
  vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
    const url = String(input);
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(String(init.body)) : null;
    calls.push({ method, url, body });
    if (saved === "down") return new Response(JSON.stringify({ detail: "Database unavailable" }), { status: 500 });
    if (method === "PUT" && url.endsWith("/identity/me/roles")) {
      saved = { ...saved, roles: (body as { roles: string[] }).roles };
    }
    if (url.endsWith("/identity/me") || url.endsWith("/identity/me/roles")) {
      return new Response(JSON.stringify(saved), { status: 200 });
    }
    throw new Error(`unexpected request ${method} ${url}`);
  });
}

beforeEach(() => {
  calls = [];
  resetSavedIdentityCache();
  session.isLoaded = true;
  session.isSignedIn = true;
  session.userId = "user_roles";
  nav.pushed = [];
  nav.replaced = [];
  window.localStorage.clear();
  window.sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("role registry", () => {
  it("covers every selectable role: Manufacturer and Visionary available, the other six in pilot", () => {
    expect(ALL_PORTALS.map((p) => p.role)).toEqual(PERSONAS.map((p) => p.id));
    expect(ALL_PORTALS.filter((p) => p.status === "available").map((p) => p.role)).toEqual([
      "manufacturer",
      "visionary",
    ]);
    expect(PILOTS.map(([role]) => role).every(isPilotRole)).toBe(true);
  });

  it("keeps the existing Manufacturer and Visionary destinations", () => {
    expect(ROLE_PORTALS.manufacturer.portalPath).toBe("/manufacturer/dashboard");
    expect(ROLE_PORTALS.visionary.portalPath).toBe("/visionaries/flow");
  });

  it("every role route has a page (no 404s), and no two roles share a route", () => {
    const paths = ALL_PORTALS.flatMap((p) => [p.portalPath, p.explorePath]);
    for (const path of [...paths, WORKSPACES_PATH]) expect(PAGES[pageFile(path)], path).toBeDefined();
    expect(new Set(paths).size).toBe(paths.length);
  });
});

describe.each(PILOTS)("%s pilot landing page", (role, title) => {
  const portal = ROLE_PORTALS[role];

  it.each([
    ["signed-in portal", portal.portalPath],
    ["public Explore page", portal.explorePath],
  ])("%s shows the Currently in Pilot page", async (_label, path) => {
    backend({ roles: [role], manufacturerAccountExists: false });
    await renderRoute(path);
    expect(screen.getByRole("heading", { level: 1, name: title })).toBeInTheDocument();
    expect(screen.getByText(PILOT_STATUS)).toBeInTheDocument();
    expect(screen.getByText(PILOT_MESSAGE)).toBeInTheDocument();
    expect(screen.getByText(PILOT_THANKS)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to Home" })).toHaveAttribute("href", "/");
    expect(screen.getByRole("link", { name: "Explore Other Available Roles" })).toHaveAttribute(
      "href",
      EXPLORE_ROLES_HREF,
    );
    // No dashboard features or made-up figures.
    const main = screen.getByRole("main");
    expect(main.querySelector("table, form, input")).toBeNull();
    expect(main.querySelector(".pilot-portal-card")?.textContent).not.toMatch(/\d/);
  });
});

describe("pilot page actions", () => {
  it("Explore Other Available Roles leads to the home role catalog, which opens Manufacturer and Visionary", () => {
    expect(EXPLORE_ROLES_HREF).toBe("/#explore");
    const { container } = render(<PersonasSection />);
    const catalog = container.querySelector("section#explore") as HTMLElement;
    expect(catalog).not.toBeNull();
    const hrefs = within(catalog)
      .getAllByRole("link")
      .map((link) => link.getAttribute("href"));
    expect(hrefs).toContain("/manufacturer");
    expect(hrefs).toContain("/visionaries");
    for (const [role] of PILOTS) expect(hrefs).toContain(ROLE_PORTALS[role].explorePath);
  });

  it("signed-in users with several roles can switch to their other roles from a pilot page", async () => {
    backend({ roles: ["manufacturer", "visionary", "vendor"], manufacturerAccountExists: true });
    await renderRoute("/vendor/dashboard");
    const others = await screen.findByRole("region", { name: "Your other roles" });
    expect(within(others).getByRole("link", { name: "Open Manufacturer Dashboard" })).toHaveAttribute(
      "href",
      "/manufacturer/dashboard",
    );
    expect(within(others).getByRole("link", { name: "Open Visionary Projects" })).toHaveAttribute(
      "href",
      "/visionaries/flow",
    );
    expect(within(others).queryByText("Vendor")).toBeNull();
  });

  it("signed-out visitors see the page without any account lookup", async () => {
    session.isSignedIn = false;
    backend("down");
    await renderRoute("/explore/vendor");
    expect(screen.getByRole("heading", { level: 1, name: "Welcome to XFactorY Vendor Portal" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Your other roles" })).toBeNull();
    expect(calls).toEqual([]);
  });
});

describe("where an account goes after sign-in / Continue", () => {
  const go = (roles: PersonaId[], manufacturerAccountExists = true) =>
    destinationForIdentity({ roles, manufacturerAccountExists });

  it("Manufacturer and Visionary keep their existing navigation", () => {
    expect(go(["manufacturer", "visionary"])).toBe("/manufacturer/dashboard");
    expect(go(["manufacturer", "visionary"], false)).toBe("/manufacturer/account");
    expect(go(["manufacturer"])).toBe("/manufacturer/dashboard");
    expect(go(["visionary"], false)).toBe("/visionaries/flow");
  });

  it.each(PILOTS)("only %s → its pilot page", (role) => {
    expect(go([role], false)).toBe(ROLE_PORTALS[role].portalPath);
  });

  it("several roles including a pilot role → the workspace page, never the Manufacturer Dashboard", () => {
    expect(go(["manufacturer", "visionary", "vendor"])).toBe(WORKSPACES_PATH);
    expect(go(["manufacturer", "vendor"], false)).toBe(WORKSPACES_PATH);
    expect(go(["visionary", "investor"])).toBe(WORKSPACES_PATH);
    expect(go(["vendor", "market_lead"])).toBe(WORKSPACES_PATH);
  });

  it("an explicit link to a pilot portal is kept through sign-in", async () => {
    const fetchSpy = vi.fn();
    await expect(
      resolvePostLoginDestination("tok", "/vendor/dashboard", fetchSpy as unknown as typeof fetch),
    ).resolves.toBe("/vendor/dashboard");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("role selection (Continue)", () => {
  const card = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name} —`) });

  it("Manufacturer + Visionary + Vendor opens the workspace page, not the Manufacturer Dashboard", async () => {
    backend({ roles: ["manufacturer", "visionary"], manufacturerAccountExists: true });
    render(<RoleSelection />);
    await waitFor(() => expect(card("Vendor")).toBeEnabled());
    fireEvent.click(card("Vendor"));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    });
    expect(calls.find((c) => c.method === "PUT")?.body).toEqual({ roles: ["manufacturer", "visionary", "vendor"] });
    expect(nav.pushed).toEqual(["/app"]);
  });

  it("only Vendor opens the Vendor pilot page", async () => {
    backend({ roles: [], manufacturerAccountExists: false });
    render(<RoleSelection />);
    await waitFor(() => expect(card("Vendor")).toBeEnabled());
    fireEvent.click(card("Vendor"));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    });
    expect(nav.pushed).toEqual(["/vendor/dashboard"]);
  });
});

describe("workspace page (/app)", () => {
  it("lists every saved role with its own destination; nothing opens automatically", async () => {
    backend({ roles: ["vendor", "manufacturer", "visionary"], manufacturerAccountExists: true });
    await renderRoute("/app");
    expect(screen.getByRole("heading", { name: "Choose a workspace" })).toBeInTheDocument();
    await screen.findByRole("link", { name: "Open Vendor Portal" });
    const items = Array.from(document.querySelectorAll<HTMLElement>(".role-portal-list > li"));
    expect(items.map((item) => item.querySelector("h3")?.textContent)).toEqual(["Manufacturer", "Visionary", "Vendor"]);
    expect(screen.getByRole("link", { name: "Open Manufacturer Dashboard" })).toHaveAttribute(
      "href",
      "/manufacturer/dashboard",
    );
    expect(screen.getByRole("link", { name: "Open Visionary Projects" })).toHaveAttribute("href", "/visionaries/flow");
    expect(screen.getByRole("link", { name: "Open Vendor Portal" })).toHaveAttribute("href", "/vendor/dashboard");
    expect(within(items[2]).getByText("Currently in Pilot")).toBeInTheDocument();
    expect(within(items[0]).getByText("Available")).toBeInTheDocument();
    expect(nav.pushed).toEqual([]);
    expect(nav.replaced).toEqual([]);
  });

  it("Manufacturer details not saved yet → its link goes to the details form", async () => {
    backend({ roles: ["manufacturer", "investor"], manufacturerAccountExists: false });
    render(<WorkspaceHub />);
    expect(await screen.findByRole("link", { name: "Open Manufacturer Dashboard" })).toHaveAttribute(
      "href",
      "/manufacturer/account",
    );
  });

  it("a failed lookup says so and can be retried", async () => {
    backend("down");
    render(<WorkspaceHub />);
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    backend({ roles: ["vendor"], manufacturerAccountExists: false });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    });
    expect(await screen.findByRole("link", { name: "Open Vendor Portal" })).toBeInTheDocument();
  });

  it("saved roles survive sign-out and sign-in (they come from the backend, not the browser)", async () => {
    backend({ roles: ["manufacturer", "visionary", "vendor"], manufacturerAccountExists: true });
    render(<WorkspaceHub />);
    await screen.findByRole("link", { name: "Open Vendor Portal" });
    cleanup();

    // Sign out: nothing about roles is left in the browser.
    session.isSignedIn = false;
    resetSavedIdentityCache();
    window.localStorage.clear();
    window.sessionStorage.clear();

    // Sign in again: the sign-in redirect and the workspace page both read the saved roles.
    session.isSignedIn = true;
    await expect(resolvePostLoginDestination("tok", "/")).resolves.toBe("/");
    render(<WorkspaceHub />);
    expect(await screen.findByRole("link", { name: "Open Manufacturer Dashboard" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open Visionary Projects" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open Vendor Portal" })).toBeInTheDocument();
  });
});

describe("links between portals for accounts with a pilot role", () => {
  it("Manufacturer Dashboard menu offers 'All my roles' when a pilot role is saved", async () => {
    backend({ roles: ["manufacturer", "vendor"], manufacturerAccountExists: true });
    render(
      <AccountMenu>
        <span>Priya Raman</span>
      </AccountMenu>,
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Priya Raman" }));
    });
    fireEvent.click(await screen.findByRole("menuitem", { name: "All my roles" }));
    expect(nav.pushed).toEqual(["/app"]);
  });

  it("Manufacturer + Visionary menus are unchanged (no extra item)", async () => {
    backend({ roles: ["manufacturer", "visionary"], manufacturerAccountExists: true });
    render(
      <AccountMenu>
        <span>Priya Raman</span>
      </AccountMenu>,
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Priya Raman" }));
    });
    await screen.findByRole("menuitem", { name: "Visionary projects" });
    expect(screen.queryByRole("menuitem", { name: "All my roles" })).toBeNull();
  });

  it("Visionary header links to the workspace page when a pilot role is saved", async () => {
    backend({ roles: ["visionary", "investor"], manufacturerAccountExists: false });
    render(<FlowHeader />);
    expect(await screen.findByRole("link", { name: "All my roles" })).toHaveAttribute("href", "/app");
    expect(screen.queryByRole("link", { name: "Manufacturer Dashboard" })).toBeNull();
  });
});
