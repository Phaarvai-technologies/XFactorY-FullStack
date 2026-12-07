/**
 * XF-07: the request form validates Quantity and Required duration on Save and on
 * Send Request to Manufacturer. Invalid values are reported next to the field and never
 * reach the API; "-5" is rejected, not turned into 5.
 */
import "./setup";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ManufacturingRequestForm, parseQuantity } from "@/components/visionary/ManufacturingRequestForm";
import { resetSavedIdentityCache } from "@/lib/auth/identity";
import { setVisionaryData, type VisionaryData } from "@/lib/visionary/store";

const api = vi.hoisted(() => ({
  saveRequiredDuration: vi.fn(),
  manufacturer: vi.fn(),
  draft: vi.fn(),
  saveDraft: vi.fn(),
  sendRequest: vi.fn(),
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

const QUANTITY_INVALID = "Quantity must be greater than 0.";
const QUANTITY_REQUIRED = "Quantity is required.";
const DURATION_REQUIRED = "Please select the required duration.";

const toast = vi.fn();
const quantity = () => screen.getByLabelText("Quantity") as HTMLInputElement;
const duration = () => screen.getByLabelText("Required duration") as HTMLSelectElement;
const save = () => screen.getByRole("button", { name: "Save" });
const send = () => screen.getByRole("button", { name: /Send Request to Manufacturer/ });

async function open() {
  await act(async () => {
    render(<ManufacturingRequestForm manufacturerId="m1" onContinue={() => {}} onToast={toast} />);
  });
  await screen.findAllByText("Alpha Works — Chennai");
}
async function type(value: string) {
  await act(async () => {
    fireEvent.change(quantity(), { target: { value } });
  });
}
async function click(button: HTMLElement) {
  await act(async () => {
    fireEvent.click(button);
  });
}
async function pickDuration(value: string) {
  await act(async () => {
    fireEvent.change(duration(), { target: { value } });
  });
}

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
  api.saveDraft.mockResolvedValue({});
  api.sendRequest.mockResolvedValue({ request_id: "REQ-1", status: "submitted" });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("parseQuantity", () => {
  it.each(["0", "00", "-5", "-1", "1.5", "5.0", "abc", "1e3", "+5", "5 units", "1,,000", ",5", "5,"])(
    "rejects %j",
    (raw) => {
      const result = parseQuantity(raw);
      expect(result.value).toBeNull();
      expect(result.error).toBe(QUANTITY_INVALID);
    },
  );

  it.each(["", "   "])("treats %j as missing", (raw) => {
    expect(parseQuantity(raw)).toEqual({ value: null, error: QUANTITY_REQUIRED });
  });

  it.each([
    ["1", 1],
    ["5", 5],
    ["1,000", 1000],
    ["10,00,000", 1000000],
  ])("accepts %j", (raw, value) => {
    expect(parseQuantity(raw)).toEqual({ value, error: null });
  });
});

describe("Quantity (request screen)", () => {
  it("rejects 0 on Save and does not save it", async () => {
    await open();
    await type("0");
    await click(save());
    expect(screen.getByText(QUANTITY_INVALID)).toBeInTheDocument();
    expect(api.saveDraft).not.toHaveBeenCalled();
  });

  it("rejects an empty quantity on Save with 'Quantity is required.'", async () => {
    await open();
    await type("");
    await click(save());
    expect(screen.getByText(QUANTITY_REQUIRED)).toBeInTheDocument();
    expect(api.saveDraft).not.toHaveBeenCalled();
  });

  it("rejects a negative quantity and keeps it as typed (never converts -5 to 5)", async () => {
    await open();
    await type("-5");
    expect(quantity()).toHaveValue("-5");
    expect(screen.getByText(QUANTITY_INVALID)).toBeInTheDocument();
    await click(save());
    expect(quantity()).toHaveValue("-5");
    expect(api.saveDraft).not.toHaveBeenCalled();
    await click(send());
    expect(api.sendRequest).not.toHaveBeenCalled();
  });

  it("rejects a decimal quantity (never turns 1.5 into 15)", async () => {
    await open();
    await type("1.5");
    expect(quantity()).toHaveValue("1.5");
    await click(save());
    expect(screen.getByText(QUANTITY_INVALID)).toBeInTheDocument();
    expect(api.saveDraft).not.toHaveBeenCalled();
  });

  it("rejects invalid characters", async () => {
    await open();
    await type("12abc");
    expect(screen.getByText(QUANTITY_INVALID)).toBeInTheDocument();
    await click(save());
    expect(api.saveDraft).not.toHaveBeenCalled();
  });

  it.each([
    ["1", 1],
    ["5", 5],
  ])("accepts %s and saves it", async (text, value) => {
    await open();
    await type(text);
    await click(save());
    expect(screen.queryByText(QUANTITY_INVALID)).not.toBeInTheDocument();
    expect(screen.queryByText(QUANTITY_REQUIRED)).not.toBeInTheDocument();
    expect(api.saveDraft).toHaveBeenCalledTimes(1);
    expect(api.saveDraft.mock.calls[0][1].quantity).toEqual({ value, unit: "units" });
  });

  it("clears the error as soon as a valid quantity is entered", async () => {
    await open();
    await type("");
    await click(save());
    expect(screen.getByText(QUANTITY_REQUIRED)).toBeInTheDocument();
    await type("0");
    expect(screen.getByText(QUANTITY_INVALID)).toBeInTheDocument();
    await type("5");
    expect(screen.queryByText(QUANTITY_INVALID)).not.toBeInTheDocument();
    expect(screen.queryByText(QUANTITY_REQUIRED)).not.toBeInTheDocument();
  });

  it("still formats a valid quantity with thousands separators", async () => {
    await open();
    await type("1500000");
    expect(quantity()).toHaveValue("15,00,000");
  });
});

describe("Required duration (request screen)", () => {
  it("blocks Send Request when no duration is selected and says so", async () => {
    await open();
    await click(send());
    expect(screen.getByText(DURATION_REQUIRED)).toBeInTheDocument();
    expect(api.sendRequest).not.toHaveBeenCalled();
  });

  it("allows sending once a valid duration is selected (all else valid)", async () => {
    await open();
    await click(send());
    expect(screen.getByText(DURATION_REQUIRED)).toBeInTheDocument();
    await pickDuration("1_month");
    expect(screen.queryByText(DURATION_REQUIRED)).not.toBeInTheDocument();
    await click(send());
    expect(api.sendRequest).toHaveBeenCalledTimes(1);
    expect(api.sendRequest.mock.calls[0][0]).toMatchObject({
      manufacturer_id: "m1",
      quantity: { value: 1000, unit: "units" },
      required_duration: "1_month",
    });
  });
});

describe("Save and Send Request show their validation errors", () => {
  it("Save: empty quantity is reported (duration is not needed to save)", async () => {
    await open();
    await type("");
    await click(save());
    expect(screen.getByText(QUANTITY_REQUIRED)).toBeInTheDocument();
    expect(screen.queryByText(DURATION_REQUIRED)).not.toBeInTheDocument();
    expect(api.saveDraft).not.toHaveBeenCalled();
  });

  it("Send: empty quantity and empty duration are both reported, nothing is sent", async () => {
    await open();
    await type("");
    await click(send());
    expect(screen.getByText(QUANTITY_REQUIRED)).toBeInTheDocument();
    expect(screen.getByText(DURATION_REQUIRED)).toBeInTheDocument();
    expect(api.sendRequest).not.toHaveBeenCalled();
  });

  it("Send: a zero quantity is reported even with a duration chosen", async () => {
    await open();
    await pickDuration("2_weeks");
    await type("0");
    await click(send());
    expect(screen.getByText(QUANTITY_INVALID)).toBeInTheDocument();
    expect(screen.queryByText(DURATION_REQUIRED)).not.toBeInTheDocument();
    expect(api.sendRequest).not.toHaveBeenCalled();
  });

  it("Send: valid quantity and duration are sent", async () => {
    await open();
    await pickDuration("3_months");
    await type("5");
    await click(send());
    expect(api.sendRequest).toHaveBeenCalledTimes(1);
    expect(api.sendRequest.mock.calls[0][0].quantity).toEqual({ value: 5, unit: "units" });
  });
});
