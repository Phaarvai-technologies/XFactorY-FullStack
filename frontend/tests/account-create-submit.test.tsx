/**
 * Manufacturer account Create button: no double submit, session gate, form kept on failure.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AccountScreen, type AccountSubmission } from "@/components/manufacturer/AccountScreen";

const field = (id: string) => document.getElementById(id) as HTMLInputElement & HTMLSelectElement;

function fillValid() {
  fireEvent.change(field("acc-first"), { target: { value: "Jansi" } });
  fireEvent.change(field("acc-last"), { target: { value: "Rani" } });
  fireEvent.change(field("acc-email"), { target: { value: "jansi@gmail.com" } });
  fireEvent.change(field("acc-company"), { target: { value: "Rani Tools" } });
  fireEvent.change(field("acc-company-type"), { target: { value: "Other" } });
  fireEvent.change(field("acc-country"), { target: { value: "India" } });
  fireEvent.change(field("acc-phone"), { target: { value: "9876543210" } });
  fireEvent.click(field("acc-agree"));
}

describe("Create Manufacturer account submit", () => {
  it("ignores a second click while the first create is in flight", async () => {
    let resolveCreate!: () => void;
    const calls: AccountSubmission[] = [];
    const onAccountCreated = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveCreate = () => {
            calls.push({
              firstName: "Jansi",
              lastName: "Rani",
              email: "jansi@gmail.com",
              dob: null,
              companyName: "Rani Tools",
              companyType: "Other",
              country: "India",
              phone: "+919876543210",
              capacity: "",
              companyId: null,
            });
            resolve();
          };
        }),
    );
    render(
      <AccountScreen
        onBack={() => undefined}
        onAccountCreated={onAccountCreated}
        onSearchCompanies={async () => []}
      />,
    );
    fillValid();
    const button = screen.getByRole("button", { name: "Create Manufacturer account" });
    await act(async () => {
      fireEvent.click(button);
      fireEvent.click(button);
      fireEvent.click(button);
    });
    expect(onAccountCreated).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Creating account…" })).toBeDisabled();
    await act(async () => {
      resolveCreate();
    });
    await waitFor(() => expect(calls).toHaveLength(1));
  });

  it("keeps entered values and re-enables Create after a failed submission", async () => {
    const onAccountCreated = vi.fn(async () => {
      throw new Error("Couldn’t create your account — network");
    });
    render(
      <AccountScreen
        onBack={() => undefined}
        onAccountCreated={onAccountCreated}
        onSearchCompanies={async () => []}
      />,
    );
    fillValid();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Create Manufacturer account" }));
    });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Create Manufacturer account" })).not.toBeDisabled(),
    );
    expect(field("acc-company").value).toBe("Rani Tools");
    expect(field("acc-email").value).toBe("jansi@gmail.com");
    expect(field("acc-phone").value).toBe("9876543210");
    expect(onAccountCreated).toHaveBeenCalledTimes(1);
  });

  it("disables Create until the session is ready", () => {
    render(
      <AccountScreen
        onBack={() => undefined}
        onAccountCreated={() => undefined}
        onSearchCompanies={async () => []}
        sessionReady={false}
      />,
    );
    expect(screen.getByRole("button", { name: "Preparing your session…" })).toBeDisabled();
    expect(screen.getByText(/Finish signing in before creating your account/)).toBeInTheDocument();
  });
});
