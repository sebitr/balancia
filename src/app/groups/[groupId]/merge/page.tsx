import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { MergeForm, type MergeMode } from "@/components/merge/merge-form";
import {
  MergePreviewBody,
  type MergeNote,
} from "@/components/merge/merge-preview";
import { PageHeader } from "@/components/ui/page-header";
import { requireGroupAccess } from "@/lib/actions";
import { getCurrentUser, getDeviceGuestSessions } from "@/lib/security/actor";
import { describeError } from "@/lib/server-errors";
import { MergeError, previewMerge } from "@/modules/groups/merge";

/**
 * F2 of board F: what merging two places would move, before anything does.
 *
 * Reached two ways, and the address says which:
 *
 *  - `/groups/:id/merge` — "This is also me" on the B2 row. The guest place
 *    is the one this browser's guest cookie holds for the group, read here on
 *    the server; the kept place is the signed-in account's own. Nothing in
 *    the address names either.
 *  - `/groups/:id/merge?place=…&with=…` — an owner's "Merge with…" on People.
 *    The two ids are places the owner's screen already lists; `previewMerge`
 *    refuses any pair the merge itself would, and the page shows that refusal
 *    in the board's words.
 *
 * Signed-in only: a guest has no account to fold anything into, and the
 * owner's half is the owner's.
 */

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("mergePlaces");
  return {
    title: t("title", { from: "…", to: "…" }),
    robots: { index: false, follow: false },
  };
}

export default async function MergePage({
  params,
  searchParams,
}: PageProps<"/groups/[groupId]/merge">) {
  const { groupId } = await params;
  const query = await searchParams;
  const user = await getCurrentUser();
  if (!user) redirect("/sign-in");
  const access = await requireGroupAccess(groupId);
  if (access.actor.kind !== "user" || !access.participantId) notFound();

  const t = await getTranslations("mergePlaces");
  const tCommon = await getTranslations("common");

  const place = typeof query.place === "string" ? query.place : null;
  const other = typeof query.with === "string" ? query.with : null;
  const byOwner = place !== null && other !== null;

  let pair: { placeId: string; otherId: string };
  if (byOwner) {
    if (!access.permissions.removeParticipants) notFound();
    pair = { placeId: place, otherId: other };
  } else {
    const held = await getDeviceGuestSessions();
    const session = held.find((one) => one.groupId === access.groupId);
    if (!session) notFound();
    pair = {
      placeId: access.participantId,
      otherId: session.context.participantId,
    };
  }

  const back = byOwner ? `/groups/${groupId}/members` : "/bring-groups";
  let preview;
  try {
    preview = await previewMerge(access, pair);
  } catch (error) {
    if (!(error instanceof MergeError)) throw error;
    return (
      <div className="flex flex-col gap-4">
        <PageHeader
          title={access.group.name}
          back={{ href: back, label: tCommon("back") }}
        />
        <p className="rounded-xl border border-dashed px-4 py-6 text-center text-sm text-pretty text-muted-foreground">
          {await describeError(error)}
        </p>
      </div>
    );
  }

  const from = preview.merged.name;
  const to = preview.kept.name;
  const reader = preview.readerIsAccount;
  const conflict =
    preview.conflicts.expenses.length > 0 ||
    preview.conflicts.recurring.length > 0 ||
    preview.conflicts.repayments.length > 0;
  const owner = preview.ownerName ?? "";

  /*
   * Who the press reaches. The account holder's own press finishes a clean
   * merge, or one they own the group for; otherwise it asks an owner. An
   * owner's press asks the account holder, unless the owner is that account.
   */
  const mode: MergeMode = byOwner
    ? { kind: "owner", groupId: access.groupId, ...pair }
    : { kind: "device", groupId: access.groupId };
  const asksOwner = reader && preview.ownerAsked;
  const asksAccount = !reader;
  const note: MergeNote = !reader
    ? "none"
    : asksOwner
      ? "ownerWillBeAsked"
      : conflict
        ? "none"
        : "clean";

  return (
    <div data-layout="wide" className="flex flex-col gap-4">
      <PageHeader
        title={t("title", { from, to })}
        back={{ href: back, label: tCommon("back") }}
      />
      <p className="max-w-[40rem] text-sm text-pretty text-muted-foreground">
        {reader ? t("introYou", { from, to }) : t("introOwner", { from, to })}
      </p>
      <MergeForm
        mode={mode}
        secondaryHref={back}
        className="max-w-[40rem] lg:max-w-[64rem]"
        words={{
          primary: asksOwner
            ? t("askOwner", { owner })
            : asksAccount
              ? t("askAccount", { name: to })
              : t("mergeThem"),
          secondary: tCommon("cancel"),
          note: asksOwner
            ? t("nothingUntilOwner", { owner, group: preview.groupName })
            : asksAccount
              ? t("nothingUntilAccount", { name: to })
              : undefined,
          done: t("done", { from, to }),
          asked: asksOwner
            ? t("nothingUntilOwner", { owner, group: preview.groupName })
            : t("nothingUntilAccount", { name: to }),
          undo: tCommon("undo"),
          failed: t("failed"),
        }}
      >
        <MergePreviewBody
          preview={preview}
          you={access.participantId}
          nameChoice={reader}
          note={note}
          columns
        />
      </MergeForm>
    </div>
  );
}
