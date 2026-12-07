/**
 * Registration before sign-in: Sign-in, Sign-up and the Google callback with Clerk and the
 * XfactorY backend replaced by stand-ins. Every "backend" answer goes through a fetch stub, so the
 * tests also check which requests are (and are not) made.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  const state = {
    signIn: {} as Record<string, unknown>,
    signUp: {} as Record<string, unknown>,
    setActive: undefined as unknown as ReturnType<typeof vi.fn>,
    signOut: undefined as unknown as ReturnType<typeof vi.fn>,
    sessions: [] as { id: string; getToken: () => Promise<string | null>; remove: () => Promise<void> }[],
    /** Sessions ended through Clerk's session.remove() (no navigation, unlike signOut()). */
    removed: [] as string[],
    search: new URLSearchParams(),
    /** The account already signed in on this browser (shared-computer tests). */
    current: null as null | { email: string; session: { id: string; getToken: () => Promise<string | null> } },
    pushed: [] as string[],
    replaced: [] as string[],
    requests: [] as { url: string; method: string; auth: string | null; body: unknown }[],
    backend: {} as Record<string, (body: unknown, auth: string | null) => { status: number; json?: unknown } | "network">,
  };
  return state;
});

vi.mock("@clerk/nextjs/legacy", () => ({
  useSignIn: () => ({ isLoaded: true, signIn: h.signIn, setActive: h.setActive }),
  useSignUp: () => ({ isLoaded: true, signUp: h.signUp, setActive: h.setActive }),
}));
const clerkObject = {
  get client() {
    return { sessions: h.sessions };
  },
  get session() {
    return h.current?.session ?? null;
  },
  get user() {
    return h.current ? { primaryEmailAddress: { emailAddress: h.current.email } } : null;
  },
  signOut: (...args: unknown[]) => h.signOut(...args),
};
vi.mock("@clerk/nextjs", () => ({ useClerk: () => clerkObject }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: (p: string) => h.pushed.push(p),
    replace: (p: string) => h.replaced.push(p),
    refresh: () => undefined,
  }),
  useSearchParams: () => h.search,
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import { CustomSignInForm } from "@/components/auth/CustomSignInForm";
import { CustomSignUpForm, EMAIL_EXISTS } from "@/components/auth/CustomSignUpForm";
import SsoCallbackPage from "@/app/sso-callback/page";
import { SIGN_UP_FIRST_MESSAGE, TERMS_VERSION } from "@/lib/auth/registration";

const API = "http://localhost:8000/api/v1";

function clerkError(code: string, message: string, paramName?: string) {
  return { errors: [{ code, longMessage: message, meta: paramName ? { paramName } : {} }] };
}

beforeEach(() => {
  h.setActive = vi.fn(async () => undefined);
  h.signOut = vi.fn(async () => undefined);
  h.sessions = [];
  h.removed = [];
  h.search = new URLSearchParams();
  h.current = null;
  h.pushed = [];
  h.replaced = [];
  h.requests = [];
  h.backend = {};
  h.signIn = {};
  h.signUp = {};
  window.sessionStorage.clear();
  vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
    const url = String(input);
    const method = init.method ?? "GET";
    const headers = (init.headers ?? {}) as Record<string, string>;
    const auth = headers.Authorization ?? null;
    const body = init.body ? JSON.parse(String(init.body)) : null;
    h.requests.push({ url, method, auth, body });
    const handler = h.backend[`${method} ${url.replace(API, "")}`];
    if (!handler) throw new Error(`unexpected request ${method} ${url}`);
    const result = handler(body, auth);
    if (result === "network") throw new TypeError("Failed to fetch");
    return new Response(JSON.stringify(result.json ?? {}), { status: result.status });
  });
});

/** A session Clerk created; its token names it, so tests can see whose token was sent. */
function createdSession(id: string) {
  h.sessions.push({ id, getToken: async () => `token-for-${id}`, remove: async () => { h.removed.push(id); } });
}

function registration(answer: "registered" | "unregistered" | "down" | "500") {
  h.backend["GET /identity/registration"] = () =>
    answer === "down" ? "network" : answer === "500" ? { status: 500, json: { detail: "db" } }
      : { status: 200, json: { registered: answer === "registered" } };
  // Registered sign-in may also load saved roles for post-login routing.
  if (answer === "registered") {
    h.backend["GET /identity/me"] ??= () => ({
      status: 200,
      json: { roles: [], manufacturerAccountExists: false },
    });
  }
}

function savedIdentity(roles: string[], manufacturerAccountExists = false) {
  h.backend["GET /identity/me"] = () => ({
    status: 200,
    json: { roles, manufacturerAccountExists },
  });
}

async function fillSignIn(email = "a@example.com", password = "correct-horse") {
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: email } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: password } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  });
}

/** Password accepted, Clerk asks for the new-device email code. Like Clerk, the hook's signIn
 * resource then carries the open attempt (id + status). */
function deviceStepCreate() {
  return vi.fn(async () => {
    Object.assign(h.signIn, { id: "sia_1", status: "needs_client_trust" });
    return {
      status: "needs_client_trust",
      supportedSecondFactors: [{ strategy: "email_code", emailAddressId: "ea_1", safeIdentifier: "a***@example.com" }],
    };
  });
}

