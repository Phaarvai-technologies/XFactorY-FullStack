import "./setup";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const authState = vi.hoisted(() => ({
  isLoaded: true,
  isSignedIn: true,
  getToken: vi.fn(async () => "tok"),
}));

const nav = vi.hoisted(() => ({
  push: vi.fn(),
}));

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => authState,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => nav,
}));

import { RoleSelection } from "@/components/onboarding/RoleSelection";
import {
  destinationForIdentity,
  isGenericPostLoginPath,
  resolvePostLoginDestination,
} from "@/lib/auth/postLoginDestination";
import {
  readSelectedRoles,
  sortRolesInPersonaOrder,
  toggleRole,
  writeSelectedRoles,
} from "@/lib/auth/roles";

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
  authState.isLoaded = true;
  authState.isSignedIn = true;
  authState.getToken = vi.fn(async () => "tok");
  nav.push.mockReset();
});

describe("sortRolesInPersonaOrder / toggleRole", () => {
  it("keeps PERSONAS catalog order regardless of click order", () => {
    expect(sortRolesInPersonaOrder(["visionary", "manufacturer", "vendor"])).toEqual([
      "manufacturer",
      "visionary",
      "vendor",
    ]);
    expect(toggleRole(["visionary"], "manufacturer")).toEqual(["manufacturer", "visionary"]);
    expect(toggleRole(["manufacturer", "visionary"], "visionary")).toEqual(["manufacturer"]);
  });

  it("round-trips localStorage in catalog order", () => {
    writeSelectedRoles(["vendor", "manufacturer"]);
    expect(readSelectedRoles()).toEqual(["manufacturer", "vendor"]);
  });
});

describe("post-login destination", () => {
  it("treats home and onboarding paths as generic", () => {
    expect(isGenericPostLoginPath("/")).toBe(true);
    expect(isGenericPostLoginPath("/onboarding/roles")).toBe(true);
    expect(isGenericPostLoginPath("/manufacturer/dashboard")).toBe(false);
    expect(isGenericPostLoginPath("/visionaries/flow")).toBe(false);
  });

  it("routes by saved roles without forcing one dashboard for every role", () => {
    expect(
      destinationForIdentity({ roles: ["manufacturer", "visionary"], manufacturerAccountExists: true }),
    ).toBe("/manufacturer/dashboard");
    expect(
      destinationForIdentity({ roles: ["manufacturer"], manufacturerAccountExists: false }),
    ).toBe("/manufacturer/account");
    expect(
      destinationForIdentity({ roles: ["visionary"], manufacturerAccountExists: false }),
    ).toBe("/visionaries/flow");
    expect(destinationForIdentity({ roles: [], manufacturerAccountExists: false })).toBe(
      "/onboarding/roles",
    );
  });

  it("keeps deep-links and resolves generic paths from GET /identity/me", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(
        JSON.stringify({ roles: ["visionary", "manufacturer"], manufacturerAccountExists: true }),
        { status: 200 },
      ),
    );
    await expect(
      resolvePostLoginDestination("tok", "/manufacturer/dashboard", fetchImpl as unknown as typeof fetch),
    ).resolves.toBe("/manufacturer/dashboard");
    expect(fetchImpl).not.toHaveBeenCalled();

    await expect(
      resolvePostLoginDestination("tok", "/onboarding/roles", fetchImpl as unknown as typeof fetch),
    ).resolves.toBe("/manufacturer/dashboard");
    expect(fetchImpl).toHaveBeenCalled();
  });
});

describe("RoleSelection hydrate race (XF-03)", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  function roleCard(name: "Manufacturer" | "Visionary") {
    return screen.getByRole("button", { name: new RegExp(`^${name} —`) });
  }

  it("restores saved Manufacturer + Visionary from GET /identity/me", async () => {
    let release: (value: Response) => void = () => undefined;
    const pending = new Promise<Response>((resolve) => {
      release = resolve;
    });
    vi.stubGlobal("fetch", async () => pending);

    render(<RoleSelection />);
    expect(screen.getByRole("button", { name: /Continue/i })).toBeDisabled();

    await act(async () => {
      release(
        new Response(
          JSON.stringify({ roles: ["visionary", "manufacturer"], manufacturerAccountExists: true }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
      await pending;
    });

    await waitFor(() => {
      expect(roleCard("Manufacturer")).toHaveAttribute("aria-pressed", "true");
      expect(roleCard("Visionary")).toHaveAttribute("aria-pressed", "true");
    });
    expect(screen.getByRole("button", { name: /Continue/i })).toBeEnabled();
    expect(readSelectedRoles()).toEqual(["manufacturer", "visionary"]);
  });

  it("keeps the first card click when a slow GET /identity/me finishes later", async () => {
    let release: (value: Response) => void = () => undefined;
    const pending = new Promise<Response>((resolve) => {
      release = resolve;
    });
    vi.stubGlobal("fetch", async () => pending);

    render(<RoleSelection />);
    fireEvent.click(roleCard("Manufacturer"));
    expect(roleCard("Manufacturer")).toHaveAttribute("aria-pressed", "true");

    await act(async () => {
      release(
        new Response(
          JSON.stringify({ roles: [], manufacturerAccountExists: false }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
      await pending;
    });

    await waitFor(() => expect(screen.getByRole("button", { name: /Continue/i })).toBeEnabled());
    expect(roleCard("Manufacturer")).toHaveAttribute("aria-pressed", "true");
  });

  it("deselects one role without clearing the others", async () => {
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(
          JSON.stringify({ roles: ["manufacturer", "visionary"], manufacturerAccountExists: true }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    );
    render(<RoleSelection />);
    await waitFor(() => expect(roleCard("Manufacturer")).toHaveAttribute("aria-pressed", "true"));
    fireEvent.click(roleCard("Visionary"));
    expect(roleCard("Manufacturer")).toHaveAttribute("aria-pressed", "true");
    expect(roleCard("Visionary")).toHaveAttribute("aria-pressed", "false");
  });

  it("keeps persona cards in fixed PERSONAS order", () => {
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(
          JSON.stringify({ roles: [], manufacturerAccountExists: false }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    );
    render(<RoleSelection />);
    const titles = screen.getAllByText(/^(Manufacturer|Visionary|Vendor|Logistics Provider|Labour Supplier|Legal Writer|Investor|Market Lead)$/);
    expect(titles.map((node) => node.textContent)).toEqual([
      "Manufacturer",
      "Visionary",
      "Vendor",
      "Logistics Provider",
      "Labour Supplier",
      "Legal Writer",
      "Investor",
      "Market Lead",
    ]);
  });
});
