/**
 * XF-09: "Find a Manufacturer" shows the backend's matches in a stable order. The same answer
 * always renders the same list; "Sort by Best Match" is always offered; search (name, city,
 * company products / machines) and sort work together; "Show more" never repeats a company;
 * a changed answer (new data) is shown as it is.
 */
import "./setup";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ManufacturerResults,
  SEARCH_PLACEHOLDER,
  appendUnique,
  matchesSearch,
  orderManufacturers,
} from "@/components/visionary/ManufacturerResults";
import type { ManufacturerMatches } from "@/lib/visionary/api";
import type { ManufacturerRecord, VisionaryRequirements } from "@/lib/visionary/storage";
import { setVisionaryData } from "@/lib/visionary/store";

const matches = vi.fn<(q?: string, offset?: number) => Promise<ManufacturerMatches>>();
vi.mock("@/lib/visionary/api", () => ({
  useVisionaryApi: () => ({ matches }),
  errorMessage: (_e: unknown, fallback: string) => fallback,
}));

const REQ: VisionaryRequirements = {
  manufacturing_location: "Chennai",
  quantity: { value: 1000, unit: "units" },
  budget: { amount: 2000, currency: "INR" },
  timeline: "immediately",
  additional_requirements: "",
  machines: ["CNC Machining", "Welding"],
};

function card(id: string, name: string, matched: string[], extra: Partial<ManufacturerRecord> = {}) {
  return {
    id, name, location: "Chennai, Tamil Nadu", category: "", capabilities: "", about: "",
    machines: matched, products: [], capacity: 0, moq: 0, availability: "Available",
    logo: null, verified: true, status: "active" as const, matchedMachines: matched, ...extra,
  };
}
function listing(id: string, name: string, extra: Partial<ManufacturerRecord> = {}) {
  return { ...card(id, name, [], { availability: "Not yet verified", verified: false, ...extra }), listing: true as const };
}
function answer(manufacturers: ManufacturerMatches["manufacturers"], listings: ManufacturerMatches["listings"] = [],
                listingsTotal = listings.length): ManufacturerMatches {
  return { requirements: REQ, applied: ["location", "machines"], notCompared: [], manufacturers, listings,
           listingsTotal, mode: "verified" };
}

// Server ranking: more machines matched first, then name, then id.
const SERVER = [
  card("m3", "Zeta Works", ["CNC Machining", "Welding"]),
  card("m1", "Alpha Works", ["CNC Machining"], { location: "Hosur, Tamil Nadu" }),
  card("m2", "beta works", ["CNC Machining"], { products: ["Brackets"] }),
];
const LISTINGS = [listing("l1", "A.P.TOOLS"), listing("l2", "ABN Industries")];

const names = () => Array.from(document.querySelectorAll("article.mcard h3")).map((h) => h.textContent);

async function page() {
  await act(async () => {
    render(<ManufacturerResults onContinue={() => {}} onSelect={() => {}} onChoose={() => {}} selectedId={null} />);
  });
}

beforeEach(() => {
  matches.mockReset();
  window.sessionStorage.clear();
  setVisionaryData({ profile: null, idea: null, stage: "Idea Stage", requirements: REQ, requests: [] });
});
afterEach(cleanup);

describe("ordering helpers", () => {
  it("Best Match keeps the server ranking; listings always come after verified manufacturers", () => {
    const shuffled = [LISTINGS[1], ...SERVER, LISTINGS[0]];
    expect(orderManufacturers(shuffled, "best").map((m) => m.id)).toEqual(["m3", "m1", "m2", "l2", "l1"]);
  });

  it("Name sorts case-insensitively with the id as tie-break, the same for any input order", () => {
    const twins = [card("b", "Same Name", []), card("a", "same name", [])];
    expect(orderManufacturers(twins, "name").map((m) => m.id)).toEqual(["a", "b"]);
    expect(orderManufacturers([...twins].reverse(), "name").map((m) => m.id)).toEqual(["a", "b"]);
    expect(orderManufacturers([...SERVER, ...LISTINGS], "name").map((m) => m.id)).toEqual(["m1", "m2", "m3", "l1", "l2"]);
  });

  it("does not modify the list it is given", () => {
    const input = [...SERVER];
    orderManufacturers(input, "name");
    expect(input.map((m) => m.id)).toEqual(["m3", "m1", "m2"]);
  });

  it("search covers name, city, products and machines", () => {
    expect(matchesSearch(SERVER[1], "alpha")).toBe(true);
    expect(matchesSearch(SERVER[1], "HOSUR")).toBe(true);
    expect(matchesSearch(SERVER[2], "brackets")).toBe(true);
    expect(matchesSearch(SERVER[0], "welding")).toBe(true);
    expect(matchesSearch(SERVER[0], "hosur")).toBe(false);
    expect(matchesSearch(SERVER[0], "  ")).toBe(true);
  });

  it("appending a page never repeats a company already shown", () => {
    const merged = appendUnique(LISTINGS, [LISTINGS[1], listing("l3", "Accupack"), listing("l3", "Accupack")]);
    expect(merged.map((m) => m.id)).toEqual(["l1", "l2", "l3"]);
  });
});

