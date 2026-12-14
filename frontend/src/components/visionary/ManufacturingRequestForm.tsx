"use client";

import { useEffect, useRef, useState } from "react";
import { Bone, FlowHeader, SlowLoadingNote } from "@/components/visionary/FlowChrome";
import { ApiError } from "@/lib/api";
import { errorMessage, useVisionaryApi, type RequestDraft } from "@/lib/visionary/api";
import type { VisionarySlide } from "@/lib/visionary/paths";
import {
  MACHINE_CATALOG,
  TIMELINE_LABELS,
  digitsOnly,
  formatIndianNumber,
  initials,
  type ManufacturingRequest,
  type SelectedManufacturer,
} from "@/lib/visionary/storage";
import { addVisionaryRequest, getVisionaryData, setVisionaryDuration } from "@/lib/visionary/store";

export const DURATIONS = [
  ["1_week", "1 week"],
  ["2_weeks", "2 weeks"],
  ["1_month", "1 month"],
  ["2_months", "2 months"],
  ["3_months", "3 months"],
  ["6_months", "6 months"],
] as const;

/** The fields the API takes (names, status and ids are set by the server). */
function requestInput(data: ManufacturingRequest) {
  return {
    manufacturer_id: data.manufacturer_id,
    machine: data.machine,
    quantity: data.quantity,
    required_duration: data.required_duration,
    manufacturing_location: data.manufacturing_location,
    budget: data.budget,
    timeline: data.timeline,
    additional_requirements: data.additional_requirements,
  };
}

type DraftFields = {
  machine: string;
  quantity: string;
  required_duration: string;
  manufacturing_location: string;
  budget: string;
  timeline: string;
  additional_requirements: string;
};

function initialFields(draft: Partial<RequestDraft> | null): DraftFields {
  const requirements = getVisionaryData().requirements;
  const quantity = draft?.quantity?.value || requirements?.quantity?.value;
  const budget = draft?.budget?.amount || requirements?.budget?.amount;
  return {
    machine: draft?.machine || "",
    quantity: quantity ? formatIndianNumber(String(quantity)) : "",
    // The project's saved duration first (it is saved the moment it is chosen), then a draft's.
    required_duration: getVisionaryData().required_duration || draft?.required_duration || "",
    manufacturing_location:
      draft?.manufacturing_location || requirements?.manufacturing_location || "",
    budget: budget ? formatIndianNumber(String(budget)) : "",
    timeline: draft?.timeline || requirements?.timeline || "",
    additional_requirements:
      draft?.additional_requirements || requirements?.additional_requirements || "",
  };
}

export const QUANTITY_REQUIRED = "Quantity is required.";
export const QUANTITY_INVALID = "Quantity must be greater than 0.";
export const DURATION_REQUIRED = "Please select the required duration.";
// A request draft belongs to one manufacturer (the server keeps it per manufacturer), so
// Save needs a selection; Send needs one anyway.
export const NO_MANUFACTURER_SAVE =
  "No manufacturer selected. Choose a manufacturer to save this request as a draft.";
export const NO_MANUFACTURER_SEND = "Please select a manufacturer before creating the request.";
const MAX_QUANTITY = 1_000_000_000; // same limit as the server

/**
 * Checks the Quantity text exactly as typed (nothing is stripped or "fixed" first, so "-5"
 * or "1.5" are errors, never 5 or 15). Only the thousands separators the field itself adds
 * are allowed. Returns the number, or the message to show.
 */
export function parseQuantity(raw: string): { value: number; error: null } | { value: null; error: string } {
  const text = String(raw ?? "").trim();
  if (!text) return { value: null, error: QUANTITY_REQUIRED };
  if (!/^\d(?:[\d,]*\d)?$/.test(text) || text.includes(",,")) {
    return { value: null, error: QUANTITY_INVALID };
  }
  const value = Number(text.replace(/,/g, ""));
  if (!Number.isSafeInteger(value) || value < 1) return { value: null, error: QUANTITY_INVALID };
  if (value > MAX_QUANTITY) {
    return { value: null, error: `Quantity can be at most ${MAX_QUANTITY.toLocaleString("en-IN")}.` };
  }
  return { value, error: null };
}

type Loaded = { manufacturer: SelectedManufacturer | null; draft: RequestDraft | null };

/**
 * Loads the selected manufacturer (GET /visionary/manufacturers/{id}) and the saved draft
 * for it (GET .../draft) from the server, then shows the request form.
 */
