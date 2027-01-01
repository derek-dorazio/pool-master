import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import type { RefusalOffer } from '@poolmaster/contract';
import { refusalOfferOf, refusedFieldOf } from '@poolmaster/contract/error-details';
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useForm, type DefaultValues, type FieldError, type FieldErrors, type FieldValues, type Path, type PathValue, type Resolver, type UseFormReturn } from "react-hook-form";
import { safeParse, type z } from "zod";
import { useWaitingGroupOf, useWrite, type ApiWrite, type WriteRequest } from "@/lib/api-writes";
import { ApiError } from "@/lib/errors";
import { getLogger } from "@/lib/logger";
import { LinkButton } from "./button";
import { Checkbox, FormField, Input, InputFrame, PasswordInput, Select, Textarea } from "./form-field";
import { addressesIn } from "./email-addresses";
import { FormChecks, FormChoice, FormEmails, LockedValue, type CheckOption, type ChoiceOption } from "./form-field-kinds";
import { issueWords } from "./form-issue-words";
import { IconPalette, type IconPaletteOption } from "./icon-palette";
import { ExpandableRow } from "./expandable-row";
import { AskedQuestion, ConfirmDialog } from "./modal-templates";
import { Notice } from "./notice";
import type { StatedRefusal } from "./refusal";
import { Text } from "./text";
import { timeZoneOptions } from "./time-zone-options";
import { TimeZoneSelect } from "./time-zone-select";
import { Tile } from "./tile";

/**
 * The one form. A frame (`FormDialog` or `FormPage`; there are two and no third) is this plus
 * its chrome, so every form checks, saves, refuses and closes the same way.
 * Nothing here is exported from the shared UI index: a screen uses a frame.
 *
 * A screen gives a frame five things and nothing else:
 *
 * - `schema`: the API's own request schema for the write (the generated one, or a `pick` of it).
 *   Every limit, length, range and option list is read from it. A form's schema may reshape, by
 *   picking the fields the form edits, or by requiring one the form always sends where the API
 *   reads its absence as "leave it as it is" (`.required({ name: true })`); it never adds or
 *   changes a limit.
 * - `fields`: the fields as data, each named by a key of that schema, so a field for a value the
 *   write does not take does not compile.
 * - `values`: what the form starts from.
 * - `write` and `request`: the write's definition and how the checked values become its request.
 *
 * What the form then does, in every frame:
 *
 * - Checks on Save. A field that is wrong says so under itself and the first one takes the
 *   keyboard; a marked field checks again as it is typed. The words are built from the field's
 *   label ("League name is required."), never typed on a screen.
 * - Trims text. An optional text left empty is sent as null where the API's schema takes null
 *   (there, absent means "leave it as it is"), and as absent where it does not.
 * - On a form that edits, Save is off until something has changed (owner's decision, 2026-12-30),
 *   so the button itself says whether there is anything to save. Any change turns it on, right or
 *   wrong: the check is on the press. Cancel, the X and Escape are never off: they are the way
 *   out. A form that creates (`creates`) has its button on from the start (same decision), and
 *   so has one that submits (`submits`): the word is the button's, and a form takes one of the
 *   two at most.
 * - The button is held, not queued, while another write that waits with the form's write
 *   (`writesThatWait`) is on its way: a Submit never passes a pick still saving. A press, or
 *   Enter in a field, then sends nothing. The next run of any of those writes takes the form's
 *   last refusal away, so a refused Submit is gone once the next pick is made.
 * - Two presses in one instant send once.
 * - A check that fails on a value the form draws no field for (the schema is the whole request)
 *   says so at the top of the form and is logged as an error: it is a fault in the screen.
 * - While it saves, the button spins and every field, Cancel, the X and Escape are held.
 * - Refused, it stays open with what was typed and says why at the top of the form, which takes
 *   the keyboard and comes into view. Typing again clears it. A refusal the API says is about
 *   one field the form draws (a name already taken) is said under that field instead, which takes
 *   the keyboard; the form reads that from the refusal's details and never compares a code. A
 *   step the refusal offers ("See plans") is the one link of the message, to the screen's `offerTo`.
 * - Leaving with changes asks first.
 */
export type FormSchema = z.ZodObject;

/** What a form holds for a schema: every key, with an optional one held as its empty value. */
export type FormValues<Schema extends FormSchema> = { [Key in keyof z.input<Schema>]-?: Exclude<z.input<Schema>[Key], null | undefined> };
/** What a form starts from: its values, where a number not typed yet or a choice not made yet is the empty text, as an empty text is. */
export type FormStart<Schema extends FormSchema> = Held<FormValues<Schema>>;
/** Values as the form holds them while they are filled in: a number or a choice may still be the empty text, and a yes the API requires may still be a no. */
type Held<Values> = { [Key in keyof Values]: Values[Key] | (Values[Key] extends number | string ? "" : never) | (Values[Key] extends boolean ? boolean : never) };

/** The keys of a form's values that hold free text, not one of a list. */
type TextKey<Values> = { [Key in keyof Values & string]: string extends Values[Key] ? Key : never }[keyof Values & string];
/** The keys that hold a number. */
type NumberKey<Values> = { [Key in keyof Values & string]: Values[Key] extends number ? Key : never }[keyof Values & string];
/** The keys that hold a yes or no. */
type YesNoKey<Values> = { [Key in keyof Values & string]: Values[Key] extends boolean ? Key : never }[keyof Values & string];
/** The keys that hold text of any kind: free, or one of a known list. */
type StringKey<Values> = { [Key in keyof Values & string]: Values[Key] extends string ? Key : never }[keyof Values & string];
/** The keys that hold one of a known list. */
type ChoiceKey<Values> = { [Key in keyof Values & string]: Values[Key] extends string ? (string extends Values[Key] ? never : Key) : never }[keyof Values & string];

/** The keys that hold a list of texts. */
type ListKey<Values> = { [Key in keyof Values & string]: Values[Key] extends readonly string[] ? Key : never }[keyof Values & string];

