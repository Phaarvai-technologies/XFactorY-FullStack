/**
 * XF-16: password policy visible before typing; captcha / bot failures end loading with a clear
 * message; manufacturer account field errors clear when the user corrects the field.
 */
import "./setup";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  signUp: {
    create: vi.fn(),
    prepareEmailAddressVerification: vi.fn(),
    status: null as string | null,
    missingFields: [] as string[],
  },
  setActive: vi.fn(async () => undefined),
}));

vi.mock("@clerk/nextjs/legacy", () => ({
  useSignUp: () => ({ isLoaded: true, setActive: h.setActive, signUp: h.signUp }),
  useSignIn: () => ({ signIn: null }),
}));
vi.mock("@clerk/nextjs", () => ({
  useClerk: () => ({ client: { sessions: [] }, session: null, user: null, signOut: vi.fn() }),
  useAuth: () => ({ isLoaded: true, isSignedIn: false, userId: null, getToken: async () => null }),
  UserButton: () => null,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/auth/registration", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth/registration")>("@/lib/auth/registration");
  return {
    ...actual,
    wakeBackend: () => undefined,
    onBackendWaking: () => () => undefined,
    startSignUpFlow: vi.fn(async () => "flow-t"),
    completeRegistration: vi.fn(),
    accountStatusForEmail: vi.fn(async () => "unknown"),
  };
});

import { CustomSignUpForm, PASSWORD_REQUIREMENTS } from "@/components/auth/CustomSignUpForm";
import { AccountScreen } from "@/components/manufacturer/AccountScreen";
import {
  BOT_VERIFICATION_FAILED,
  isBotVerificationError,
  parseClerkError,
} from "@/lib/auth/clerkErrors";

beforeEach(() => {
  h.signUp.create.mockReset();
  h.signUp.prepareEmailAddressVerification.mockReset();
});
afterEach(cleanup);

describe("password requirements (XF-16)", () => {
  it("shows the password policy before the user types", () => {
    render(<CustomSignUpForm />);
    expect(screen.getByText(PASSWORD_REQUIREMENTS)).toBeInTheDocument();
    expect(screen.getByLabelText("Password")).toHaveValue("");
  });
});

describe("bot verification errors (XF-16)", () => {
  it("maps captcha / bot Clerk errors to a retryable message", () => {
    const parsed = parseClerkError({
      errors: [{ code: "captcha_invalid", message: "Captcha failed", longMessage: "Captcha failed" }],
    });
    expect(parsed.message).toBe(BOT_VERIFICATION_FAILED);
    expect(isBotVerificationError(parsed)).toBe(true);
  });

  it("ends Creating account… and shows the bot message when create fails captcha", async () => {
    h.signUp.create.mockRejectedValue({
      errors: [{ code: "requires_captcha", message: "Complete captcha", longMessage: "Complete captcha" }],
    });
    render(<CustomSignUpForm />);
    fireEvent.change(screen.getByLabelText("Full name"), { target: { value: "Jo Ellis" } });
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "jo@example.com" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "long-password-1" } });
    fireEvent.change(screen.getByLabelText("Confirm password"), { target: { value: "long-password-1" } });
    fireEvent.click(screen.getByLabelText("I agree to the Terms of Service and Privacy Policy."));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    });
    expect(screen.getByText(BOT_VERIFICATION_FAILED)).toBeInTheDocument();
    expect(screen.queryByText("Creating account…")).toBeNull();
    expect(screen.getByRole("button", { name: "Create account" })).toBeEnabled();
  });
});

describe("manufacturer field errors clear on edit (XF-16)", () => {
  it("clears First name error as soon as the user types a correction", async () => {
    render(
      <AccountScreen
        sessionReady
        onBack={() => undefined}
        onAccountCreated={() => undefined}
        onSearchCompanies={async () => []}
      />,
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Create Manufacturer account" }));
    });
    expect(screen.getByText("First name is required.")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/First name/), { target: { value: "Jo" } });
    expect(screen.queryByText("First name is required.")).toBeNull();
  });
});
