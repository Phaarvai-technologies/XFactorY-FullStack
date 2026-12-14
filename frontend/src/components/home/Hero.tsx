import { Show } from "@clerk/nextjs";
import { Button } from "@/components/ui/Button";

export function Hero() {
  return (
    <section className="hero">
      <div className="wrap hero-grid">
        <div>
          <div className="eyebrow-row">
            <span className="rule" /> Verified factory capacity
          </div>
          <h1 className="headline">Factory capacity, verified and matched.</h1>
          <p className="sub">
            XfactorY maps what factories can actually make, checks it on the ground, and
            matches new work to spare machine capacity that is invisible today.
          </p>
          <div className="cta-row">
            {/* Only for signed-out visitors: any signed-in user is already registered,
                whether or not they have a Manufacturer account. */}
            <Show when="signed-out">
              <Button href="/sign-up" variant="primary">
                Sign in / Create account
              </Button>
            </Show>
            <a className="btn btn-ghost" href="#how-it-works">
              Browse how XfactorY works
            </a>
          </div>
        </div>
        <div />
      </div>
    </section>
  );
}