type FieldWords = {
  /** The field's name, in sentence case. Its messages are built from it. */
  label: string;
  /** How the field works, behind a (?) after the label. */
  help?: string;
  /** One short line about format or result only. */
  helperText?: string;
  /**
   * The API read says this value cannot change, and this is why, in a display string's words. The
   * field then shows its value as fixed text behind a lock with the reason under it. One field; a
   * whole form that cannot be saved is the frame's `refusal`.
   */
  locked?: string;
  /** Set by the builder from `shownWhen`: not drawn, not checked and not sent. */
  hidden?: boolean;
  /** Set by the builder: the field reads the form's values as they change. */
  live?: boolean;
  /** The builder's `proposes`, as data. */
  proposes?: { field: string; from: readonly { when: unknown; value: unknown }[] };
};

/**
 * A field whose change proposes another field's value, from rows the page was handed by an API
 * read: `{ field: "countedScores", from: rows.map((row) => ({ when: row.picksPerTier, value: row.defaultCountedScores })) }`.
 * The other field is filled only while the person has not set it themselves, and they can
 * change what was proposed. The rows are the API's; nothing is worked out here.
 */
type Proposes<Values, Of extends keyof Values> = { [Other in keyof Values & string]: { field: Other; from: readonly { when: Values[Of]; value: Values[Other] }[] } }[keyof Values & string];

/**
 * A field that is there only for some values of another: `{ field: "scoring", is: ["CONFIDENCE"] }`.
 * Data, never a function, so it can read nothing but the form. A fact from an API read decides a
 * field by the screen leaving the field out of `fields`. While hidden, the field is not checked
 * and its value is not sent.
 */
type ShownWhen<Values> = { [Key in keyof Values & string]: { field: Key; is: readonly Held<Values>[Key][] } }[keyof Values & string];

/** What a screen says about a field: its words, and what of it follows the form's values. */
type Asked<Values, Key extends keyof Values = keyof Values> = Omit<FieldWords, "helperText" | "hidden" | "live" | "proposes"> & {
  proposes?: Proposes<Values, Key>;
  /**
   * One short line about format or result only. As a function of the form's values it restates
   * or chooses words as they are typed; it never works out a domain fact, which is the API's.
   */
  helperText?: string | ((values: Held<Values>) => string | undefined);
  shownWhen?: ShownWhen<Values>;
};

/** A field's words as they stand for these values. */
function settled<Values, Key extends keyof Values, Field extends Asked<Values, Key>>({ helperText, shownWhen, ...field }: Field, values: Values) {
  const shownFor: readonly unknown[] | undefined = shownWhen?.is;
  return {
    ...field,
    helperText: typeof helperText === "function" ? helperText(values) : helperText,
    hidden: shownWhen !== undefined && shownFor?.includes(values[shownWhen.field]) !== true,
    live: typeof helperText === "function" || shownWhen !== undefined,
  };
}

/** `email` and `code` are looks of a text: the keyboard and the lettering. The API still owns what is valid. */
type TextLook = "email" | "code";
type TextField = FieldWords & { kind: "text"; key: string; autoComplete?: string; as?: TextLook };
type PasswordField = FieldWords & {
  kind: "password";
  key: string;
  autoComplete: "current-password" | "new-password";
  /** A second box the same password is typed into again. It guards a typing slip and is never sent. */
  confirm?: { label: string };
};
/** One option of a list, as data: an enum's values with their display strings, or rows from an API read. */
export type FormOption<Value extends string = string> = { value: Value; label: string };
type SelectField = FieldWords & { kind: "select"; key: string; options: readonly FormOption[] };
type NumberField = FieldWords & { kind: "number"; key: string; min?: number; max?: number };
type YesNoField = FieldWords & { kind: "yesNo"; key: string };
type LongTextField = FieldWords & { kind: "longText"; key: string };
type ChoiceField = FieldWords & { kind: "choice"; key: string; options: readonly ChoiceOption[]; look: "compact" | "cards" };
type ChecksField = FieldWords & { kind: "checks"; key: string; options: readonly CheckOption[] };
type EmailsField = FieldWords & { kind: "emails"; key: string };
type TimeZoneField = FieldWords & { kind: "timeZone"; key: string };
/** An icon is always chosen and every option is valid, so it has a label and no help, hint or message of its own. */
type IconField = {
  kind: "icon";
  key: string;
  label: string;
  /** Each option with its icon already drawn. */
  options: readonly (IconPaletteOption<string> & { icon: ReactNode })[];
  /** `primary` for line icons that take the text colour. */
  iconTone?: "primary";
  /** The accessible name of the row that opens the set, when the field shows only the chosen icon until opened. */
  opensWith?: string;
};

/** One field of a form, as data. Made only by the builder a frame hands to `fields`. */
export type FormFieldEntry = TextField | LongTextField | IconField | PasswordField | SelectField | NumberField | YesNoField | ChoiceField | ChecksField | EmailsField | TimeZoneField;

/**
 * Makes a form's fields. Each kind takes the key it edits and its words. A kind that is not here
 * is raised and built here first, never drawn on a screen.
 *
 * - `text`: a name, an email, a code. One line. `as: "email"` and `as: "code"` set the keyboard
 *   and the lettering only: `code` is the `Input`'s even-width letters, here also in capitals.
 * - `password`: a password, with its show and hide button. `confirm` adds the box it is typed
 *   into again; that the two match is the one check the form itself owns, because the second
 *   value is never sent. It is not a precedent: every other check is the API's schema.
 * - `select`: one of a list, as a drop-down. `options` are every value of a contract enum with
 *   its display string, or rows from an API read. A subset or an order that means something is
 *   a fact from the API, never a filter written on the screen.
 * - `number`: a whole or decimal number. Its bounds are the schema's; `min` and `max` are given
 *   only where the bound comes from an API read, never as a literal.
 * - `yesNo`: one yes or no, as a checkbox whose label is a positive statement. Saved with the
 *   form; a setting that applies the moment it is flipped is a `Switch`, not this.
 * - `choice`: one of a few, all on show, where `select` hides them: a row of segments, or with
 *   `look: "cards"` a card each, for options that need a line of description or a picture. An
 *   option the API read says cannot be chosen carries that `refusal` and stays visible.
 * - `checks`: any number of a list, a tick each; the value is the list of ticked values, in the
 *   options' order. An option may carry `locked`, the API's reason its tick cannot change.
 * - `emails`: many email addresses in one box, an item each. Which are valid is the schema's
 *   check on each item, and nothing else.
 * - `timeZone`: a time zone, US zones first.
 * - `longText`: a description or a message.
 *
 * Any kind but the icon also takes `helperText` as a function of the form's values, for a line
 * that restates what is being typed, and `shownWhen`, for a field that is there only for some
 * values of another field. `select`, `number` and `choice` take `proposes`: rows from an API
 * read that give another field its value for each value of this one, until the person sets it.
 *
 * - `icon`: one icon out of a set, each drawn by `drawIcon`. A large set gives `opensWith`: the
 *   field then shows the chosen icon and its name, and opens the set beneath when pressed.
 */
