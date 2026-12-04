import { auth } from "@clerk/nextjs/server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { AuthShell } from "@/components/auth/AuthShell";
import { CustomSignInForm } from "@/components/auth/CustomSignInForm";
import { resolvePostLoginDestination } from "@/lib/auth/postLoginDestination";
import { checkRegistration } from "@/lib/auth/registration";
import { sessionIsLive } from "@/lib/auth/liveSession";
import { requestOrigin, safeRedirectPath } from "@/lib/auth/safeRedirect";

type SignInPageProps = {
  searchParams: Promise<{ redirect_url?: string | string[] }>;
};


export default async function SignInPage({ searchParams }: SignInPageProps) {
  const session = await auth();
  const params = await searchParams;
  const redirectTo = safeRedirectPath(params.redirect_url, requestOrigin(await headers())) ?? "/";

  // Signed in already: continue only if the backend confirms a completed XfactorY registration.
  // Signed in but not registered (or suspended): the form ends that stale session first.
  // Backend unreachable: just show the form (an outage is never "not registered").
  // A Clerk cookie is not enough: its session may already have been ended (its token stays valid
  // for about a minute, e.g. after a Sign-up attempt with an email that already has an account).
  // Only a session Clerk confirms is still active is handled here; otherwise the form is shown
  // as for a signed-out visitor, so the browser and the server can never send each other back
  // and forth between Sign-in and Sign-up.
  let staleSession = false;
  if (session.userId && (await sessionIsLive(session.sessionId)) === true) {
    const token = await session.getToken().catch(() => null);
    const check = await checkRegistration(token, {
      signal: AbortSignal.timeout(5000),
    });
    if (check.state === "registered") {
      redirect(await resolvePostLoginDestination(token, redirectTo));
    }
    staleSession = check.state === "unregistered" || check.state === "blocked";
  }

  return (
    <AuthShell mode="sign-in">
      <CustomSignInForm redirectTo={redirectTo} staleSession={staleSession} />
    </AuthShell>
  );
}
