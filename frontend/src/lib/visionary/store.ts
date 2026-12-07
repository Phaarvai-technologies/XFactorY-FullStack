import type {
  ManufacturingRequest,
  VisionaryIdea,
  VisionaryProfile,
  VisionaryRequirements,
} from "@/lib/visionary/storage";

/** Lifecycle status on My Projects (separate from product-maturity `stage`). */
export type VisionaryProjectStatus = "Draft" | "Request sent" | "In discussion" | "Closed";

/** One saved project, newest first in VisionaryData.projects. */
export type VisionaryProject = {
  id: string;
  project: string;
  idea: string;
  product: string;
  industry: string;
  /** Product maturity: Idea / Design / Prototype / Ready for Manufacturing. */
  stage: string;
  /** Independent lifecycle: Draft | Request sent | In discussion | Closed. */
  status: VisionaryProjectStatus | string;
  requirements: VisionaryRequirements | null;
  created_at: string;
};

/** GET /visionary/me (and every save): the signed-in Visionary's saved data. */
export type VisionaryData = {
  profile: VisionaryProfile | null;
  idea: VisionaryIdea | null;
  stage: string;
  requirements: VisionaryRequirements | null;
  /** Request form "Required duration" of the current project (absent until chosen). */
  required_duration?: string;
  /** Newest first. The flow still resumes from the first item. */
  projects: VisionaryProject[];
  /** Oldest first; the screens show the latest. */
  requests: ManufacturingRequest[];
};

const EMPTY: VisionaryData = {
  profile: null,
  idea: null,
  stage: "",
  requirements: null,
  projects: [],
  requests: [],
};

/**
 * In-memory copy of the server data for the current page. VisionaryFlow loads it from the
 * API before any step renders, and every save replaces it with the server's answer, so the
 * steps can read it synchronously (as they did with browser storage). Nothing is persisted
 * in the browser; a refresh or a new sign-in loads it again from the database.
 */
let current: VisionaryData = EMPTY;

export function getVisionaryData(): VisionaryData {
  return current;
}

export function setVisionaryData(next: VisionaryData): void {
  // The server's copy is the only source: the required machines are saved with the other
  // requirements, so nothing from an earlier browser session can mix in.
  const requirements = next.requirements
    ? { ...next.requirements, machines: next.requirements.machines ?? [] }
    : null;
  current = {
    ...EMPTY,
    ...next,
    requirements,
    projects: next.projects ?? [],
    requests: next.requests ?? [],
  };
}

/** True once the Visionary has entered details (profile, project or request): the
 * Visionary overview page is then skipped. */
export function hasVisionaryDetails(data: VisionaryData = current): boolean {
  return Boolean(data.profile) || data.projects.length > 0 || data.requests.length > 0;
}

/** Keeps the chosen duration at once (before the save answers), so leaving the form and
 * coming back never shows the placeholder again. */
export function setVisionaryDuration(duration: string): void {
  current = { ...current, required_duration: duration };
}

export function addVisionaryRequest(request: ManufacturingRequest): void {
  current = { ...current, requests: [...current.requests, request] };
}

export function latestVisionaryRequest(): ManufacturingRequest | null {
  return current.requests.length ? current.requests[current.requests.length - 1] : null;
}
