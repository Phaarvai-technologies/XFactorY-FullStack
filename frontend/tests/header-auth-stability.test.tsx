/**
 * XF-15: header avatar waits for Clerk to load so it does not vanish after back navigation;
 * Manufacturer dashboard always shows a Recent Activity section (empty or with real rows).
 */
import "./setup";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Header } from "@/components/layout/Header";
import { DashboardScreen } from "@/components/manufacturer/DashboardScreen";
import { session } from "./mocks/clerk";
import { createInitialManufacturerState } from "@/lib/manufacturer/types";

vi.mock("@/lib/manufacturer/notifications", () => ({
  useManufacturerNotifications: () => ({
    items: [],
    unread: 0,
    popup: null,
    correction: null,
    markRead: async () => undefined,
    dismissPopup: () => undefined,
  }),
}));

const EMPTY_STATE = {
  ...createInitialManufacturerState(),
  bookings: [],
  account: {
    ...createInitialManufacturerState().account,
    firstName: "Priya",
    lastName: "Raman",
    companyName: "Brew Co",
  },
};

afterEach(() => {
  cleanup();
  session.isLoaded = true;
  session.isSignedIn = true;
});

describe("header auth slot (XF-15)", () => {
  it("keeps a placeholder while Clerk is loading (no missing avatar gap)", () => {
    session.isLoaded = false;
    session.isSignedIn = false;
    const { container } = render(<Header />);
    expect(container.querySelector(".header-auth-slot")).not.toBeNull();
    expect(screen.queryByRole("link", { name: "Sign in" })).toBeNull();
  });

  it("shows Sign in when loaded and signed out", () => {
    session.isLoaded = true;
    session.isSignedIn = false;
    render(<Header />);
    expect(screen.getAllByRole("link", { name: "Sign in" }).length).toBeGreaterThan(0);
  });

  it("shows a single Clerk account control when signed in (no duplicate mounts)", () => {
    session.isLoaded = true;
    session.isSignedIn = true;
    render(<Header />);
    expect(screen.getAllByRole("button", { name: "Account" })).toHaveLength(1);
  });
});

describe("Recent Activity (XF-15)", () => {
  it("always renders the Recent Activity section, even with no events", () => {
    render(
      <div className="mfg-root">
        <DashboardScreen
          state={EMPTY_STATE}
          pct={20}
          flags={{
            companyDetailsDone: false,
            locationDone: false,
            certsDone: false,
            infraDone: false,
            faqDone: false,
          }}
          onOpenProfileWizard={() => undefined}
          onOpenMachineryWizard={() => undefined}
          onEditMachinery={() => undefined}
          onSetMachineryStatus={() => undefined}
          onSaveCapacity={() => undefined}
          onCycleDay={() => undefined}
          onOpenRecurringModal={() => undefined}
          onAcceptBooking={() => undefined}
          onDeclineBooking={() => undefined}
          onBackToLanding={() => undefined}
          showToast={() => undefined}
        />
      </div>,
    );
    expect(screen.getByText("Recent Activity")).toBeInTheDocument();
    expect(screen.getByText(/No recent activity yet/)).toBeInTheDocument();
  });

  it("lists a real booking in Recent Activity when present", () => {
    render(
      <div className="mfg-root">
        <DashboardScreen
          state={{
            ...EMPTY_STATE,
            bookings: [{ id: 1, buyer: "Acme", item: "CNC run", date: "2026-12-01", status: "New" }],
          }}
          pct={40}
          flags={{
            companyDetailsDone: true,
            locationDone: false,
            certsDone: false,
            infraDone: false,
            faqDone: false,
          }}
          onOpenProfileWizard={() => undefined}
          onOpenMachineryWizard={() => undefined}
          onEditMachinery={() => undefined}
          onSetMachineryStatus={() => undefined}
          onSaveCapacity={() => undefined}
          onCycleDay={() => undefined}
          onOpenRecurringModal={() => undefined}
          onAcceptBooking={() => undefined}
          onDeclineBooking={() => undefined}
          onBackToLanding={() => undefined}
          showToast={() => undefined}
        />
      </div>,
    );
    expect(screen.getByText("Recent Activity")).toBeInTheDocument();
    expect(screen.getByText("Booking · New")).toBeInTheDocument();
    expect(screen.getByText(/Acme · CNC run/)).toBeInTheDocument();
  });
});
