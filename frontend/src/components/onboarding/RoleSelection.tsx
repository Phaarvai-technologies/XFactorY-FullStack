"use client";

import { useAuth } from "@clerk/nextjs";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { PersonaIcons } from "@/components/home/PersonaIcons";
import { Button } from "@/components/ui/Button";
import { api, ApiError } from "@/lib/api";
import { primeSavedIdentity } from "@/lib/auth/identity";
import { destinationForIdentity, normalizeIdentity } from "@/lib/auth/postLoginDestination";
import { sortRolesInPersonaOrder, toggleRole } from "@/lib/auth/roles";
import { PERSONAS, type PersonaId } from "@/types/personas";

type LoadState = "loading" | "ready" | "error";

function errorText(error: unknown, fallback: string): string {
  return error instanceof ApiError || error instanceof Error ? error.message : fallback;
}

/**
 * Roles page. GET /identity/me fills the saved roles; PUT /identity/me/roles replaces them.
 * Because the save replaces the whole set, nothing can be selected or saved until the saved
 * roles have loaded: otherwise an account with Manufacturer + Visionary could save only the
 * card clicked during loading and lose the other role in the database.
 */
export function RoleSelection() {
  const router = useRouter();
  const { isLoaded, isSignedIn, userId, getToken } = useAuth();
  const [selected, setSelected] = useState<PersonaId[]>([]);
  const [loadState, setLoadState] = useState<LoadState>("loading");
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  // Only the newest load may apply its answer (a retry can overtake a slow earlier request).
  const loadSeq = useRef(0);
  const savingRef = useRef(false);

  useEffect(() => {
    if (!isLoaded) return;
    const seq = ++loadSeq.current;
    let cancelled = false;

    async function loadRoles() {
      try {
        const token = isSignedIn ? await getToken() : null;
        if (!token) throw new Error("Please sign in to see your saved roles.");
        const identity = normalizeIdentity(await api<unknown>("/identity/me", token));
        if (cancelled || seq !== loadSeq.current) return;
        setSelected(identity.roles);
        setLoadState("ready");
      } catch (caught) {
        if (cancelled || seq !== loadSeq.current) return;
        setLoadState("error");
        setError(errorText(caught, "Couldn’t load your saved roles."));
      }
    }

    void loadRoles();
    return () => {
      cancelled = true;
    };
  }, [getToken, isLoaded, isSignedIn, attempt]);

  const ready = loadState === "ready";

  function retryLoad() {
    setLoadState("loading");
    setError("");
    setAttempt((current) => current + 1);
  }

  function handleSelect(roleId: PersonaId) {
    if (!ready || savingRef.current) return;
    setSelected((current) => toggleRole(current, roleId));
  }

  async function handleContinue() {
    if (!ready || savingRef.current || selected.length === 0) return;
    savingRef.current = true;
    setSaving(true);
    setError("");
    try {
      const token = await getToken();
      if (!token) throw new Error("Your session has expired. Please sign in again.");
      const identity = normalizeIdentity(
        await api<unknown>("/identity/me/roles", token, {
          method: "PUT",
          body: JSON.stringify({ roles: sortRolesInPersonaOrder(selected) }),
        }),
      );
      setSelected(identity.roles);
      if (userId) primeSavedIdentity(userId, identity);
      router.push(destinationForIdentity(identity));
    } catch (caught) {
      setError(errorText(caught, "Couldn’t save your roles. Please try again."));
      savingRef.current = false;
      setSaving(false);
    }
  }

  let status: string;
  if (loadState === "loading") status = "Loading your saved roles…";
  else if (error) status = error;
  else if (selected.length === 0) status = "Select at least one role to continue.";
  else status = `${selected.length} role${selected.length === 1 ? "" : "s"} selected.`;

  return (
    <div className="app-shell">
      <PersonaIcons />
      <div className="wrap">
        <div className="section-head">
          <h2>Select how you participate</h2>
          <p className="desc">
            Choose one or more roles that describe how you will use XfactorY. You can
            update this later.
          </p>
        </div>

        <div className="persona-grid" aria-busy={loadState === "loading"}>
          {PERSONAS.map((persona) => {
            const isSelected = selected.includes(persona.id);
            return (
              <button
                key={persona.id}
                type="button"
                className={`p-card${isSelected ? " selected" : ""}`}
                aria-pressed={isSelected}
                aria-label={`${persona.name} — ${persona.description}`}
                disabled={!ready || saving}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  handleSelect(persona.id);
                }}
              >
                <div className="p-illustration-wrap">
                  <svg className="p-illustration" aria-hidden="true">
                    <use href={`#${persona.iconId}`} />
                  </svg>
                </div>
                <div className="p-title">{persona.name}</div>
                <div className="p-job">{persona.description}</div>
                <div className="p-link">
                  {isSelected ? "Selected ✓" : "Select role →"}
                </div>
              </button>
            );
          })}
        </div>

        <div className="role-actions">
          {loadState === "error" ? (
            <Button variant="primary" onClick={retryLoad}>
              Try again
            </Button>
          ) : (
            <Button
              variant="primary"
              disabled={!ready || saving || selected.length === 0}
              onClick={() => void handleContinue()}
            >
              Continue
            </Button>
          )}
          <p className="role-status" aria-live="polite">
            {status}
          </p>
        </div>
      </div>
    </div>
  );
}