export function ManufacturingRequestForm({
  manufacturerId,
  onContinue,
  onToast,
}: {
  manufacturerId: string | null;
  onContinue: (slide: VisionarySlide) => void;
  onToast: (message: string) => void;
}) {
  const visionaryApi = useVisionaryApi();
  const [loaded, setLoaded] = useState<Loaded | null>(
    manufacturerId ? null : { manufacturer: null, draft: null },
  );

  useEffect(() => {
    if (!manufacturerId) return;
    let cancelled = false;
    Promise.all([visionaryApi.manufacturer(manufacturerId), visionaryApi.draft(manufacturerId)])
      .then(([{ record }, draft]) => {
        if (cancelled) return;
        setLoaded({
          manufacturer: {
            id: record.id,
            name: record.name,
            location: record.location,
            machines: record.machines.length ? record.machines : MACHINE_CATALOG,
            logo: record.logo,
          },
          draft,
        });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        // Unknown or no longer listed manufacturer: same as "No manufacturer selected".
        if (!(error instanceof ApiError && error.status === 404)) {
          onToast(errorMessage(error, "Couldn’t load the manufacturer. Please try again."));
        }
        setLoaded({ manufacturer: null, draft: null });
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manufacturerId]);

  if (!loaded) return <RequestFormSkeleton onContinue={onContinue} />;
  return (
    <RequestForm
      manufacturer={loaded.manufacturer}
      draft={loaded.draft}
      onContinue={onContinue}
      onToast={onToast}
    />
  );
}

/** The request screen's layout while the manufacturer and the saved draft load (never a blank page). */
function RequestFormSkeleton({ onContinue }: { onContinue: (slide: VisionarySlide) => void }) {
  return (
    <div className="view active" id="v-mr" aria-busy="true">
      <FlowHeader />
      <main>
        <button type="button" className="back" onClick={() => onContinue("results")}>
          ← Back to manufacturers
        </button>
        <h1>Create Manufacturing Request</h1>
        <div className="context">
          <div className="ctx">
            <span className="ic" aria-hidden="true" />
            <div style={{ flex: 1 }}>
              <Bone size="sm" />
              <Bone size="md" />
            </div>
          </div>
          <div className="ctx">
            <span className="ic" aria-hidden="true" />
            <div style={{ flex: 1 }}>
              <Bone size="sm" />
              <Bone size="md" />
            </div>
          </div>
        </div>
        <div className="layout">
          <div className="card" role="status" aria-live="polite">
            <span className="sr-only">Loading the request form…</span>
            <Bone size="sm" />
            <Bone size="field" />
            <Bone size="sm" />
            <Bone size="field" />
            <Bone size="sm" />
            <Bone size="field" />
          </div>
          <aside className="side">
            <div className="card summary">
              <Bone size="md" />
              <Bone />
              <Bone />
            </div>
          </aside>
        </div>
        <SlowLoadingNote active />
      </main>
    </div>
  );
}

function RequestForm({
  manufacturer,
  draft,
  onContinue,
  onToast,
}: {
  manufacturer: SelectedManufacturer | null;
  draft: RequestDraft | null;
  onContinue: (slide: VisionarySlide) => void;
  onToast: (message: string) => void;
}) {
  const visionaryApi = useVisionaryApi();
  const project = getVisionaryData().idea?.project || "—";
  const label = manufacturer
    ? manufacturer.name + (manufacturer.location ? ` — ${manufacturer.location}` : "")
    : "";
  const [form, setForm] = useState<DraftFields>(() => initialFields(draft));
  const [errors, setErrors] = useState<Record<string, boolean>>({});
  // Messages for the two fields whose text depends on what is wrong with them.
  const [quantityError, setQuantityError] = useState("");
  const [durationError, setDurationError] = useState("");
  // Why nothing was saved or sent when no manufacturer is selected (shown next to the heading).
  const [manufacturerError, setManufacturerError] = useState("");
  const [sending, setSending] = useState(false);
  const [saving, setSaving] = useState(false);
  // Synchronous guards: a double click cannot start a second save or send before the first ends.
  const busy = useRef({ send: false, save: false });

  function setQuantity(raw: string, caretFromEnd: number) {
    // Digits (and the commas this field adds) are formatted; anything else is kept exactly
    // as typed so it can be reported instead of being silently turned into a valid number.
    const plain = /^[\d,]*$/.test(raw);
    const next = plain ? formatIndianNumber(raw) : raw;
    setForm((current) => ({ ...current, quantity: next }));
    const { error } = parseQuantity(next);
    // Clear as soon as it is valid; an empty field only complains once it already has an error.
    setQuantityError((current) => (!next.trim() ? current && QUANTITY_REQUIRED : (error ?? "")));
    setErrors((current) => ({ ...current, quantity: false }));
    if (!plain) return;
    requestAnimationFrame(() => {
      const input = document.getElementById("mr-quantity");
      if (!(input instanceof HTMLInputElement)) return;
      const position = Math.max(0, next.length - caretFromEnd);
      input.setSelectionRange(position, position);
    });
  }

  function setNumeric(key: "budget", raw: string, caretFromEnd: number) {
    const formatted = formatIndianNumber(raw);
    setForm((current) => ({ ...current, [key]: formatted }));
    setErrors((current) => ({ ...current, [key]: false }));
    requestAnimationFrame(() => {
      const input = document.getElementById("mr-budget");
      if (!(input instanceof HTMLInputElement)) return;
      const position = Math.max(0, formatted.length - caretFromEnd);
      input.setSelectionRange(position, position);
    });
  }

  function payload(status: string): ManufacturingRequest | null {
    if (!manufacturer) return null;
    const reqMachines = getVisionaryData().requirements?.machines;
    const available =
      manufacturer.machines && manufacturer.machines.length > 0
        ? manufacturer.machines
        : MACHINE_CATALOG;
    const resolvedMachine =
      (reqMachines && available.find((m) => reqMachines.includes(m))) ||
      (form.machine && available.includes(form.machine) ? form.machine : null) ||
      available[0] ||
      MACHINE_CATALOG[0];

    return {
      manufacturer_id: manufacturer.id,
      manufacturer_name: manufacturer.name,
      project_name: project,
      visionary: getVisionaryData().profile?.name || "",
      machine: resolvedMachine,
      // 0 only when invalid; callers validate before using the payload.
      quantity: { value: parseQuantity(form.quantity).value ?? 0, unit: "units" },
      required_duration: form.required_duration,
      manufacturing_location: form.manufacturing_location.trim(),
      budget: { amount: parseInt(digitsOnly(form.budget) || "0", 10), currency: "INR" },
      timeline: form.timeline,
      additional_requirements: form.additional_requirements.trim(),
      status,
    };
  }

  const any = Boolean(
    form.quantity.trim() ||
      form.required_duration ||
      form.manufacturing_location.trim() ||
      digitsOnly(form.budget) ||
      form.timeline ||
      form.additional_requirements.trim(),
  );

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy.current.send || busy.current.save) return;
    const quantity = parseQuantity(form.quantity);
    const durationValid = DURATIONS.some(([value]) => value === form.required_duration);
    const budget = parseInt(digitsOnly(form.budget) || "0", 10);
    const nextErrors = {
      quantity: quantity.error !== null,
      required_duration: !durationValid,
      manufacturing_location: !form.manufacturing_location.trim(),
      budget: budget < 1,
      timeline: !form.timeline,
    };
    setQuantityError(quantity.error ?? "");
    setDurationError(durationValid ? "" : DURATION_REQUIRED);
    setErrors(nextErrors);
    const data = manufacturer ? payload("submitted") : null;
    if (!data) setManufacturerError(NO_MANUFACTURER_SEND);
    else setManufacturerError("");
    const first = (
      ["quantity", "required_duration", "manufacturing_location", "budget", "timeline"] as const
    ).find((key) => nextErrors[key]);
    if (first) {
      const id =
        first === "timeline"
          ? "mr-tl-immediately"
          : first === "quantity"
            ? "mr-quantity"
            : first === "budget"
              ? "mr-budget"
              : first === "required_duration"
                ? "mr-required_duration"
                : "mr-manufacturing_location";
      document.getElementById(id)?.focus();
      return;
    }
    if (!data) {
      onToast(NO_MANUFACTURER_SEND);
      return;
    }
    busy.current.send = true;
    setSending(true);
    try {
      // POST /visionary/requests: stored in the database; the manufacturer sees it in its
      // dashboard, and the saved draft for this manufacturer is removed.
      const saved = await visionaryApi.sendRequest(requestInput(data));
      addVisionaryRequest(saved);
      onContinue("submitted");
    } catch (error) {
      onToast(errorMessage(error, "Could not send the request. Please try again."));
    } finally {
      busy.current.send = false;
      setSending(false);
    }
  }

  return (
    <div className="view active" id="v-mr">
      <FlowHeader />
      <main>
        <button type="button" className="back" onClick={() => onContinue("results")}>
          ← Back to manufacturers
        </button>
        <h1>Create Manufacturing Request</h1>
        <div className="context">
          <div className="ctx">
            {manufacturer?.logo ? (
              <img className="logo" src={manufacturer.logo} alt="" />
            ) : (
              <span className="ic">{manufacturer ? initials(manufacturer.name) : "—"}</span>
            )}
            <div>
              {manufacturer ? (
                <>
                  <small>Selected manufacturer</small>
                  <b>{label}</b>
                </>
              ) : (
                <>
                  <small>Manufacturer</small>
                  <b>No manufacturer selected</b>
                  <span className="miss">Go back to manufacturers to select a manufacturer.</span>
                  <button type="button" className="btn btn-ghost pick" onClick={() => onContinue("results")}>
                    Choose Manufacturer
                  </button>
                </>
              )}
            </div>
          </div>
          <div className="ctx">
            <span className="ic" aria-hidden="true">
              P
            </span>
            <div>
              <small>Project</small>
              <b>{project}</b>
            </div>
          </div>
        </div>
        {manufacturerError ? (
          <p className="need" role="alert">
            {manufacturerError}
          </p>
        ) : null}
        <div className="layout">
          <form className="card" noValidate onSubmit={submit}>
            <div className="row">
              <div className={`field${quantityError ? " error" : ""}`}>
                <label htmlFor="mr-quantity">Quantity</label>
                <p className="hint">Number of units you need.</p>
                <div className="affix suffix">
                  <input
                    type="text"
                    inputMode="numeric"
                    id="mr-quantity"
                    autoComplete="off"
                    placeholder="e.g. 1,000"
                    value={form.quantity}
                    onChange={(event) => {
                      const caretFromEnd = event.target.value.length - (event.target.selectionStart ?? 0);
                      setQuantity(event.target.value, caretFromEnd);
                    }}
                    aria-invalid={Boolean(quantityError)}
                    aria-describedby={quantityError ? "mr-quantity-error" : undefined}
                  />
                  <span className="sym">units</span>
                </div>
                {quantityError ? (
                  <p className="err" id="mr-quantity-error" role="alert">
                    {quantityError}
                  </p>
                ) : null}
              </div>
              <div className={`field${durationError ? " error" : ""}`}>
                <label htmlFor="mr-required_duration">Required duration</label>
                <p className="hint">How long you need the machine for.</p>
                <select
                  id="mr-required_duration"
                  className={form.required_duration ? undefined : "empty"}
                  required
                  value={form.required_duration}
                  onChange={(event) => {
                    const duration = event.target.value;
                    setForm((current) => ({ ...current, required_duration: duration }));
                    setErrors((current) => ({ ...current, required_duration: false }));
                    setDurationError("");
                    // Saved on the project right away: survives Choose Manufacturer and a refresh.
                    setVisionaryDuration(duration);
                    visionaryApi.saveRequiredDuration(duration).catch((error: unknown) =>
                      onToast(errorMessage(error, "Couldn’t save the duration. Please try again.")),
                    );
                  }}
                >
                  <option value="">Select duration (1 Month)</option>
                  {DURATIONS.map(([value, text]) => (
                    <option key={value} value={value}>
                      {text}
                    </option>
                  ))}
                </select>
                {durationError ? (
                  <p className="err" id="mr-required_duration-error" role="alert">
                    {durationError}
                  </p>
                ) : null}
              </div>
            </div>
            <div className="row">
              <div className={`field${errors.manufacturing_location ? " error" : ""}`}>
                <label htmlFor="mr-manufacturing_location">Manufacturing location</label>
                <p className="hint">Where the product should be made.</p>
                <input
                  type="text"
                  id="mr-manufacturing_location"
                  autoComplete="off"
                  placeholder="e.g. Chennai"
                  value={form.manufacturing_location}
                  onChange={(event) => {
                    setForm((current) => ({ ...current, manufacturing_location: event.target.value }));
                    setErrors((current) => ({ ...current, manufacturing_location: false }));
                  }}
                />
                <p className="err">Please enter a location.</p>
              </div>
              <div className={`field${errors.budget ? " error" : ""}`}>
                <label htmlFor="mr-budget">Budget</label>
                <p className="hint">Your total budget for this request.</p>
                <div className="affix">
                  <span className="sym">₹</span>
                  <input
                    type="text"
                    inputMode="numeric"
                    id="mr-budget"
                    autoComplete="off"
                    placeholder="e.g. 2,00,000"
                    value={form.budget}
                    onChange={(event) => {
                      const caretFromEnd = event.target.value.length - (event.target.selectionStart ?? 0);
                      setNumeric("budget", event.target.value, caretFromEnd);
                    }}
                  />
                </div>
                <p className="err">Enter a budget greater than 0.</p>
              </div>
            </div>
            <div className={`field${errors.timeline ? " error" : ""}`}>
              <span className="lbl" id="mr-tl-label">
                Target timeline
              </span>
              <p className="hint">When do you need the products?</p>
              <fieldset className="pills" role="radiogroup" aria-labelledby="mr-tl-label">
                {Object.entries(TIMELINE_LABELS).map(([value, text]) => (
                  <label className="pill" key={value}>
                    <input
                      id={value === "immediately" ? "mr-tl-immediately" : undefined}
                      type="radio"
                      name="timeline"
                      value={value}
                      checked={form.timeline === value}
                      onChange={() => {
                        setForm((current) => ({ ...current, timeline: value }));
                        setErrors((current) => ({ ...current, timeline: false }));
                      }}
                    />
                    <span>{text}</span>
                  </label>
                ))}
              </fieldset>
              <p className="err">Please choose a timeline.</p>
            </div>
            <div className="field" style={{ marginBottom: 0 }}>
              <label htmlFor="mr-additional_requirements">
                Additional requirements <span className="opt-tag">Optional</span>
              </label>
              <p className="hint">Anything else the manufacturer should know.</p>
              <textarea
                id="mr-additional_requirements"
                maxLength={500}
                placeholder="Tell us anything else that matters for this request"
                value={form.additional_requirements}
                onChange={(event) =>
                  setForm((current) => ({ ...current, additional_requirements: event.target.value }))
                }
              />
              <div className="count">
                <span>{form.additional_requirements.length}</span>/500
              </div>
            </div>
            <div className="actions">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  // Only the quantity is required to save; an invalid one is reported, not saved.
                  const quantity = parseQuantity(form.quantity);
                  setQuantityError(quantity.error ?? "");
                  if (busy.current.save || busy.current.send) return;
                  const draft = payload("draft");
                  if (!manufacturer || !draft) {
                    // Drafts are kept per manufacturer: say what is missing, save nothing.
                    setManufacturerError(NO_MANUFACTURER_SAVE);
                    onToast(NO_MANUFACTURER_SAVE);
                    return;
                  }
                  setManufacturerError("");
                  if (quantity.error !== null) {
                    document.getElementById("mr-quantity")?.focus();
                    return;
                  }
                  // PUT /visionary/manufacturers/{id}/draft; "Saved." only once the server has saved it.
                  const { manufacturer_id: id, ...fields } = requestInput(draft);
                  busy.current.save = true;
                  setSaving(true);
                  visionaryApi
                    .saveDraft(id, fields)
                    .then(
                      () => onToast("Saved."),
                      (error: unknown) => onToast(errorMessage(error, "Could not save. Please try again.")),
                    )
                    .finally(() => {
                      busy.current.save = false;
                      setSaving(false);
                    });
                }}
                aria-busy={saving}
              >
                Save
              </button>
              <button type="submit" className="btn btn-primary" aria-busy={sending}>
                Send Request to Manufacturer
              </button>
            </div>
          </form>
          <aside className="side">
            <div className="card summary">
              <h2>Request summary</h2>
              <dl className="sum">
                <div hidden={!any}>
                  <dt>Project</dt>
                  <dd>{project}</dd>
                </div>
                <div>
                  <dt>Manufacturer</dt>
                  <dd className={manufacturer ? undefined : "none"}>
                    {manufacturer ? label : "No manufacturer selected"}
                  </dd>
                </div>
                <div hidden={parseQuantity(form.quantity).value === null}>
                  <dt>Quantity</dt>
                  <dd>{(parseQuantity(form.quantity).value ?? 0).toLocaleString("en-IN")} units</dd>
                </div>
                <div hidden={!digitsOnly(form.budget)}>
                  <dt>Budget</dt>
                  <dd>₹{Number(digitsOnly(form.budget) || 0).toLocaleString("en-IN")}</dd>
                </div>
                <div hidden={!form.timeline}>
                  <dt>Timeline</dt>
                  <dd>{TIMELINE_LABELS[form.timeline]}</dd>
                </div>
              </dl>
              <div className="note" role="note">
                <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
                  <circle cx="10" cy="10" r="8.5" stroke="#1d5fe0" strokeWidth="1.8" />
                  <path d="M10 9v5M10 6.2v.1" stroke="#1d5fe0" strokeWidth="2" strokeLinecap="round" />
                </svg>
                <span>Your request will be sent to the selected manufacturer for review.</span>
              </div>
            </div>
          </aside>
        </div>
      </main>
    </div>
  );
}
