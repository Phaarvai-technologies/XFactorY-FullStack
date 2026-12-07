/**
 * XF-08: Continue on "Find a Manufacturer" needs a selected manufacturer, Save on the request
 * form says what is missing instead of doing nothing (a draft belongs to one manufacturer, so
 * none is saved without it), the selection survives Results <-> Request, and Save/Send cannot
 * be started twice.
 */
import "./setup";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ManufacturerResults, SELECT_MANUFACTURER_FIRST } from "@/components/visionary/ManufacturerResults";
import {
  ManufacturingRequestForm,
  NO_MANUFACTURER_SAVE,
} from "@/components/visionary/ManufacturingRequestForm";
import { VisionaryFlow } from "@/components/visionary/VisionaryFlow";
import { resetSavedIdentityCache } from "@/lib/auth/identity";
import { SELECTED_MANUFACTURER_KEY } from "@/lib/visionary/storage";
import { setVisionaryData, type VisionaryData } from "@/lib/visionary/store";

const api = vi.hoisted(() => ({
  load: vi.fn(),
  matches: vi.fn(),
  manufacturer: vi.fn(),
  draft: vi.fn(),
  saveDraft: vi.fn(),
  sendRequest: vi.fn(),
  saveRequiredDuration: vi.fn(),
}));

vi.mock("@/lib/visionary/api", () => ({
  useVisionaryApi: () => api,
  errorMessage: (_e: unknown, fallback: string) => fallback,
}));

const REQUIREMENTS = {
  manufacturing_location: "Chennai",
  quantity: { value: 1000, unit: "units" as const },
  budget: { amount: 200000, currency: "INR" as const },
  timeline: "immediately",
  additional_requirements: "",
  machines: ["CNC Machining"],
};
const BASE: VisionaryData = {
  profile: null,
  idea: { project: "Coffee Cups", idea: "Cups", product: "Cups", industry: "Food" },
  stage: "Idea Stage",
  requirements: REQUIREMENTS,
  projects: [],
  requests: [],
};

const card = {
  id: "m1", name: "Alpha Works", location: "Chennai", category: "Electronics", capabilities: "", about: "",
  machines: ["CNC Machining"], products: [], capacity: 0, moq: 0, availability: "Available", logo: null,
  verified: true, status: "active", matchedMachines: ["CNC Machining"],
};

const toast = vi.fn();

