/**
 * XF-03: an account keeps access to every saved role's workspace. Saved roles come from
 * GET /identity/me; Visionary projects from GET /visionary/me (both stubbed here).
 */
import "./setup";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountMenu } from "@/components/manufacturer/AccountMenu";
import { FlowHeader } from "@/components/visionary/FlowChrome";
import { VisionaryFlow } from "@/components/visionary/VisionaryFlow";
import { VisionaryOverview } from "@/components/visionary/VisionaryOverview";
import { resetSavedIdentityCache } from "@/lib/auth/identity";
import { setVisionaryData, type VisionaryData } from "@/lib/visionary/store";
import { session } from "./mocks/clerk";
import { nav } from "./mocks/navigation";

const visionary = vi.hoisted(() => ({ data: null as unknown, loads: 0 }));

vi.mock("@/lib/visionary/api", () => ({
  useVisionaryApi: () => ({
    load: async () => {
      visionary.loads += 1;
      if (visionary.data instanceof Error) throw visionary.data;
      const { setVisionaryData: set } = await import("@/lib/visionary/store");
      set(visionary.data as never);
      return visionary.data;
    },
  }),
  errorMessage: (_e: unknown, fallback: string) => fallback,
}));

const EMPTY: VisionaryData = { profile: null, idea: null, stage: "", requirements: null, projects: [], requests: [] };
const WITH_PROJECT: VisionaryData = {
  ...EMPTY,
  projects: [
    {
      id: "p1",
      project: "Customized Coffee Cups",
      idea: "Branded cups",
      product: "Paper cups",
      industry: "Food & Beverage",
      stage: "Idea Stage",
      status: "Draft",
      requirements: null,
      created_at: "2026-12-01T00:00:00Z",
    },
  ],
};

let identityCalls = 0;
function identity(roles: string[], manufacturerAccountExists: boolean) {
  identityCalls = 0;
  vi.stubGlobal("fetch", async (input: string) => {
    if (!String(input).endsWith("/identity/me")) throw new Error(`unexpected request ${input}`);
    identityCalls += 1;
    return new Response(JSON.stringify({ roles, manufacturerAccountExists }), { status: 200 });
  });
}

beforeEach(() => {
  resetSavedIdentityCache();
  session.isSignedIn = true;
  session.userId = "user_both";
  nav.pushed = [];
  nav.replaced = [];
  visionary.loads = 0;
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/visionaries/flow");
  setVisionaryData(EMPTY);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Visionary workflow after sign-in", () => {
  it("existing Visionary with saved projects opens My Projects, not step 1", async () => {
    visionary.data = WITH_PROJECT;
    await act(async () => {
      render(<VisionaryFlow />);
    });
    expect(await screen.findByRole("heading", { name: "My Projects" })).toBeInTheDocument();
    expect(screen.getByText("Customized Coffee Cups")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /let’s start with you/i })).toBeNull();
  });

  it("new Visionary without saved data starts at step 1", async () => {
    visionary.data = EMPTY;
    await act(async () => {
      render(<VisionaryFlow />);
    });
    expect(screen.getByRole("heading", { name: /let’s start with you/i })).toBeInTheDocument();
  });

  it("an explicit ?slide= link (from the Manufacturer Dashboard) is honoured", async () => {
    visionary.data = WITH_PROJECT;
    window.history.replaceState(null, "", "/visionaries/flow?slide=projects");
    await act(async () => {
      render(<VisionaryFlow />);
    });
    expect(screen.getByRole("heading", { name: "My Projects" })).toBeInTheDocument();
  });
});

