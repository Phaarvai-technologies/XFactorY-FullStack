/**
 * After admin approval the dashboard must unlock from a fresh bootstrap without a browser refresh.
 * Covers the lock UI clearing when access.unlocked flips (what ManufacturerApp does after
 * refreshBootstrap / notification news).
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DashboardScreen } from "@/components/manufacturer/DashboardScreen";
import { createInitialManufacturerState } from "@/lib/manufacturer/types";

vi.mock("@/components/manufacturer/NotificationBell", () => ({
  NotificationBell: ({ onNews }: { onNews?: () => void }) => (
    <button type="button" onClick={() => onNews?.()}>
      Simulate approval news
    </button>
  ),
}));
vi.mock("@/components/manufacturer/AccountMenu", () => ({ AccountMenu: () => null }));

const PENDING = "Your manufacturer application is awaiting admin approval.";
const noop = () => undefined;
const flags = {
  companyDetailsDone: false,
  locationDone: false,
  certsDone: false,
  infraDone: false,
  faqDone: false,
};

describe("dashboard unlock after approval news", () => {
  it("forwards notification news to the parent while locked", () => {
    const onNotificationNews = vi.fn();
    render(
      <DashboardScreen
        state={createInitialManufacturerState()}
        pct={15}
        flags={flags}
        lock={{ message: PENDING }}
        onOpenProfileWizard={noop}
        onOpenMachineryWizard={noop}
        onEditMachinery={noop}
        onSetMachineryStatus={noop}
        onSaveCapacity={noop}
        onCycleDay={noop}
        onOpenRecurringModal={noop}
        onAcceptBooking={noop}
        onDeclineBooking={noop}
        onBackToLanding={noop}
        showToast={noop}
        onNotificationNews={onNotificationNews}
      />,
    );
    expect(screen.getByText(PENDING)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Simulate approval news" }));
    expect(onNotificationNews).toHaveBeenCalledTimes(1);
  });

  it("clears the lock card when approval access is unlocked (no refresh required)", () => {
    const { rerender } = render(
      <DashboardScreen
        state={createInitialManufacturerState()}
        pct={15}
        flags={flags}
        lock={{ message: PENDING }}
        onOpenProfileWizard={noop}
        onOpenMachineryWizard={noop}
        onEditMachinery={noop}
        onSetMachineryStatus={noop}
        onSaveCapacity={noop}
        onCycleDay={noop}
        onOpenRecurringModal={noop}
        onAcceptBooking={noop}
        onDeclineBooking={noop}
        onBackToLanding={noop}
        showToast={noop}
      />,
    );
    expect(screen.getByText(PENDING)).toBeInTheDocument();

    rerender(
      <DashboardScreen
        state={createInitialManufacturerState()}
        pct={15}
        flags={flags}
        lock={null}
        onOpenProfileWizard={noop}
        onOpenMachineryWizard={noop}
        onEditMachinery={noop}
        onSetMachineryStatus={noop}
        onSaveCapacity={noop}
        onCycleDay={noop}
        onOpenRecurringModal={noop}
        onAcceptBooking={noop}
        onDeclineBooking={noop}
        onBackToLanding={noop}
        showToast={noop}
      />,
    );
    expect(screen.queryByText(PENDING)).toBeNull();
    expect(screen.getByRole("button", { name: "Complete remaining details" })).toBeInTheDocument();
  });
});