// ------------------------------------------------------------------------------- Sign-in
describe("Sign-in", () => {
  it("unknown account → Sign-up with the notice; nothing activated, backend not asked", async () => {
    h.signIn.create = vi.fn(async () => {
      throw clerkError("form_identifier_not_found", "Couldn't find your account.", "identifier");
    });
    render(<CustomSignInForm redirectTo="/onboarding/roles" />);
    await fillSignIn("new@example.com");
    expect(h.replaced).toEqual(["/sign-up?notice=signup_required&redirect_url=%2Fonboarding%2Froles"]);
    expect(h.setActive).not.toHaveBeenCalled();
    expect(h.requests).toEqual([]);
  });

  it("Clerk account without XfactorY registration → session never activated, ended, sent to Sign-up", async () => {
    createdSession("sess_1");
    h.signIn.create = vi.fn(async () => ({ status: "complete", createdSessionId: "sess_1" }));
    registration("unregistered");
    render(<CustomSignInForm redirectTo="/" />);
    await fillSignIn();
    expect(h.requests[0].auth).toBe("Bearer token-for-sess_1");
    expect(h.setActive).not.toHaveBeenCalled();
    expect(h.removed).toEqual(["sess_1"]);
    expect(h.signOut).not.toHaveBeenCalled(); // no sign-out navigation (would leave the page)
    expect(h.replaced).toEqual(["/sign-up?notice=signup_required"]);
    expect(h.pushed).toEqual([]);
  });

  it("registered user signs in", async () => {
    createdSession("sess_2");
    h.signIn.create = vi.fn(async () => ({ status: "complete", createdSessionId: "sess_2" }));
    registration("registered");
    render(<CustomSignInForm redirectTo="/manufacturer/dashboard" />);
    await fillSignIn();
    expect(h.setActive).toHaveBeenCalledWith({ session: "sess_2" });
    expect(h.pushed).toEqual(["/manufacturer/dashboard"]);
    expect(h.signOut).not.toHaveBeenCalled();
  });

  it("XF-03: onboarded manufacturer+visionary signs in → dashboard, not roles", async () => {
    createdSession("sess_xf03");
    h.signIn.create = vi.fn(async () => ({ status: "complete", createdSessionId: "sess_xf03" }));
    registration("registered");
    savedIdentity(["visionary", "manufacturer"], true);
    render(<CustomSignInForm redirectTo="/onboarding/roles" />);
    await fillSignIn();
    expect(h.setActive).toHaveBeenCalledWith({ session: "sess_xf03" });
    expect(h.pushed).toEqual(["/manufacturer/dashboard"]);
    expect(h.requests.some((r) => r.url.endsWith("/identity/me"))).toBe(true);
  });

  it("XF-03: registered user with no roles still starts onboarding", async () => {
    createdSession("sess_new_roles");
    h.signIn.create = vi.fn(async () => ({ status: "complete", createdSessionId: "sess_new_roles" }));
    registration("registered");
    render(<CustomSignInForm redirectTo="/" />);
    await fillSignIn();
    expect(h.pushed).toEqual(["/onboarding/roles"]);
  });

  it("incorrect password keeps the existing field error", async () => {
    h.signIn.create = vi.fn(async () => {
      throw clerkError("form_password_incorrect", "Password is incorrect. Try again, or use another method.", "password");
    });
    render(<CustomSignInForm />);
    await fillSignIn("a@example.com", "wrong");
    expect(screen.getByText("Password is incorrect. Try again, or use another method.")).toBeInTheDocument();
    expect(h.replaced).toEqual([]);
    expect(h.requests).toEqual([]);
  });

  it.each(["down", "500"] as const)("backend %s → error message, never 'sign up first'", async (answer) => {
    createdSession("sess_3");
    h.signIn.create = vi.fn(async () => ({ status: "complete", createdSessionId: "sess_3" }));
    registration(answer);
    render(<CustomSignInForm />);
    await fillSignIn();
    expect(screen.getByText("We couldn't confirm your account right now. Please try again.")).toBeInTheDocument();
    expect(screen.queryByText(SIGN_UP_FIRST_MESSAGE)).not.toBeInTheDocument();
    expect(h.replaced).toEqual([]);
    expect(h.setActive).not.toHaveBeenCalled();
    expect(h.removed).toEqual(["sess_3"]);
    expect(h.signOut).not.toHaveBeenCalled(); // no sign-out navigation (would leave the page)
  });

  it("new-device / MFA code step still works and is followed by the registration check", async () => {
    createdSession("sess_4");
    h.signIn.create = deviceStepCreate();
    h.signIn.prepareSecondFactor = vi.fn(async () => undefined);
    h.signIn.attemptSecondFactor = vi.fn(async () => ({ status: "complete", createdSessionId: "sess_4" }));
    registration("registered");
    render(<CustomSignInForm redirectTo="/app" />);
    await fillSignIn();
    expect(h.signIn.prepareSecondFactor).toHaveBeenCalledWith({ strategy: "email_code", emailAddressId: "ea_1" });
    fireEvent.change(screen.getByLabelText("Verification code"), { target: { value: "123456" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Verify and sign in" }));
    });
    expect(h.setActive).toHaveBeenCalledWith({ session: "sess_4" });
    expect(h.pushed).toEqual(["/onboarding/roles"]);
  });

  it("password reset still completes, then the same registration rule applies", async () => {
    createdSession("sess_5");
    h.signIn.create = vi.fn(async () => ({}));
    h.signIn.attemptFirstFactor = vi.fn(async () => ({ status: "needs_new_password" }));
    h.signIn.resetPassword = vi.fn(async () => ({ status: "complete", createdSessionId: "sess_5" }));
    registration("registered");
    render(<CustomSignInForm redirectTo="/app" />);
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "a@example.com" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Forgot password?" })));
    fireEvent.change(screen.getByLabelText("Verification code"), { target: { value: "111111" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Verify code" })));
    fireEvent.change(screen.getByLabelText("New password"), { target: { value: "new-password-1" } });
    fireEvent.change(screen.getByLabelText("Confirm password"), { target: { value: "new-password-1" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Change password" })));
    expect(h.signIn.resetPassword).toHaveBeenCalled();
    expect(h.pushed).toEqual(["/onboarding/roles"]);
  });

  it("Google: sign-in intent stored, Clerk returns to the callback (not straight into the app)", async () => {
    h.signIn.authenticateWithRedirect = vi.fn(async () => undefined);
    render(<CustomSignInForm redirectTo="/visionaries/flow" />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Continue with Google" })));
    expect(h.signIn.authenticateWithRedirect).toHaveBeenCalledWith({
      strategy: "oauth_google",
      redirectUrl: "http://localhost:3000/sso-callback?intent=sign-in&redirect_url=%2Fvisionaries%2Fflow",
      redirectUrlComplete: "http://localhost:3000/sso-callback?intent=sign-in&redirect_url=%2Fvisionaries%2Fflow",
      oidcPrompt: "select_account",                 // Google always asks which account
    });
    expect(JSON.parse(window.sessionStorage.getItem("xy-oauth-intent") ?? "{}")).toEqual({
      purpose: "sign-in", returnPath: "/visionaries/flow",
    });
  });

  it("shows the post-registration notice and ends a stale unregistered session", async () => {
    h.search = new URLSearchParams("notice=registered");
    render(<CustomSignInForm staleSession />);
    expect(screen.getByText("Your account is ready. Please sign in to continue.")).toBeInTheDocument();
    await waitFor(() => expect(h.signOut).toHaveBeenCalledTimes(1));
  });
});

describe("Shared computer: someone else is still signed in", () => {
  it("password sign-in with a different email signs the other account out (never continues as it)", async () => {
    h.current = { email: "priya@example.com", session: { id: "sess_priya", getToken: async () => "token-priya" } };
    h.signIn.create = vi.fn(async () => { throw clerkError("session_exists", "You're already signed in."); });
    render(<CustomSignInForm redirectTo="/app" />);
    await fillSignIn("ravi@example.com");
    await waitFor(() => expect(h.signOut).toHaveBeenCalledTimes(1));
    expect(String((h.signOut.mock.calls[0][0] as { redirectUrl: string }).redirectUrl)).toContain("notice=other_account_signed_out");
    expect(h.pushed).toEqual([]);                    // not taken into the other person's account
    expect(h.requests).toEqual([]);                  // the other account's token is never used
  });

  it("the same person who is already signed in simply continues", async () => {
    h.current = { email: "a@example.com", session: { id: "sess_a", getToken: async () => "token-a" } };
    h.signIn.create = vi.fn(async () => { throw clerkError("session_exists", "You're already signed in."); });
    registration("registered");
    render(<CustomSignInForm redirectTo="/app" />);
    await fillSignIn("A@Example.com");
    await waitFor(() => expect(h.pushed).toEqual(["/onboarding/roles"]));
    expect(h.signOut).not.toHaveBeenCalled();
  });

  it("Google while another account is signed in: that account is signed out first", async () => {
    h.current = { email: "priya@example.com", session: { id: "sess_priya", getToken: async () => "token-priya" } };
    h.signIn.authenticateWithRedirect = vi.fn(async () => { throw clerkError("session_exists", "You're already signed in."); });
    render(<CustomSignInForm redirectTo="/app" />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Continue with Google" })));
    await waitFor(() => expect(h.signOut).toHaveBeenCalledTimes(1));
    expect(h.pushed).toEqual([]);
  });

  it("the notice after signing the other account out", () => {
    h.search = new URLSearchParams("notice=other_account_signed_out");
    render(<CustomSignInForm />);
    expect(screen.getByText(/Another account was still signed in on this browser/)).toBeInTheDocument();
  });
});

// ------------------------------------------------------------------------------- Sign-up
async function fillSignUp(email = "new@example.com") {
  fireEvent.change(screen.getByLabelText("Full name"), { target: { value: "Jordan Ellis" } });
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: email } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "long-password-1" } });
  fireEvent.change(screen.getByLabelText("Confirm password"), { target: { value: "long-password-1" } });
  fireEvent.click(screen.getByLabelText("I agree to the Terms of Service and Privacy Policy."));
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Create account" })));
}

async function enterCode(button = "Verify email") {
  fireEvent.change(screen.getByLabelText("Verification code"), { target: { value: "424242" } });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: button })));
}

describe("Sign-up", () => {
  beforeEach(() => {
    h.backend["POST /identity/registration/flows"] = (body) => ({
      status: 201, json: { flowToken: `flow-${(body as { method: string }).method}` },
    });
  });

  it("shows the required notice from Sign-in", () => {
    h.search = new URLSearchParams("notice=signup_required");
    render(<CustomSignUpForm />);
    expect(screen.getByText(SIGN_UP_FIRST_MESSAGE)).toBeInTheDocument();
  });

  it("manual sign-up → registration finalized once with the new session's token → signed in, dashboard", async () => {
    createdSession("sess_new");
    h.signUp.create = vi.fn(async () => ({}));
    h.signUp.prepareEmailAddressVerification = vi.fn(async () => ({}));
    h.signUp.attemptEmailAddressVerification = vi.fn(async () => ({ status: "complete", createdSessionId: "sess_new" }));
    const completes: unknown[] = [];
    h.backend["POST /identity/registration/complete"] = (body, auth) => {
      completes.push({ body, auth, activeYet: h.setActive.mock.calls.length > 0 });
      return { status: 200, json: { registered: true, alreadyRegistered: false } };
    };
    render(<CustomSignUpForm redirectTo="/manufacturer/account" />);
    await fillSignUp();
    expect(h.requests[0].url).toBe(`${API}/identity/registration/flows`); // before Clerk creates anything
    await enterCode();
    // Finalized by the backend while the session was still inactive, THEN activated.
    expect(completes).toEqual([{ body: { flowToken: "flow-manual" }, auth: "Bearer token-for-sess_new", activeYet: false }]);
    expect(h.setActive).toHaveBeenCalledTimes(1);
    expect(h.setActive).toHaveBeenCalledWith({ session: "sess_new" });
    expect(h.signOut).not.toHaveBeenCalled(); // no post-sign-up sign-out
    expect(h.replaced).toEqual(["/manufacturer/account"]); // no forced Sign-in
  });

  it("server unreachable before sign-up → no Clerk account is created", async () => {
    h.backend["POST /identity/registration/flows"] = () => "network";
    h.signUp.create = vi.fn(async () => ({}));
    render(<CustomSignUpForm />);
    await fillSignUp();
    expect(h.signUp.create).not.toHaveBeenCalled();
    expect(screen.getByText("We couldn't start creating your account right now. Please try again.")).toBeInTheDocument();
  });

  it("completion fails (server down) → retry finishes it without re-verifying; no false notice", async () => {
    createdSession("sess_r");
    h.signUp.create = vi.fn(async () => ({}));
    h.signUp.prepareEmailAddressVerification = vi.fn(async () => ({}));
    h.signUp.attemptEmailAddressVerification = vi.fn(async () => ({ status: "complete", createdSessionId: "sess_r" }));
    let up = false;
    h.backend["POST /identity/registration/complete"] = () =>
      up ? { status: 200, json: { registered: true, alreadyRegistered: false } } : { status: 503, json: { detail: "x" } };
    render(<CustomSignUpForm />);
    await fillSignUp();
    await enterCode();
    expect(screen.getByText("We couldn't finish creating your account. Please try again.")).toBeInTheDocument();
    expect(h.signOut).not.toHaveBeenCalled();
    expect(h.setActive).not.toHaveBeenCalled(); // failed finalization: no access
    expect(h.replaced).toEqual([]);
    up = true;
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Verify email" })));
    expect(h.signUp.attemptEmailAddressVerification).toHaveBeenCalledTimes(1);
    expect(h.setActive).toHaveBeenCalledTimes(1);
    expect(h.setActive).toHaveBeenCalledWith({ session: "sess_r" });
    expect(h.replaced).toEqual(["/"]);
  });

  it("email already in Clerk but never registered: the entered password proves it, then registers", async () => {
    createdSession("sess_old");
    h.signUp.create = vi.fn(async () => {
      throw clerkError("form_identifier_exists", "That email address is taken. Please try another.", "email_address");
    });
    h.signIn.create = vi.fn(async () => ({ status: "complete", createdSessionId: "sess_old" }));
    h.backend["POST /identity/registration/complete"] = () => ({ status: 200, json: { registered: true, alreadyRegistered: false } });
    render(<CustomSignUpForm />);
    await fillSignUp("old@example.com");
    expect(h.signIn.create).toHaveBeenCalledWith({ identifier: "old@example.com", password: "long-password-1" });
    expect(h.setActive).toHaveBeenCalledWith({ session: "sess_old" });
    expect(h.replaced).toEqual(["/"]);
  });

  it("email taken by a registered account (or wrong password) → stays on Sign-up: 'already exists'", async () => {
    h.signUp.create = vi.fn(async () => {
      throw clerkError("form_identifier_exists", "That email address is taken. Please try another.", "email_address");
    });
    h.signIn.create = vi.fn(async () => {
      throw clerkError("form_password_incorrect", "Password is incorrect.", "password");
    });
    render(<CustomSignUpForm />);
    await fillSignUp("taken@example.com");
    expect(screen.getByText(EMAIL_EXISTS)).toBeInTheDocument();
    expect(h.replaced).toEqual([]);

    // Correct password, already registered: same message, session ended.
    createdSession("sess_reg");
    h.signIn.create = vi.fn(async () => ({ status: "complete", createdSessionId: "sess_reg" }));
    h.backend["POST /identity/registration/complete"] = () => ({ status: 200, json: { registered: true, alreadyRegistered: true } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Create account" })));
    expect(screen.getByText(EMAIL_EXISTS)).toBeInTheDocument();
    expect(h.removed).toEqual(["sess_reg"]);
    expect(h.signOut).not.toHaveBeenCalled(); // no sign-out navigation (would leave the page)
    expect(h.setActive).not.toHaveBeenCalled();
    expect(h.replaced).toEqual([]);
  });

  it("Google sign-up stores a server-issued sign-up token for the callback", async () => {
    h.signUp.authenticateWithRedirect = vi.fn(async () => undefined);
    render(<CustomSignUpForm redirectTo="/visionaries/flow" />);
    fireEvent.click(screen.getByLabelText("I agree to the Terms of Service and Privacy Policy."));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Continue with Google" })));
    expect(JSON.parse(window.sessionStorage.getItem("xy-oauth-intent") ?? "{}")).toEqual({
      purpose: "sign-up", returnPath: "/visionaries/flow", flowToken: "flow-google",
    });
    expect(h.signUp.authenticateWithRedirect).toHaveBeenCalledWith(expect.objectContaining({
      strategy: "oauth_google",
      redirectUrl: "http://localhost:3000/sso-callback?intent=sign-up&redirect_url=%2Fvisionaries%2Fflow&flow=flow-google",
      redirectUrlComplete: "http://localhost:3000/sso-callback?intent=sign-up&redirect_url=%2Fvisionaries%2Fflow&flow=flow-google",
      legalAccepted: true,
    }));
  });
});

// ------------------------------------------------------------------------------- Google callback
function intent(value: unknown) {
  window.sessionStorage.setItem("xy-oauth-intent", JSON.stringify(value));
}

async function runCallback() {
  await act(async () => {
    render(<SsoCallbackPage />);
  });
  // up to two short retries (fresh token) before a failure is shown
  await waitFor(() => expect(h.replaced.length).toBeGreaterThan(0), { timeout: 4000 });
}

describe("Google callback", () => {
  it.each([
    ["sign-in intent", { purpose: "sign-in", returnPath: "/app" }],
    ["no stored intent", null],
    ["'sign-up' label without a server token", { purpose: "sign-up", returnPath: "/app" }],
  ])("unknown Google account (%s) is never turned into a sign-up", async (_label, stored) => {
    if (stored) intent(stored);
    h.signIn = { firstFactorVerification: { status: "transferable" }, status: "needs_identifier" };
    h.signUp = { create: vi.fn(), verifications: {} };
    await runCallback();
    expect((h.signUp.create as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
    expect(h.setActive).not.toHaveBeenCalled();
    expect(h.replaced[0]).toMatch(/^\/sign-up\?notice=signup_required/);
  });

  it("existing Google account, registered → activated and sent on", async () => {
    intent({ purpose: "sign-in", returnPath: "/manufacturer/dashboard" });
    createdSession("sess_g");
    h.signIn = { firstFactorVerification: { status: "verified" }, status: "complete", createdSessionId: "sess_g" };
    registration("registered");
    await runCallback();
    expect(h.setActive).toHaveBeenCalledWith({ session: "sess_g" });
    expect(h.replaced).toEqual(["/manufacturer/dashboard"]);
  });

  it("XF-03: Google sign-in with onboarding return URL → saved manufacturer dashboard", async () => {
    intent({ purpose: "sign-in", returnPath: "/onboarding/roles" });
    createdSession("sess_xf03_g");
    h.signIn = { firstFactorVerification: { status: "verified" }, status: "complete", createdSessionId: "sess_xf03_g" };
    registration("registered");
    savedIdentity(["manufacturer", "visionary"], true);
    await runCallback();
    expect(h.replaced).toEqual(["/manufacturer/dashboard"]);
  });

  it("existing Google account, not registered → session ended, Sign-up notice", async () => {
    intent({ purpose: "sign-in", returnPath: "/" });
    createdSession("sess_u");
    h.signIn = { firstFactorVerification: { status: "verified" }, status: "complete", createdSessionId: "sess_u" };
    registration("unregistered");
    await runCallback();
    expect(h.setActive).not.toHaveBeenCalled();
    expect(h.removed).toEqual(["sess_u"]);
    expect(h.signOut).not.toHaveBeenCalled(); // no sign-out navigation (would leave the page)
    expect(h.replaced).toEqual(["/sign-up?notice=signup_required"]);
  });

  it("existing Google account, backend down → error, not 'sign up first'", async () => {
    intent({ purpose: "sign-in", returnPath: "/" });
    createdSession("sess_d");
    h.signIn = { firstFactorVerification: { status: "verified" }, status: "complete", createdSessionId: "sess_d" };
    registration("down");
    await runCallback();
    expect(h.replaced).toEqual(["/sign-in?notice=unavailable"]);
  });

  it("Google sign-up of a new account → registered with the token → signed in, dashboard", async () => {
    intent({ purpose: "sign-up", returnPath: "/onboarding/roles", flowToken: "flow-google" });
    createdSession("sess_s");
    h.signUp = { status: "complete", createdSessionId: "sess_s", verifications: { externalAccount: { status: "verified" } } };
    const completes: unknown[] = [];
    h.backend["POST /identity/registration/complete"] = (body, auth) => {
      completes.push({ body, auth, activeYet: h.setActive.mock.calls.length > 0 });
      return { status: 200, json: { registered: true, alreadyRegistered: false } };
    };
    await runCallback();
    expect(completes).toEqual([{ body: { flowToken: "flow-google" }, auth: "Bearer token-for-sess_s", activeYet: false }]);
    expect(h.setActive).toHaveBeenCalledTimes(1);
    expect(h.setActive).toHaveBeenCalledWith({ session: "sess_s" });
    expect(h.signOut).not.toHaveBeenCalled();
    expect(h.replaced).toEqual(["/onboarding/roles"]);
  });

  it("Google sign-up with a Clerk identity that never finished XfactorY sign-up → transferred, then registered", async () => {
    intent({ purpose: "sign-up", returnPath: "/", flowToken: "flow-google" });
    createdSession("sess_t");
    h.signUp = { verifications: { externalAccount: { status: "transferable", error: { code: "external_account_exists" } } } };
    h.signIn = { create: vi.fn(async () => ({ status: "complete", createdSessionId: "sess_t" })) };
    registration("unregistered");
    h.backend["POST /identity/registration/complete"] = () => ({ status: 200, json: { registered: true, alreadyRegistered: false } });
    await runCallback();
    expect(h.signIn.create).toHaveBeenCalledWith({ transfer: true });
    expect(h.setActive).toHaveBeenCalledWith({ session: "sess_t" });
    expect(h.replaced).toEqual(["/"]);
  });

  it("registration completion refused → session ended, back to Sign-up with an error", async () => {
    intent({ purpose: "sign-up", returnPath: "/", flowToken: "flow-google" });
    createdSession("sess_f");
    h.signUp = { status: "complete", createdSessionId: "sess_f", verifications: {} };
    h.backend["POST /identity/registration/complete"] = () => ({ status: 503, json: { detail: "down" } });
    await runCallback();
    expect(h.removed).toEqual(["sess_f"]);
    expect(h.signOut).not.toHaveBeenCalled(); // no sign-out navigation (would leave the page)
    expect(h.setActive).not.toHaveBeenCalled(); // no app access
    expect(h.replaced).toEqual(["/sign-up?notice=signup_failed"]);
  });
});


// ------------------------------------------------------------------------------- Round 3
describe("Notice text", () => {
  it("is exactly the required sentence", () => {
    expect(SIGN_UP_FIRST_MESSAGE).toBe("Please sign up first, then sign in to continue.");
    h.search = new URLSearchParams("notice=signup_required");
    render(<CustomSignUpForm />);
    expect(screen.getByText("Please sign up first, then sign in to continue.")).toBeInTheDocument();
  });
});

describe("Sign-in edge cases", () => {
  it("Continue with Google starts Clerk auth and does not redirect to Sign-up", async () => {
    h.signIn.authenticateWithRedirect = vi.fn(async () => undefined);
    render(<CustomSignInForm />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Continue with Google" })));
    expect(h.signIn.authenticateWithRedirect).toHaveBeenCalledTimes(1);
    expect(h.replaced).toEqual([]);
    expect(h.requests).toEqual([]);
  });

  it("Clerk network failure → error on Sign-in, never the not-registered notice", async () => {
    h.signIn.create = vi.fn(async () => { throw new TypeError("Failed to fetch"); });
    render(<CustomSignInForm />);
    await fillSignIn();
    expect(screen.getByText("Failed to fetch")).toBeInTheDocument();
    expect(h.replaced).toEqual([]);
  });
});

describe("Terms and Conditions", () => {
  const flowBodies: unknown[] = [];
  beforeEach(() => {
    flowBodies.length = 0;
    h.backend["POST /identity/registration/flows"] = (body) => {
      flowBodies.push(body);
      return { status: 201, json: { flowToken: "flow-t" } };
    };
  });

  it("checkbox starts unticked; neither method proceeds without it", async () => {
    h.signUp.create = vi.fn(async () => ({}));
    h.signUp.authenticateWithRedirect = vi.fn(async () => undefined);
    render(<CustomSignUpForm />);
    expect((screen.getByLabelText("I agree to the Terms of Service and Privacy Policy.") as HTMLInputElement).checked).toBe(false);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Continue with Google" })));
    fireEvent.change(screen.getByLabelText("Full name"), { target: { value: "Jo Ellis" } });
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "jo@example.com" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "long-password-1" } });
    fireEvent.change(screen.getByLabelText("Confirm password"), { target: { value: "long-password-1" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Create account" })));
    expect(h.signUp.authenticateWithRedirect).not.toHaveBeenCalled();
    expect(h.signUp.create).not.toHaveBeenCalled();
    expect(h.requests).toEqual([]);
    expect(screen.getByText("Please accept the Terms of Service and Privacy Policy to continue.")).toBeInTheDocument();
  });

  it("Terms of Service and Privacy Policy are links to their pages (new tab, so the form is kept)", () => {
    render(<CustomSignUpForm />);
    for (const [name, href] of [
      ["Terms of Service", "/terms"],
      ["Privacy Policy", "/privacy-policy"],
      ["Terms v1.2", "/terms"],
      ["Privacy Policy v1.4", "/privacy-policy"],
    ]) {
      const link = screen.getByRole("link", { name });
      expect(link).toHaveAttribute("href", href);
      expect(link).toHaveAttribute("target", "_blank");
      expect(link.getAttribute("rel")).toContain("noopener");
    }
    // The checkbox keeps its full label.
    expect(screen.getByRole("checkbox", { name: "I agree to the Terms of Service and Privacy Policy." })).not.toBeChecked();
  });

  it("opening a legal link neither ticks the checkbox nor submits the form", async () => {
    h.signUp.create = vi.fn(async () => ({}));
    render(<CustomSignUpForm />);
    fireEvent.change(screen.getByLabelText("Full name"), { target: { value: "Jo Ellis" } });
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "jo@example.com" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "long-password-1" } });
    fireEvent.change(screen.getByLabelText("Confirm password"), { target: { value: "long-password-1" } });
    const submitted = vi.fn((event: Event) => event.preventDefault());
    document.querySelector("form")!.addEventListener("submit", submitted);
    const preventNavigation = (event: Event) => event.preventDefault(); // jsdom cannot open tabs
    for (const name of ["Terms of Service", "Privacy Policy", "Terms v1.2", "Privacy Policy v1.4"]) {
      const link = screen.getByRole("link", { name });
      link.addEventListener("click", preventNavigation);
      await act(async () => fireEvent.click(link));
    }
    expect(submitted).not.toHaveBeenCalled();
    expect(screen.getByLabelText("I agree to the Terms of Service and Privacy Policy.")).not.toBeChecked();
    expect(h.signUp.create).not.toHaveBeenCalled();
    expect(h.requests).toEqual([]);
    expect(screen.getByLabelText("Full name")).toHaveValue("Jo Ellis"); // typed details kept
  });

  it("manual sign-up sends the explicit acceptance and version to the backend and Clerk", async () => {
    createdSession("sess_t1");
    h.signUp.create = vi.fn(async () => ({}));
    h.signUp.prepareEmailAddressVerification = vi.fn(async () => ({}));
    h.signUp.attemptEmailAddressVerification = vi.fn(async () => ({ status: "complete", createdSessionId: "sess_t1" }));
    h.backend["POST /identity/registration/complete"] = () => ({ status: 200, json: { registered: true, alreadyRegistered: false } });
    render(<CustomSignUpForm />);
    await fillSignUp();
    expect(flowBodies).toEqual([{ method: "manual", returnPath: "/", termsAccepted: true, termsVersion: TERMS_VERSION }]);
    expect(h.signUp.create).toHaveBeenCalledWith(expect.objectContaining({ legalAccepted: true }));
    await enterCode();
    expect(h.replaced).toEqual(["/"]);
  });

  it("Google sign-up sends the explicit acceptance with the flow request", async () => {
    h.signUp.authenticateWithRedirect = vi.fn(async () => undefined);
    render(<CustomSignUpForm />);
    fireEvent.click(screen.getByLabelText("I agree to the Terms of Service and Privacy Policy."));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Continue with Google" })));
    expect(flowBodies).toEqual([{ method: "google", returnPath: "/", termsAccepted: true, termsVersion: TERMS_VERSION }]);
  });

  it("backend refuses outdated Terms → its message, no Clerk account created", async () => {
    h.backend["POST /identity/registration/flows"] = () => ({
      status: 409, json: { detail: { code: "terms_outdated", message: "The Terms of Service or Privacy Policy changed. Please review and accept them again." } },
    });
    h.signUp.create = vi.fn(async () => ({}));
    render(<CustomSignUpForm />);
    await fillSignUp();
    expect(screen.getByText("The Terms of Service or Privacy Policy changed. Please review and accept them again.")).toBeInTheDocument();
    expect(h.signUp.create).not.toHaveBeenCalled();
  });
});

describe("Google sign-up that needs more details", () => {
  it("callback sends missing_requirements to the Sign-up details step (no registration yet)", async () => {
    intent({ purpose: "sign-up", returnPath: "/app", flowToken: "flow-google" });
    h.signUp = { status: "missing_requirements", missingFields: ["legal_accepted"], verifications: {} };
    await runCallback();
    expect(h.replaced).toEqual(["/sign-up?continue=google-details&redirect_url=%2Fapp"]);
    expect(h.requests).toEqual([]);
  });

  it("details step asks only for what is missing, requires the Terms tick, then registers", async () => {
    createdSession("sess_gd");
    h.search = new URLSearchParams("continue=google-details");
    const flowBodies: unknown[] = [];
    h.backend["POST /identity/registration/flows"] = (body) => { flowBodies.push(body); return { status: 201, json: { flowToken: "flow-gd" } }; };
    const completes: unknown[] = [];
    h.backend["POST /identity/registration/complete"] = (body, auth) => {
      completes.push({ body, auth });
      return { status: 200, json: { registered: true, alreadyRegistered: false } };
    };
    h.signUp = {
      status: "missing_requirements",
      missingFields: ["legal_accepted", "first_name"],
      update: vi.fn(async () => ({ status: "complete", createdSessionId: "sess_gd" })),
    };
    render(<CustomSignUpForm />);
    expect(screen.queryByLabelText("Email")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Password")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Full name")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Full name"), { target: { value: "Gee Oogle" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Create account" })));
    expect(h.signUp.update).not.toHaveBeenCalled(); // not ticked
    expect(h.requests).toEqual([]);
    fireEvent.click(screen.getByLabelText("I agree to the Terms of Service and Privacy Policy."));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Create account" })));
    expect(flowBodies).toEqual([{ method: "google", returnPath: "/", termsAccepted: true, termsVersion: TERMS_VERSION }]);
    expect(h.signUp.update).toHaveBeenCalledWith({ legalAccepted: true, firstName: "Gee", lastName: "Oogle" });
    expect(completes).toEqual([{ body: { flowToken: "flow-gd" }, auth: "Bearer token-for-sess_gd" }]);
    expect(h.setActive).toHaveBeenCalledWith({ session: "sess_gd" });
    expect(h.signOut).not.toHaveBeenCalled();
    expect(h.replaced).toEqual(["/"]);
  });
});


