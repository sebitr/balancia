import { getLocale, getTranslations } from "next-intl/server";
import { readRequestText } from "@/lib/http/read-capped";
import { trackRoute } from "@/lib/metrics/http";
import { handoffPage } from "@/modules/agent-access/handoff";
import {
  appReturnAddress,
  issueAppSignInCode,
  parseAppSignInRequest,
} from "@/modules/auth/app-sign-in";
import { APP_SIGN_IN_PATH } from "@/modules/auth/app-paths";
import { readSessionCookie } from "@/modules/auth/cookies";
import { resolveSession } from "@/modules/auth/sessions";

/**
 * The answer to "Sign in to the Balancia app?": `POST /sign-in/app/decision`.
 *
 * Answered with a page that moves on by itself rather than a redirect, for the
 * reason `handoff.ts` gives: `form-action 'self'` covers the redirect a form
 * post gets, and the app's address is not this origin.
 *
 * A form forged on another site arrives without the session, whose cookie is
 * `SameSite=Lax`, and `proxy.ts` refuses one that names another origin. The
 * account the screen showed comes back with the form and has to be the one
 * signed in now, so that nobody approves one account and hands over another.
 */
export async function POST(request: Request) {
  return trackRoute("/sign-in/app/decision", "POST", () => handle(request));
}

/** Back to the screen, which with nothing to go on says to start again. */
function startAgain(): Response {
  return new Response(null, {
    status: 303,
    headers: { Location: APP_SIGN_IN_PATH, "Cache-Control": "no-store" },
  });
}

async function handle(request: Request): Promise<Response> {
  // The session itself, not only its owner: the code is tied to it.
  const session = await resolveSession(await readSessionCookie());
  if (!session) return startAgain();

  let form: FormData;
  try {
    const text = await readRequestText(request, 16 * 1024);
    if (text === null) return startAgain();
    form = await new Response(text, {
      headers: { "Content-Type": request.headers.get("Content-Type") ?? "" },
    }).formData();
  } catch {
    return startAgain();
  }

  const asked = parseAppSignInRequest(Object.fromEntries(form));
  if (!asked || form.get("account") !== session.userId) return startAgain();

  const location = appReturnAddress(
    asked.state,
    form.get("decision") === "allow"
      ? { code: await issueAppSignInCode(session, asked.challenge) }
      : { error: "denied" },
  );

  const t = await getTranslations("appSignIn");
  return new Response(
    handoffPage({
      location,
      language: await getLocale(),
      title: t("handoffTitle"),
      hint: t("handoffHint"),
      continueLabel: t("handoffContinue"),
    }),
    {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      },
    },
  );
}
