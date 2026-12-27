import { cache } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import {
  ArrowLeftRight,
  ArrowRight,
  Banknote,
  CreditCard,
  Landmark,
  Pencil,
} from "lucide-react";
import { getDateFormatter, getNumberLocale } from "@/i18n/preferences";
import { Amount } from "@/components/money/amount";
import { PageHeader } from "@/components/ui/page-header";
import {
  ACTION,
  ACTION_NEUTRAL,
  ActionBar,
  BigAmount,
  ChangeRow,
  DetailCard,
  HeaderActions,
  MetaChip,
  MetaField,
  MetaLine,
  MetaStrip,
  PersonAvatar,
  Section,
  TypeChip,
  type PersonTone,
} from "@/components/entries/detail-blocks";
import { DeleteEntryButton } from "@/components/entries/delete-entry-button";
import { Button } from "@/components/ui/button";
import { requireGroupAccess } from "@/lib/actions";
import { EditorsClearance, EntryEditors } from "@/components/live/editing";
import { getSettlement } from "@/modules/settlements/service";
import { findPaymentMethod } from "@/modules/settlements/payment-methods";
import { REPAYMENT_TITLE, repaymentSide } from "@/modules/settlements/side";
import { loadGroupBalances } from "@/modules/balances/service";
import { moneyForGroup } from "@/modules/currencies/display";
import { formatMoney, money } from "@/modules/currencies/money";
import { listQuery, withQuery } from "@/components/expenses/list-query";
import { withFragment } from "@/components/entries/drawer-fragment";
import { PUSH } from "@/components/motion/transitions";
import { titleAccess } from "../../title-access";

/**
 * One repayment, read back.
 *
 * A repayment used to have no screen of its own: the row in the transactions
 * list said who paid whom and how much, and there was nothing else to say. The
 * thing that was missing is the only thing anybody actually wants from a
 * repayment — whether it finished the job. So the card under the amount is not
 * a split; it is the two balances the payment moved, before and after.
 *
 * Both figures are the group's real balances, in whichever currency this
 * repayment is settled in, and "before" is that balance with this repayment
 * taken back out. Nothing here is a snapshot of a past moment: the balance
 * engine has no order, and inventing one would be a different number wearing
 * the same label.
 */

/** How the money moved, drawn by kind rather than by brand. */
const METHOD_GLYPHS = {
  cash: Banknote,
  bank: Landmark,
  brand: CreditCard,
} as const;

/** Read once for the title and the screen — see the expense detail. */
const findSettlement = cache(getSettlement);

/**
 * What the repayment is called: its note, or who paid whom.
 *
 * The screen's heading and the page's title, so the two cannot drift apart.
 */
async function nameOf(
  settlement: NonNullable<Awaited<ReturnType<typeof getSettlement>>>,
  self: string | null,
): Promise<string> {
  // The same sentence the transactions list titles a repayment with, from the
  // same side of it. One copy, so the list and the screen it opens cannot
  // word it differently.
  const tList = await getTranslations("expensesList");
  return (
    settlement.notes?.trim() ||
    tList(REPAYMENT_TITLE[repaymentSide(settlement, self)], {
      from: settlement.fromName,
      to: settlement.toName,
    })
  );
}

export async function generateMetadata({
  params,
}: PageProps<"/groups/[groupId]/settlements/[settlementId]">): Promise<Metadata> {
  const { groupId, settlementId } = await params;
  const access = await titleAccess(groupId);
  const settlement =
    access && (await findSettlement(access.groupId, settlementId));
  return settlement
    ? { title: await nameOf(settlement, access?.participantId ?? null) }
    : {};
}

