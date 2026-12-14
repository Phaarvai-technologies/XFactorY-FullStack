"use client";

import { useAuth } from "@clerk/nextjs";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Footer } from "@/components/layout/Footer";
import { Header } from "@/components/layout/Header";
import { PilotStrip } from "@/components/layout/PilotStrip";
import { Button } from "@/components/ui/Button";
import {
  SEARCH_PLACEHOLDER,
  SORT_OPTIONS,
  matchesSearch,
  orderManufacturers,
  type SortOrder,
} from "@/components/visionary/ManufacturerResults";
import { errorMessage, useVisionaryApi } from "@/lib/visionary/api";
import { VISIONARY_FLOW_PATH, visionarySignInHref } from "@/lib/visionary/paths";
import { initials, type ManufacturerRecord } from "@/lib/visionary/storage";

type Status = "loading" | "ready" | "error";

/**
 * Standalone /explore discovery: signed-in users browse manufacturers via the same
 * GET /visionary/manufacturers API used by the Visionary results flow (no project requirements).
 */
export function ExploreDiscovery() {
  const { isLoaded, isSignedIn } = useAuth();
  // Depend on the stable manufacturers() fn — not the whole API object (new each render in tests).
  const { manufacturers: fetchManufacturers } = useVisionaryApi();
  const [status, setStatus] = useState<Status>("loading");
  const [error, setError] = useState("");
  const [items, setItems] = useState<ManufacturerRecord[]>([]);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortOrder>("name");

  const load = useCallback(async () => {
    setStatus("loading");
    setError("");
    try {
      const records = await fetchManufacturers();
      setItems(records);
      setStatus("ready");
    } catch (caught) {
      setItems([]);
      setError(errorMessage(caught, "Couldn’t load manufacturers. Please try again."));
      setStatus("error");
    }
  }, [fetchManufacturers]);

  useEffect(() => {
    if (!isLoaded) return;
    if (!isSignedIn) {
      setStatus("ready");
      setItems([]);
      return;
    }
    void load();
  }, [isLoaded, isSignedIn, load]);

  const visible = orderManufacturers(
    items.filter((item) => matchesSearch(item, query)),
    sort,
  );

  return (
    <>
      <PilotStrip />
      <Header />
      <main className="app-shell explore-page">
        <div className="wrap">
          <div className="section-head">
            <h2>Explore manufacturers</h2>
            <p className="desc">
              Discover verified manufacturers, their machines, and production capabilities across the
              XfactorY ecosystem.
            </p>
          </div>

          {!isLoaded ? (
            <p className="role-status" role="status">
              Loading…
            </p>
          ) : !isSignedIn ? (
            <div className="explore-gate">
              <p>
                Sign in to browse manufacturers, machines, and opportunities. You can also start as a
                Visionary to match manufacturers to your project requirements.
              </p>
              <div className="role-actions">
                <Button href="/sign-in?redirect_url=%2Fexplore" variant="primary">
                  Sign in
                </Button>
                <Button href={visionarySignInHref()} variant="ghost">
                  Continue as Visionary
                </Button>
              </div>
            </div>
          ) : (
            <>
              <section className="explore-filters" aria-label="Search and sort">
                <div className="explore-field">
                  <label htmlFor="explore-q">Search</label>
                  <input
                    id="explore-q"
                    type="search"
                    placeholder={SEARCH_PLACEHOLDER}
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    autoComplete="off"
                  />
                </div>
                <div className="explore-field">
                  <label htmlFor="explore-sort">Sort by</label>
                  <select
                    id="explore-sort"
                    value={sort}
                    onChange={(event) => setSort(event.target.value as SortOrder)}
                  >
                    {SORT_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>
              </section>

              {status === "loading" ? (
                <p className="role-status" role="status">
                  Loading manufacturers…
                </p>
              ) : null}
              {status === "error" ? (
                <div className="explore-empty" role="alert">
                  <p>{error}</p>
                  <Button variant="primary" onClick={() => void load()}>
                    Try again
                  </Button>
                </div>
              ) : null}
              {status === "ready" && visible.length === 0 ? (
                <div className="explore-empty">
                  <h3>No manufacturers found</h3>
                  <p>
                    {items.length === 0
                      ? "No discoverable manufacturers are available yet."
                      : "Try a different search."}
                  </p>
                  <div className="role-actions">
                    <Button href={VISIONARY_FLOW_PATH} variant="primary">
                      Match with your requirements
                    </Button>
                    <Button href="/" variant="ghost">
                      Back to Home
                    </Button>
                  </div>
                </div>
              ) : null}
              {status === "ready" && visible.length > 0 ? (
                <>
                  <p className="role-status" aria-live="polite">
                    {visible.length} manufacturer{visible.length === 1 ? "" : "s"}
                  </p>
                  <ul className="explore-grid">
                    {visible.map((item) => (
                      <li key={item.id} className="explore-card">
                        <div className="explore-card-top">
                          {item.logo ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img className="explore-logo" src={item.logo} alt="" />
                          ) : (
                            <span className="explore-ini" aria-hidden>
                              {initials(item.name)}
                            </span>
                          )}
                          <div>
                            <h3>{item.name}</h3>
                            {item.location ? <p className="explore-loc">{item.location}</p> : null}
                            {item.verified ? <span className="explore-verified">Verified</span> : null}
                          </div>
                        </div>
                        {item.capabilities || item.category ? (
                          <p className="explore-cap">{item.capabilities || item.category}</p>
                        ) : null}
                        {item.machines.length > 0 ? (
                          <div className="explore-chips">
                            {item.machines.slice(0, 6).map((machine) => (
                              <span key={machine}>{machine}</span>
                            ))}
                          </div>
                        ) : null}
                        <div className="explore-card-actions">
                          <Link className="btn btn-primary" href={VISIONARY_FLOW_PATH}>
                            Start a project match
                          </Link>
                        </div>
                      </li>
                    ))}
                  </ul>
                  <div className="role-actions">
                    <Button href={VISIONARY_FLOW_PATH} variant="ghost">
                      Open Visionary workflow
                    </Button>
                    <Button href="/" variant="ghost">
                      Back to Home
                    </Button>
                  </div>
                </>
              ) : null}
            </>
          )}
        </div>
      </main>
      <Footer />
    </>
  );
}