async function act_(fn: () => void) {
  await act(async () => {
    fn();
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  resetSavedIdentityCache();
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/visionaries/flow");
  vi.stubGlobal("fetch", async () => new Response("{}", { status: 500 }));
  setVisionaryData(BASE);
  api.load.mockResolvedValue({});
  api.matches.mockResolvedValue({
    requirements: REQUIREMENTS, applied: ["location"], notCompared: [], manufacturers: [card], listings: [],
    listingsTotal: 0,
  });
  api.draft.mockResolvedValue(null);
  api.manufacturer.mockResolvedValue({
    record: { id: "m1", name: "Alpha Works", location: "Chennai", machines: ["CNC Machining"], logo: null },
  });
  api.saveDraft.mockResolvedValue({});
  api.sendRequest.mockResolvedValue({ request_id: "REQ-1", status: "submitted" });
  api.saveRequiredDuration.mockResolvedValue({});
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Find a Manufacturer: Continue", () => {
  function results(selectedId: string | null, handlers = { onContinue: vi.fn(), onChoose: vi.fn() }) {
    const view = (id: string | null) => (
      <ManufacturerResults onContinue={handlers.onContinue} onSelect={() => {}} onChoose={handlers.onChoose} selectedId={id} />
    );
    return { ...handlers, ...render(view(selectedId)), view };
  }

  it("without a selected manufacturer it stays on the screen and says what to do", async () => {
    let r!: ReturnType<typeof results>;
    await act_(() => { r = results(null); });
    await act_(() => fireEvent.click(screen.getByRole("button", { name: "Continue" })));
    expect(screen.getByRole("alert")).toHaveTextContent(SELECT_MANUFACTURER_FIRST);
    expect(SELECT_MANUFACTURER_FIRST).toBe("Please select a manufacturer before continuing.");
    expect(r.onChoose).not.toHaveBeenCalled();
    expect(r.onContinue).not.toHaveBeenCalled();
  });

  it("the message goes away once a manufacturer is selected, then Continue opens the request", async () => {
    let r!: ReturnType<typeof results>;
    await act_(() => { r = results(null); });
    await act_(() => fireEvent.click(screen.getByRole("button", { name: "Continue" })));
    expect(screen.getByRole("alert")).toBeInTheDocument();

    await act_(() => r.rerender(r.view("m1")));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await act_(() => fireEvent.click(screen.getByRole("button", { name: "Continue" })));
    expect(r.onChoose).toHaveBeenCalledTimes(1);
    expect(r.onChoose).toHaveBeenCalledWith("m1");
  });

  it("with a selected manufacturer Continue goes to the request for that manufacturer", async () => {
    let r!: ReturnType<typeof results>;
    await act_(() => { r = results("m1"); });
    await act_(() => fireEvent.click(screen.getByRole("button", { name: "Continue" })));
    expect(r.onChoose).toHaveBeenCalledWith("m1");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("Skip still leaves without a manufacturer", async () => {
    let r!: ReturnType<typeof results>;
    await act_(() => { r = results(null); });
    await act_(() => fireEvent.click(screen.getByRole("button", { name: "Skip" })));
    expect(r.onContinue).toHaveBeenCalledWith("project");
    expect(r.onChoose).not.toHaveBeenCalled();
  });
});

describe("Request form: Save", () => {
  function open(manufacturerId: string | null) {
    return act(async () => {
      render(<ManufacturingRequestForm manufacturerId={manufacturerId} onContinue={() => {}} onToast={toast} />);
    });
  }
  const save = () => screen.getByRole("button", { name: "Save" });

  it("without a manufacturer: explains what is missing (inline and toast), saves nothing, no success", async () => {
    await open(null);
    await act_(() => fireEvent.click(save()));
    expect(screen.getByRole("alert")).toHaveTextContent(NO_MANUFACTURER_SAVE);
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith(NO_MANUFACTURER_SAVE);
    expect(api.saveDraft).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalledWith(expect.stringMatching(/saved/i));
  });

  it("with a manufacturer: saves, and says 'Saved.' only after the server accepted it", async () => {
    let finish!: () => void;
    api.saveDraft.mockReturnValue(new Promise<void>((resolve) => { finish = resolve; }));
    await open("m1");
    await screen.findAllByText("Alpha Works — Chennai");
    await act_(() => fireEvent.click(save()));
    expect(api.saveDraft).toHaveBeenCalledTimes(1);
    expect(api.saveDraft.mock.calls[0][0]).toBe("m1");
    expect(toast).not.toHaveBeenCalled(); // still saving: no success yet
    await act(async () => finish());
    expect(toast).toHaveBeenCalledWith("Saved.");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("a failed save shows the error and never a success message", async () => {
    api.saveDraft.mockRejectedValue(new Error("down"));
    await open("m1");
    await screen.findAllByText("Alpha Works — Chennai");
    await act_(() => fireEvent.click(save()));
    expect(toast).toHaveBeenCalledWith("Could not save. Please try again.");
    expect(toast).not.toHaveBeenCalledWith("Saved.");
  });

  it("a double click saves once", async () => {
    let finish!: () => void;
    api.saveDraft.mockReturnValue(new Promise<void>((resolve) => { finish = resolve; }));
    await open("m1");
    await screen.findAllByText("Alpha Works — Chennai");
    await act_(() => {
      fireEvent.click(save());
      fireEvent.click(save());
    });
    expect(api.saveDraft).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    await act_(() => fireEvent.click(save())); // allowed again once the first one ended
    expect(api.saveDraft).toHaveBeenCalledTimes(2);
  });
});

describe("Request form: Send", () => {
  it("a double click sends the request once", async () => {
    let finish!: (value: object) => void;
    api.sendRequest.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    setVisionaryData({ ...BASE, required_duration: "1_month" });
    await act(async () => {
      render(<ManufacturingRequestForm manufacturerId="m1" onContinue={() => {}} onToast={toast} />);
    });
    await screen.findAllByText("Alpha Works — Chennai");
    const send = screen.getByRole("button", { name: /Send Request to Manufacturer/ });
    await act_(() => {
      fireEvent.click(send);
      fireEvent.click(send);
    });
    expect(api.sendRequest).toHaveBeenCalledTimes(1);
    await act(async () => finish({ request_id: "REQ-1", status: "submitted" }));
  });

  it("without a manufacturer nothing is sent and the reason is shown", async () => {
    setVisionaryData({ ...BASE, required_duration: "1_month" });
    await act(async () => {
      render(<ManufacturingRequestForm manufacturerId={null} onContinue={() => {}} onToast={toast} />);
    });
    await act_(() => fireEvent.click(screen.getByRole("button", { name: /Send Request to Manufacturer/ })));
    expect(screen.getByRole("alert")).toHaveTextContent("Please select a manufacturer before creating the request.");
    expect(api.sendRequest).not.toHaveBeenCalled();
  });
});

describe("The selected manufacturer survives Results <-> Request", () => {
  async function openFlow(slide: string) {
    window.sessionStorage.setItem("xy-visionary-slide", slide);
    await act(async () => {
      render(<VisionaryFlow />);
    });
  }

  it("Continue without a selection stays on Results; select -> Continue -> Request shows it; Back keeps it", async () => {
    await openFlow("results");
    expect(await screen.findByRole("heading", { name: "Find a Manufacturer" })).toBeInTheDocument();

    // nothing selected: Continue does not navigate
    await act_(() => fireEvent.click(screen.getByRole("button", { name: "Continue" })));
    expect(screen.getByRole("alert")).toHaveTextContent(SELECT_MANUFACTURER_FIRST);
    expect(screen.getByRole("heading", { name: "Find a Manufacturer" })).toBeInTheDocument();
    expect(window.localStorage.getItem(SELECTED_MANUFACTURER_KEY)).toBeNull();

    // select the card, then Continue
    await act_(() => fireEvent.click(screen.getByRole("heading", { name: "Alpha Works" })));
    expect(window.localStorage.getItem(SELECTED_MANUFACTURER_KEY)).toBe("m1");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await act_(() => fireEvent.click(screen.getByRole("button", { name: "Continue" })));
    expect(await screen.findByRole("heading", { name: "Create Manufacturing Request" })).toBeInTheDocument();
    expect((await screen.findAllByText("Alpha Works — Chennai")).length).toBeGreaterThan(0);
    expect(api.manufacturer).toHaveBeenCalledWith("m1");
    expect(api.draft).toHaveBeenCalledWith("m1");

    // project details are still there
    expect(screen.getAllByText("Coffee Cups").length).toBeGreaterThan(0);

    // back to Results: still selected; Continue goes straight to the request again
    await act_(() => fireEvent.click(screen.getByRole("button", { name: /Back to manufacturers/ })));
    expect(await screen.findByRole("heading", { name: "Find a Manufacturer" })).toBeInTheDocument();
    expect(document.querySelector("article.mcard.selected")).not.toBeNull();
    await act_(() => fireEvent.click(screen.getByRole("button", { name: "Continue" })));
    expect(await screen.findByRole("heading", { name: "Create Manufacturing Request" })).toBeInTheDocument();
    expect((await screen.findAllByText("Alpha Works — Chennai")).length).toBeGreaterThan(0);
  });

  it("a saved draft for the selected manufacturer is shown again on the request", async () => {
    window.localStorage.setItem(SELECTED_MANUFACTURER_KEY, "m1");
    api.draft.mockResolvedValue({ quantity: { value: 42, unit: "units" }, required_duration: "2_weeks" });
    await openFlow("request");
    expect((await screen.findAllByText("Alpha Works — Chennai")).length).toBeGreaterThan(0);
    expect(screen.getByLabelText("Quantity")).toHaveValue("42");
  });
});
