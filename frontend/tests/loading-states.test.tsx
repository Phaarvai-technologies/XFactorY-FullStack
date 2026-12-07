/**
 * XF-10: no blank screens while data loads (page-shaped skeletons, and a note when the server is
 * slow to answer, e.g. waking up), Continue / Save show at once that they are working, cannot be
 * started twice, report failures, and the loading state always ends.
 */
import "./setup";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ManufacturingRequestForm } from "@/components/visionary/ManufacturingRequestForm";
import { StepStage } from "@/components/visionary/StepStage";
import { VisionaryFlow } from "@/components/visionary/VisionaryFlow";
import { resetSavedIdentityCache } from "@/lib/auth/identity";
import { SLOW_LOADING, SLOW_LOADING_MESSAGE, useSlowLoading } from "@/lib/useSlowLoading";
import { setVisionaryData, type VisionaryData } from "@/lib/visionary/store";

const api = vi.hoisted(() => ({
  load: vi.fn(),
  matches: vi.fn(),
  manufacturer: vi.fn(),
  draft: vi.fn(),
  saveDraft: vi.fn(),
  sendRequest: vi.fn(),
  saveStage: vi.fn(),
  saveRequiredDuration: vi.fn(),
}));
vi.mock("@/lib/visionary/api", () => ({
  useVisionaryApi: () => api,
  errorMessage: (_e: unknown, fallback: string) => fallback,
}));

const BASE: VisionaryData = {
  profile: null,
  idea: { project: "Coffee Cups", idea: "Cups", product: "Cups", industry: "Food" },
  stage: "Idea Stage",
  requirements: {
    manufacturing_location: "Chennai",
    quantity: { value: 1000, unit: "units" },
    budget: { amount: 200000, currency: "INR" },
    timeline: "immediately",
    additional_requirements: "",
    machines: ["CNC Machining"],
  },
  projects: [],
  requests: [],
};
const RECORD = { id: "m1", name: "Alpha Works", location: "Chennai", machines: ["CNC Machining"], logo: null };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const toast = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  resetSavedIdentityCache();
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/visionaries/flow");
  vi.stubGlobal("fetch", async () => new Response("{}", { status: 500 }));
  setVisionaryData(BASE);
  SLOW_LOADING.delayMs = 4000;
  api.manufacturer.mockResolvedValue({ record: RECORD });
  api.draft.mockResolvedValue(null);
  api.saveRequiredDuration.mockResolvedValue({});
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("useSlowLoading", () => {
  it("turns on only after the delay, and off as soon as loading ends", () => {
    vi.useFakeTimers();
    SLOW_LOADING.delayMs = 1000;
    const { result, rerender } = renderHook(({ active }) => useSlowLoading(active), { initialProps: { active: true } });
    expect(result.current).toBe(false);
    act(() => vi.advanceTimersByTime(999));
    expect(result.current).toBe(false);
    act(() => vi.advanceTimersByTime(1));
    expect(result.current).toBe(true);
    rerender({ active: false });
    expect(result.current).toBe(false);
    rerender({ active: true }); // a new load starts counting again
    expect(result.current).toBe(false);
  });
});

describe("Visionary flow: first load", () => {
  it("shows a skeleton (not a blank page) until the saved data arrives, then the screen", async () => {
    const load = deferred<object>();
    api.load.mockReturnValue(load.promise);
    await act(async () => {
      render(<VisionaryFlow />);
    });
    expect(document.querySelector("#v-load")).not.toBeNull();
    expect(screen.getByText("Loading your project…")).toBeInTheDocument();
    expect(document.querySelectorAll("#v-load .sk").length).toBeGreaterThan(0);
    await act(async () => load.resolve({}));
    expect(document.querySelector("#v-load")).toBeNull();
    expect(screen.getByRole("heading", { name: /let’s start with you/i })).toBeInTheDocument();
  });

  it("explains a slow answer (server starting up) instead of a silent wait", async () => {
    SLOW_LOADING.delayMs = 20;
    api.load.mockReturnValue(new Promise(() => {}));
    await act(async () => {
      render(<VisionaryFlow />);
    });
    expect(screen.queryByText(SLOW_LOADING_MESSAGE)).toBeNull();
    expect(await screen.findByText(SLOW_LOADING_MESSAGE)).toBeInTheDocument();
  });

  it("a failed load says so and still shows a usable screen", async () => {
    api.load.mockRejectedValue(new Error("down"));
    await act(async () => {
      render(<VisionaryFlow />);
    });
    expect(document.querySelector("#v-load")).toBeNull();
    expect(screen.getByRole("heading", { name: /let’s start with you/i })).toBeInTheDocument();
    expect(screen.getByText("Couldn’t load your saved details. Please refresh.")).toBeInTheDocument();
  });
});

