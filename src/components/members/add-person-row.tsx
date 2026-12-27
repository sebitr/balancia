"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Plus, UserPlus, X } from "lucide-react";
import { BusyLabel } from "@/components/ui/busy-label";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toastUndoable } from "@/components/ui/sonner";
import {
  addKnownPersonAction,
  addParticipantAction,
  createInvitationAction,
  removeParticipantAction,
} from "@/modules/groups/actions";
import { cn } from "@/lib/utils";
import {
  KnownPeopleList,
  matchKnownPeople,
  useKnownPeople,
  type KnownPerson,
} from "./known-people";

/**
 * The last row of the People card: add someone else.
 *
 * It asks for a name and then for the only decision that actually follows —
 * whether this person needs a way in now. Choosing "Personal link" runs the
 * invitation immediately and hands the one-time reveal back to the card, so
 * adding a guest and giving them access is one pass rather than two visits to
 * the same list.
 *
 * From `lg` up it is the row under the People table instead, drawn to the
 * table's measure — a 52px row, a 32px circle where the avatars are — and its
 * form lays the name and the address side by side rather than stretching each
 * across the table's whole width.
 *
 * The name field first offers the people the reader already shares a group with
 * (board C1): account holders and guests for the owner, guests alone for a
 * member, who may add a name but not send a request. Picking one is the whole
 * gesture — a seat now, a request if there is an account to ask, and a toast —
 * so the address and the "Then" choice belong only to a name typed as
 * somebody new (§8, answer 5): an account needs neither an address nor a
 * link, and a guest's link is on their row. A reader with nobody to offer sees the form exactly as before.
 */

const FIELD =
  "h-[42px] rounded-lg border-input bg-[color-mix(in_oklch,var(--input)_30%,transparent)] px-3 text-base md:text-sm";