describe("Results screen", () => {
  it("the same answer renders the same list every time (refresh / repeated calls)", async () => {
    matches.mockResolvedValue(answer(SERVER, LISTINGS));
    await page();
    const first = names();
    expect(first).toEqual(["Zeta Works", "Alpha Works", "beta works", "A.P.TOOLS", "ABN Industries"]);
    cleanup();
    await page();
    expect(names()).toEqual(first);
    expect(matches).toHaveBeenCalledTimes(2);
  });

  it("offers 'Sort by Best Match' (default) and the agreed search placeholder, also while loading", async () => {
    matches.mockReturnValue(new Promise(() => {})); // never answers
    await page();
    const sort = screen.getByLabelText("Sort by") as HTMLSelectElement;
    expect(sort.value).toBe("best");
    expect(sort.selectedOptions[0].textContent).toBe("Best Match");
    expect(screen.getByPlaceholderText(SEARCH_PLACEHOLDER)).toBeInTheDocument();
    expect(SEARCH_PLACEHOLDER).toBe("Search by name, city, or company...");
  });

  it("sorting and searching work together", async () => {
    matches.mockResolvedValue(answer(SERVER, LISTINGS));
    await page();
    await act(async () => fireEvent.change(screen.getByLabelText("Sort by"), { target: { value: "name" } }));
    expect(names()).toEqual(["Alpha Works", "beta works", "Zeta Works", "A.P.TOOLS", "ABN Industries"]);
    await act(async () => fireEvent.change(screen.getByPlaceholderText(SEARCH_PLACEHOLDER), { target: { value: "works" } }));
    expect(names()).toEqual(["Alpha Works", "beta works", "Zeta Works"]);
    await act(async () => fireEvent.change(screen.getByLabelText("Sort by"), { target: { value: "best" } }));
    expect(names()).toEqual(["Zeta Works", "Alpha Works", "beta works"]);
    await act(async () => fireEvent.change(screen.getByPlaceholderText(SEARCH_PLACEHOLDER), { target: { value: "hosur" } }));
    expect(names()).toEqual(["Alpha Works"]);
  });

  it("'Show more' adds the next page without repeating a company", async () => {
    matches.mockResolvedValueOnce(answer([], LISTINGS, 4));
    // the next page overlaps (e.g. a company was added meanwhile): the repeat is dropped
    matches.mockResolvedValueOnce(answer([], [LISTINGS[1], listing("l3", "Accupack"), listing("l4", "Accura Industries")], 4));
    await page();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Show more/ })));
    expect(names()).toEqual(["A.P.TOOLS", "ABN Industries", "Accupack", "Accura Industries"]);
    expect(new Set(names()).size).toBe(names().length);
  });

  it("a changed dataset is shown as the server returns it", async () => {
    matches.mockResolvedValueOnce(answer(SERVER, LISTINGS));
    await page();
    expect(names()).toContain("beta works");
    cleanup();
    matches.mockResolvedValueOnce(answer([SERVER[0], SERVER[1]], [listing("l0", "AAA Newcomer"), ...LISTINGS]));
    await page();
    expect(names()).toEqual(["Zeta Works", "Alpha Works", "AAA Newcomer", "A.P.TOOLS", "ABN Industries"]);
  });
});
