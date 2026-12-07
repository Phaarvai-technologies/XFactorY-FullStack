/**
 * XF-06: the request form's "Required duration" is saved on the project the moment it is
 * chosen, so it survives "Choose Manufacturer", a refresh, and stays per project.
 */
import "./setup";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ManufacturingRequestForm } from "@/components/visionary/ManufacturingRequestForm";
import { resetSavedIdentityCache } from "@/lib/auth/identity";
import { setVisionaryData, type VisionaryData } from "@/lib/visionary/store";

const api = vi.hoisted(() => ({
  saveRequiredDuration: vi.fn(),
  manufacturer: vi.fn(),
  draft: vi.fn(),
  saveDraft: vi.fn(),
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

const duration = () => screen.getByLabelText("Required duration") as HTMLSelectElement;
const shown = () => duration().selectedOptions[0].textContent;

async function open(manufacturerId: string | null) {
  await act(async () => {
    render(<ManufacturingRequestForm manufacturerId={manufacturerId} onContinue={() => {}} onToast={toast} />);
  });
}
const toast = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  resetSavedIdentityCache();
  vi.stubGlobal("fetch", async () => new Response("{}", { status: 500 }));
  setVisionaryData(BASE);
  api.draft.mockResolvedValue(null);
  api.manufacturer.mockResolvedValue({
    record: { id: "m1", name: "Alpha Works", location: "Chennai", machines: ["CNC Machining"], logo: null },
  });
  api.saveRequiredDuration.mockResolvedValue({});
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Required duration (request screen)", () => {
  it("keeps the label and shows the placeholder 'Select duration (1 Month)' by default", async () => {
    await open(null);
    expect(screen.getByText("Required duration")).toBeInTheDocument();
    expect(duration()).toHaveValue("");
    expect(shown()).toBe("Select duration (1 Month)");
  });

  it("shows the chosen duration in the dropdown and saves it on the project at once", async () => {
    await open(null);
    await act(async () => {
      fireEvent.change(duration(), { target: { value: "1_month" } });
    });
    expect(shown()).toBe("1 month");
    expect(api.saveRequiredDuration).toHaveBeenCalledWith("1_month");
  });

  it("Choose Manufacturer → pick one → back on the request screen: 1 month is still selected", async () => {
    await open(null); // no manufacturer yet (nowhere to keep a draft)
    await act(async () => {
      fireEvent.change(duration(), { target: { value: "1_month" } });
    });
    cleanup(); // the screen is left for the manufacturer list

    await open("m1"); // back with the chosen manufacturer
    expect((await screen.findAllByText("Alpha Works — Chennai")).length).toBeGreaterThan(0);
    expect(duration()).toHaveValue("1_month");
    expect(shown()).toBe("1 month");
    // the other fields come from the project's requirements, as before
    expect(screen.getByLabelText("Manufacturing location")).toHaveValue("Chennai");
    expect(screen.getByLabelText("Quantity")).toHaveValue("1,000");
  });

  it("after a refresh the server's saved duration is shown", async () => {
    setVisionaryData({ ...BASE, required_duration: "3_months" }); // GET /visionary/me answer
    await open("m1");
    expect(duration()).toHaveValue("3_months");
    expect(shown()).toBe("3 months");
  });

  it("each project keeps its own duration (a new project starts with the placeholder)", async () => {
    setVisionaryData({ ...BASE, required_duration: "2_months" });
    await open(null);
    expect(shown()).toBe("2 months");
    cleanup();

    // another project, nothing chosen there
    setVisionaryData({ ...BASE, idea: { ...BASE.idea!, project: "Water Bottles" } });
    await open(null);
    expect(shown()).toBe("Select duration (1 Month)");
  });

  it("a saved manufacturer draft still fills its duration when the project has none", async () => {
    api.draft.mockResolvedValue({ required_duration: "6_months", quantity: { value: 5, unit: "units" } });
    await open("m1");
    expect(duration()).toHaveValue("6_months");
  });

  it("the project's duration wins over an older draft", async () => {
    setVisionaryData({ ...BASE, required_duration: "1_week" });
    api.draft.mockResolvedValue({ required_duration: "6_months" });
    await open("m1");
    expect(duration()).toHaveValue("1_week");
  });

  it("a failed save keeps the selection and says so", async () => {
    api.saveRequiredDuration.mockRejectedValue(new Error("down"));
    await open(null);
    await act(async () => {
      fireEvent.change(duration(), { target: { value: "2_weeks" } });
    });
    expect(shown()).toBe("2 weeks");
    expect(toast).toHaveBeenCalledWith("Couldn’t save the duration. Please try again.");
  });
});