export type FormFieldBuilder<Values> = {
  text: (key: TextKey<Values>, field: Asked<Values> & { autoComplete?: string; as?: TextLook }) => FormFieldEntry;
  password: (key: TextKey<Values>, field: Asked<Values> & { autoComplete: "current-password" | "new-password"; confirm?: { label: string } }) => FormFieldEntry;
  select: <Key extends StringKey<Values>>(key: Key, field: Asked<Values, Key> & { options: readonly FormOption<Values[Key] & string>[] }) => FormFieldEntry;
  number: <Key extends NumberKey<Values>>(key: Key, field: Asked<Values, Key> & { min?: number; max?: number }) => FormFieldEntry;
  yesNo: (key: YesNoKey<Values>, field: Asked<Values>) => FormFieldEntry;
  longText: (key: TextKey<Values>, field: Asked<Values>) => FormFieldEntry;
  choice: <Key extends StringKey<Values>>(key: Key, field: Asked<Values, Key> & {
    options: readonly (FormOption<Values[Key] & string> & { description?: string; refusal?: StatedRefusal | null })[];
    look?: "compact" | "cards";
    /** A picture for each card, on the cards look. */
    drawPicture?: (value: Values[Key] & string) => ReactNode;
  }) => FormFieldEntry;
  checks: <Key extends ListKey<Values>>(key: Key, field: Asked<Values> & { options: readonly (FormOption<Values[Key] extends readonly (infer Item)[] ? Item & string : never> & { locked?: string })[] }) => FormFieldEntry;
  emails: (key: ListKey<Values>, field: Asked<Values>) => FormFieldEntry;
  timeZone: (key: TextKey<Values>, field: Asked<Values>) => FormFieldEntry;
  icon: <Key extends ChoiceKey<Values>>(key: Key, field: {
    label: string;
    options: readonly IconPaletteOption<Values[Key] & string>[];
    drawIcon: (key: Values[Key] & string) => ReactNode;
    iconTone?: "primary";
    opensWith?: string;
  }) => FormFieldEntry;
};

/** The builder for a form's values as they stand: a field that follows them is settled against these. */
function fieldBuilderOf<Values>(values: Values): FormFieldBuilder<Values> {
  return {
    text: (key, field) => ({ kind: "text", key, ...settled(field, values) }),
    password: (key, field) => ({ kind: "password", key, ...settled(field, values) }),
    select: (key, field) => ({ kind: "select", key, ...settled(field, values) }),
    number: (key, field) => ({ kind: "number", key, ...settled(field, values) }),
    yesNo: (key, field) => ({ kind: "yesNo", key, ...settled(field, values) }),
    longText: (key, field) => ({ kind: "longText", key, ...settled(field, values) }),
    choice: (key, { drawPicture, look = "compact", options, ...field }) => ({
      kind: "choice",
      key,
      look,
      ...settled(field, values),
      options: options.map((option) => ({ ...option, picture: drawPicture?.(option.value) })),
    }),
    checks: (key, field) => ({ kind: "checks", key, ...settled(field, values) }),
    emails: (key, field) => ({ kind: "emails", key, ...settled(field, values) }),
    timeZone: (key, field) => ({ kind: "timeZone", key, ...settled(field, values) }),
    icon: (key, { drawIcon, options, ...field }) => ({
      kind: "icon",
      key,
      ...field,
      options: options.map((option) => ({ key: option.key, label: option.label, icon: drawIcon(option.key) })),
    }),
  };
}

/** What every frame takes from a screen. */
export type FormOf<Schema extends FormSchema, TAnswer, TRequest> = {
  schema: Schema;
  fields: (field: FormFieldBuilder<FormValues<Schema>>) => readonly FormFieldEntry[];
  /** What the form starts from. Read once, when the form opens: a background refresh never overwrites what is being typed. */
  values: FormStart<Schema>;
  /**
   * The write's definition. One form, one write. One that `asks` is asked once the form's own
   * checks have passed, and saves when confirmed: the form reads that from the definition, and a
   * screen neither asks for it nor can leave it out.
   */
  write: ApiWrite<TAnswer, TRequest> & { savesOnPress?: never };
  /** The checked values as the write's request. */
  request: (values: z.output<Schema>) => TRequest;
  /**
   * Where a step the API's refusal offers leads from this screen ("See plans"): the screen's
   * route for it. The API decides which refusal offers which step, and the step's words are the
   * contract's; given this, the refusal at the top of the form carries the step as its one link.
   */
  offerTo?: (offer: RefusalOffer) => string;
  /** What the screen does once saved, beyond what the frame does by itself. */
  then?: (answer: TAnswer) => void;
  /** Names the form and everything in it for tests: `-save`, `-message`, and each field by its key. */
  testId: string;
} & FormMainAction;

/**
 * What the form's one button does, when it is not Save: the word is the button's, and the button
 * is on from the start. One of the two at most; with neither the form edits, its button says
 * Save, and it waits for a change.
 */
