"use client";

import { UserButton, useAuth } from "@clerk/nextjs";
import { Menu, X } from "lucide-react";
import { useState } from "react";
import { Logo } from "@/components/layout/Logo";
import { Button } from "@/components/ui/Button";

/** One UserButton instance: two mounts race and can hide the avatar after back navigation. */
const USER_BUTTON_APPEARANCE = {
  elements: {
    avatarBox: "w-9 h-9",
  },
} as const;

/**
 * Site header. Auth UI waits for Clerk `isLoaded` so the avatar does not vanish after
 * back/forward navigation while the session is still resolving. Security / Account live in
 * Clerk's profile modal (`userProfileMode="modal"`) whenever the instance enables them.
 */
export function Header() {
  const { isLoaded, isSignedIn } = useAuth();
  const [mobileOpen, setMobileOpen] = useState(false);

  function closeMobile() {
    setMobileOpen(false);
  }

  const authControls = !isLoaded ? (
    <span className="header-auth-slot" aria-hidden="true" />
  ) : isSignedIn ? (
    <UserButton appearance={USER_BUTTON_APPEARANCE} userProfileMode="modal" />
  ) : (
    <>
      <Button href="/sign-in" variant="text">
        Sign in
      </Button>
      <Button href="/sign-up" variant="primary">
        Create account
      </Button>
    </>
  );

  // Signed-in users use the single avatar in the top bar (also on mobile). Duplicating
  // UserButton in the drawer remounts Clerk and intermittently drops Security / the avatar.
  const mobileAuth = !isLoaded ? (
    <span className="header-auth-slot" aria-hidden="true" />
  ) : isSignedIn ? null : (
    <>
      <Button href="/sign-in" variant="ghost" onClick={closeMobile}>
        Sign in
      </Button>
      <Button href="/sign-up" variant="primary" onClick={closeMobile}>
        Create account
      </Button>
    </>
  );

  return (
    <header className="site-header">
      <div className="wrap nav-row">
        <Logo />

        <div className="header-actions">
          {authControls}
          <button
            type="button"
            className="mobile-nav-toggle"
            aria-expanded={mobileOpen}
            aria-controls="mobile-nav"
            aria-label={mobileOpen ? "Close menu" : "Open menu"}
            onClick={() => setMobileOpen((open) => !open)}
          >
            {mobileOpen ? <X size={20} aria-hidden /> : <Menu size={20} aria-hidden />}
          </button>
        </div>
      </div>

      <div
        id="mobile-nav"
        className={`mobile-nav-panel${mobileOpen ? " open" : ""}`}
      >
        {mobileAuth ? <div className="mobile-nav-actions">{mobileAuth}</div> : null}
      </div>
    </header>
  );
}
