import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Info } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Amount } from "@/components/money/amount";
import { getDeviceGuestSessions } from "@/lib/security/actor";
import { continueToAccountAction } from "@/modules/guests/actions";

/**
 * The one thing a guest cannot see for themselves: their access lives in this
 * browser's cookie and nowhere else.
 *
 * It names what an account would keep — the group, the balance, the expenses
 * they added — because "create an account" means nothing next to a list of
 * what is at stake. It is a `status` region rather than an alert or a dialog:
 * permanent, never dismissible while the session is a guest session, and gone
 * the moment the account exists.
 *
 * It is also what is left of the setup checklist for somebody who came in
 * through a group's shared link as a guest. Of that list's rows only the
 * account could be done without one — payout details, starred currencies and
 * push all need an account to be kept — so this card is the list, cut to the
 * rows that apply to the reader. The balance is said to them as theirs, "the
 * €60.00 you owe", with the figure unsigned because the words carry the
 * direction; and only somebody who is owed money is told an account lets them
 * say how to be paid, because nobody needs that to pay a debt.
 *
 * The button is a form rather than a link because this browser may hold
 * guest seats in several groups, and the account it leads to claims one: it
 * moves *this* group to the front first (`continueToAccountAction`), so the
 * group named in the sentence above is the one the account keeps. Where the
 * browser holds others, a second control leads to all of them.
 */
export async function GuestAccountWidget({
  groupId,
  groupName,
  balance,
  contributionCount,
}: {
  groupId: string;
  groupName: string;
  /** The guest's own position, in the currency they have most at stake in. */
  balance: { minorUnits: string; currency: string } | null;
  contributionCount: number;
}) {
  const t = await getTranslations("guestWidget");
  const tDevice = await getTranslations("guestDevice");
  const onDevice = (await getDeviceGuestSessions()).length;

  const value = balance ? BigInt(balance.minorUnits) : 0n;
  const amount = balance ? (
    <Amount
      minorUnits={balance.minorUnits}
      currency={balance.currency}
      signDisplay="never"
      className="font-medium text-foreground"
    />
  ) : null;

  return (
    <Alert
      role="status"
      className="gap-y-2 border-primary/30 bg-primary/6 px-4 py-3"
    >
      <Info aria-hidden="true" className="text-primary-ink" />
      <AlertTitle className="text-foreground">
        {t("title", { group: groupName })}
      </AlertTitle>
      <AlertDescription>
        {amount === null || value === 0n
          ? t("bodyPlain", { group: groupName })
          : t.rich(value < 0n ? "bodyOwe" : "bodyGetBack", {
              group: groupName,
              count: contributionCount,
              balance: () => amount,
            })}
      </AlertDescription>
      {/* Outside the description, in the same column as it: AlertDescription
          underlines every anchor within, which is right for a link in prose
          and wrong for a button. */}
      <form
        action={continueToAccountAction}
        className="mt-1.5 flex flex-wrap gap-2 group-has-[>svg]/alert:col-start-2"
      >
        <input type="hidden" name="groupId" value={groupId} />
        <Button type="submit">{t("cta")}</Button>
        {onDevice > 1 && (
          <Button asChild variant="ghost">
            <Link href="/groups">{tDevice("seeAll", { count: onDevice })}</Link>
          </Button>
        )}
      </form>
    </Alert>
  );
}