describe("Request screen: loading", () => {
  it("shows the request layout as a skeleton while the manufacturer and draft load", async () => {
    const record = deferred<{ record: typeof RECORD }>();
    api.manufacturer.mockReturnValue(record.promise);
    await act(async () => {
      render(<ManufacturingRequestForm manufacturerId="m1" onContinue={() => {}} onToast={toast} />);
    });
    expect(screen.getByRole("heading", { name: "Create Manufacturing Request" })).toBeInTheDocument();
    expect(screen.getByText("Loading the request form…")).toBeInTheDocument();
    expect(screen.queryByLabelText("Quantity")).toBeNull();
    await act(async () => record.resolve({ record: RECORD }));
    expect(screen.queryByText("Loading the request form…")).toBeNull();
    expect(screen.getByLabelText("Quantity")).toHaveValue("1,000"); // project values kept
    expect(screen.getAllByText("Alpha Works — Chennai").length).toBeGreaterThan(0);
  });

  it("a failed load ends the skeleton and says so", async () => {
    api.manufacturer.mockRejectedValue(new Error("down"));
    await act(async () => {
      render(<ManufacturingRequestForm manufacturerId="m1" onContinue={() => {}} onToast={toast} />);
    });
    expect(screen.queryByText("Loading the request form…")).toBeNull();
    expect(toast).toHaveBeenCalledWith("Couldn’t load the manufacturer. Please try again.");
    expect(screen.getByLabelText("Quantity")).toBeInTheDocument();
  });

  it("Save shows that it is saving at once, once only, and stops when done or failed", async () => {
    const first = deferred<object>();
    api.saveDraft.mockReturnValueOnce(first.promise).mockRejectedValueOnce(new Error("down"));
    await act(async () => {
      render(<ManufacturingRequestForm manufacturerId="m1" onContinue={() => {}} onToast={toast} />);
    });
    const save = screen.getByRole("button", { name: "Save" });
    await act(async () => {
      fireEvent.click(save);
      fireEvent.click(save);
    });
    expect(save).toHaveAttribute("aria-busy", "true");
    expect(api.saveDraft).toHaveBeenCalledTimes(1);
    await act(async () => first.resolve({}));
    expect(save).toHaveAttribute("aria-busy", "false");
    expect(toast).toHaveBeenLastCalledWith("Saved.");

    await act(async () => fireEvent.click(save));
    expect(save).toHaveAttribute("aria-busy", "false");
    expect(toast).toHaveBeenLastCalledWith("Could not save. Please try again.");
  });
});

describe("Step Continue (Save & Next)", () => {
  function stage(onContinue = vi.fn()) {
    render(<StepStage onContinue={onContinue} onToast={toast} />);
    return { onContinue, next: screen.getByRole("button", { name: /Save & Next/ }) };
  }

  it("shows progress immediately, saves once, then moves on", async () => {
    const saved = deferred<object>();
    api.saveStage.mockReturnValue(saved.promise);
    const { onContinue, next } = stage();
    await act(async () => {
      fireEvent.click(next);
      fireEvent.click(next);
    });
    expect(next).toHaveAttribute("aria-busy", "true");
    expect(api.saveStage).toHaveBeenCalledTimes(1);
    expect(onContinue).not.toHaveBeenCalled();
    await act(async () => saved.resolve({}));
    expect(onContinue).toHaveBeenCalledWith("guide");
  });

  it("a failed save reports the error, keeps the choice and ends the busy state", async () => {
    api.saveStage.mockRejectedValue(new Error("down"));
    const { onContinue, next } = stage();
    await act(async () => fireEvent.click(screen.getByRole("radio", { name: /Design Stage/ })));
    await act(async () => fireEvent.click(next));
    expect(toast).toHaveBeenCalledWith("Couldn’t save the project stage. Please try again.");
    expect(next).toHaveAttribute("aria-busy", "false");
    expect(onContinue).not.toHaveBeenCalled();
    expect(screen.getByRole("radio", { name: /Design Stage/ })).toBeChecked();
  });
});