export default async function SettlementDetailPage({
  params,
  searchParams,
}: PageProps<"/groups/[groupId]/settlements/[settlementId]">) {
  const { groupId, settlementId } = await params;
  const access = await requireGroupAccess(groupId);

  /* The state of the list this was opened from — see the expense detail, which
     carries it for the same reason and in the same three names. */
  const listFilters = listQuery(await searchParams);

  const settlement = await findSettlement(access.groupId, settlementId);
  if (!settlement) {
    notFound();
  }

  const [balances, t, description, tMethods, tCommon, dates, locale] =
    await Promise.all([
      loadGroupBalances(access),
      getTranslations("transactionDetail"),
      nameOf(settlement, access.participantId),
      getTranslations("paymentMethods"),
      getTranslations("common"),
      getDateFormatter(),
      getNumberLocale(),
    ]);

  const self = access.participantId;

  /*
   * Balances are kept per currency, and a repayment belongs to exactly one of
   * them: its own in a group that keeps currencies apart, the base currency in
   * one that converts — or its own again, when it arrived there with no rate.
   * That is the same choice `moneyForGroup` makes, so the two can never
   * disagree about which ledger this payment landed in.
   */
  const ledger = moneyForGroup(settlement, {
    mode: access.group.currencyMode,
    baseCurrency: access.group.baseCurrency,
  });
  const standing = new Map(
    (
      balances.currencies.find((entry) => entry.currency === ledger.currency)
        ?.balances ?? []
    ).map((balance) => [balance.participantId, balance.amount]),
  );

  /** Paying moves your balance up; receiving moves theirs down. */
  const changed = [
    {
      participantId: settlement.fromParticipantId,
      name: settlement.fromName,
      delta: ledger.amount,
    },
    {
      participantId: settlement.toParticipantId,
      name: settlement.toName,
      delta: -ledger.amount,
    },
  ];

  const method = settlement.paymentMethod
    ? findPaymentMethod(settlement.paymentMethod)
    : undefined;
  const MethodGlyph = method ? METHOD_GLYPHS[method.kind] : undefined;

  const converted =
    settlement.convertedAmount !== null &&
    settlement.convertedCurrency !== null;

  const toneOf = (participantId: string): PersonTone =>
    participantId === self ? "self" : "other";

  // The list's filters ride into the drawer in the fragment — see the expense
  // screen's edit link, and `drawer-fragment.ts`.
  const editHref = withFragment(
    `/groups/${groupId}/settlements/${settlementId}/edit`,
    listFilters,
  );
  const backTo = withQuery(`/groups/${groupId}/expenses`, listFilters);

  // An unrecognised method came in through the API or an import and is shown
  // exactly as it was recorded.
  const methodLabel = settlement.paymentMethod
    ? method
      ? tMethods(method.id)
      : settlement.paymentMethod
    : null;

  return (
    // From `lg` the actions are in the header and there is no bar to clear.
    <div className="flex flex-col gap-3 pb-[4.5rem] lg:gap-4 lg:pb-0">
      {/* Named above, so the card opens on the figure rather than repeating
          who paid whom a line under it. */}
      <PageHeader
        title={description}
        back={{
          href: backTo,
          label: tCommon("backToTransactions"),
        }}
        // The expense screen's desk header, for a repayment: the day it was
        // made and how, then its two actions where a phone docks them below.
        meta={
          <MetaLine
            items={[
              dates.plain(settlement.settledOn, "long"),
              ...(methodLabel ? [methodLabel] : []),
            ]}
          />
        }
        trailing={
          <HeaderActions>
            <Button asChild variant="outline" size="lg">
              <Link href={editHref} transitionTypes={PUSH}>
                <Pencil aria-hidden="true" />
                {t("edit")}
              </Link>
            </Button>
            <DeleteEntryButton
              groupId={groupId}
              kind="settlement"
              id={settlementId}
              description={description}
              backTo={backTo}
              placement="header"
            />
          </HeaderActions>
        }
      />

      {/* A phone reads this in the bar with Edit in it. */}
      <EntryEditors
        entity="settlement"
        id={settlementId}
        className="hidden lg:not-empty:block"
      />

      <DetailCard className="flex flex-col gap-3.5 p-4">
        <div className="flex flex-wrap items-center gap-1.5">
          <TypeChip
            tone="settlement"
            icon={ArrowLeftRight}
            label={t("types.settlement")}
          />
          {methodLabel && <MetaChip icon={MethodGlyph}>{methodLabel}</MetaChip>}
        </div>

        <BigAmount
          minorUnits={settlement.amount.toString()}
          currency={settlement.currency}
          locale={locale}
        />

        <MetaStrip className="flex flex-wrap items-center gap-x-2.5 gap-y-3">
          <MetaField label={t("date")}>
            {dates.plain(settlement.settledOn)}
          </MetaField>
          <MetaField
            label={t("fromTo")}
            className="ml-1.5 flex-1 border-l border-border pl-4"
          >
            <PersonAvatar
              name={settlement.fromName}
              tone={toneOf(settlement.fromParticipantId)}
              small
            />
            <span className="truncate">{settlement.fromName}</span>
            <ArrowRight
              aria-hidden="true"
              className="size-3.5 shrink-0 text-muted-foreground"
            />
            <PersonAvatar
              name={settlement.toName}
              tone={toneOf(settlement.toParticipantId)}
              small
            />
            <span className="truncate">{settlement.toName}</span>
          </MetaField>
          {converted && (
            <MetaField
              label={t("inGroupCurrency", {
                currency: settlement.convertedCurrency as string,
              })}
              className="ml-1.5 w-full border-l border-border pl-4"
            >
              <Amount
                minorUnits={(settlement.convertedAmount as bigint).toString()}
                currency={settlement.convertedCurrency as string}
              />
              {settlement.exchangeRate && (
                <span className="truncate text-muted-foreground">
                  {t("atRate", {
                    rate: new Intl.NumberFormat(locale, {
                      maximumFractionDigits: 4,
                    }).format(settlement.exchangeRate as unknown as number),
                  })}
                </span>
              )}
            </MetaField>
          )}
        </MetaStrip>
      </DetailCard>

      <Section label={t("whatChanged")}>
        <DetailCard className="divide-y divide-border">
          {changed.map((person) => {
            const now = standing.get(person.participantId) ?? 0n;
            const before = now - person.delta;
            const magnitude = before < 0n ? -before : before;
            return (
              <ChangeRow
                key={person.participantId}
                name={person.name}
                tone={toneOf(person.participantId)}
                before={
                  before === 0n
                    ? t("settledBefore")
                    : t(before > 0n ? "backBefore" : "owedBefore", {
                        amount: formatAmount(
                          magnitude,
                          ledger.currency,
                          locale,
                        ),
                      })
                }
                minorUnits={now.toString()}
                currency={ledger.currency}
                settledLabel={t("settledUp")}
                standingLabel={t(now > 0n ? "stillGetsBack" : "stillOwes")}
              />
            );
          })}
        </DetailCard>
      </Section>

      {/* No files section: an attachment belongs to an expense — the
          `attachments` table has no settlement to hang one on. */}

      <EditorsClearance entity="settlement" id={settlementId} />
      <ActionBar
        above={
          <EntryEditors
            entity="settlement"
            id={settlementId}
            className="mx-auto w-full max-w-3xl px-4 pt-2.5"
          />
        }
      >
        <Link
          href={editHref}
          transitionTypes={PUSH}
          className={`${ACTION} ${ACTION_NEUTRAL}`}
        >
          <Pencil aria-hidden="true" className="size-4" />
          {t("edit")}
        </Link>
        <DeleteEntryButton
          groupId={groupId}
          kind="settlement"
          id={settlementId}
          description={description}
          backTo={backTo}
        />
      </ActionBar>
    </div>
  );
}

/**
 * A balance inside a sentence.
 *
 * `Amount` is a client component and cannot be interpolated into an ICU
 * message, so this is the one place money is formatted on the server — with
 * the same locale that component would have read from context.
 */
function formatAmount(
  minorUnits: bigint,
  currency: string,
  locale: string,
): string {
  return formatMoney(money(minorUnits, currency), { locale });
}
