type ClerkErrorItem = {
  code?: string;
  longMessage?: string;
  message?: string;
  meta?: {
    paramName?: string;
  };
};

type ClerkErrorShape = {
  errors?: ClerkErrorItem[];
};

export type ParsedClerkError = {
  code: string | null;
  message: string;
  paramName: string | null;
};

/** Clerk bot / CAPTCHA failure — keep verification required; never bypass. */
export const BOT_VERIFICATION_FAILED =
  "Bot verification failed or timed out. Complete the check below, then try again.";

function looksLikeBotFailure(code: string | null | undefined, message: string | null | undefined): boolean {
  const c = (code || "").toLowerCase();
  const m = (message || "").toLowerCase();
  return (
    c.includes("captcha") ||
    c.includes("bot") ||
    c === "requires_captcha" ||
    m.includes("captcha") ||
    m.includes("bot detection") ||
    m.includes("bot verification")
  );
}

export function isBotVerificationError(error: ParsedClerkError | unknown): boolean {
  if (typeof error === "object" && error !== null && "message" in error) {
    const parsed = error as ParsedClerkError;
    return looksLikeBotFailure(parsed.code, parsed.message);
  }
  return false;
}

export function parseClerkError(error: unknown): ParsedClerkError {
  const fallback = "Something went wrong. Please try again.";

  if (typeof error === "object" && error !== null && "errors" in error) {
    const first = (error as ClerkErrorShape).errors?.[0];
    if (first) {
      const code = first.code ?? null;
      const message = first.longMessage ?? first.message ?? fallback;
      return {
        code,
        message: looksLikeBotFailure(code, message) ? BOT_VERIFICATION_FAILED : message,
        paramName: first.meta?.paramName ?? null,
      };
    }
  }

  if (error instanceof Error && error.message) {
    return {
      code: null,
      message: looksLikeBotFailure(null, error.message) ? BOT_VERIFICATION_FAILED : error.message,
      paramName: null,
    };
  }

  return {
    code: null,
    message: fallback,
    paramName: null,
  };
}
