/**
 * XF-12: Privacy policy, Terms, Help and Contact render for visitors and signed-in users alike
 * (the proxy side is in proxy-registration.test.tsx). The pages need no session at all.
 */
import "./setup";
import { cleanup, render, screen } from "@testing-library/react";
import type { ComponentType } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ContactPage from "@/app/contact/page";
import HelpPage from "@/app/help/page";
import PrivacyPolicyPage from "@/app/privacy-policy/page";
import TermsPage from "@/app/terms/page";
import { session } from "./mocks/clerk";

const PAGES: [string, ComponentType, string][] = [
  ["/privacy-policy", PrivacyPolicyPage, "Privacy policy"],
  ["/terms", TermsPage, "Terms of service"],
  ["/help", HelpPage, "Help center"],
  ["/contact", ContactPage, "Contact us"],
];

afterEach(() => {
  cleanup();
  session.isSignedIn = true;
  vi.unstubAllGlobals();
});

describe.each(PAGES)("%s", (_path, Page, heading) => {
  it.each([
    ["signed out", false],
    ["signed in", true],
  ])("renders its content when %s, without any account lookup", (_label, signedIn) => {
    session.isSignedIn = signedIn;
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    render(<Page />);
    expect(screen.getByRole("heading", { level: 1, name: heading })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Privacy policy" })).toHaveAttribute("href", "/privacy-policy");
    expect(screen.getByRole("link", { name: "Terms of service" })).toHaveAttribute("href", "/terms");
    expect(fetchSpy).not.toHaveBeenCalled();
    if (!signedIn) expect(screen.getAllByRole("link", { name: "Sign in" }).length).toBeGreaterThan(0);
  });
});
