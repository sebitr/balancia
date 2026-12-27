import { z } from "zod";
import { SUPPORTED_CURRENCY_CODES } from "@/modules/currencies/iso-4217";
import { CURRENCY_MODES } from "@/modules/currencies/conversion";
import { SPLIT_METHODS } from "@/modules/expenses/split";
import { GROUP_ICONS, GROUP_ICON_COLORS } from "./icons";

/**
 * Input validation for group and participant operations.
 *
 * These schemas are the boundary between untrusted input and domain services:
 * every Server Action and route handler parses with one of them first.
 */

const currencyCode = z
  .string()
  .trim()
  .toUpperCase()
  .refine(
    (value) => SUPPORTED_CURRENCY_CODES.includes(value),
    "Choose a supported ISO 4217 currency",
  );

/** Validates against the runtime's own timezone database rather than a list. */
const timezone = z
  .string()
  .trim()
  .min(1, "Choose a timezone")
  .refine((value) => {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: value });
      return true;
    } catch {
      return false;
    }
  }, "Not a recognised IANA timezone");

/**
 * The group's decoration. Both are optional and independent: an icon may be
 * chosen and then cleared, leaving the accent behind to tint the initial.
 */
const icon = z.enum(GROUP_ICONS).optional().or(z.literal(""));
const iconColor = z.enum(GROUP_ICON_COLORS).optional().or(z.literal(""));

export const createGroupSchema = z
  .object({
    name: z.string().trim().min(1, "Give the group a name").max(120),
    description: z.string().trim().max(2000).optional().or(z.literal("")),
    icon,
    iconColor,
    currencyMode: z.enum(CURRENCY_MODES),
    baseCurrency: currencyCode.optional(),
    timezone,
    /** The creator's own display name inside this group. */
    ownerDisplayName: z.string().trim().min(1, "Enter your name").max(120),
    /**
     * Other people to create with the group. They get no account — a group
     * organiser should not have to recruit everyone before recording a bill.
     *
     * Optional, so every existing caller stays valid. The cap is an input
     * bound to keep one request from writing unbounded rows; there is no limit
     * on how many people a group may hold, and more can be added afterwards.
     */
    participantNames: z
      .array(z.string().trim().min(1, "Enter a name").max(120))
      .max(50, "Add up to 50 people here — you can add more afterwards")
      .optional(),
    /**
     * People picked from the creator's other groups, as the handles
     * `listKnownPeople` handed out — never an account id. Each becomes a seat,
     * and for an account holder a request that only that account can accept
     * (`seatKnownPerson`).
     */
    knownPeople: z
      .array(z.string().uuid())
      .max(50, "Add up to 50 people here — you can add more afterwards")
      .optional(),
  })
  .refine(
    (value) =>
      value.currencyMode !== "converted" || Boolean(value.baseCurrency),
    {
      path: ["baseCurrency"],
      message: "A converted group needs a base currency",
    },
  );

export type CreateGroupInput = z.infer<typeof createGroupSchema>;

export const updateGroupSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(2000).optional().or(z.literal("")),
  icon,
  iconColor,
  timezone,
});

export type UpdateGroupInput = z.infer<typeof updateGroupSchema>;

export const addParticipantSchema = z.object({
  displayName: z.string().trim().min(1, "Enter a name").max(120),
  email: z
    .string()
    .trim()
    .email("Enter a valid email address")
    .optional()
    .or(z.literal("")),
});

export type AddParticipantInput = z.infer<typeof addParticipantSchema>;

export const createInvitationSchema = z.object({
  participantId: z.uuid(),
  /** Optional expiry, in days from now. */
  expiresInDays: z.coerce.number().int().min(1).max(365).optional(),
});

export type CreateInvitationInput = z.infer<typeof createInvitationSchema>;

/**
 * A split the group wants remembered, or null to forget the one it has.
 *
 * Nullable rather than optional: "stop using a default" is a thing somebody
 * asks for, and an absent field would read as "leave it alone".
 *
 * The members it names are checked against the roster on the way *out* rather
 * than here — see `groupSplitDefault`. A default written today is read months
 * later, and who is still in the group is not a fact this boundary can settle.
 */
export const groupSplitDefaultSchema = z
  .object({
    method: z.enum(SPLIT_METHODS),
    includedIds: z.array(z.uuid()).min(1).max(64),
    values: z.record(z.uuid(), z.string().trim().max(24)),
  })
  .nullable();

export type GroupSplitDefaultInput = z.infer<typeof groupSplitDefaultSchema>;