type FormMainAction =
  | {
      /** The form makes a new thing, and this is its button's word ("Create team"). */
      creates?: string;
      submits?: undefined;
    }
  | {
      creates?: undefined;
      /**
       * The form hands in what the person has made, with the fields beside it, and this is its
       * button's word ("Submit"): an entry's picks with its name and tiebreaker. Not for a save
       * under another word.
       */
      submits?: string;
    };

/** Whether the API's schema takes this value for the key. */
function takes(schema: FormSchema, key: string, value: unknown): boolean {
  const shape: Readonly<Record<string, z.core.$ZodType | undefined>> = schema.shape;
  const field = shape[key];
  return field !== undefined && safeParse(field, value).success;
}

/** Whether the API takes the write with no value here: absent, or null. */
function isOptional(schema: FormSchema, key: string): boolean {
  return takes(schema, key, null) || takes(schema, key, undefined);
}

/**
 * The values as the API will judge them: text trimmed, and an optional text left empty sent as
 * "no value". That is null where the schema takes null, because there absent means "leave it as
 * it is" and the cleared text would be kept; and absent where the schema takes only that.
 */
function asSent(values: FieldValues, fields: readonly FormFieldEntry[], schema: FormSchema): Record<string, unknown> {
  const sent: Record<string, unknown> = { ...values };
  for (const field of fields) {
    if (field.kind !== "icon" && field.hidden === true) {
      // Not on show for these values: not sent.
      sent[field.key] = undefined;
      continue;
    }
    if (field.kind === "icon" || field.kind === "yesNo" || field.kind === "checks") continue;
    if (field.kind === "emails") {
      // Each address once. What is still in the box is the list's last item, and goes with the rest.
      const seen = new Set<string>();
      sent[field.key] = listOf(values[field.key]).flatMap(addressesIn).filter((address) => !seen.has(address.toLowerCase()) && seen.add(address.toLowerCase()));
      continue;
    }
    if (field.kind === "number") {
      const typed: unknown = values[field.key];
      // A number, or text that is not one: the schema says which.
      if (typed !== "" && typed !== null && typed !== undefined) continue;
      // Left blank: no value, as for a text.
      if (takes(schema, field.key, null)) sent[field.key] = null;
      else sent[field.key] = undefined;
      continue;
    }
    if ((field.kind === "select" || field.kind === "choice" || field.kind === "timeZone") && textOf(values[field.key]) === "") {
      // A choice not made: no value, as for a text. Null where the schema takes it, since absent
      // there means "leave it as it is"; the schema of a required choice reports it as missing.
      sent[field.key] = takes(schema, field.key, null) ? null : undefined;
      continue;
    }
    // A password is sent as typed: a space at its end is part of it.
    const typed = String(values[field.key] ?? "");
    const text = field.kind === "password" ? typed : typed.trim();
    if (text !== "") sent[field.key] = text;
    else if (takes(schema, field.key, null)) sent[field.key] = null;
    else if (takes(schema, field.key, undefined)) sent[field.key] = undefined;
    else sent[field.key] = text;
  }
  return sent;
}

/** Whether a failed check has a field that can show it: a text field. Anything else is said at the top of the form. */
function showsItsOwnCheck(fields: readonly FormFieldEntry[], key: string): boolean {
  // A locked value is not the person's to put right, so its failed check is the screen's fault too.
  return fields.some((field) => field.key === key && field.kind !== "icon" && field.hidden !== true && field.locked === undefined);
}

/** The form's own checks, which no request schema can hold: a bound an API read gave, and a password typed twice. */
function ownChecks(sent: Record<string, unknown>, fields: readonly FormFieldEntry[], typedAgain: Readonly<Record<string, string>>): Record<string, FieldError> {
  const errors: Record<string, FieldError> = {};
  for (const field of fields) {
    const value = sent[field.key];
    if (field.kind !== "icon" && field.hidden === true) continue;
    if (field.kind === "number" && typeof value === "number") {
      if (field.min !== undefined && value < field.min) errors[field.key] = { type: "too_small", message: displayString('page.shared.formTooSmall', { label: field.label, min: field.min }) };
      if (field.max !== undefined && value > field.max) errors[field.key] = { type: "too_big", message: displayString('page.shared.formTooBig', { label: field.label, max: field.max }) };
    }
    if (field.kind === "password" && field.confirm !== undefined && (value ?? "") !== (typedAgain[field.key] ?? "")) {
      errors[field.key] = { type: TYPED_AGAIN_DIFFERS, message: displayString('page.shared.formPasswordsDiffer') };
    }
  }
  return errors;
}

/** The error type of a list of emails with addresses the API's check refused; its `types` holds them. */
const EMAILS_NOT_VALID = "emailsNotValid";
/** The error type of a password whose second box differs, shown under the second box. */
const TYPED_AGAIN_DIFFERS = "typedAgainDiffers";

function resolverOf<Schema extends FormSchema>(schema: Schema, fields: readonly FormFieldEntry[], typedAgain: () => Readonly<Record<string, string>>): Resolver<FormValues<Schema>, unknown, z.output<Schema>> {
  return (values) => {
    const sent = asSent(values, fields, schema);
    const checked = schema.safeParse(sent);
    const own = ownChecks(sent, fields, typedAgain());
    if (checked.success && Object.keys(own).length === 0) return { values: checked.data, errors: {} };
    const errors: Record<string, FieldError> = {};
    const issues = checked.success ? [] : checked.error.issues;
    for (const issue of issues) {
      // A check on the whole request has no path; it is kept under the empty key.
      const key = issue.path.length === 0 ? "" : String(issue.path[0]);
      if (key in errors) continue;
      if (!showsItsOwnCheck(fields, key)) {
        errors[key] = { type: issue.code };
        continue;
      }
      const field = fields.find((each) => each.key === key);
      const label = field?.label ?? key;
      const list: unknown = sent[key];
      if (field?.kind === "emails" && issue.path.length > 1 && Array.isArray(list)) {
        // Every address the API's item check refused, named together and marked in the box.
        const refused = issues.filter((each) => each.path[0] === key && typeof each.path[1] === "number").map((each) => String(list[Number(each.path[1])]));
        const notValid = [...new Set(refused)];
        errors[key] = { type: EMAILS_NOT_VALID, message: displayString('page.shared.formEmailsNotValid', { addresses: notValid.join(", ") }), types: { [EMAILS_NOT_VALID]: notValid } };
        continue;
      }
      // An empty box the API refuses is missing whatever its shortest length, as is a yes it requires and has not got.
      const isMissing = sent[key] === undefined || sent[key] === null || sent[key] === "" || (field?.kind === "yesNo" && sent[key] === false);
      errors[key] = { type: issue.code, message: issueWords(issue, label, isMissing) };
    }
    // The API's check on a field is said first; the form's own only where the API had none.
    return { values: {}, errors: { ...own, ...errors } as FieldErrors<FormValues<Schema>> };
  };
}

