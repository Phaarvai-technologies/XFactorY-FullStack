import { describe, expect, it } from "vitest";
import { apiDetailMessage } from "@/lib/api";

describe("apiDetailMessage", () => {
  it("keeps a plain string detail", () => {
    expect(apiDetailMessage("Company phone number is required")).toBe("Company phone number is required");
  });

  it("reads message from a structured detail object (never [object Object])", () => {
    expect(apiDetailMessage({ code: "terms_required", message: "Please accept the terms." }))
      .toBe("Please accept the terms.");
  });

  it("joins FastAPI validation error lists into readable text", () => {
    expect(apiDetailMessage([
      { loc: ["body", "email"], msg: "Value error, Enter a valid personal email address", type: "value_error" },
      { loc: ["body", "phone"], msg: "Field required", type: "missing" },
    ])).toBe("Enter a valid personal email address Field required");
  });

  it("falls back when detail is missing or not usable", () => {
    expect(apiDetailMessage(undefined, "API request failed")).toBe("API request failed");
    expect(apiDetailMessage("[object Object]", "API request failed")).toBe("API request failed");
    expect(apiDetailMessage({}, "API request failed")).toBe("API request failed");
  });
});
