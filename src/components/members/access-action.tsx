"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { BusyLabel } from "@/components/ui/busy-label";
import { Button } from "@/components/ui/button";
import {
  createInvitationAction,
  withdrawSeatLinkRequestAction,
} from "@/modules/groups/actions";
import { accessStateOf } from "./access";
import type { PersonView } from "./people-card";

/**
 * The next step for somebody who is not in the group yet, on their row.
 *
 * One button, and it is whichever of three moves their case is waiting on: a
 * link for somebody with none, a new one for a link nobody opened — the first
 * cannot be shown again, only a fingerprint of it is kept — and taking back a
 * request nobody answered. A link made here is handed to `onLink`, which opens
 * the row's menu on the one-time reveal. How long it should last is asked in
 * that menu, where the longer form of the same action is.
 */
export function AccessAction({
  groupId,
  person,
  onLink,
}: {
  groupId: string;
  person: PersonView;
  onLink: (url: string) => void;
}) {
  const t = useTranslations("membersPage");
  const ta = useTranslations("membersPage.accessAction");
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const state = accessStateOf(person);

  const withdraw = async () => {
    const result = await withdrawSeatLinkRequestAction(groupId, person.id);
    if (!result.ok) {
      toast.error(result.error ?? t("linkFailed"));
      return;
    }
    toast.success(t("linkWithdrawn"));
    router.refresh();
  };

  const makeLink = async () => {
    const formData = new FormData();
    formData.set("participantId", person.id);
    formData.set("expiresInDays", "never");
    const result = await createInvitationAction(groupId, formData);
    if (!result.ok || !result.data) {
      toast.error(result.error ?? t("createLinkFailed"));
      return;
    }
    onLink(result.data.url);
    router.refresh();
  };

  const run = async (action: () => Promise<void>) => {
    setPending(true);
    try {
      await action();
    } finally {
      setPending(false);
    }
  };

  const [label, name, action] =
    state === "asked"
      ? [t("linkWithdraw"), ta("withdrawFor", { name: person.name }), withdraw]
      : state === "none"
        ? [ta("create"), ta("createFor", { name: person.name }), makeLink]
        : [t("replaceLink"), ta("replaceFor", { name: person.name }), makeLink];

  return (
    <Button
      variant="outline"
      aria-label={name}
      disabled={pending}
      onClick={() => void run(action)}
      className="h-8 rounded-lg px-2.5 text-sm font-medium"
    >
      <BusyLabel busy={pending}>{label}</BusyLabel>
    </Button>
  );
}
