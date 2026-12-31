import "server-only";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Principal } from "@/modules/agent-access/principal";
import { isSpending } from "@/modules/expenses/direction";
import {
  listRecurringExpenses,
  type RecurringSummary,
} from "@/modules/recurring/service";
import { todayIn } from "@/modules/recurring/schedule";
import { LIST_RECURRING_OUTPUT } from "./outputs";
import { resolveGroup } from "./resolve";
import { amountText, groupRef, runTool } from "./support";

/**
 * `balancia_list_recurring`: a group's recurring expenses, to read.
 *
 * Only to read. Setting one up, pausing it or changing it is a decision about
 * money that will be added every month from now on, in other people's names,
 * with nobody there to look at each entry — a different thing from one change
 * a person has just confirmed, and not something this connection does.
 *
 * The next date is the one the recurring screen shows: the day the next entry
 * will be added, on the group's own calendar (`todayIn` at the group's
 * timezone), and none while the series is paused.
 */

const GROUP = z
  .string()
  .min(1)
  .max(200)
  .describe(
    'The group: its name (e.g. "Flat") or its id from balancia_list_groups.',
  );

const WEEKDAYS = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const ORDINALS: Record<string, string> = {
  "1": "first",
  "2": "second",
  "3": "third",
  "4": "fourth",
  last: "last",
};

export function registerRecurringTool(server: McpServer, principal: Principal) {
  server.registerTool(
    "balancia_list_recurring",
    {
      title: "List recurring expenses",
      description:
        "Lists a group's recurring expenses and income — rent, subscriptions, anything Balancia adds by itself on a schedule: what it is for, the amount, how often, the next date it will be added, and whether it is paused. Read only: setting one up or changing it is done in the app.",
      inputSchema: z.object({ group: GROUP }),
      outputSchema: LIST_RECURRING_OUTPUT,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    ({ group }) =>
      runTool("balancia_list_recurring", principal, async (actor) => {
        const access = await resolveGroup(actor, group);
        const templates = await listRecurringExpenses(access.groupId);
        return {
          group: groupRef(access),
          recurring: templates.map((template) =>
            describeTemplate(template, access.group.timezone),
          ),
        };
      }),
  );
}

function describeTemplate(template: RecurringSummary, timezone: string) {
  return {
    id: template.id,
    kind: isSpending(template.direction)
      ? ("expense" as const)
      : ("income" as const),
    description: template.description,
    amount: amountText(template.amount, template.currency),
    category: template.category
      ? template.subcategory
        ? `${template.category}.${template.subcategory}`
        : template.category
      : null,
    schedule: {
      summary: scheduleSummary(template),
      frequency: template.frequency,
      interval: template.interval,
      weekday: template.weekday,
      weekOfMonth:
        template.weekOfMonth === null ? null : String(template.weekOfMonth),
      dayOfMonth: template.dayOfMonth,
      monthOfYear: template.monthOfYear,
      startDate: template.startDate,
      endDate: template.endDate,
      occurrences: template.occurrenceCount,
    },
    nextDate:
      template.nextRunAt &&
      !template.pausedAt &&
      template.stoppedBy.length === 0
        ? todayIn(timezone, template.nextRunAt)
        : null,
    paused: template.pausedAt !== null,
    stoppedBecauseTheseLeft: template.stoppedBy,
    added: template.generatedCount,
  };
}

/**
 * The rule in a short English phrase, for a model to repeat: "every 2 weeks on
 * Monday", "every month on the last Friday", "every year on 3 March, 12 times".
 * The fields beside it are the rule itself; this is only a reading of them.
 */
export function scheduleSummary(
  rule: Pick<
    RecurringSummary,
    | "frequency"
    | "interval"
    | "weekday"
    | "weekOfMonth"
    | "dayOfMonth"
    | "monthOfYear"
    | "endDate"
    | "occurrenceCount"
  >,
): string {
  const unit = {
    daily: "day",
    weekly: "week",
    monthly: "month",
    yearly: "year",
  }[rule.frequency];
  const every =
    rule.interval === 1 ? `every ${unit}` : `every ${rule.interval} ${unit}s`;
  const weekday =
    rule.weekday !== null ? WEEKDAYS[rule.weekday - 1] : undefined;

  let on = "";
  if (rule.frequency === "weekly" && weekday) {
    on = ` on ${weekday}`;
  } else if (rule.frequency === "monthly") {
    if (rule.weekOfMonth !== null && weekday) {
      on = ` on the ${ORDINALS[String(rule.weekOfMonth)]} ${weekday}`;
    } else if (rule.dayOfMonth !== null) {
      on = ` on day ${rule.dayOfMonth}`;
    }
  } else if (rule.frequency === "yearly" && rule.dayOfMonth !== null) {
    const month =
      rule.monthOfYear !== null ? MONTHS[rule.monthOfYear - 1] : undefined;
    on = month ? ` on ${rule.dayOfMonth} ${month}` : "";
  }

  const end =
    rule.occurrenceCount !== null
      ? `, ${rule.occurrenceCount} times`
      : rule.endDate !== null
        ? `, until ${rule.endDate}`
        : "";
  return `${every}${on}${end}`;
}
