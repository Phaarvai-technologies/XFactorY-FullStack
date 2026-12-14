import "./setup";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const authState = vi.hoisted(() => ({
  isLoaded: true,
  isSignedIn: true,
  userId: "user_roles",
  getToken: vi.fn(async () => "tok") as () => Promise<string | null>,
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
import { resetSavedIdentityCache } from "@/lib/auth/identity";
import {
  destinationForIdentity,
  isGenericPostLoginPath,
  normalizeIdentity,
  resolvePostLoginDestination,
} from "@/lib/auth/postLoginDestination";
import { sortRolesInPersonaOrder, toggleRole } from "@/lib/auth/roles";

type Call = { method: string; url: string; body: unknown };
let calls: Call[] = [];

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** Backend stand-in: each GET /identity/me takes the next queued answer (a Response or a
 * promise of one); PUT /identity/me/roles echoes what was saved. */
function backend(gets: (Response | Promise<Response>)[]) {
  vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
    const url = String(input);
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(String(init.body)) : null;
    calls.push({ method, url, body });
    if (method === "PUT" && url.endsWith("/identity/me/roles")) {
      return json({ roles: (body as { roles: string[] }).roles, manufacturerAccountExists: true });
    }
    if (method === "GET" && url.endsWith("/identity/me")) {
      const next = gets.shift();
      if (!next) throw new Error("no queued GET /identity/me answer");
      return next;
    }
    throw new Error(`unexpected request ${method} ${url}`);
  });
}

function deferred() {
  let resolve: (value: Response) => void = () => undefined;
  const promise = new Promise<Response>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function roleCard(name: "Manufacturer" | "Visionary" | "Vendor") {
  return screen.getByRole("button", { name: new RegExp(`^${name} —`) });
}

const continueButton = () => screen.getByRole("button", { name: "Continue" });
const puts = () => calls.filter((c) => c.method === "PUT");

beforeEach(() => {
  calls = [];
  resetSavedIdentityCache();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  authState.isLoaded = true;
  authState.isSignedIn = true;
  authState.getToken = vi.fn(async () => "tok");
  nav.push.mockReset();
  window.localStorage.clear();
});

describe("role ordering helpers", () => {
  it("keeps PERSONAS catalog order regardless of click order", () => {
    expect(sortRolesInPersonaOrder(["visionary", "manufacturer", "vendor"])).toEqual([
      "manufacturer",
      "visionary",
      "vendor",
    ]);
    expect(toggleRole(["visionary"], "manufacturer")).toEqual(["manufacturer", "visionary"]);
    expect(toggleRole(["manufacturer", "visionary"], "visionary")).toEqual(["manufacturer"]);
  });

  it("normalizes the backend answer (unknown roles dropped, fixed order)", () => {
    expect(
      normalizeIdentity({ roles: ["visionary", "admin", "manufacturer"], manufacturerAccountExists: true }),
    ).toEqual({ roles: ["manufacturer", "visionary"], manufacturerAccountExists: true });
    expect(normalizeIdentity(null)).toEqual({ roles: [], manufacturerAccountExists: false });
  });
});

describe("post-login destination by saved roles", () => {
  it("treats home and onboarding paths as generic, deep-links as explicit", () => {
    expect(isGenericPostLoginPath("/")).toBe(true);
    expect(isGenericPostLoginPath("/onboarding/roles")).toBe(true);
    expect(isGenericPostLoginPath("/manufacturer/dashboard")).toBe(false);
    expect(isGenericPostLoginPath("/visionaries/flow")).toBe(false);
  });

  it.each([
    ["Manufacturer + Visionary, details saved", ["manufacturer", "visionary"], true, "/manufacturer/dashboard"],
    ["Manufacturer + Visionary, details not saved", ["visionary", "manufacturer"], false, "/manufacturer/account"],
    ["Manufacturer only", ["manufacturer"], true, "/manufacturer/dashboard"],
    ["Visionary only (no Manufacturer account needed)", ["visionary"], false, "/visionaries/flow"],
    ["a role in pilot (Vendor) → its pilot page", ["vendor"], false, "/vendor/dashboard"],
    ["Manufacturer + Visionary + Vendor → choose on the workspace page", ["manufacturer", "visionary", "vendor"], true, "/app"],
    ["new account without roles", [], false, "/onboarding/roles"],
  ])("%s", (_label, roles, accountExists, expected) => {
    expect(destinationForIdentity(normalizeIdentity({ roles, manufacturerAccountExists: accountExists }))).toBe(
      expected,
    );
  });

  it("keeps deep-links; generic paths go home after sign-in; no roles → onboarding; falls back on failure", async () => {
    const ok = vi.fn(async () => json({ roles: ["visionary"], manufacturerAccountExists: false }));
    await expect(
      resolvePostLoginDestination("tok", "/manufacturer/dashboard", ok as unknown as typeof fetch),
    ).resolves.toBe("/manufacturer/dashboard");
    expect(ok).not.toHaveBeenCalled();
    await expect(
      resolvePostLoginDestination("tok", "/onboarding/roles", ok as unknown as typeof fetch),
    ).resolves.toBe("/");

    const empty = vi.fn(async () => json({ roles: [], manufacturerAccountExists: false }));
    await expect(
      resolvePostLoginDestination("tok", "/", empty as unknown as typeof fetch),
    ).resolves.toBe("/onboarding/roles");

    const down = vi.fn(async () => json({ detail: "db" }, 500));
    await expect(
      resolvePostLoginDestination("tok", "/onboarding/roles", down as unknown as typeof fetch),
    ).resolves.toBe("/onboarding/roles");
  });
});

describe("Roles page (/onboarding/roles)", () => {
  it("restores saved Manufacturer + Visionary from the backend; nothing is selectable while loading", async () => {
    const answer = deferred();
    backend([answer.promise]);
    render(<RoleSelection />);

    expect(roleCard("Manufacturer")).toBeDisabled();
    expect(continueButton()).toBeDisabled();
    expect(screen.getByText("Loading your saved roles…")).toBeInTheDocument();

    await act(async () => {
      answer.resolve(json({ roles: ["visionary", "manufacturer"], manufacturerAccountExists: true }));
    });

    await waitFor(() => expect(roleCard("Manufacturer")).toHaveAttribute("aria-pressed", "true"));
    expect(roleCard("Visionary")).toHaveAttribute("aria-pressed", "true");
    expect(roleCard("Vendor")).toHaveAttribute("aria-pressed", "false");
    expect(continueButton()).toBeEnabled();
    expect(screen.getByText("2 roles selected.")).toBeInTheDocument();
    expect(window.localStorage.length).toBe(0); // the database is the only copy
  });

  it("a click during loading cannot replace the saved roles: Continue saves BOTH roles", async () => {
    const answer = deferred();
    backend([answer.promise]);
    render(<RoleSelection />);

    // The old bug: this click made the page save ["manufacturer"] and deactivate Visionary.
    fireEvent.click(roleCard("Manufacturer"));

    await act(async () => {
      answer.resolve(json({ roles: ["manufacturer", "visionary"], manufacturerAccountExists: true }));
    });
    await waitFor(() => expect(continueButton()).toBeEnabled());
    expect(roleCard("Manufacturer")).toHaveAttribute("aria-pressed", "true");
    expect(roleCard("Visionary")).toHaveAttribute("aria-pressed", "true");

    await act(async () => {
      fireEvent.click(continueButton());
    });
    expect(puts()).toHaveLength(1);
    expect(puts()[0].body).toEqual({ roles: ["manufacturer", "visionary"] });
    expect(nav.push).toHaveBeenCalledWith("/manufacturer/dashboard");
  });

  it("first click after loading selects at once; deselecting one role keeps the other", async () => {
    backend([json({ roles: ["manufacturer", "visionary"], manufacturerAccountExists: true })]);
    render(<RoleSelection />);
    await waitFor(() => expect(roleCard("Visionary")).toHaveAttribute("aria-pressed", "true"));

    fireEvent.click(roleCard("Vendor"));
    expect(roleCard("Vendor")).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(roleCard("Visionary"));
    expect(roleCard("Visionary")).toHaveAttribute("aria-pressed", "false");
    expect(roleCard("Manufacturer")).toHaveAttribute("aria-pressed", "true");

    await act(async () => {
      fireEvent.click(continueButton());
    });
    expect(puts()[0].body).toEqual({ roles: ["manufacturer", "vendor"] });
  });

  it("new account without roles: nothing selected, Continue enabled after one click, Visionary-only goes to the Visionary flow", async () => {
    backend([json({ roles: [], manufacturerAccountExists: false })]);
    render(<RoleSelection />);
    await waitFor(() => expect(roleCard("Visionary")).toBeEnabled());
    expect(continueButton()).toBeDisabled();

    fireEvent.click(roleCard("Visionary"));
    expect(continueButton()).toBeEnabled();
    vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
      calls.push({ method: init.method ?? "GET", url: String(input), body: JSON.parse(String(init.body)) });
      return json({ roles: ["visionary"], manufacturerAccountExists: false });
    });
    await act(async () => {
      fireEvent.click(continueButton());
    });
    expect(puts()[0].body).toEqual({ roles: ["visionary"] });
    expect(nav.push).toHaveBeenCalledWith("/visionaries/flow");
  });

  it("load failure never shows an empty account as saveable and never saves; Try again restores the roles", async () => {
    backend([
      json({ detail: "Database unavailable" }, 500),
      json({ roles: ["manufacturer", "visionary"], manufacturerAccountExists: true }),
    ]);
    render(<RoleSelection />);

    await waitFor(() => expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
    expect(roleCard("Manufacturer")).toBeDisabled();
    fireEvent.click(roleCard("Manufacturer"));
    expect(puts()).toHaveLength(0);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    });
    await waitFor(() => expect(roleCard("Visionary")).toHaveAttribute("aria-pressed", "true"));
    expect(roleCard("Manufacturer")).toHaveAttribute("aria-pressed", "true");
    expect(continueButton()).toBeEnabled();
  });

  it("an older response arriving last cannot overwrite the newer one", async () => {
    const first = deferred();
    const second = deferred();
    backend([first.promise, second.promise]);
    const view = render(<RoleSelection />);
    await waitFor(() => expect(calls).toHaveLength(1));

    // Session token refreshed: the page loads again while the first request is still open.
    authState.getToken = vi.fn(async () => "tok-2");
    view.rerender(<RoleSelection />);
    await waitFor(() => expect(calls).toHaveLength(2));

    await act(async () => {
      second.resolve(json({ roles: ["manufacturer", "visionary"], manufacturerAccountExists: true }));
    });
    await act(async () => {
      first.resolve(json({ roles: [], manufacturerAccountExists: false }));
    });

    await waitFor(() => expect(roleCard("Visionary")).toHaveAttribute("aria-pressed", "true"));
    expect(roleCard("Manufacturer")).toHaveAttribute("aria-pressed", "true");
  });

  it("a failed save keeps the selection and reports the error; nothing navigates", async () => {
    backend([json({ roles: ["manufacturer", "visionary"], manufacturerAccountExists: true })]);
    render(<RoleSelection />);
    await waitFor(() => expect(continueButton()).toBeEnabled());

    vi.stubGlobal("fetch", async () => json({ detail: "Couldn’t save right now" }, 500));
    await act(async () => {
      fireEvent.click(continueButton());
    });
    expect(nav.push).not.toHaveBeenCalled();
    expect(roleCard("Manufacturer")).toHaveAttribute("aria-pressed", "true");
    expect(roleCard("Visionary")).toHaveAttribute("aria-pressed", "true");
    expect(continueButton()).toBeEnabled();
  });

  it("keeps persona cards in fixed PERSONAS order", async () => {
    backend([json({ roles: [], manufacturerAccountExists: false })]);
    render(<RoleSelection />);
    await waitFor(() => expect(roleCard("Manufacturer")).toBeEnabled());
    const titles = screen.getAllByText(
      /^(Manufacturer|Visionary|Vendor|Logistics Provider|Labour Supplier|Legal Writer \/ Auditor|Investor|Market Lead)$/,
    );
    expect(titles.map((node) => node.textContent)).toEqual([
      "Manufacturer",
      "Visionary",
      "Vendor",
      "Logistics Provider",
      "Labour Supplier",
      "Legal Writer / Auditor",
      "Investor",
      "Market Lead",
    ]);
  });
});