export function AddPersonRow({
  groupId,
  open,
  onOpen,
  onClose,
  onAdded,
  canInvite,
  canRemove,
}: {
  groupId: string;
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  /** Someone was added and their link issued — show it on their row. */
  onAdded: (participantId: string, url: string) => void;
  canInvite: boolean;
  /** Undo takes the place away again, which is the owner's to do. */
  canRemove: boolean;
}) {
  const t = useTranslations("membersPage");
  const tCommon = useTranslations("common");
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [invite, setInvite] = useState<"link" | "later">("link");
  const [pending, setPending] = useState(false);
  /** The reader chose to add what they typed rather than anybody offered. */
  const [asNew, setAsNew] = useState(false);
  const tKnown = useTranslations("knownPeople");
  const known = useKnownPeople(groupId, open);
  const matches = matchKnownPeople(known, name);
  const offering =
    known.length > 0 && !asNew && (name.trim() === "" || matches.length > 0);

  const reset = () => {
    setName("");
    setEmail("");
    setInvite("link");
    setAsNew(false);
  };

  if (!open) {
    return (
      <button
        type="button"
        onClick={onOpen}
        className="flex min-h-[58px] w-full items-center gap-2.5 p-3.5 text-left font-semibold text-primary-ink transition-colors hover:bg-[color-mix(in_oklch,var(--muted)_45%,transparent)] focus-visible:ring-2 focus-visible:ring-ring focus-visible:-outline-offset-2 focus-visible:outline-none lg:min-h-13 lg:py-2 lg:pr-4 lg:pl-4 lg:text-sm lg:hover:bg-wash-1"
      >
        <span className="inline-flex size-[38px] shrink-0 items-center justify-center rounded-full border border-dashed border-[color-mix(in_oklch,var(--primary)_45%,transparent)] lg:size-8">
          <Plus aria-hidden="true" className="size-[17px]" />
        </span>
        {t("addSomeone")}
      </button>
    );
  }

  const onPick = async (person: KnownPerson) => {
    setPending(true);
    try {
      const added = await addKnownPersonAction(groupId, person.handle);
      if (!added.ok || !added.data) {
        toast.error(added.error ?? tKnown("failed"));
        return;
      }
      const { participantId, displayName, asked } = added.data;
      reset();
      onClose();
      router.refresh();
      const said = asked
        ? tKnown("added", { name: displayName })
        : t("addedNoAccess", { name: displayName });
      if (!canRemove) {
        toast.success(said);
        return;
      }
      // The row left the field for the list above it, and taking it back is
      // not the same press again: so a toast, with the way back on it.
      toastUndoable(said, {
        label: tCommon("undo"),
        onUndo: async () => {
          const undone = await removeParticipantAction(groupId, participantId);
          if (!undone.ok) toast.error(undone.error ?? t("removeFailed"));
          router.refresh();
        },
      });
    } finally {
      setPending(false);
    }
  };

  const onSubmit = async () => {
    const trimmed = name.trim();
    if (trimmed === "") return;

    setPending(true);
    try {
      const formData = new FormData();
      formData.set("displayName", trimmed);
      formData.set("email", email.trim());
      const added = await addParticipantAction(groupId, formData);
      if (!added.ok || !added.data) {
        toast.error(added.error ?? t("addFailed"));
        return;
      }

      // "Just add them" is done here; the other path owes them a way in.
      if (invite !== "link" || !canInvite) {
        reset();
        onClose();
        router.refresh();
        toast.success(t("addedNoAccess", { name: trimmed }));
        return;
      }

      const linkData = new FormData();
      linkData.set("participantId", added.data.participantId);
      linkData.set("expiresInDays", "never");
      const link = await createInvitationAction(groupId, linkData);
      router.refresh();
      if (!link.ok || !link.data) {
        // The person exists either way — say so, and leave the link for their
        // own row rather than pretending the whole gesture failed.
        reset();
        onClose();
        toast.error(link.error ?? t("createLinkFailed"));
        return;
      }
      reset();
      onAdded(added.data.participantId, link.data.url);
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="flex flex-col gap-3 bg-[color-mix(in_oklch,var(--muted)_42%,transparent)] p-3.5 motion-safe:animate-in motion-safe:duration-150 motion-safe:fade-in-0 motion-safe:slide-in-from-top-1 lg:px-4 lg:pb-4">
      <span className="flex items-center justify-between gap-2">
        <span className="text-sm font-semibold">{t("addSomeone")}</span>
        <Button
          variant="ghost"
          size="icon"
          aria-label={tCommon("cancel")}
          className="size-[34px] rounded-full text-muted-foreground"
          onClick={() => {
            reset();
            onClose();
          }}
          disabled={pending}
        >
          <X aria-hidden="true" />
        </Button>
      </span>

      {/* Not a box below `lg`, so the two fields stack exactly as they did. */}
      <div className="contents lg:grid lg:grid-cols-2 lg:gap-3">
        <label htmlFor="add-person-name" className="flex flex-col gap-1.5">
          <span className="text-xs font-medium">{t("name")}</span>
          <Input
            id="add-person-name"
            value={name}
            maxLength={120}
            autoFocus
            placeholder={t("namePlaceholder")}
            onChange={(event) => {
              setName(event.target.value);
              if (event.target.value.trim() === "") setAsNew(false);
            }}
            className={FIELD}
          />
        </label>

        {offering && (
          <KnownPeopleList
            people={matches}
            query={name}
            disabled={pending}
            showHint={name.trim() === ""}
            onPick={(person) => void onPick(person)}
            onAddNew={() => setAsNew(true)}
            className="lg:col-span-2"
          />
        )}

        {!offering && (
          <label htmlFor="add-person-email" className="flex flex-col gap-1.5">
            <span className="flex items-baseline gap-1.5 text-xs font-medium">
              {t("email")}
              <span className="text-xs font-normal text-muted-foreground">
                {tCommon("optional")}
              </span>
            </span>
            <Input
              id="add-person-email"
              type="email"
              inputMode="email"
              value={email}
              placeholder="name@example.com"
              onChange={(event) => setEmail(event.target.value)}
              className={FIELD}
            />
          </label>
        )}
      </div>

      {canInvite && !offering && (
        <fieldset className="flex flex-col gap-1.5">
          <legend className="pb-1.5 text-xs font-medium">{t("then")}</legend>
          <span className="grid grid-cols-2 gap-2">
            <Choice
              selected={invite === "link"}
              onSelect={() => setInvite("link")}
              title={t("createALink")}
              description={t("createALinkHint")}
            />
            <Choice
              selected={invite === "later"}
              onSelect={() => setInvite("later")}
              title={t("justAddThem")}
              description={t("justAddThemHint")}
            />
          </span>
        </fieldset>
      )}

      {!offering && (
        <Button
          className="h-11 font-semibold lg:h-10 lg:self-start lg:px-5"
          onClick={() => void onSubmit()}
          disabled={pending || name.trim() === ""}
        >
          <BusyLabel busy={pending} icon={<UserPlus aria-hidden="true" />}>
            {t("addPerson")}
          </BusyLabel>
        </Button>
      )}
    </div>
  );
}

function Choice({
  selected,
  onSelect,
  title,
  description,
}: {
  selected: boolean;
  onSelect: () => void;
  title: string;
  description: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      className={cn(
        "flex flex-col items-start gap-0.5 rounded-lg border p-2.5 text-left transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        selected
          ? "border-[color-mix(in_oklch,var(--primary)_45%,transparent)] bg-[color-mix(in_oklch,var(--primary)_10%,transparent)]"
          : "border-border hover:bg-[color-mix(in_oklch,var(--muted)_45%,transparent)]",
      )}
    >
      <span className="text-xs font-semibold">{title}</span>
      <span className="text-xs leading-[1.35] text-muted-foreground">
        {description}
      </span>
    </button>
  );
}
