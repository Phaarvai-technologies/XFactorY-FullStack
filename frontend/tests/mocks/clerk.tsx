// Test stand-in for @clerk/nextjs (manufacturer-entry tests): the tests set the session.
import type { ReactNode } from "react";

export const session = {
  isLoaded: true,
  isSignedIn: true,
  userId: "user_test" as string | null,
  tokens: [] as (string | null)[], // tokens returned by getToken(), in order; then "token"
};
// One function for the whole run, like Clerk's (effects that depend on it do not re-run each render).
const getToken = async () => (session.tokens.length ? session.tokens.shift() ?? null : "token");
export function useAuth() {
  return {
    isLoaded: session.isLoaded,
    isSignedIn: session.isSignedIn,
    userId: session.isSignedIn ? session.userId : null,
    getToken,
  };
}

// Site header: signed-in / signed-out parts and the avatar button.
export function Show({ when, children }: { when: "signed-in" | "signed-out"; children?: ReactNode }) {
  return (when === "signed-in") === session.isSignedIn ? <>{children}</> : null;
}
export function UserButton() {
  return <button type="button">Account</button>;
}

// Signed-in user and Clerk actions used by the dashboard account menu.
export const clerkCalls: string[] = [];
export function useUser() {
  return {
    isLoaded: true,
    isSignedIn: session.isSignedIn,
    user: session.isSignedIn
      ? { fullName: "test user22", username: null, imageUrl: "", primaryEmailAddress: { emailAddress: "testuser22@example.com" } }
      : null,
  };
}
export function useClerk() {
  return {
    openUserProfile: () => { clerkCalls.push("openUserProfile"); },
    signOut: async (options?: { redirectUrl?: string }) => { clerkCalls.push(`signOut:${options?.redirectUrl ?? ""}`); },
  };
}
