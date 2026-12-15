import { getTranslations } from "next-intl/server";
import { MergeForm } from "@/components/merge/merge-form";
import { MergePreviewBody } from "@/components/merge/merge-preview";
import { describeError } from "@/lib/server-errors";
import { authorizeGroup, type UserActor } from "@/lib/security/authorization";
import {
  MergeError,
  previewMerge,
  type MergePreview,
  type WaitingMerge,
} from "@/modules/groups/merge";
import { Age } from "./inbox-rows";

/**
 * F3 of board F: a merge of two places waiting for the reader's answer, as a
 * card of its own beside the seat requests — never one of them (the owner's
 * ruling of 2026-12-15).
 *
 *  - An owner confirming a merge with a conflict reads "Ben asks to merge
 *    Benji into their place", the preview, why they are asked, and answers
 *    Merge them or Keep both.
 *  - The account holder asked about a merge an owner started reads "Ada asks
 *    if Benji is also you in Flat", the preview with the name that stays to
 *    choose, and answers Accept or Keep both.
 *
 * Balances are on the card before the answer (§10, chosen while drawing):
 * both readers are already in the group and can read them anyway, which is
 * what sets this apart from a seat request. Drawn on the server, as the inbox
 * is, so the figures never travel as anything but markup.
 */
export async function MergeRequests({
  merges,
  user,
  now,
  headed,
}: {
  merges: readonly WaitingMerge[];
  user: UserActor;
  now: string;
  /** False when the seat requests above already said "Waiting for your answer". */
  headed: boolean;
}) {
  if (merges.length === 0) return null;
  const t = await getTranslations("mergePlaces");
  const tPage = await getTranslations("notificationsPage");
  const tCommon = await getTranslations("common");

  const cards = await Promise.all(
    merges.map(async (merge) => {
      let preview: MergePreview | null = null;
      let you: string | null = null;
      let refusal: string | null = null;
      try {
        const access = await authorizeGroup(user, merge.groupId);
        you = access.participantId;
        preview = await previewMerge(access, {
          placeId: merge.keptId,
          otherId: merge.mergedId,
        });
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        // A place gone since it was asked: the card stays answerable with
        // Keep both, and says why Merge would be refused.
        refusal =
          error instanceof MergeError
            ? await describeError(error)
            : t("failed");
      }
      return { merge, preview, you, refusal };
    }),
  );

  return (
    <section
      aria-labelledby={headed ? "merge-requests-heading" : undefined}
      aria-label={headed ? undefined : tPage("waitingForYou")}
      className="flex flex-col gap-2 pb-4"
    >
      {headed && (
        <h2
          id="merge-requests-heading"
          className="text-2xs font-semibold tracking-wide text-muted-foreground uppercase"
        >
          {tPage("waitingForYou")}
        </h2>
      )}
      {cards.map(({ merge, preview, you, refusal }) => {
        const owner = merge.askedAs === "owner";
        const from = merge.mergedName;
        const to = merge.keptName;
        const title = owner
          ? t("requestToConfirm", { actor: merge.askerName, from })
          : t("requestToAccept", {
              actor: merge.askerName,
              from,
              group: merge.groupName,
            });
        const heading = (
          <div className="flex items-start gap-3">
            <span
              aria-hidden="true"
              className="inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-accent text-sm font-semibold text-accent-foreground"
            >
              {[...merge.askerName][0]?.toUpperCase() ?? "?"}
            </span>
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="text-base font-semibold text-pretty">
                {title}
              </span>
              <span className="text-xs text-muted-foreground">
                {merge.groupName} ·{" "}
                <Age
                  value={merge.createdAt.toISOString()}
                  now={now}
                  className="text-xs"
                />
              </span>
            </span>
          </div>
        );
        return (
          <article
            key={merge.mergeId}
            data-merge-request={merge.askedAs}
            className="rounded-2xl border border-border bg-card p-4"
          >
            <MergeForm
              mode={{
                kind: owner ? "confirm" : "accept",
                groupId: merge.groupId,
                mergeId: merge.mergeId,
              }}
              words={{
                primary: owner ? t("mergeThem") : tPage("accept"),
                secondary: t("keepBoth"),
                done: t("done", { from, to }),
                keptBoth: t("keptBoth", { from, to }),
                undo: tCommon("undo"),
                failed: t("failed"),
              }}
            >
              {preview ? (
                <MergePreviewBody
                  preview={preview}
                  you={you}
                  nameChoice={!owner}
                  note={owner ? "askedAsOwner" : "askedAsAccount"}
                  heading={heading}
                />
              ) : (
                <div className="flex flex-col gap-3">
                  {heading}
                  <p className="text-sm text-pretty text-muted-foreground">
                    {refusal}
                  </p>
                </div>
              )}
            </MergeForm>
          </article>
        );
      })}
    </section>
  );
}