describe("Visionary overview (/visionaries) is only for first-time visitors", () => {
  const PROFILE = { name: "Priya Raman", role: "Entrepreneur", org: "Brew Co", location: "Chennai", intro: "" };
  const overviewHeading = () => screen.queryByRole("heading", { name: "Turn your ideas into reality." });

  it("Visionary who already entered details goes straight to the flow; overview never shown", async () => {
    visionary.data = { ...EMPTY, profile: PROFILE };
    await act(async () => {
      render(<VisionaryOverview />);
    });
    await waitFor(() => expect(nav.replaced).toEqual(["/visionaries/flow"]));
    expect(overviewHeading()).toBeNull();
  });

  it("Visionary with saved projects also skips the overview", async () => {
    visionary.data = WITH_PROJECT;
    await act(async () => {
      render(<VisionaryOverview />);
    });
    await waitFor(() => expect(nav.replaced).toEqual(["/visionaries/flow"]));
    expect(overviewHeading()).toBeNull();
  });

  it("signed-in user without Visionary details sees the overview", async () => {
    visionary.data = EMPTY;
    await act(async () => {
      render(<VisionaryOverview />);
    });
    expect(overviewHeading()).toBeInTheDocument();
    expect(nav.replaced).toEqual([]);
  });

  it("signed-out visitor sees the overview; nothing is loaded", async () => {
    session.isSignedIn = false;
    await act(async () => {
      render(<VisionaryOverview />);
    });
    expect(overviewHeading()).toBeInTheDocument();
    expect(visionary.loads).toBe(0);
  });

  it("saved details that fail to load: the overview is shown (not a blank page)", async () => {
    visionary.data = new Error("backend down");
    await act(async () => {
      render(<VisionaryOverview />);
    });
    expect(overviewHeading()).toBeInTheDocument();
    expect(nav.replaced).toEqual([]);
  });

  it("logo inside the flow leads to the landing page once details exist, to the overview before", () => {
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 500 }));
    setVisionaryData({ ...EMPTY, profile: PROFILE });
    const { unmount } = render(<FlowHeader />);
    expect(screen.getByRole("link", { name: "XfactorY home" })).toHaveAttribute("href", "/");
    unmount();

    setVisionaryData(EMPTY);
    render(<FlowHeader />);
    expect(screen.getByRole("link", { name: "XfactorY home" })).toHaveAttribute("href", "/visionaries");
  });
});

describe("Visionary header: link to the Manufacturer Dashboard", () => {
  it("Manufacturer + Visionary account sees the Manufacturer Dashboard link", async () => {
    identity(["manufacturer", "visionary"], true);
    render(<FlowHeader />);
    const link = await screen.findByRole("link", { name: "Manufacturer Dashboard" });
    expect(link).toHaveAttribute("href", "/manufacturer/dashboard");
  });

  it("Manufacturer details not saved yet → link goes to the details form", async () => {
    identity(["manufacturer", "visionary"], false);
    render(<FlowHeader />);
    expect(await screen.findByRole("link", { name: "Manufacturer Dashboard" })).toHaveAttribute(
      "href",
      "/manufacturer/account",
    );
  });

  it("Visionary-only account sees no Manufacturer link", async () => {
    identity(["visionary"], false);
    render(<FlowHeader />);
    await waitFor(() => expect(identityCalls).toBe(1));
    expect(screen.queryByRole("link", { name: "Manufacturer Dashboard" })).toBeNull();
  });

  it("identity lookup failing shows nothing extra (no crash)", async () => {
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 500 }));
    render(<FlowHeader />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.queryByRole("link", { name: "Manufacturer Dashboard" })).toBeNull();
  });
});

describe("Manufacturer Dashboard account menu: link to Visionary projects", () => {
  async function openMenu() {
    render(
      <div className="mfg-root">
        <AccountMenu>
          <span>Priya Raman</span>
        </AccountMenu>
      </div>,
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Priya Raman" }));
    });
  }

  it("no identity request until the menu is opened", () => {
    identity(["manufacturer", "visionary"], true);
    render(
      <AccountMenu>
        <span>Priya Raman</span>
      </AccountMenu>,
    );
    expect(identityCalls).toBe(0);
  });

  it("Manufacturer + Visionary account can open its Visionary projects", async () => {
    identity(["manufacturer", "visionary"], true);
    await openMenu();
    const item = await screen.findByRole("menuitem", { name: "Visionary projects" });
    fireEvent.click(item);
    expect(nav.pushed).toEqual(["/visionaries/flow?slide=projects"]);
  });

  it("Manufacturer-only account has no Visionary item", async () => {
    identity(["manufacturer"], true);
    await openMenu();
    await waitFor(() => expect(identityCalls).toBe(1));
    expect(screen.queryByRole("menuitem", { name: "Visionary projects" })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "Sign out" })).toBeInTheDocument();
  });
});
