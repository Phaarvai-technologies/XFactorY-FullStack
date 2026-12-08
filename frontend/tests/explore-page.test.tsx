/**
 * XF-13: /explore is a real page (not 404). Signed-in users load manufacturers;
 * signed-out users see a sign-in gate. Reuses the Visionary manufacturers API.
 */
import "./setup";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ExplorePage from "@/app/explore/page";
import { ExploreDiscovery } from "@/components/explore/ExploreDiscovery";
import { ROLE_PORTALS } from "@/lib/roles/portals";
import { PERSONAS } from "@/types/personas";
import { session } from "./mocks/clerk";

const manufacturers = vi.hoisted(() => vi.fn());
vi.mock("@/lib/visionary/api", () => ({
  useVisionaryApi: () => ({ manufacturers }),
  errorMessage: (_e: unknown, fallback: string) => fallback,
}));

const PAGES = import.meta.glob<{ default: unknown }>("../src/app/**/page.tsx");

beforeEach(() => {
  manufacturers.mockReset();
  session.isLoaded = true;
  session.isSignedIn = true;
  session.userId = "user_explore";
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  session.isSignedIn = true;
});

describe("XF-13 /explore", () => {
  it("has a Next.js page at /explore (no 404)", () => {
    expect(PAGES["../src/app/explore/page.tsx"]).toBeDefined();
  });

  it("signed-out users see a sign-in gate, not a blank 404", async () => {
    session.isSignedIn = false;
    await act(async () => {
      render(<ExplorePage />);
    });
    expect(screen.getByRole("heading", { name: "Explore manufacturers" })).toBeInTheDocument();
    expect(document.querySelector('.explore-gate a[href="/sign-in?redirect_url=%2Fexplore"]')).not.toBeNull();
    expect(manufacturers).not.toHaveBeenCalled();
  });

  it("signed-in users load manufacturers with search and sort", async () => {
    manufacturers.mockResolvedValue([
      {
        id: "m1",
        name: "Alpha Works",
        location: "Chennai",
        category: "CNC",
        capabilities: "CNC",
        about: "",
        machines: ["CNC Machining"],
        products: [],
        capacity: 1000,
        moq: 0,
        availability: "Available",
        logo: null,
        verified: true,
        status: "active",
      },
    ]);
    await act(async () => {
      render(<ExploreDiscovery />);
    });
    expect(await screen.findByText("Alpha Works")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("Search by name, city, or company...")).toBeInTheDocument();
    expect(screen.getByLabelText("Sort by")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Start a project match" })).toHaveAttribute(
      "href",
      "/visionaries/flow",
    );
  });

  it("shows an error state with retry when the API fails", async () => {
    manufacturers.mockRejectedValue(new Error("down"));
    await act(async () => {
      render(<ExploreDiscovery />);
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(/Couldn’t load manufacturers/);
    manufacturers.mockResolvedValue([]);
    await act(async () => {
      screen.getByRole("button", { name: "Try again" }).click();
    });
    await waitFor(() => expect(screen.getByText(/No discoverable manufacturers/)).toBeInTheDocument());
  });
});

describe("XF-14 role display names", () => {
  it("PERSONAS and ROLE_PORTALS use the same Logistics / Legal labels", () => {
    expect(PERSONAS.find((p) => p.id === "logistics_provider")?.name).toBe("Logistics Provider");
    expect(PERSONAS.find((p) => p.id === "legal_writer")?.name).toBe("Legal Writer / Auditor");
    expect(ROLE_PORTALS.logistics_provider.name).toBe("Logistics Provider");
    expect(ROLE_PORTALS.legal_writer.name).toBe("Legal Writer / Auditor");
  });
});