describe("Regression: registered users are not sent to Sign-up", () => {
  it("email linked to an account under another sign-in: specific error, no Sign-up redirect", async () => {
    createdSession("sess_m");
    h.signIn.create = vi.fn(async () => ({ status: "complete", createdSessionId: "sess_m" }));
    h.backend["GET /identity/registration"] = () => ({ status: 409, json: { detail: {
      code: "identity_mismatch",
      message: "This email is linked to an existing XfactorY account that uses a different sign-in. Please contact XfactorY support - do not create a new account." } } });
    render(<CustomSignInForm />);
    await fillSignIn();
    expect(screen.getByText(/linked to an existing XfactorY account that uses a different sign-in/)).toBeInTheDocument();
    expect(h.replaced).toEqual([]);
    expect(h.setActive).not.toHaveBeenCalled();
  });

  it("Google callback: same case goes to Sign-in with its own notice", async () => {
    intent({ purpose: "sign-in", returnPath: "/" });
    createdSession("sess_gm");
    h.signIn = { firstFactorVerification: { status: "verified" }, status: "complete", createdSessionId: "sess_gm" };
    h.backend["GET /identity/registration"] = () => ({ status: 409, json: { detail: { code: "identity_mismatch", message: "x" } } });
    await runCallback();
    expect(h.replaced).toEqual(["/sign-in?notice=account_mismatch"]);
  });

  it("token rejected by the backend (401): retry error, never the Sign-up notice", async () => {
    createdSession("sess_401");
    h.signIn.create = vi.fn(async () => ({ status: "complete", createdSessionId: "sess_401" }));
    h.backend["GET /identity/registration"] = () => ({ status: 401, json: { detail: "Invalid Clerk token" } });
    render(<CustomSignInForm />);
    await fillSignIn();
    expect(screen.getByText("We couldn't confirm your account right now. Please try again.")).toBeInTheDocument();
    expect(h.replaced).toEqual([]);
  });
});

