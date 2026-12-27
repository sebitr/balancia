import { getTranslations } from "next-intl/server";
import { FlaskConical } from "lucide-react";
import { getEnv } from "@/lib/env";

/**
 * The standing reminder that this is not somebody's real money.
 *
 * On every signed-in screen rather than only the first, because the whole
 * point of the demo is that it is indistinguishable from the product — a
 * visitor three screens in has no other way to tell, and someone who arrives
 * on a shared link never saw the sign-in page at all.
 *
 * Renders nothing on a real instance, which is every instance but one.
 *
 * From `lg` up it stays at the top of the window, at a height stated as
 * `--demo-banner-h` (`globals.css`), so the menu under it can be exactly that
 * much shorter. Left to scroll away, it made the menu's full window height
 * 33px too tall: the account button was cut off and every short page
 * scrolled. Opaque there, because the page now passes under it, and under
 * every dialog's layer. Below `lg` it scrolls away as before.
 */
export async function DemoBanner() {
  if (!getEnv().DEMO_MODE) return null;

  const t = await getTranslations("demo");

  return (
    <div
      data-slot="demo-banner"
      className="border-b bg-muted/60 px-4 py-2 text-center text-xs text-muted-foreground lg:sticky lg:top-0 lg:z-40 lg:h-(--demo-banner-h) lg:bg-[color-mix(in_oklab,var(--muted)_60%,var(--background))]"
    >
      <p className="mx-auto flex max-w-3xl items-center justify-center gap-2">
        <FlaskConical aria-hidden="true" className="size-3.5 shrink-0" />
        <span>{t("bannerBody")}</span>
      </p>
    </div>
  );
}
