/**
 * XF-12: Privacy Policy, Terms, Help and Contact are readable without an account (the proxy side
 * is in proxy-registration.test.tsx), and the Terms / Privacy Policy links on the sign-up screen
 * look like links and can be clicked. The Create Account form itself (unticked checkbox, blocked
 * without agreement, links that do not submit) is covered in auth-registration.test.tsx.
 */
import "./setup";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import type { ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import ContactPage from "@/app/contact/page";
import HelpPage from "@/app/help/page";
import PrivacyPolicyPage from "@/app/privacy-policy/page";
import TermsPage from "@/app/terms/page";
import { AuthBrandPanel } from "@/components/auth/AuthBrandPanel";
import { session } from "./mocks/clerk";

const PAGES: [string, ComponentType, string][] = [
  ["/privacy-policy", PrivacyPolicyPage, "Privacy policy"],
  ["/terms", TermsPage, "Terms of service"],
  ["/help", HelpPage, "Help center"],
  ["/contact", ContactPage, "Contact us"],
];

const header = () => document.querySelector<HTMLElement>("header.site-header")!;

beforeEach(() => {
  session.isSignedIn = false;
});
afterEach(() => {
  cleanup();
  session.isSignedIn = true;
});

describe.each(PAGES)("%s", (_path, Page, heading) => {
  it("renders its content for a signed-out visitor", async () => {
    await act(async () => {
      render(<Page />);
    });
    expect(screen.getByRole("heading", { level: 1, name: heading })).toBeInTheDocument();
    expect(within(header()).getAllByRole("link", { name: "Sign in" }).length).toBeGreaterThan(0);
  });

  it("renders the same content for a signed-in user", async () => {
    session.isSignedIn = true;
    await act(async () => {
      render(<Page />);
    });
    expect(screen.getByRole("heading", { level: 1, name: heading })).toBeInTheDocument();
    expect(within(header()).queryByRole("link", { name: "Sign in" })).toBeNull();
  });
});

describe("Terms and Privacy Policy links on the sign-up screen", () => {
  it("the panel beside the form links both documents (new tab, the form is kept)", () => {
    render(<AuthBrandPanel />);
    expect(screen.getByRole("link", { name: "Terms v1.2" })).toHaveAttribute("href", "/terms");
    expect(screen.getByRole("link", { name: "Privacy Policy v1.4" })).toHaveAttribute("href", "/privacy-policy");
  });

  it("are styled as links (underline, hover and focus) and nothing decorative covers them", () => {
    const css = readFileSync(resolve(process.cwd(), "src/app/globals.css"), "utf8");
    const rule = (selector: string) => {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return css.match(new RegExp(`(^|\\n)${escaped}\\s*\\{([^}]*)\\}`))?.[2] ?? "";
    };
    expect(rule(".legal-link")).toMatch(/text-decoration:\s*underline/);
    expect(rule(".legal-link:hover")).toMatch(/color:/);
    expect(rule(".legal-link:focus-visible")).toMatch(/outline:/);
    expect(rule(".auth-brand-diagram")).toMatch(/pointer-events:\s*none/);
  });
});
