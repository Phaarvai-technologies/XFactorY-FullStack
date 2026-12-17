import { Show } from "@clerk/nextjs";
import { Button } from "@/components/ui/Button";

export function Hero() {
  return (
    <section className="hero">
      <div className="wrap hero-grid">
        <div>
          <div className="eyebrow-row">
            <span className="rule" /> Manufacturing ecosystem
          </div>
          <h1 className="headline">Undiscovered capability, made discoverable.</h1>
          <p className="sub">
            Factories can make far more than their current orders show. XFactory maps
            verified machine capability, so buyers find the right shop and small
            manufacturers win work beyond their gate.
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
        <div className="hero-panel" aria-label="Verified capability example">
          <div className="hero-panel-head"><span>Verified capability</span><strong>Checked on the ground</strong></div>
          <div className="hero-panel-row"><span>CNC machining</span><b>Matched</b></div>
          <div className="hero-panel-row"><span>Sheet metal</span><b>Available</b></div>
          <div className="hero-panel-row"><span>Drone components</span><b>New sector</b></div>
          <p>Nothing self-declared. Capability recorded, verified and shared with consent.</p>
        </div>
      </div>
    </section>
  );
}
