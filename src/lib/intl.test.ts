import { afterEach, describe, expect, it, vi } from "vitest";
import { createDateFormatter } from "@/i18n/format";
import { formatMoney, money } from "@/modules/currencies/money";
import { dateTimeFormat, numberFormat } from "./intl";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the kept formatters", () => {
  it("hands back the one it made for the same locale and options", () => {
    expect(numberFormat("fr", { minimumFractionDigits: 2 })).toBe(
      numberFormat("fr", { minimumFractionDigits: 2 }),
    );
    expect(dateTimeFormat("fr", { timeZone: "UTC" })).toBe(
      dateTimeFormat("fr", { timeZone: "UTC" }),
    );
  });

  it("never answers one locale, zone or currency with another's", () => {
    const at = new Date("2026-08-13T23:30:00Z");
    const day = (locale: string, timeZone: string) =>
      dateTimeFormat(locale, { dateStyle: "long", timeZone }).format(at);
    expect(day("en-GB", "UTC")).toBe("13 August 2026");
    expect(day("fr", "UTC")).toBe("13 août 2026");
    expect(day("en-GB", "Europe/Paris")).toBe("14 August 2026");

    const amount = (currency: string) =>
      numberFormat("en-GB", { style: "currency", currency }).format(5);
    expect(amount("GBP")).toBe("£5.00");
    expect(amount("JPY")).toBe("JP¥5");
  });

  it("keeps giving the right answer once it has started over", () => {
    for (let digits = 0; digits < 1_100; digits += 1) {
      numberFormat("en-GB", {
        minimumIntegerDigits: (digits % 20) + 1,
        maximumFractionDigits: digits % 60,
      });
    }
    expect(numberFormat("en-GB", { maximumFractionDigits: 1 }).format(1.25)) //
      .toBe("1.3");
  });

  it("still refuses a zone that does not exist, every time", () => {
    const make = () => dateTimeFormat("en", { timeZone: "Nowhere/Here" });
    expect(make).toThrow(RangeError);
    expect(make).toThrow(RangeError);
  });

  /** The whole point: a list of rows makes one formatter, not one a row. */
  it("makes no formatter for a date or an amount like the last", () => {
    const dates = createDateFormatter({
      dateFormat: "auto",
      formatLocale: "en-GB",
      timeZone: "UTC",
    });
    const written = createDateFormatter({
      dateFormat: "dmy",
      formatLocale: "en-GB",
      timeZone: "UTC",
    });
    const row = (day: string) => [
      dates.plain(`2026-08-${day}`),
      written.plain(`2026-08-${day}`),
      formatMoney(money(BigInt(day), "EUR"), { locale: "en-GB" }),
    ];
    expect(row("12")).toEqual(["12 Aug 2026", "12/08/2026", "€0.12"]);

    const date = vi.spyOn(Intl, "DateTimeFormat");
    const number = vi.spyOn(Intl, "NumberFormat");
    expect(row("13")).toEqual(["13 Aug 2026", "13/08/2026", "€0.13"]);
    expect(date).not.toHaveBeenCalled();
    expect(number).not.toHaveBeenCalled();
  });
});
