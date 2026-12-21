import { getTranslations } from "next-intl/server";
import { CopyIcon } from "lucide-react";
import { getDateFormatter } from "@/i18n/preferences";
import type { CopyOrigin } from "@/modules/snapshots/copy";

/**
 * Frame S4, over a copy: "Copy of Ski trip as on 3 March · 3 people asked to
 * join". It is a line of news, not a control — the people asked answer on
 * their own screens, and the copy is a group like any other meanwhile.
 */
export async function CopyBanner({ origin }: { origin: CopyOrigin }) {
  const t = await getTranslations("earlierVersions.banner");
  const dates = await getDateFormatter();
  const copyOf = t("copyOf", {
    name: origin.name,
    date: dates.plain(origin.asOf, "long"),
  });
  return (
    <div
      role="note"
      data-slot="copy-banner"
      className="flex items-start gap-2.5 rounded-xl border bg-muted/50 px-3.5 py-2.5"
    >
      <CopyIcon
        aria-hidden="true"
        className="mt-0.5 size-4 shrink-0 text-muted-foreground"
        strokeWidth={1.5}
      />
      <p className="min-w-0 text-sm text-pretty">
        <span className="font-medium">{copyOf}</span>
        {origin.asked > 0 && (
          <span className="text-muted-foreground">
            {/* A no-break space before the dot keeps it with the words before
                it: on a phone the line wraps here, and a line that starts
                with "·" reads as a stray bullet. */}
            {"\u00a0· "}
            {t("asked", { count: origin.asked })}
          </span>
        )}
      </p>
    </div>
  );
}
