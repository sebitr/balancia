import { describe, expect, it } from "vitest";
import {
  editDraft,
  EMPTY_DRAFT,
  findTypedMention,
  insertMention,
  matchPeople,
  mentionedIn,
  plainText,
  splitMentions,
  toBody,
  toDraft,
  type MentionDraft,
} from "./mentions";

const id = (digit: number) =>
  `${String(digit).repeat(8)}-0000-4000-8000-000000000000`;
const ada = { id: id(1), name: "Ada" };
const lovelace = { id: id(2), name: "Ada Lovelace" };
const zoe = { id: id(3), name: "Zoé" };
const people = [ada, lovelace, zoe];

const typed = (text: string): MentionDraft =>
  editDraft(EMPTY_DRAFT, text, text.length);

describe("a kept text", () => {
  it("names each person once", () => {
    const body = `<@${ada.id}> and <@${zoe.id}>, <@${ada.id}>!`;
    expect(mentionedIn(body)).toEqual([ada.id, zoe.id]);
  });

  it("is read back with the names people have now", () => {
    const body = `Hi <@${zoe.id}>,\nsee <@${id(9)}>`;
    expect(splitMentions(body, people)).toEqual([
      { text: "Hi " },
      { mention: zoe.id, person: zoe },
      { text: ",\nsee " },
      { mention: id(9), person: undefined },
    ]);
    expect(plainText(body, people, "somebody")).toBe("Hi @Zoé, see @somebody");
  });

  it("survives being edited and kept again", () => {
    const body = `Hi <@${zoe.id}>, and <@${id(9)}>`;
    expect(toBody(toDraft(body, people), people)).toBe(body);
  });
});

describe("a name typed by hand", () => {
  it("is a mention, whatever its case or accents", () => {
    expect(toBody(typed("@zoe @ada lovelace @ADA."), people)).toBe(
      `<@${zoe.id}> <@${lovelace.id}> <@${ada.id}>.`,
    );
  });

  it("is not one inside a word, an address or a longer name", () => {
    const text = "me@ada @adam @ada-marie @ada@example.com";
    expect(toBody(typed(text), people)).toBe(text);
  });

  it("is left alone when two people have it", () => {
    const sams = [
      { id: id(4), name: "Sam" },
      { id: id(5), name: "sam" },
    ];
    expect(toBody(typed("@Sam"), sams)).toBe("@Sam");
  });
});

describe("the list of people", () => {
  it("opens on an @ that begins a word", () => {
    expect(findTypedMention(typed("Hi @lo"), 6)).toEqual({
      start: 3,
      query: "lo",
    });
    expect(findTypedMention(typed("me@lo"), 5)).toBeNull();
  });

  it("finds any word of a name", () => {
    expect(matchPeople(people, "")).toEqual(people);
    expect(matchPeople(people, "LOVE")).toEqual([lovelace]);
    expect(matchPeople(people, "zoé")).toEqual([zoe]);
    expect(matchPeople(people, "ada ")).toEqual([]);
  });

  it("puts the person in, and the caret after them", () => {
    const { draft, caret } = insertMention(
      typed("Hi @lo"),
      { start: 3, caret: 6 },
      lovelace,
    );
    expect(draft.text).toBe("Hi @Ada Lovelace ");
    expect(caret).toBe(17);
    expect(findTypedMention(draft, 16)).toBeNull();
    expect(toBody(draft, people)).toBe(`Hi <@${lovelace.id}>`);
  });
});

describe("a mention in a text that goes on changing", () => {
  const { draft } = insertMention(typed("@"), { start: 0, caret: 1 }, ada);

  it("moves with what is typed before it", () => {
    const next = editDraft(draft, `Hi ${draft.text}`, 3);
    expect(toBody(next, [])).toBe(`Hi <@${ada.id}>`);
  });

  it("is ordinary text once it is changed", () => {
    expect(toBody(editDraft(draft, "@Ad ", 3), [])).toBe("@Ad");
    expect(toBody(editDraft(draft, "@Adam ", 5), [])).toBe("@Adam");
  });
});