// ------------------------------------------------------------------------------- Auto sign-in after Sign-up
describe("Sign-up signs the user in only after the backend finalizes registration", () => {
  beforeEach(() => {
    h.backend["POST /identity/registration/flows"] = () => ({ status: 201, json: { flowToken: "flow-manual" } });
  });

  function codeStepSignUp(sessionId: string) {
    createdSession(sessionId);
    h.signUp.create = vi.fn(async () => ({}));
    h.signUp.prepareEmailAddressVerification = vi.fn(async () => ({}));
    h.signUp.attemptEmailAddressVerification = vi.fn(async () => ({ status: "complete", createdSessionId: sessionId }));
  }

  it("refused by the backend (not retryable) → error shown, session ended, no access", async () => {
    codeStepSignUp("sess_no");
    h.backend["POST /identity/registration/complete"] = () => ({ status: 400, json: { detail: "Verify your email first." } });
    render(<CustomSignUpForm redirectTo="/manufacturer/dashboard" />);
    await fillSignUp();
    await enterCode();
    expect(h.setActive).not.toHaveBeenCalled();
    expect(h.removed).toEqual(["sess_no"]);
    expect(h.signOut).not.toHaveBeenCalled(); // no sign-out navigation (would leave the page)
    expect(h.replaced).toEqual([]);
    expect(h.pushed).toEqual([]);
  });

  it("email code not verified by Clerk → registration is never attempted", async () => {
    createdSession("sess_unv");
    h.signUp.create = vi.fn(async () => ({}));
    h.signUp.prepareEmailAddressVerification = vi.fn(async () => ({}));
    h.signUp.attemptEmailAddressVerification = vi.fn(async () => {
      throw clerkError("form_code_incorrect", "Incorrect code", "code");
    });
    let completed = 0;
    h.backend["POST /identity/registration/complete"] = () => { completed += 1; return { status: 200, json: { registered: true } }; };
    render(<CustomSignUpForm />);
    await fillSignUp();
    await enterCode();
    expect(completed).toBe(0);
    expect(h.setActive).not.toHaveBeenCalled();
    expect(h.replaced).toEqual([]);
  });

  it("retries after failures activate exactly once; the backend sees one flow token per attempt", async () => {
    codeStepSignUp("sess_rr");
    const bodies: unknown[] = [];
    let n = 0;
    h.backend["POST /identity/registration/complete"] = (body) => {
      bodies.push(body);
      n += 1;
      return n < 3 ? { status: 503, json: { detail: "x" } } : { status: 200, json: { registered: true, alreadyRegistered: false } };
    };
    render(<CustomSignUpForm />);
    await fillSignUp();
    await enterCode();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Verify email" })));
    expect(h.setActive).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Verify email" })));
    expect(bodies).toEqual([{ flowToken: "flow-manual" }, { flowToken: "flow-manual" }, { flowToken: "flow-manual" }]);
    expect(h.signUp.create).toHaveBeenCalledTimes(1); // one Clerk account
    expect(h.setActive).toHaveBeenCalledTimes(1);
    expect(h.replaced).toEqual(["/"]);
  });

  it("registration done but Clerk cannot activate the session → Sign-in with 'account is ready', no half session", async () => {
    codeStepSignUp("sess_act");
    h.setActive = vi.fn(async () => { throw new Error("clerk"); });
    h.backend["POST /identity/registration/complete"] = () => ({ status: 200, json: { registered: true, alreadyRegistered: false } });
    render(<CustomSignUpForm redirectTo="/manufacturer/dashboard" />);
    await fillSignUp();
    await enterCode();
    expect(h.removed).toEqual(["sess_act"]);
    expect(h.signOut).not.toHaveBeenCalled(); // no sign-out navigation (would leave the page)
    expect(h.replaced).toEqual(["/sign-in?notice=registered&redirect_url=%2Fmanufacturer%2Fdashboard"]);
  });

  it("an unsafe redirect_url is never followed after sign-up", async () => {
    codeStepSignUp("sess_safe");
    h.search = new URLSearchParams("redirect_url=https%3A%2F%2Fevil.example%2Fx");
    h.backend["POST /identity/registration/complete"] = () => ({ status: 200, json: { registered: true, alreadyRegistered: false } });
    render(<CustomSignUpForm />);
    await fillSignUp();
    await enterCode();
    expect(h.replaced).toEqual(["/"]);
  });

  it("Google callback: a repeated callback (intent already used) does not register or activate again", async () => {
    intent({ purpose: "sign-up", returnPath: "/manufacturer/dashboard", flowToken: "flow-google" });
    createdSession("sess_once");
    h.signUp = { status: "complete", createdSessionId: "sess_once", verifications: {} };
    let completes = 0;
    h.backend["POST /identity/registration/complete"] = () => { completes += 1; return { status: 200, json: { registered: true, alreadyRegistered: false } }; };
    await runCallback();
    expect(h.replaced).toEqual(["/manufacturer/dashboard"]);
    cleanup();
    h.replaced = [];
    h.signIn = { firstFactorVerification: { status: "verified" }, status: "needs_identifier" };
    await runCallback(); // e.g. Back button to /sso-callback: no stored intent any more
    expect(completes).toBe(1);
    expect(h.setActive).toHaveBeenCalledTimes(1);
    expect(h.replaced).toEqual(["/sign-in?notice=oauth_failed"]);
  });

  it("Google sign-up already registered (existing XfactorY user) → signed in, as before", async () => {
    intent({ purpose: "sign-up", returnPath: "/visionaries/flow", flowToken: "flow-google" });
    createdSession("sess_ex");
    h.signUp = { status: "complete", createdSessionId: "sess_ex", verifications: {} };
    h.backend["POST /identity/registration/complete"] = () => ({ status: 200, json: { registered: true, alreadyRegistered: true } });
    await runCallback();
    expect(h.setActive).toHaveBeenCalledWith({ session: "sess_ex" });
    expect(h.replaced).toEqual(["/visionaries/flow"]);
  });
});