/** What was typed in a number's box as the form holds it: empty, the number, or the text itself where it is not a number, for the schema to refuse. */
function numberTyped(typed: unknown): unknown {
  if (typeof typed === "number") return typed;
  const text = typeof typed === "string" ? typed.trim() : "";
  if (text === "") return "";
  return Number.isFinite(Number(text)) ? Number(text) : text;
}

/** The request field the API says an error is about, if it names one. */
function refusedKey(error: Error | null): string | undefined {
  return error instanceof ApiError ? refusedFieldOf(error) : undefined;
}

/** A held value as text: what was typed or chosen, a number as its digits, nothing as empty. */
function textOf(held: unknown): string {
  return typeof held === "string" ? held : typeof held === "number" ? String(held) : "";
}

/** A held value as a list of texts: a ticked set, the addresses typed. */
function listOf(held: unknown): string[] {
  return Array.isArray(held) ? held.map(String) : [];
}

/** A locked field's value in words: an option by its label, a list joined, anything else as typed. */
function shownValue(field: Exclude<FormFieldEntry, { kind: "icon" }>, held: unknown): string {
  if (field.kind === "select" || field.kind === "choice") return field.options.find((option) => option.value === held)?.label ?? "";
  if (field.kind === "checks") return field.options.filter((option) => listOf(held).includes(option.value)).map((option) => option.label).join(", ");
  if (field.kind === "emails") return listOf(held).join(", ");
  if (field.kind === "timeZone") {
    const zones = timeZoneOptions(textOf(held));
    return [...zones.us, ...zones.other].find((zone) => zone.value === held)?.label ?? "";
  }
  if (field.kind === "password") return "";
  return textOf(held);
}

/** How a frame's form ended: saved, or left without saving. */
type FormEnd = () => void;

export type FormEngine<Schema extends FormSchema> = {
  /** The fields, drawn. A frame places this once. */
  fields: ReactNode;
  /** Why the last save was refused, at the top of the form. A frame places this once, above the fields. */
  message: ReactNode;
  /** What the form may ask: before changes are discarded, and the question its write asks. A frame places this once. */
  questions: ReactNode;
  isBusy: boolean;
  /** Whether the button is on: always on a form that creates or submits, after a change on one that edits. */
  canSave: boolean;
  /** The button's word on a form that creates or submits; undefined on one that edits, whose button says Save. */
  actionLabel: string | undefined;
  /**
   * Another write that waits with the form's write is on its way (a pick still saving beside a
   * Submit), so the button is held, not queued: a frame draws it off without the busy mark.
   */
  isHeld: boolean;
  /** Checks and saves; for the frame's form element and its Save. */
  submit: () => void;
  /** Leaves without saving, asking first when something was changed. For Cancel, the X and Escape. */
  leave: () => void;
  /** Puts the keyboard on the place the form's message shows, without scrolling. */
  holdKeyboard: () => void;
  /** Puts the keyboard on the first field that takes it, for a frame whose fields arrive after it opened. */
  focusFirstField: () => void;
  /** For a frame that needs a value as it is typed. */
  form: UseFormReturn<FormValues<Schema>, unknown, z.output<Schema>>;
};

/**
 * Runs a form for a frame. `onSaved` and `onLeft` are the frame's own: what a dialog, a page or a
 * card does when the save has landed, and when the person leaves without saving. `onStayed` is for
 * a frame that asked on the person's way out by another road (a link, Back) and must let go of it
 * when they choose to keep editing. `savedValues` is for a frame whose form stays open after a save.
 */
