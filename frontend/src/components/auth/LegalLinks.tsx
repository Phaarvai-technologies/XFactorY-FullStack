import Link from "next/link";
import type { ReactNode } from "react";

export const TERMS_PATH = "/terms";
export const PRIVACY_PATH = "/privacy-policy";

/**
 * Link to a legal page from the sign-in / sign-up screens. Opens in a new tab so a half-filled
 * Create Account form is not lost; being a link (not a button) it never submits the form, and
 * inside the consent label it does not tick the checkbox.
 */
export function LegalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className="legal-link" target="_blank" rel="noopener noreferrer">
      {children}
    </Link>
  );
}

/** "Terms v1.2 · Privacy Policy v1.4", each opening its document. */
export function LegalVersions({ className }: { className: string }) {
  return (
    <div className={className}>
      <LegalLink href={TERMS_PATH}>Terms v1.2</LegalLink> ·{" "}
      <LegalLink href={PRIVACY_PATH}>Privacy Policy v1.4</LegalLink>
    </div>
  );
}