// ------------------------------------------------------------------------------- Existing email on Sign-up
describe("Sign-up with an email that already has an account", () => {
  beforeEach(() => {
    h.backend["POST /identity/registration/flows"] = () => ({ status: 201, json: { flowToken: "flow-manual" } });
  });

  it("registered account + its password: stays on Sign-up, field says it already exists, never leaves the page", async () => {
    createdSession("sess_exists");
    h.signUp.create = vi.fn(async () => {
      throw clerkError("form_identifier_exists", "That email address is taken. Please try another.", "email_address");
    });
    h.signIn.create = vi.fn(async () => ({ status: "complete", createdSessionId: "sess_exists" }));
    h.backend["POST /identity/registration/complete"] = () => ({ status: 200, json: { registered: true, alreadyRegistered: true } });
    render(<CustomSignUpForm redirectTo="/manufacturer/dashboard" />);
    await fillSignUp("exists@example.com");
    expect(screen.getByText(EMAIL_EXISTS)).toBeInTheDocument();
    expect(h.removed).toEqual(["sess_exists"]);       // the temporary session is ended...
    expect(h.signOut).not.toHaveBeenCalled();          // ...without Clerk's sign-out redirect to the home page
    expect(h.setActive).not.toHaveBeenCalled();
    expect(h.replaced).toEqual([]);
    expect(h.pushed).toEqual([]);
    // the form is still there and can be used again
    expect((screen.getByLabelText("Email") as HTMLInputElement).value).toBe("exists@example.com");
    expect((screen.getByRole("button", { name: "Create account" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("Continue with Google for an email that already exists: message on the form, no redirect", async () => {
    h.signUp.authenticateWithRedirect = vi.fn(async () => {
      throw clerkError("form_identifier_exists", "That email address is taken. Please try another.", "email_address");
    });
    render(<CustomSignUpForm />);
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "exists@example.com" } });
    fireEvent.click(screen.getByLabelText("I agree to the Terms of Service and Privacy Policy."));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Continue with Google" })));
    expect(screen.getByText(EMAIL_EXISTS)).toBeInTheDocument();
    expect(h.replaced).toEqual([]);
    expect(h.signOut).not.toHaveBeenCalled();
  });
});

describe("existing email on Sign-up leaves no Clerk session cookie behind", () => {
  it("the temporary session's issued token is used (no getToken → Clerk writes no cookie), then the session is removed", async () => {
    h.backend["POST /identity/registration/flows"] = () => ({ status: 201, json: { flowToken: "flow-manual" } });
    const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, "");
    const issued = `${b64({ alg: "RS256" })}.${b64({ sid: "sess_ex2", exp: Math.floor(Date.now() / 1000) + 55 })}.sig`;
    const getToken = vi.fn(async () => "fetched-token");
    h.sessions.push({ id: "sess_ex2", getToken, remove: async () => { h.removed.push("sess_ex2"); },
                      lastActiveToken: { getRawString: () => issued } } as never);
    h.signUp.create = vi.fn(async () => {
      throw clerkError("form_identifier_exists", "That email address is taken. Please try another.", "email_address");
    });
    h.signIn.create = vi.fn(async () => ({ status: "complete", createdSessionId: "sess_ex2" }));
    const auths: (string | null)[] = [];
    h.backend["POST /identity/registration/complete"] = (_b, auth) => {
      auths.push(auth);
      return { status: 200, json: { registered: true, alreadyRegistered: true } };
    };
    render(<CustomSignUpForm />);
    await fillSignUp("exists2@example.com");
    expect(screen.getByText(EMAIL_EXISTS)).toBeInTheDocument();
    expect(auths).toEqual([`Bearer ${issued}`]);
    expect(getToken).not.toHaveBeenCalled();
    expect(h.removed).toEqual(["sess_ex2"]);
    expect(h.signOut).not.toHaveBeenCalled();
    expect(h.replaced).toEqual([]);
    expect(h.pushed).toEqual([]);
  });
});


// ---------------------------------------------- new-device code step after a failed check (live report)
describe("Sign-in: new-device code step when the XfactorY check fails", () => {
  it("returns to the password step instead of re-sending the used code to Clerk", async () => {
    createdSession("sess_dev");
    h.signIn.create = deviceStepCreate();
    h.signIn.prepareSecondFactor = vi.fn(async () => undefined);
    h.signIn.attemptSecondFactor = vi.fn(async () => {
      // Clerk completes the attempt; its client then holds a NEW, empty sign-in
      for (const k of ["id", "status"]) delete h.signIn[k];
      return { status: "complete", createdSessionId: "sess_dev" };
    });
    registration("500");   // e.g. backend database / CORS failure
    render(<CustomSignInForm redirectTo="/app" />);
    await fillSignIn("admin@phaarvai.com");
    fireEvent.change(screen.getByLabelText("Verification code"), { target: { value: "381064" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Verify and sign in" })));
    expect(h.signIn.attemptSecondFactor).toHaveBeenCalledTimes(1);
    expect(h.removed).toEqual(["sess_dev"]);                     // no access granted
    expect(screen.getByText("We couldn't confirm your account right now. Please try again.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Verify and sign in" })).toBeNull();
    expect((screen.getByLabelText("Email") as HTMLInputElement).value).toBe("admin@phaarvai.com");
    expect((screen.getByLabelText("Password") as HTMLInputElement).value).toBe("");
    expect(h.pushed).toEqual([]);
  });

  it("an attempt that no longer exists is never sent to Clerk (no 'identifier is required' error)", async () => {
    h.signIn.create = deviceStepCreate();
    h.signIn.prepareSecondFactor = vi.fn(async () => undefined);
    h.signIn.attemptSecondFactor = vi.fn(async () => ({ status: "complete", createdSessionId: "x" }));
    render(<CustomSignInForm redirectTo="/app" />);
    await fillSignIn();
    for (const k of ["id", "status"]) delete h.signIn[k];          // attempt gone (expired / used elsewhere)
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Resend code" })));
    expect(h.signIn.prepareSecondFactor).toHaveBeenCalledTimes(1);   // only the first send
    expect(screen.getByText(/verification step has expired/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
    // and from the code step itself
    h.signIn.create = deviceStepCreate();
    await fillSignIn();
    for (const k of ["id", "status"]) delete h.signIn[k];
    fireEvent.change(screen.getByLabelText("Verification code"), { target: { value: "111111" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Verify and sign in" })));
    expect(h.signIn.attemptSecondFactor).not.toHaveBeenCalled();
    expect(screen.getByText(/verification step has expired/)).toBeInTheDocument();
  });
});

// ------------------------------------------------------------------------------- Production Google fix
describe("Already registered on Sign-up: quick, clear answer with a Sign-in link", () => {
  beforeEach(() => {
    h.backend["POST /identity/registration/flows"] = () => ({ status: 201, json: { flowToken: "flow-manual" } });
  });

  it("manual: one check, message + Sign-in link at once; no Clerk sign-in, no code, nothing written", async () => {
    h.signUp.create = vi.fn(async () => {
      throw clerkError("form_identifier_exists", "That email address is taken. Please try another.", "email_address");
    });
    h.signIn.create = vi.fn();
    h.backend["POST /identity/registration/account-status"] = () => ({ status: 200, json: { registered: true } });
    render(<CustomSignUpForm redirectTo="/manufacturer/dashboard" />);
    await fillSignUp("exists@example.com");
    expect(screen.getByText("You already have an account. Please sign in.")).toBeInTheDocument();
    const links = screen.getAllByRole("link", { name: "Sign in" }).map((a) => a.getAttribute("href"));
    expect(links[0]).toBe("/sign-in?redirect_url=%2Fmanufacturer%2Fdashboard");
    expect(h.signIn.create).not.toHaveBeenCalled();
    expect(h.requests.map((r) => `${r.method} ${r.url.replace(API, "")}`)).toEqual([
      "POST /identity/registration/flows", "POST /identity/registration/account-status"]);
    expect(h.requests[1].body).toEqual({ email: "exists@example.com" });
    expect(h.setActive).not.toHaveBeenCalled();
    expect(h.replaced).toEqual([]);
    expect((screen.getByRole("button", { name: "Create account" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("Google: the callback's notice shows the same message and link", () => {
    h.search = new URLSearchParams("notice=account_exists&redirect_url=%2Fapp");
    render(<CustomSignUpForm />);
    expect(screen.getByText("You already have an account. Please sign in.")).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "Sign in" })[0].getAttribute("href")).toBe("/sign-in?redirect_url=%2Fapp");
  });

  it("Google sign-up with a REGISTERED account → nothing completed or activated; Sign-up says so", async () => {
    intent({ purpose: "sign-up", returnPath: "/app", flowToken: "flow-google" });
    createdSession("sess_reg_g");
    h.signUp = { verifications: { externalAccount: { status: "transferable", error: { code: "external_account_exists" } } } };
    h.signIn = { create: vi.fn(async () => ({ status: "complete", createdSessionId: "sess_reg_g" })) };
    registration("registered");
    await runCallback();
    expect(h.requests.map((r) => `${r.method} ${r.url.replace(API, "")}`)).toEqual(["GET /identity/registration"]);
    expect(h.setActive).not.toHaveBeenCalled();
    expect(h.removed).toEqual(["sess_reg_g"]);
    expect(h.replaced).toEqual(["/sign-up?notice=account_exists&redirect_url=%2Fapp"]);
  });

  it("Google: Clerk's 'transferable' without the usual error code is still treated as an existing account", async () => {
    intent({ purpose: "sign-up", returnPath: "/", flowToken: "flow-google" });
    createdSession("sess_tx");
    h.signUp = { verifications: { externalAccount: { status: "transferable" } } };
    h.signIn = { create: vi.fn(async () => ({ status: "complete", createdSessionId: "sess_tx" })) };
    registration("registered");
    await runCallback();
    expect(h.signIn.create).toHaveBeenCalledWith({ transfer: true });
    expect(h.replaced).toEqual(["/sign-up?notice=account_exists"]);
  });
});

describe("Google callback: the intent survives the redirect", () => {
  afterEach(() => window.history.replaceState(null, "", "/"));

  it("sign-up intent read from the callback address when this tab's storage was lost", async () => {
    window.history.replaceState(null, "", "/sso-callback?intent=sign-up&redirect_url=%2Fmanufacturer%2Faccount&flow=flow-url");
    createdSession("sess_url");
    h.signUp = { status: "complete", createdSessionId: "sess_url", verifications: {} };
    const bodies: unknown[] = [];
    h.backend["POST /identity/registration/complete"] = (body) => {
      bodies.push(body);
      return { status: 200, json: { registered: true, alreadyRegistered: false } };
    };
    await runCallback();
    expect(bodies).toEqual([{ flowToken: "flow-url" }]);
    expect(h.setActive).toHaveBeenCalledWith({ session: "sess_url" });
    expect(h.replaced).toEqual(["/manufacturer/account"]);
  });

  it("an unknown Google account on Sign-in is still never registered, whatever the address says", async () => {
    window.history.replaceState(null, "", "/sso-callback?intent=sign-in&redirect_url=%2Fapp");
    h.signIn = { firstFactorVerification: { status: "transferable" }, status: "needs_identifier" };
    h.signUp = { create: vi.fn(), verifications: {} };
    await runCallback();
    expect(h.signUp.create).not.toHaveBeenCalled();
    expect(h.requests).toEqual([]);
    expect(h.replaced).toEqual(["/sign-up?notice=signup_required&redirect_url=%2Fapp"]);
  });

  it("an unsafe redirect_url in the callback address is not followed", async () => {
    window.history.replaceState(null, "", "/sso-callback?intent=sign-in&redirect_url=https%3A%2F%2Fevil.example");
    createdSession("sess_evil");
    h.signIn = { firstFactorVerification: { status: "verified" }, status: "complete", createdSessionId: "sess_evil" };
    registration("registered");
    await runCallback();
    // Unsafe external URL falls back to "/" then resolves via saved roles (none → onboarding).
    expect(h.replaced).toEqual(["/onboarding/roles"]);
    expect(h.replaced[0]).not.toContain("evil.example");
  });
});

describe("First Google sign-up succeeds the first time", () => {
  it("token from the Google redirect refused (401) → retried with a fresh token → signed in, no error", async () => {
    intent({ purpose: "sign-up", returnPath: "/manufacturer/account", flowToken: "flow-google" });
    const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, "");
    const redirectToken = `${b64({ alg: "RS256" })}.${b64({ sid: "sess_first", exp: Math.floor(Date.now() / 1000) + 55 })}.sig`;
    h.sessions.push({ id: "sess_first", getToken: async () => "fresh-token", remove: async () => { h.removed.push("sess_first"); },
                      lastActiveToken: { getRawString: () => redirectToken } } as never);
    h.signUp = { status: "complete", createdSessionId: "sess_first", verifications: { externalAccount: { status: "verified" } } };
    const auths: (string | null)[] = [];
    h.backend["POST /identity/registration/complete"] = (_b, auth) => {
      auths.push(auth);
      return auth === "Bearer fresh-token"
        ? { status: 200, json: { registered: true, alreadyRegistered: false } }
        : { status: 401, json: { detail: "Token authorized party is not allowed" } };
    };
    await runCallback();
    expect(auths).toEqual([`Bearer ${redirectToken}`, "Bearer fresh-token"]);
    expect(h.removed).toEqual([]);
    expect(h.setActive).toHaveBeenCalledWith({ session: "sess_first" });
    expect(h.replaced).toEqual(["/manufacturer/account"]);
  });

  it("Clerk already made the new session active (sign-up no longer reported) → registration completes with it", async () => {
    intent({ purpose: "sign-up", returnPath: "/", flowToken: "flow-google" });
    createdSession("sess_active");
    h.current = { email: "new@example.com", session: { id: "sess_active", getToken: async () => "token-for-sess_active" } };
    h.signUp = { status: null, verifications: {} };
    h.backend["POST /identity/registration/complete"] = () => ({ status: 200, json: { registered: true, alreadyRegistered: false } });
    await runCallback();
    expect(h.replaced).toEqual(["/"]);
  });
});
