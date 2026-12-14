import { describe, expect, it } from "vitest";
import { renderNotification } from "./render";
import type { NotificationEntry } from "./types";
import en from "../../../messages/en.json";
import fr from "../../../messages/fr.json";
import de from "../../../messages/de.json";

/**
 * What the push says when an assistant recorded the change.
 *
 * Against the shipped catalogues, so the sentence people receive is the one
 * asserted. The client's own name is never printed: it is self-declared.
 */

const translateIn =
  (catalogue: typeof en) =>
  (key: string, values?: Record<string, string | number>) =>
    (catalogue.notifications as Record<string, string>)[key]!.replace(
      /\{(\w+)\}/g,
      (_, name) => String(values?.[name]),
    );

function expense(viaAssistant: boolean): NotificationEntry {
  return {
    id: "n1",
    groupId: "g1",
    type: "expense.created",
    category: "expenses",
    entityType: "expense",
    entityId: "e1",
    actorLabel: "Ada",
    payload: {
      kind: "expense",
      groupName: "Chalet",
      description: "Dinner",
      amount: "2000",
      currency: "EUR",
      ...(viaAssistant ? { viaAssistant: true as const } : {}),
    },
    createdAt: new Date("2026-12-01T09:00:00Z"),
    readAt: null,
  };
}

function repayment(viaAssistant: boolean): NotificationEntry {
  return {
    id: "n2",
    groupId: "g1",
    type: "settlement.created",
    category: "settlements",
    entityType: "settlement",
    entityId: "s1",
    actorLabel: "Ada",
    payload: {
      kind: "settlement",
      groupName: "Chalet",
      amount: "1500",
      currency: "EUR",
      direction: "incoming",
      counterpartName: "Blaise",
      ...(viaAssistant ? { viaAssistant: true as const } : {}),
    },
    createdAt: new Date("2026-12-01T09:00:00Z"),
    readAt: null,
  };
}

describe("a notification about an assistant's change", () => {
  it("says so in English, between the sentence and the amount", () => {
    const out = renderNotification(expense(true), translateIn(en), "en-GB");
    expect(out.sentence).toBe("Ada added Dinner · via an AI assistant");
    expect(out.body).toMatch(/^Ada added Dinner · via an AI assistant · /);
  });

  it("says so in French and German", () => {
    expect(
      renderNotification(expense(true), translateIn(fr as never), "fr-FR")
        .sentence,
    ).toBe("Ada a ajouté Dinner · via un assistant IA");
    expect(
      renderNotification(expense(true), translateIn(de as never), "de-DE")
        .sentence,
    ).toBe("Ada hat Dinner hinzugefügt · über einen KI-Assistenten");
  });

  it("says so on a repayment too", () => {
    const out = renderNotification(repayment(true), translateIn(en), "en-GB");
    expect(out.sentence).toContain("· via an AI assistant");
  });

  it("is silent when the person did it themselves", () => {
    for (const entry of [expense(false), repayment(false)]) {
      const out = renderNotification(entry, translateIn(en), "en-GB");
      expect(out.body).not.toContain("assistant");
    }
  });
});