export function useFormEngine<Schema extends FormSchema, TAnswer, TRequest extends WriteRequest>(
  { creates, fields: fieldsOf, offerTo, request, schema, submits, testId, then, values, write }: FormOf<Schema, TAnswer, TRequest>,
  { onLeft, onSaved, onStayed, savedValues }: { onLeft: FormEnd; onSaved: FormEnd; onStayed?: FormEnd; savedValues?: (answer: TAnswer) => FormStart<Schema> },
): FormEngine<Schema> {
  const fieldsFor = (held: FormValues<Schema>) => fieldsOf(fieldBuilderOf(held));
  const form = useForm<FormValues<Schema>, unknown, z.output<Schema>>({
    defaultValues: values as DefaultValues<FormValues<Schema>>,
    // Checked against the fields as they stand for the values being checked.
    // The form puts the keyboard on the first wrong field itself, in the fields' order.
    shouldFocusError: false,
    resolver: (held, context, options) => resolverOf(schema, fieldsFor(held), () => typedAgain.current)(held, context, options),
  });
  const asHeld = fieldsFor(form.getValues());
  // Only a form with a field that follows its values is drawn again as they change.
  const fields = asHeld.some((field) => field.kind !== "icon" && field.live === true) ? fieldsFor(form.watch()) : asHeld;
  // The fields the person has set themselves; a proposal never replaces what they chose, even the starting value chosen again.
  const setByPerson = useRef(new Set<string>());
  const proposing = useRef<string | null>(null);
  const fieldsNow = useRef(fields);
  useEffect(() => {
    fieldsNow.current = fields;
  });
  useEffect(() => {
    const watching = form.watch((held, { name, type }) => {
      if (name === undefined) return;
      // A change the person made, not one the form made for them.
      if (type === "change" || proposing.current !== name) setByPerson.current.add(name);
      for (const field of fieldsNow.current) {
        if (field.kind === "icon" || field.key !== name || field.proposes === undefined) continue;
        const other = field.proposes.field;
        const row = field.proposes.from.find((each) => each.when === held[name]);
        if (row === undefined || setByPerson.current.has(other)) continue;
        proposing.current = other;
        // A message the old value earned is checked again against the new one.
        form.setValue(other as Path<FormValues<Schema>>, row.value as PathValue<FormValues<Schema>, Path<FormValues<Schema>>>, { shouldDirty: true, shouldValidate: form.getFieldState(other as Path<FormValues<Schema>>).invalid });
        proposing.current = null;
      }
    });
    return () => watching.unsubscribe();
  }, [form]);
  // Counts saves, so a password's second box starts again after each.
  const [saves, setSaves] = useState(0);
  const [openIcons, setOpenIcons] = useState<string | null>(null);
  // What was typed into each password's second box. Never a form value, so it is never sent.
  const typedAgain = useRef<Record<string, string>>({});
  const save = useWrite(write);
  // The writes the form's write waits with (`writesThatWait`): a write in no group waits only with its own runs.
  const group = useWaitingGroupOf(write);
  const actionLabel = creates ?? submits;
  // The question the write asks, while it is open: the checked request, and the name typed back where it wants one.
  const [asked, setAsked] = useState<{ request: TRequest; typed: string } | null>(null);
  const [isAskingToDiscard, setIsAskingToDiscard] = useState(false);
  // A check failed on a value no field shows: said at the top, since no field can say it.
  const [hasUnshownCheck, setHasUnshownCheck] = useState(false);
  // Set on the press, so a second press in the same instant finds the first before any render.
  const isSending = useRef(false);
  const message = useRef<HTMLDivElement>(null);
  const iconRows = useRef<Record<string, HTMLButtonElement | null>>({});
  const { errors, isDirty } = form.formState;

  // Closing the tab with changes asks too. The browser words that question itself.
  useEffect(() => {
    if (!isDirty) return;
    const ask = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [isDirty]);

  const clearRefusal = () => {
    if (save.error !== null) save.reset();
    setHasUnshownCheck(false);
  };
  // The next run of any write that waits with the form's write takes the form's last refusal
  // away, as it does a `Button`'s: a refused Submit does not stand beside the "Saved" of a pick
  // made after it. The refusal is kept with the run it came from.
  const refusedAt = useRef(0);
  const { latestRun } = group;
  const { error: refusedBy, reset: forgetRefusal } = save;
  useEffect(() => {
    if (refusedBy !== null && latestRun > refusedAt.current) forgetRefusal();
  }, [forgetRefusal, latestRun, refusedBy]);
  const showMessage = () => {
    message.current?.focus({ preventScroll: true });
    message.current?.scrollIntoView({ block: "center", behavior: "smooth" });
  };

  const submit = () => {
    // Enter in a field saves as the button does, so on a form that edits it too waits for a change.
    if ((actionLabel === undefined && !form.formState.isDirty) || isSending.current) return;
    // Held, not queued: a press, or Enter in a field, while another write of the group is on its way sends nothing.
    if (group.isAnyRunning()) return;
    isSending.current = true;
    void checkAndSave().finally(() => {
      isSending.current = false;
    });
  };
  /** Puts the keyboard on a field: on its box, or on the first control of its group. */
  const focusField = (key: string, part = "") => {
    const drawn = document.getElementById(`${testId}-${key}${part}`);
    const control = drawn?.matches("input, select, textarea, button") === true ? drawn : drawn?.querySelector<HTMLElement>("input:not(:disabled), button:not(:disabled)");
    // Let go of the button first: a row of segments reads focus arriving from below as Shift+Tab and would send it to its last one.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    control?.focus();
  };
  const holdKeyboard = () => message.current?.focus({ preventScroll: true });
  const focusFirstField = () => {
    for (const field of fields) {
      focusField(field.key);
      if (document.getElementById(`${testId}-${field.key}`)?.contains(document.activeElement) === true) return;
    }
    // Every field is held or has no control of its own to go to.
    holdKeyboard();
  };
  // A field to take the keyboard once the fields are live again: a browser will not focus a box held for the save.
  const focusWhenLive = useRef<string | null>(null);
  const isHeld = save.isPending;
  useEffect(() => {
    if (isHeld || focusWhenLive.current === null) return;
    focusField(focusWhenLive.current);
    focusWhenLive.current = null;
  });
  /** The field the API says a refusal is about, when the form draws it: the refusal is said there. */
  const fieldRefused = (error: Error | null): string | undefined => {
    const about = refusedKey(error);
    return about !== undefined && showsItsOwnCheck(fieldsNow.current, about) ? about : undefined;
  };
  // Where the keyboard goes after a question: moved once the question, which holds it, has gone.
  const onceAnswered = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (asked !== null) return;
    onceAnswered.current?.();
    onceAnswered.current = null;
  }, [asked]);
  const afterQuestion = (moveKeyboard: () => void) => {
    if (write.asks === undefined) moveKeyboard();
    else onceAnswered.current = moveKeyboard;
  };
  const send = async (checkedRequest: TRequest) => {
    const outcome = await save.run(checkedRequest);
    // Answered either way, the question goes: a refusal is said on the form, where it can be put right.
    setAsked(null);
    if (!outcome.saved) {
      refusedAt.current = group.latestRunNow();
      const about = fieldRefused(outcome.error);
      if (about !== undefined) focusWhenLive.current = about;
      else afterQuestion(showMessage);
      return;
    }
    // What was saved is what the form now starts from, so a form that stays on its page waits for
    // the next change and asks about it. That is the API's answer, which may have tidied what was
    // typed (an email's capitals). Nothing was typed since the press: every field is held until now.
    // The frame next, so it stops asking before the screen moves on.
    // A password is never kept: its boxes are empty again, so it is typed afresh for the next save.
    const kept: Record<string, unknown> = { ...(savedValues === undefined ? form.getValues() : savedValues(outcome.answer)) };
    for (const field of fieldsNow.current) if (field.kind === "password") kept[field.key] = "";
    typedAgain.current = {};
    setSaves((count) => count + 1);
    form.reset(kept as FormValues<Schema>);
    onSaved();
    then?.(outcome.answer);
  };
  const confirm = (confirmed: TRequest) => {
    if (isSending.current) return;
    isSending.current = true;
    void send(confirmed).finally(() => {
      isSending.current = false;
    });
  };
  const checkAndSave = form.handleSubmit(async (checked) => {
    if (write.asks === undefined) {
      await send(request(checked));
      return;
    }
    clearRefusal();
    setAsked({ request: request(checked), typed: "" });
  }, (failed) => {
    const unshown = Object.keys(failed).filter((key) => !showsItsOwnCheck(fields, key));
    const firstWrong = fields.find((field) => field.key in failed && showsItsOwnCheck(fields, field.key));
    if (unshown.length === 0 && firstWrong !== undefined) {
      const differs = (failed as Record<string, FieldError | undefined>)[firstWrong.key]?.type === TYPED_AGAIN_DIFFERS;
      focusField(firstWrong.key, differs ? "-again" : "");
    }
    if (unshown.length === 0) return;
    getLogger().child({ feature: write.effects.log.feature }).error(
      { action: `${write.effects.log.action}.uncheckable`, data: { values: unshown.map((key) => (key === "" ? "(whole request)" : key)) } },
      'A form check failed on a value the form draws no field for',
    );
    setHasUnshownCheck(true);
    showMessage();
  });

  const leave = () => {
    if (save.isPending) return;
    setAsked(null);
    if (form.formState.isDirty) {
      setIsAskingToDiscard(true);
      return;
    }
    onLeft();
  };

  const refusedField = showsItsOwnCheck(fields, refusedKey(save.error) ?? "") ? refusedKey(save.error) : undefined;
  const offer = save.error instanceof ApiError ? refusalOfferOf(save.error) : undefined;
  return {
    form,
    actionLabel,
    canSave: actionLabel !== undefined || isDirty,
    isBusy: save.isPending,
    isHeld: group.isWaitedOn && !save.isPending,
    leave,
    holdKeyboard: () => afterQuestion(holdKeyboard),
    focusFirstField,
    submit,
    message: (
      // Always there, so it can take the keyboard the moment a refusal fills it.
      <div className="rounded-lg outline-none" data-testid={`${testId}-message`} ref={message} tabIndex={-1}>
        {save.refusal === null || refusedField !== undefined ? null : (
          <div className="mb-4">
            <Notice
              action={offer === undefined || offerTo === undefined ? undefined : (
                <LinkButton data-testid={`${testId}-offer`} size="sm" to={offerTo(offer)} variant="secondary">{enumLabel('RefusalOffer', offer)}</LinkButton>
              )}
              tone="danger"
            >
              {save.refusal}
            </Notice>
          </div>
        )}
        {hasUnshownCheck ? <div className="mb-4"><Notice tone="danger">{displayString('page.shared.formCannotCheck')}</Notice></div> : null}
      </div>
    ),
    fields: (
      // A native group, so one switch holds every field while the save runs. The values were read before it.
      <fieldset className="m-0 min-w-0 space-y-4 border-0 p-0" disabled={save.isPending} onChange={clearRefusal}>
        {fields.map((field) => {
          const id = `${testId}-${field.key}`;
          const name = field.key as Path<FormValues<Schema>>;
          const error = (errors as Record<string, { message?: string } | undefined>)[field.key]?.message ?? (refusedField === field.key ? save.refusal ?? undefined : undefined);
          if (field.kind === "icon") {
            const chosen = String(form.watch(name));
            const palette = (
              <IconPalette
                aria-label={field.label}
                iconTone={field.iconTone}
                onSelect={(key) => {
                  clearRefusal();
                  form.setValue(name, key as PathValue<FormValues<Schema>, typeof name>, { shouldDirty: true });
                  if (field.opensWith === undefined) return;
                  // The chosen button is gone once the set closes, so the row that opened it takes the keyboard.
                  setOpenIcons(null);
                  iconRows.current[field.key]?.focus();
                }}
                optionTestIdPrefix={id}
                options={field.options}
                renderOptionIcon={(option) => option.icon}
                testId={id}
                value={chosen}
              />
            );
            const chosenOption = field.options.find((option) => option.key === chosen);
            return (
              <fieldset className="space-y-2" key={field.key}>
                <legend><Text variant="strong">{field.label}</Text></legend>
                {field.opensWith === undefined ? palette : (
                  <Tile padding="none">
                    <ExpandableRow
                      isOpen={openIcons === field.key}
                      label={field.opensWith}
                      onToggle={() => setOpenIcons((open) => (open === field.key ? null : field.key))}
                      summary={(
                        <div className="flex items-center gap-3">
                          {chosenOption?.icon}
                          <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3">
                            <Text data-testid={`${id}-chosen`} variant="strong">{chosenOption?.label}</Text>
                            <Text size="xs" tone="default" variant="label">{displayString('page.shared.formChange')}</Text>
                          </div>
                        </div>
                      )}
                      testId={`${id}-row`}
                      toggleRef={(row) => {
                        iconRows.current[field.key] = row;
                      }}
                      toggleTestId={`${id}-toggle`}
                    >
                      <div className="p-4">{palette}</div>
                    </ExpandableRow>
                  </Tile>
                )}
              </fieldset>
            );
          }
          if (field.hidden === true) return null;
          const shared = { error, help: field.help, helperText: field.helperText, id, label: field.label, optional: isOptional(schema, field.key) };
          // Read as it changes only where the field draws from the value itself.
          const drawsFromValue = field.locked !== undefined || field.kind === "choice" || field.kind === "checks" || field.kind === "emails" || field.kind === "timeZone";
          const held: unknown = drawsFromValue ? form.watch(name) : undefined;
          const set = (value: string | string[]) => {
            clearRefusal();
            form.setValue(name, value as PathValue<FormValues<Schema>, typeof name>, { shouldDirty: true, shouldValidate: error !== undefined });
          };
          if (field.locked !== undefined && field.kind !== "yesNo") {
            return <FormField key={field.key} {...shared} error={undefined} helperText={field.locked} optional={false}><LockedValue testId={id} value={shownValue(field, held)} /></FormField>;
          }
          if (field.kind === "choice") {
            return <FormField key={field.key} {...shared}><FormChoice label={field.label} look={field.look} onChange={set} options={field.options} testId={id} value={textOf(held)} /></FormField>;
          }
          if (field.kind === "checks") {
            return <FormField key={field.key} {...shared}><FormChecks label={field.label} onChange={set} options={field.options} testId={id} value={listOf(held)} /></FormField>;
          }
          if (field.kind === "emails") {
            const refused = (errors as Record<string, FieldError | undefined>)[field.key]?.types?.[EMAILS_NOT_VALID];
            return <FormField key={field.key} {...shared}><FormEmails label={field.label} notValid={listOf(refused)} onChange={set} testId={id} value={listOf(held)} /></FormField>;
          }
          if (field.kind === "timeZone") {
            return <FormField key={field.key} {...shared}><TimeZoneSelect data-testid={id} {...form.register(name)} value={textOf(held)} /></FormField>;
          }
          if (field.kind === "text") {
            const look = field.as === "email"
              ? { autoCapitalize: "none", autoCorrect: "off", inputMode: "email", spellCheck: false } as const
              : field.as === "code" ? { autoCapitalize: "characters", autoCorrect: "off", as: "code", className: "uppercase tracking-widest", spellCheck: false } as const : {};
            return <FormField key={field.key} {...shared}><InputFrame autoComplete={field.autoComplete ?? (field.as === "email" ? "email" : undefined)} data-testid={id} type="text" {...look} {...form.register(name)} /></FormField>;
          }
          if (field.kind === "password") {
            const differs = (errors as Record<string, FieldError | undefined>)[field.key]?.type === TYPED_AGAIN_DIFFERS;
            return (
              <div className="space-y-4" key={field.key}>
                <FormField {...shared} error={differs ? undefined : error}><PasswordInput autoComplete={field.autoComplete} data-testid={id} {...form.register(name)} /></FormField>
                {field.confirm === undefined ? null : (
                  <FormField error={differs ? error : undefined} id={`${id}-again`} label={field.confirm.label}>
                    <PasswordInput
                      autoComplete={field.autoComplete}
                      data-testid={`${id}-again`}
                      key={saves}
                      onChange={(event) => {
                        typedAgain.current[field.key] = event.target.value;
                        if (differs) form.clearErrors(name);
                      }}
                    />
                  </FormField>
                )}
              </div>
            );
          }
          if (field.kind === "select") {
            return (
              <FormField key={field.key} {...shared}>
                <Select data-testid={id} {...form.register(name)}>
                  {shared.optional ? <option value="">{displayString('page.shared.formNoChoice')}</option> : null}
                  {field.options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                </Select>
              </FormField>
            );
          }
          if (field.kind === "number") {
            return (
              <FormField key={field.key} {...shared}>
                {/* A text box the form reads as a number: a number box changes its value under a scroll. The numeric keyboard has no minus key, so it is asked for only where the API takes nothing below zero. */}
                <Input autoComplete="off" data-testid={id} inputMode={takes(schema, field.key, -1) || (field.min !== undefined && field.min < 0) ? "text" : "decimal"} type="text" {...form.register(name, { setValueAs: numberTyped })} />
              </FormField>
            );
          }
          if (field.kind === "yesNo") {
            return (
              <div className="space-y-1" key={field.key}>
                <label className="flex min-h-11 items-center gap-3 sm:min-h-0" htmlFor={id}>
                  <Checkbox
                    aria-describedby={[(field.locked ?? field.helperText) === undefined ? null : `${id}-helper`, error === undefined ? null : `${id}-error`].filter(Boolean).join(" ") || undefined}
                    aria-invalid={error !== undefined || undefined}
                    data-testid={id}
                    disabled={field.locked !== undefined}
                    id={id}
                    {...form.register(name)}
                  />
                  <Text variant="strong">{field.label}</Text>
                </label>
                {(field.locked ?? field.helperText) === undefined ? null : <Text id={`${id}-helper`} tone="muted" variant="caption">{field.locked ?? field.helperText}</Text>}
                {error === undefined ? null : <Text id={`${id}-error`} tone="danger" variant="caption">{error}</Text>}
              </div>
            );
          }
          return <FormField key={field.key} {...shared}><Textarea data-testid={id} {...form.register(name)} /></FormField>;
        })}
      </fieldset>
    ),
    questions: (
      <>
      {write.asks === undefined || asked === null ? null : (
        <AskedQuestion
          asks={write.asks}
          isOpen
          isPending={save.isPending}
          onClose={() => setAsked(null)}
          onConfirm={confirm}
          onType={(typed) => setAsked({ ...asked, typed })}
          refusal={null}
          request={asked.request}
          shown={undefined}
          testId={`${testId}-question`}
          typed={asked.typed}
        />
      )}
      <ConfirmDialog
        cancelLabel={displayString('page.shared.formKeepEditing')}
        confirmLabel={displayString('page.shared.formDiscard')}
        description={displayString('page.shared.formDiscardBody')}
        onCancel={() => {
          setIsAskingToDiscard(false);
          onStayed?.();
        }}
        onConfirm={() => {
          setIsAskingToDiscard(false);
          onLeft();
        }}
        onOpenChange={(open) => {
          if (open) return;
          setIsAskingToDiscard(false);
          onStayed?.();
        }}
        open={isAskingToDiscard}
        testId={`${testId}-discard`}
        title={displayString('page.shared.formDiscardTitle')}
        tone="danger"
      />
      </>
    ),
  };
}
