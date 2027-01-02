import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import type { CodeKind, RefusalOffer } from '@poolmaster/contract';
import { refusalOfferOf, refusedFieldOf } from '@poolmaster/contract/error-details';
import { useEffect, useRef, useState, type ReactNode, type ChangeEvent } from "react";
import { useForm, type DefaultValues, type FieldError, type FieldErrors, type FieldValues, type Path, type PathValue, type Resolver } from "react-hook-form";
import { safeParse, type z } from "zod";
import { useWaitingGroupOf, useWrite, type ApiWrite, type WriteRequest, nothingWritten } from "@/lib/api-writes";
import { ApiError } from "@/lib/errors";
import { getLogger } from "@/lib/logger";
import { LinkButton } from "./button";
import { Checkbox, FormField, Input, InputFrame, PasswordInput, Select, Textarea } from "./form-field";
import { addressesIn } from "./email-addresses";
import { FormChecks, FormChoice, FormDateTime, FormEmails, FormLines, FormMoney, FormNumbers, LockedValue, type CheckOption, type ChoiceOption } from "./form-field-kinds";
import { caseOf, casesOf, type FormSchema } from "./form-cases";
import { codeRefusedWords, isCodeOfKind, proposedCode } from "./form-code";
import { issueWords, lineIssueWords, moneyIssueWords } from "./form-issue-words";
import { FormSection } from "./form-section";
import { formatMoneyTypedWithMark } from "./format";
import { CheckButton } from "./frame-buttons";
import { IconPalette, type IconPaletteOption } from "./icon-palette";
import { ExpandableRow } from "./expandable-row";
import { AskedQuestion, ConfirmDialog } from "./modal-templates";
import { Notice } from "./notice";
import type { StatedRefusal } from "./refusal";
import { Text } from "./text";
import { formatDateTimeDisplay, type DisplayPreferences } from "./date-time-format";
import { useDisplayPreferences } from "./display-preferences";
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
 *   reads its absence as "leave it as it is" (`.required({ name: true })`), or by `partial()` on a
 *   field whose blank the form's `request` turns into leaving out an optional part of the request
 *   (a sync kind left out of its provider league's expected loads), never into a null or a
 *   default; it never adds or changes a limit. A request that is one of several shapes (a **case**
 *   each: points from a profile, or typed) is given as it is generated, a union; see *cases* below.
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
 * - Its `check` button, where the screen gives one, checks the same fields with the same words and
 *   then shows the checked values. It sends nothing, and is held while the form saves.
 * - A check that fails on a value the form draws no field for (the schema is the whole request)
 *   says so at the top of the form and is logged as an error: it is a fault in the screen.
 * - While it saves, the button spins and every field, Cancel, the X and Escape are held.
 * - Refused, it stays open with what was typed and says why at the top of the form, which takes
 *   the keyboard and comes into view. Typing again clears it. A refusal the API says is about
 *   one field the form draws (a name already taken) is said under that field instead, which takes
 *   the keyboard; the form reads that from the refusal's details and never compares a code. A
 *   step the refusal offers ("See plans") is the one link of the message, to the screen's `offerTo`.
 * - Leaving with changes asks first.
 * - Where the request has *cases*, the one in force is the one whose one-value keys
 *   (`pointsSource: "CUSTOM"`) equal what the form holds. Only its fields are drawn, checked and
 *   sent, and "(optional)", "is required" and every limit are read from it, so a screen gives no
 *   `shownWhen` and no rule for them. Until the choice that decides it is made, the fields every
 *   case has are drawn and that choice is asked for. What was typed for another case is kept while
 *   the form is open, is not a change, and is never sent. `values` names every case's keys.
 */
export type { FormSchema } from "./form-cases";

/** Every key of any case of a request, and what it holds in the cases that have it. */
type KeyOfAny<Request> = Request extends unknown ? keyof Request : never;
type HeldInAny<Request, Key extends PropertyKey> = Request extends unknown ? (Key extends keyof Request ? Request[Key] : never) : never;
/** What a form holds for a schema: every key of every case, with an optional one held as its empty value. */
export type FormValues<Schema extends FormSchema> = { [Key in KeyOfAny<z.input<Schema>>]: Exclude<HeldInAny<z.input<Schema>, Key>, null | undefined> };
/** Each case of a request by itself, its keys held as the form holds them. */
type FormCases<Request> = Request extends unknown ? { [Key in keyof Request]-?: Exclude<Request[Key], null | undefined> } : never;
/** What a form starts from: its values, where a number not typed yet or a choice not made yet is the empty text, as an empty text is. */
export type FormStart<Schema extends FormSchema> = Held<FormValues<Schema>>;
/** Values as the form holds them while they are filled in: a number or a choice may still be the empty text, an item of a list of numbers may be text that is not one, and a yes the API requires may still be a no. */
type Held<Values> = { [Key in keyof Values]: Values[Key] | (Values[Key] extends number | string ? "" : never) | (Values[Key] extends readonly number[] ? readonly (number | string)[] : never) | (Values[Key] extends boolean ? boolean : never) };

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

/** The keys that hold a list of numbers. */
type NumberListKey<Values> = { [Key in keyof Values & string]: Values[Key] extends readonly number[] ? Key : never }[keyof Values & string];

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

/**
 * `email` and `code` are kinds of a text. Both set the keyboard; a `code` also holds capitals,
 * changed as they are typed, so what the box shows is what is sent. The API still owns what is valid.
 */
type TextLook<From> =
  | { as?: "email"; codeKind?: undefined; proposedFrom?: undefined }
  | {
      as: "code";
      /** Which of the contract's code rules the field follows. Its request schema must be built from that rule. */
      codeKind: CodeKind;
      /** A text field whose words this code is proposed from until the person sets the code themselves. */
      proposedFrom?: From;
    };
type TextField = FieldWords & { kind: "text"; key: string; autoComplete?: string } & TextLook<string>;
type PasswordField = FieldWords & {
  kind: "password";
  key: string;
  autoComplete: "current-password" | "new-password";
  /** A second box the same password is typed into again. It guards a typing slip and is never sent. */
  confirm?: { label: string };
};
/** One option of a list, as data: an enum's values with their display strings, or rows from an API read. */
export type FormOption<Value extends string = string> = { value: Value; label: string };
type SelectField = FieldWords & { kind: "select"; key: string; options: readonly FormOption[]; noChoice?: string };
type NumberField = FieldWords & { kind: "number"; key: string; min?: number; max?: number };
type MoneyField = FieldWords & { kind: "money"; key: string };
type YesNoField = FieldWords & { kind: "yesNo"; key: string };
type LongTextField = FieldWords & { kind: "longText"; key: string };
/** The builder's `sets`, as data. */
type OptionSets = { field: string; value: string | number };
/** `holdsNumber`: its options' values are a number's digits, and the chosen one is held and sent as the number. */
type ChoiceField = FieldWords & { kind: "choice"; key: string; options: readonly (ChoiceOption & { picks: string | number; sets?: OptionSets })[]; look: "compact" | "cards"; holdsNumber: boolean };
type ChecksField = FieldWords & { kind: "checks"; key: string; options: readonly CheckOption[] };
type EmailsField = FieldWords & { kind: "emails"; key: string };
type LinesField = FieldWords & { kind: "lines"; key: string };
type NumbersField = FieldWords & { kind: "numbers"; key: string };
type TimeZoneField = FieldWords & { kind: "timeZone"; key: string };
type DateTimeEntryField = FieldWords & { kind: "dateTime"; key: string; timeZone: string };
/** An icon is always chosen and every option is valid, so it has a label and no help, hint or message of its own. */
type IconField = {
  kind: "icon";
  key: string;
  label: string;
  /** Each option with its icon already drawn. */
  options: readonly (IconPaletteOption<string> & { icon: ReactNode })[];
  /** `accent` for line icons that take the text colour. */
  iconTone?: "accent";
  /** The accessible name of the row that opens the set, when the field shows only the chosen icon until opened. */
  opensWith?: string;
};

/** One field of a form, as data. Made only by the builder a frame hands to `fields`. */
export type FormFieldEntry = TextField | LongTextField | IconField | PasswordField | SelectField | NumberField | MoneyField | YesNoField | ChoiceField | ChecksField | EmailsField | NumbersField | LinesField | TimeZoneField | DateTimeEntryField;

/** What a part of a form is headed with: `FormSection`'s own words. */
type SectionWords = {
  title: string;
  /** How the part works, behind the title's (?). */
  help?: string;
  /** The part's number, for a form filled in order. */
  step?: number;
};
/** One titled part of a form page, as data. Its fields are fields: a part holds no other part. */
export type FormSectionEntry = SectionWords & { kind: "section"; fields: readonly FormFieldEntry[] };

/** One option of a choice, and why the API says it cannot be chosen now. */
type OptionOf<Value> = { value: Value; label: string; description?: string; refusal?: StatedRefusal | null };
type ChoiceWords<Values, Key extends keyof Values, Value> = Asked<Values, Key> & {
  look?: "compact" | "cards";
  /** A picture for each card, on the cards look. */
  drawPicture?: (value: Value) => ReactNode;
};
/**
 * One more key an option fills in as it is chosen: `{ field: "platformPointsProfileId", value:
 * profile.id }`. Only a key of the case of the request that the option's own value picks.
 */
type Sets<Request, Of extends PropertyKey, Value> = Request extends { [Key in Of]: unknown }
  ? Value extends Request[Of]
    ? { [Other in Exclude<keyof Request & string, Of>]: Request[Other] extends string | number ? { field: Other; value: Request[Other] } : never }[Exclude<keyof Request & string, Of>]
    : never
  : never;
type TextOption<Request, Key extends PropertyKey, Value> = (OptionOf<Value> & { sets?: undefined }) | (Value extends unknown ? OptionOf<Value> & { sets: Sets<Request, Key, Value> } : never);
type TextChoice<Values, Key extends keyof Values, Request> = ChoiceWords<Values, Key, Values[Key] & string> & { options: readonly TextOption<Request, Key, Values[Key] & string>[] };
type NumberChoice<Values, Key extends keyof Values> = ChoiceWords<Values, Key, number> & (
  | {
      /** The range the API read gave for this value, as it was sent. Every whole number in it is offered. */
      min: number;
      max: number;
      /** A number's words, from a contract formatter or a display string. */
      labelOf: (value: number) => string;
      options?: undefined;
    }
  /** Where not every number in a range is valid: the numbers the API read sends, in its order. */
  | { options: readonly OptionOf<number>[] }
);
/** A choice of a text or an enum value, or of a whole number. */
type ChoiceBuilder<Values, Request> = {
  <Key extends StringKey<Values>>(key: Key, field: TextChoice<Values, Key, Request>): FormFieldEntry;
  <Key extends NumberKey<Values>>(key: Key, field: NumberChoice<Values, Key>): FormFieldEntry;
};

/**
 * Makes a form's fields. Each kind takes the key it edits and its words. A kind that is not here
 * is raised and built here first, never drawn on a screen.
 *
 * - `text`: a name, an email, a code. One line. `as: "email"` sets the keyboard. `as: "code"` is
 *   a code of one of the contract's kinds (`codeKind`): the `Input`'s even-width letters, held in
 *   capitals as typed, and refused in that kind's words. `proposedFrom` names a text field it is
 *   proposed from until the person sets it; emptied, it follows again.
 * - `password`: a password, with its show and hide button. `confirm` adds the box it is typed
 *   into again; that the two match is the one check the form itself owns, because the second
 *   value is never sent. It is not a precedent: every other check is the API's schema.
 * - `select`: one of a list, as a drop-down. `options` are every value of a contract enum with
 *   its display string, or rows from an API read. A subset or an order that means something is
 *   a fact from the API, never a filter written on the screen. A field whose value can be cleared
 *   (the schema takes null) offers "None", as does one that may be left out and opens empty; one
 *   left out only to mean "unchanged" offers none once it has a value. Give `noChoice` other words
 *   only where empty means something ("Match my device").
 * - `number`: a whole or decimal number. Its bounds are the schema's; `min` and `max` are given
 *   only where the bound comes from an API read, never as a literal.
 * - `money`: an amount in US dollars. The key holds **cents**, and so do the form's value and what
 *   it sends; the box shows and takes dollars with up to two decimals, and its messages are in
 *   dollars. Its bounds are the schema's. A screen converts nothing and gives no currency.
 * - `yesNo`: one yes or no, as a checkbox whose label is a positive statement. Saved with the
 *   form; a setting that applies the moment it is flipped is a `Switch`, not this.
 * - `choice`: one of a few, all on show, where `select` hides them: a row of segments, or with
 *   `look: "cards"` a card each, for options that need a line of description or a picture. An
 *   option the API read says cannot be chosen carries that `refusal` and stays visible. For a key
 *   that holds a number it takes the range an API read gave (`min`, `max`) and `labelOf`, and
 *   offers every whole number in it, or the read's own numbers as `options` where some in between
 *   are not valid; the number is sent as a number. The choice is a value the form sends: one kept
 *   in the page's address, which decides what the page below is, is `ChoiceCards`. One list that
 *   picks a case of the request and a value in it gives the option `sets`, that one more key
 *   ("Standard points", then "Custom": each profile is `{ value: "PROFILE", sets: { field:
 *   "platformPointsProfileId", value: profile.id } }`). The option is marked when the form holds
 *   both, and a check or a refusal about either is said under the list. An option that sets
 *   nothing puts the key back to how the form opened.
 * - `checks`: any number of a list, a tick each; the value is the list of ticked values, in the
 *   options' order. An option may carry `locked`, the API's reason its tick cannot change.
 * - `emails`: many email addresses in one box, an item each. Which are valid is the schema's
 *   check on each item, and nothing else.
 * - `numbers`: a few whole numbers in one box, separated by commas ("5, 3, 1"), sent as a list in
 *   the order typed. The text stays as typed. How many, and which, is the schema's check; the
 *   first item it refuses is named.
 * - `lines`: a list of short texts a person types or pastes, one a line, sent as a list. Blank
 *   lines and spaces at the ends are dropped and nothing else is changed. What an entry may be is
 *   the schema's check on each item, and a refused entry is quoted in the message, so the screen
 *   gives a label, and help with examples of an entry. Not for numbers (`numbers`) or addresses of
 *   people (`emails`).
 * - `timeZone`: a time zone, US zones first.
 * - `dateTime`: a date and a time of day. The key holds the **instant**, as the API sends and takes
 *   it (an ISO date and time), and so do the form's value and what it sends; the box shows and
 *   takes the wall clock in `timeZone`, which it names beside itself in words. The zone is the one
 *   an API read gave the page (the league's), never one worked out on the page. A time the clocks
 *   skip moves forward by the gap, and one they repeat is its first. Two in a row stand side by
 *   side on a computer. Which times are allowed is the API's to say.
 * - `longText`: a description or a message.
 *
 * Any kind but the icon also takes `helperText` as a function of the form's values, for a line
 * that restates what is being typed, and `shownWhen`, for a field that is there only for some
 * values of another field (not for a case of the request, which the form reads itself). `select`, `number`, `money` and `choice` take `proposes`: rows from an API
 * read that give another field its value for each value of this one, until the person sets it.
 *
 * - `icon`: one icon out of a set, each drawn by `drawIcon`. A large set gives `opensWith`: the
 *   field then shows the chosen icon and its name, and opens the set beneath when pressed.
 */
export type FormFieldBuilder<Values, Request = Values> = {
  text: (key: TextKey<Values>, field: Asked<Values> & { autoComplete?: string } & TextLook<TextKey<Values>>) => FormFieldEntry;
  password: (key: TextKey<Values>, field: Asked<Values> & { autoComplete: "current-password" | "new-password"; confirm?: { label: string } }) => FormFieldEntry;
  select: <Key extends StringKey<Values>>(key: Key, field: Asked<Values, Key> & { options: readonly FormOption<Values[Key] & string>[]; noChoice?: string }) => FormFieldEntry;
  number: <Key extends NumberKey<Values>>(key: Key, field: Asked<Values, Key> & { min?: number; max?: number }) => FormFieldEntry;
  money: <Key extends NumberKey<Values>>(key: Key, field: Asked<Values, Key>) => FormFieldEntry;
  yesNo: (key: YesNoKey<Values>, field: Asked<Values>) => FormFieldEntry;
  longText: (key: TextKey<Values>, field: Asked<Values>) => FormFieldEntry;
  choice: ChoiceBuilder<Values, Request>;
  checks: <Key extends ListKey<Values>>(key: Key, field: Asked<Values> & { options: readonly (FormOption<Values[Key] extends readonly (infer Item)[] ? Item & string : never> & { locked?: string })[] }) => FormFieldEntry;
  emails: (key: ListKey<Values>, field: Asked<Values>) => FormFieldEntry;
  numbers: (key: NumberListKey<Values>, field: Asked<Values>) => FormFieldEntry;
  lines: (key: ListKey<Values>, field: Asked<Values>) => FormFieldEntry;
  timeZone: (key: TextKey<Values>, field: Asked<Values>) => FormFieldEntry;
  dateTime: (key: TextKey<Values>, field: Asked<Values> & { timeZone: string }) => FormFieldEntry;
  icon: <Key extends ChoiceKey<Values>>(key: Key, field: {
    label: string;
    options: readonly IconPaletteOption<Values[Key] & string>[];
    drawIcon: (key: Values[Key] & string) => ReactNode;
    iconTone?: "accent";
    opensWith?: string;
  }) => FormFieldEntry;
};

/**
 * The form page's builder: every field kind, and `section`, which gives a run of fields a title,
 * its how-it-works and a step number. A part whose fields are all hidden is not drawn. A dialog
 * holds a few fields and has no parts, so its builder has no `section`.
 */
export type FormPageFieldBuilder<Values, Request = Values> = FormFieldBuilder<Values, Request> & {
  section: (words: SectionWords, fields: readonly FormFieldEntry[]) => FormSectionEntry;
};

/** Every whole number of a range, in order. */
function wholeNumbers(min: number, max: number): number[] {
  return Array.from({ length: Math.max(0, max - min + 1) }, (_, index) => min + index);
}

/** A text's kind as one piece, so a code keeps its rule with it. */
function textLookOf(field: TextLook<string>) {
  return field.as === "code"
    ? { as: field.as, codeKind: field.codeKind, proposedFrom: field.proposedFrom }
    : { as: field.as, codeKind: undefined, proposedFrom: undefined };
}

/** The builder for a form's values as they stand: a field that follows them is settled against these. */
function fieldBuilderOf<Values, Request>(values: Values): FormPageFieldBuilder<Values, Request> {
  function choice<Key extends StringKey<Values>>(key: Key, field: TextChoice<Values, Key, Request>): FormFieldEntry;
  function choice<Key extends NumberKey<Values>>(key: Key, field: NumberChoice<Values, Key>): FormFieldEntry;
  function choice<Key extends StringKey<Values> & NumberKey<Values>>(key: Key, field: TextChoice<Values, Key, Request> | NumberChoice<Values, Key>): FormFieldEntry {
    const options: readonly (OptionOf<string | number> & { sets?: OptionSets })[] = field.options ?? wholeNumbers(field.min, field.max).map((value) => ({ value, label: field.labelOf(value) }));
    const draw = field.drawPicture as ((value: string | number) => ReactNode) | undefined;
    const { help, helperText, label, locked, proposes, shownWhen } = field;
    return {
      kind: "choice",
      key,
      look: field.look ?? "compact",
      holdsNumber: options.some((option) => typeof option.value === "number"),
      ...settled<Values, Key, Asked<Values, Key>>({ help, helperText, label, locked, proposes, shownWhen }, values),
      options: options.map((option) => ({ ...option, picture: draw?.(option.value), picks: option.value, value: String(option.sets?.value ?? option.value) })),
    };
  }
  return {
    section: (words, fields) => ({ kind: "section", ...words, fields }),
    text: (key, field) => ({ kind: "text", key, ...settled(field, values), ...textLookOf(field) }),
    password: (key, field) => ({ kind: "password", key, ...settled(field, values) }),
    select: (key, field) => ({ kind: "select", key, ...settled(field, values) }),
    number: (key, field) => ({ kind: "number", key, ...settled(field, values) }),
    money: (key, field) => ({ kind: "money", key, ...settled(field, values) }),
    yesNo: (key, field) => ({ kind: "yesNo", key, ...settled(field, values) }),
    longText: (key, field) => ({ kind: "longText", key, ...settled(field, values) }),
    choice,
    checks: (key, field) => ({ kind: "checks", key, ...settled(field, values) }),
    emails: (key, field) => ({ kind: "emails", key, ...settled(field, values) }),
    numbers: (key, field) => {
      const words = settled(field, values);
      // Its format is the form's to say, after anything the screen says.
      return { kind: "numbers", key, ...words, helperText: [words.helperText, displayString('page.shared.formNumbersExample')].filter(Boolean).join(" ") };
    },
    lines: (key, field) => ({ kind: "lines", key, ...settled(field, values) }),
    timeZone: (key, field) => ({ kind: "timeZone", key, ...settled(field, values) }),
    dateTime: (key, { timeZone, ...field }) => ({ kind: "dateTime", key, timeZone, ...settled(field, values) }),
    icon: (key, { drawIcon, options, ...field }) => ({
      kind: "icon",
      key,
      ...field,
      options: options.map((option) => ({ key: option.key, label: option.label, icon: drawIcon(option.key) })),
    }),
  };
}

/** What the form dialog takes from a screen. */
export type FormOf<Schema extends FormSchema, TAnswer, TRequest> = (FormParts<Schema, TAnswer, TRequest> & FormMainAction & { goes?: undefined } | FormGoing<Schema>) & {
  fields: (field: FormFieldBuilder<FormValues<Schema>, FormCases<z.input<Schema>>>) => readonly FormFieldEntry[];
};

/** A dialog's form that saves nothing: what was typed only says where to go. */
type FormGoing<Schema extends FormSchema> = Pick<FormParts<Schema, never, never>, "schema" | "values" | "testId"> & {
  /**
   * The address the checked values lead to, built by the app's route builders. Given in place of
   * `write` and `request`: nothing is sent, so there is nothing to refuse, wait for or ask about.
   */
  goes: (values: z.output<Schema>) => string;
  write?: undefined;
  request?: undefined;
  then?: undefined;
  offerTo?: undefined;
  check?: undefined;
  creates?: undefined;
  submits?: undefined;
};

/** What the engine runs: a frame's form, which saves with its write or only goes. */
type FormRun<Schema extends FormSchema, TAnswer, TRequest> = FormPageOf<Schema, TAnswer, TRequest> & { goes?: undefined } | (FormGoing<Schema> & {
  fields: (field: FormPageFieldBuilder<FormValues<Schema>, FormCases<z.input<Schema>>>) => readonly (FormFieldEntry | FormSectionEntry)[];
});

/** What the form page takes from a screen: the same, and its fields may stand in titled parts. */
export type FormPageOf<Schema extends FormSchema, TAnswer, TRequest> = FormParts<Schema, TAnswer, TRequest> & FormMainAction & {
  fields: (field: FormPageFieldBuilder<FormValues<Schema>, FormCases<z.input<Schema>>>) => readonly (FormFieldEntry | FormSectionEntry)[];
};

/** What both frames take from a screen, beside the fields. */
type FormParts<Schema extends FormSchema, TAnswer, TRequest> = {
  schema: Schema;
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
  /**
   * One button apart from Cancel and the main action, at the start of their row, that shows the
   * person what they have filled in before they keep it ("Preview picks"). A press checks the form
   * as its main action does, and only then hands `opens` the checked values. It never writes and
   * never leaves the form.
   */
  check?: {
    label: string;
    opens: (checked: z.output<Schema>) => void;
    /** Why the API says there is nothing to show now. The button is held and says so under itself. */
    refusal?: StatedRefusal | null;
  };
  /** What the screen does once saved, beyond what the frame does by itself. */
  then?: (answer: TAnswer) => void;
  /** Names the form and everything in it for tests: `-save`, `-message`, `-check`, and each field by its key. */
  testId: string;
};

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
function takes(schema: z.ZodObject, key: string, value: unknown): boolean {
  const shape: Readonly<Record<string, z.core.$ZodType | undefined>> = schema.shape;
  const field = shape[key];
  return field !== undefined && safeParse(field, value).success;
}

/**
 * Whether a select lists its empty choice. Only a null clears a value: absent in an update means
 * "not changing this". So the choice is there where the schema takes null, and, where it only lets
 * the field be left out, while the form opened with nothing chosen, which the box then shows.
 */
function offersNoChoice(schema: z.ZodObject, key: string, opened: unknown): boolean {
  return takes(schema, key, null) || (takes(schema, key, undefined) && textOf(opened) === "");
}

/** Whether the API takes the write with no value here: absent, or null. */
function isOptional(schema: z.ZodObject, key: string): boolean {
  return takes(schema, key, null) || takes(schema, key, undefined);
}

/**
 * The values as the API will judge them: text trimmed, and an optional text left empty sent as
 * "no value". That is null where the schema takes null, because there absent means "leave it as
 * it is" and the cleared text would be kept; and absent where the schema takes only that.
 */
function asSent(values: FieldValues, fields: readonly FormFieldEntry[], schema: z.ZodObject): Record<string, unknown> {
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
    if (field.kind === "numbers" || field.kind === "lines") {
      // None typed: an empty list where the schema takes one, else no value, as for a text.
      if (listOf(values[field.key]).length > 0 || takes(schema, field.key, [])) continue;
      sent[field.key] = takes(schema, field.key, null) ? null : undefined;
      continue;
    }
    if (field.kind === "number" || field.kind === "money") {
      const typed: unknown = values[field.key];
      // A number, or text that is not one: the schema says which.
      if (typed !== "" && typed !== null && typed !== undefined) continue;
      // Left blank: no value, as for a text.
      if (takes(schema, field.key, null)) sent[field.key] = null;
      else sent[field.key] = undefined;
      continue;
    }
    if (field.kind === "choice") {
      for (const key of setBy(field)) if (textOf(values[key]) === "") sent[key] = takes(schema, key, null) ? null : undefined;
    }
    if ((field.kind === "select" || field.kind === "choice" || field.kind === "timeZone") && textOf(values[field.key]) === "") {
      // A choice not made: no value, as for a text. Null where the schema takes it, since absent
      // there means "leave it as it is"; the schema of a required choice reports it as missing.
      sent[field.key] = takes(schema, field.key, null) ? null : undefined;
      continue;
    }
    // A choice of numbers holds the number itself.
    if (field.kind === "choice" && field.holdsNumber) continue;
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

/** The keys a choice's options fill in beside its own. */
function setBy(field: ChoiceField): string[] {
  return [...new Set(field.options.flatMap((option) => (option.sets === undefined ? [] : [option.sets.field])))];
}

/** The option of a choice the form holds: its own value, and what it sets. */
function chosenOf(field: ChoiceField, values: FieldValues): ChoiceField["options"][number] | undefined {
  return field.options.find((option) => option.picks === values[field.key] && (option.sets === undefined || option.sets.value === values[option.sets.field]));
}

/**
 * The field that can show a failed check on a key: the one drawn for it, or the choice whose
 * options fill it in. Anything else is said at the top of the form.
 */
function shownBy(fields: readonly FormFieldEntry[], key: string): FormFieldEntry | undefined {
  // A locked value is not the person's to put right, so its failed check is the screen's fault too.
  const live = fields.filter((field) => field.kind !== "icon" && field.hidden !== true && field.locked === undefined);
  return live.find((field) => field.key === key) ?? live.find((field) => field.kind === "choice" && setBy(field).includes(key));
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
    const inForce = caseOf(schema, values);
    const sent = asSent(values, fields, inForce.object);
    const checked = inForce.check(sent);
    const own = ownChecks(sent, fields, typedAgain());
    if (checked.success && Object.keys(own).length === 0) return { values: checked.data, errors: {} };
    const errors: Record<string, FieldError> = {};
    const issues = checked.success ? [] : checked.error.issues;
    for (const issue of issues) {
      // A check on the whole request has no path; it is kept under the empty key.
      const about = issue.path.length === 0 ? "" : String(issue.path[0]);
      const field = shownBy(fields, about);
      const key = field?.key ?? about;
      if (key in errors) continue;
      if (field === undefined) {
        errors[key] = { type: issue.code };
        continue;
      }
      const { label } = field;
      const list: unknown = sent[about];
      if (field.kind === "emails" && issue.path.length > 1 && Array.isArray(list)) {
        // Every address the API's item check refused, named together and marked in the box.
        const refused = issues.filter((each) => each.path[0] === about && typeof each.path[1] === "number").map((each) => String(list[Number(each.path[1])]));
        const notValid = [...new Set(refused)];
        errors[key] = { type: EMAILS_NOT_VALID, message: displayString('page.shared.formEmailsNotValid', { addresses: notValid.join(", ") }), types: { [EMAILS_NOT_VALID]: notValid } };
        continue;
      }
      if (field.kind === "lines" && issue.path.length > 1 && Array.isArray(list)) {
        // The first entry the API's item check refused is named, and the others counted once each.
        const refused = new Set(issues.filter((each) => each.path[0] === about && each.path.length > 1).map((each) => each.path[1]));
        errors[key] = { type: issue.code, message: lineIssueWords(issue, String(list[Number(issue.path[1])]), refused.size - 1) };
        continue;
      }
      if (field.kind === "numbers" && issue.path.length > 1 && Array.isArray(list)) {
        // The first item the API's item check refused, named as it was typed.
        const item = String(list[Number(issue.path[1])]);
        errors[key] = { type: issue.code, message: issue.code === "invalid_type" ? displayString('page.shared.formItemNotWhole', { item }) : issueWords(issue, item, false) };
        continue;
      }
      // An empty box the API refuses is missing whatever its shortest length, as is a yes it requires and has not got.
      const isMissing = sent[about] === undefined || sent[about] === null || sent[about] === "" || (field.kind === "yesNo" && sent[about] === false);
      // A code that does not follow its rule says what a code of its kind may hold.
      const codeRefused = !isMissing && issue.code === "invalid_format" && field.kind === "text" && field.as === "code";
      errors[key] = { type: issue.code, message: codeRefused ? codeRefusedWords(field.codeKind, label) : (field.kind === "money" ? moneyIssueWords : issueWords)(issue, label, isMissing) };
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

/** A code field's schema must be built from the rule the field names, or its words and proposals would be another's. */
function assertCodeFields(schema: FormSchema, fields: readonly FormFieldEntry[]): boolean {
  for (const field of fields) {
    if (field.kind !== "text" || field.as !== "code") continue;
    const shapes: readonly Readonly<Record<string, z.core.$ZodType | undefined>>[] = casesOf(schema).map((each) => each.shape);
    const described = shapes.flatMap((shape) => shape[field.key] ?? []);
    if (described.length === 0 || !described.every((each) => isCodeOfKind(each, field.codeKind))) {
      throw new Error(`The field "${field.key}" is not a ${field.codeKind} code by its request schema.`);
    }
  }
  return true;
}

/** Turns what is in a code's box to capitals, leaving the caret where the person is typing. */
function holdCapitals(box: HTMLInputElement) {
  const capitals = box.value.toUpperCase();
  if (capitals === box.value) return;
  const { selectionEnd, selectionStart } = box;
  box.value = capitals;
  box.setSelectionRange(selectionStart, selectionEnd);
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
function shownValue(field: Exclude<FormFieldEntry, { kind: "icon" }>, values: FieldValues, optional: boolean, preferences: DisplayPreferences): string {
  const held: unknown = values[field.key];
  // Left empty where the API lets it be: the same words its list offers.
  if (field.kind === "select" && optional && textOf(held) === "") return field.noChoice ?? displayString('page.shared.formNoChoice');
  if (field.kind === "choice") return chosenOf(field, values)?.label ?? "";
  if (field.kind === "select") return field.options.find((option) => option.value === textOf(held))?.label ?? "";
  if (field.kind === "checks") return field.options.filter((option) => listOf(held).includes(option.value)).map((option) => option.label).join(", ");
  if (field.kind === "emails" || field.kind === "numbers" || field.kind === "lines") return listOf(held).join(", ");
  if (field.kind === "timeZone") {
    const zones = timeZoneOptions(textOf(held));
    return [...zones.us, ...zones.other].find((zone) => zone.value === held)?.label ?? "";
  }
  if (field.kind === "dateTime") return formatDateTimeDisplay(textOf(held), { ...preferences, timeZone: field.timeZone }, "");
  if (field.kind === "password") return "";
  if (field.kind === "money" && typeof held === "number") return formatMoneyTypedWithMark(held);
  return textOf(held);
}

/** A form's fields in order, whichever part each stands in. */
function fieldsIn(entries: readonly (FormFieldEntry | FormSectionEntry)[]): FormFieldEntry[] {
  return entries.flatMap((entry) => (entry.kind === "section" ? entry.fields : [entry]));
}

/** How a frame's form ended: saved, or left without saving. */
type FormEnd = () => void;

export type FormEngine = {
  /** The fields, drawn. A frame places this once. */
  fields: ReactNode;
  /** Whether the form stands in titled parts (`field.section`), so its button can be a long way below its top. */
  hasParts: boolean;
  /** Why the last save was refused, at the top of the form. A frame places this once, above the fields. */
  message: ReactNode;
  /** The screen's `check` button, or null. A frame places this once, at the start of its button row. */
  checkButton: ReactNode;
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
  /** Whether a value of the case in force differs from what the form started from. */
  isChanged: boolean;
};

/**
 * Runs a form for a frame. `onSaved` and `onLeft` are the frame's own: what a dialog, a page or a
 * card does when the save has landed, and when the person leaves without saving. `onStayed` is for
 * a frame that asked on the person's way out by another road (a link, Back) and must let go of it
 * when they choose to keep editing. `savedValues` is for a frame whose form stays open after a save.
 */
export function useFormEngine<Schema extends FormSchema, TAnswer, TRequest extends WriteRequest>(
  { check, creates, fields: fieldsOf, goes, offerTo, request, schema, submits, testId, then, values, write: ownWrite }: FormRun<Schema, TAnswer, TRequest>,
  { onGo, onLeft, onSaved, onStayed, savedValues }: { onGo?: (address: string) => void; onLeft: FormEnd; onSaved: FormEnd; onStayed?: FormEnd; savedValues?: (answer: TAnswer) => FormStart<Schema> },
): FormEngine {
  const allFor = (held: FormValues<Schema>) => fieldsOf(fieldBuilderOf<FormValues<Schema>, FormCases<z.input<Schema>>>(held));
  /** The fields of the case in force: a field for a value that case does not have is not there. */
  const entriesFor = (held: FormValues<Schema>): (FormFieldEntry | FormSectionEntry)[] => {
    const { shape } = caseOf(schema, held).object;
    return allFor(held).flatMap((entry): (FormFieldEntry | FormSectionEntry)[] => (entry.kind === "section" ? [{ ...entry, fields: entry.fields.filter((field) => field.key in shape) }] : entry.key in shape ? [entry] : []));
  };
  const fieldsFor = (held: FormValues<Schema>) => fieldsIn(entriesFor(held));
  const answeredNow = values as Record<string, unknown>;
  /** What the form checks and sends: what was typed, with each locked field as the API answers it now, which is what it shows. Every case's fields, since that answer can be in another case than the one the form opened in. */
  const withAnswered = (typed: FormValues<Schema>): FormValues<Schema> => ({
    ...typed,
    ...Object.fromEntries(fieldsIn(allFor(typed)).flatMap((field) => (field.kind !== "icon" && field.locked !== undefined ? [field.key, ...(field.kind === "choice" ? setBy(field) : [])].map((key) => [key, answeredNow[key]] as const) : []))),
  });
  const form = useForm<FormValues<Schema>, unknown, z.output<Schema>>({
    defaultValues: values as DefaultValues<FormValues<Schema>>,
    // Checked against the fields as they stand for the values being checked.
    // The form puts the keyboard on the first wrong field itself, in the fields' order.
    shouldFocusError: false,
    resolver: (typed, context, options) => {
      const held = withAnswered(typed);
      return resolverOf(schema, fieldsFor(held), () => typedAgain.current)(held, context, options);
    },
  });
  const asHeld = entriesFor(withAnswered(form.getValues()));
  // Only a form with a field that follows its values, or a request of several cases, is drawn again as they change.
  const entries = casesOf(schema).length > 1 || fieldsIn(asHeld).some((field) => field.kind !== "icon" && field.live === true) ? entriesFor(withAnswered(form.watch())) : asHeld;
  const fields = fieldsIn(entries);
  // Once, as the form is set up: a code field must follow the rule its schema was built from.
  const [everyField] = useState(() => fieldsIn(allFor(form.getValues())));
  useState(() => assertCodeFields(schema, everyField));
  const { object: inForce } = caseOf(schema, withAnswered(form.getValues()));
  // The fields the person has set themselves; a proposal never replaces what they chose, even the starting value chosen again.
  // A code that is proposed and already holds something when the form opens is theirs too.
  const setByPerson = useRef(new Set<string>(everyField.filter((field) => field.kind === "text" && field.proposedFrom !== undefined && textOf((values as FieldValues)[field.key]) !== "").map((field) => field.key)));
  const proposing = useRef<string | null>(null);
  const fieldsNow = useRef(fields);
  useEffect(() => {
    fieldsNow.current = fields;
  });
  useEffect(() => {
    const watching = form.watch((held, { name, type }) => {
      if (name === undefined) return;
      const now: FieldValues = held;
      // A change the person made, not one the form made for them.
      if (type === "change" || proposing.current !== name) setByPerson.current.add(name);
      const propose = (other: string, value: unknown) => {
        proposing.current = other;
        // A message the old value earned is checked again against the new one.
        form.setValue(other as Path<FormValues<Schema>>, value as PathValue<FormValues<Schema>, Path<FormValues<Schema>>>, { shouldDirty: true, shouldValidate: form.getFieldState(other as Path<FormValues<Schema>>).invalid });
        proposing.current = null;
      };
      for (const field of fieldsNow.current) {
        if (field.kind === "text" && field.proposedFrom !== undefined) {
          // Emptied by the person, the code is the form's to propose again.
          if (field.key === name && textOf(now[name]) === "") setByPerson.current.delete(name);
          if (field.proposedFrom === name && !setByPerson.current.has(field.key)) propose(field.key, proposedCode(textOf(now[name]), field.codeKind));
        }
        if (field.kind === "icon" || field.key !== name || field.proposes === undefined) continue;
        const other = field.proposes.field;
        const row = field.proposes.from.find((each) => each.when === now[name]);
        if (row === undefined || setByPerson.current.has(other)) continue;
        propose(other, row.value);
      }
    });
    return () => watching.unsubscribe();
  }, [form]);
  const preferences = useDisplayPreferences();
  // Counts saves, so a password's second box starts again after each.
  const [saves, setSaves] = useState(0);
  const [openIcons, setOpenIcons] = useState<string | null>(null);
  // What was typed into each password's second box. Never a form value, so it is never sent.
  const typedAgain = useRef<Record<string, string>>({});
  // A form that only goes has no write of its own; this one is never run.
  const [noWrite] = useState(() => nothingWritten<TAnswer, TRequest>());
  const write = ownWrite ?? noWrite;
  const save = useWrite(write);
  // The writes the form's write waits with (`writesThatWait`): a write in no group waits only with its own runs.
  const group = useWaitingGroupOf(write);
  const actionLabel = goes === undefined ? creates ?? submits : displayString('page.shared.buttonContinue');
  // The question the write asks, while it is open: the checked request, and the name typed back where it wants one.
  const [asked, setAsked] = useState<{ request: TRequest; typed: string } | null>(null);
  const [isAskingToDiscard, setIsAskingToDiscard] = useState(false);
  // A check failed on a value no field shows: said at the top, since no field can say it.
  const [hasUnshownCheck, setHasUnshownCheck] = useState(false);
  // Set on the press, so a second press in the same instant finds the first before any render.
  const isSending = useRef(false);
  const message = useRef<HTMLDivElement>(null);
  const iconRows = useRef<Record<string, HTMLButtonElement | null>>({});
  const { dirtyFields, errors } = form.formState;
  // What was typed for a case no longer chosen is kept while the form is open, and is not a change.
  const isChanged = Object.keys(dirtyFields).some((key) => key in inForce.shape);

  // Closing the tab with changes asks too. The browser words that question itself.
  useEffect(() => {
    if (!isChanged || goes !== undefined) return;
    const ask = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [goes, isChanged]);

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
    if ((actionLabel === undefined && !isChanged) || isSending.current) return;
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
  const fieldRefused = (error: Error | null): string | undefined => shownBy(fieldsNow.current, refusedKey(error) ?? "")?.key;
  const sayWhatFailed = (failed: FieldErrors<FormValues<Schema>>) => {
    const unshown = Object.keys(failed).filter((key) => shownBy(fields, key) === undefined);
    const firstWrong = fields.find((field) => field.key in failed && shownBy(fields, field.key) !== undefined);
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
  };
  const checkAndOpen = form.handleSubmit((checked) => check?.opens(checked), sayWhatFailed);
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
    if (goes !== undefined) {
      onGo?.(goes(checked));
      return;
    }
    if (write.asks === undefined) {
      await send(request(checked));
      return;
    }
    clearRefusal();
    setAsked({ request: request(checked), typed: "" });
  }, sayWhatFailed);

  const leave = () => {
    if (save.isPending) return;
    setAsked(null);
    // Nothing is saved by a form that goes, so leaving it loses nothing worth asking about.
    if (goes === undefined && isChanged) {
      setIsAskingToDiscard(true);
      return;
    }
    onLeft();
  };

  const refusedField = shownBy(fields, refusedKey(save.error) ?? "")?.key;
  const offer = save.error instanceof ApiError ? refusalOfferOf(save.error) : undefined;
  const drawField = (field: FormFieldEntry) => {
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
    const shared = { error, help: field.help, helperText: field.helperText, id, label: field.label, optional: isOptional(inForce, field.key) };
    // Read as it changes only where the field draws from the value itself.
    const drawsFromValue = field.kind === "choice" || field.kind === "numbers" || field.kind === "lines" || field.kind === "money" || field.kind === "checks" || field.kind === "emails" || field.kind === "timeZone" || field.kind === "dateTime";
    const held: unknown = drawsFromValue ? form.watch(name) : undefined;
    const set = (value: number | string | readonly (number | string)[]) => {
      clearRefusal();
      form.setValue(name, value as PathValue<FormValues<Schema>, typeof name>, { shouldDirty: true, shouldValidate: error !== undefined });
    };
    if (field.locked !== undefined && field.kind !== "yesNo") {
      // The value as the API answers it now: the form may still hold the one it opened with, beside something typed.
      return <FormField key={field.key} {...shared} error={undefined} helperText={field.locked} optional={false}><LockedValue testId={id} value={shownValue(field, withAnswered(form.getValues()), shared.optional, preferences)} /></FormField>;
    }
    if (field.kind === "choice") {
      const choose = (value: string) => {
        const option = field.options.find((each) => each.value === value);
        if (option === undefined) return;
        for (const key of setBy(field)) {
          // A key this option does not set goes back to how the form opened, so another option's value is not sent with it.
          const value: unknown = option.sets?.field === key ? option.sets.value : (form.formState.defaultValues as FieldValues | undefined)?.[key];
          form.setValue(key as typeof name, value as PathValue<FormValues<Schema>, typeof name>, { shouldDirty: true });
        }
        set(option.picks);
      };
      return <FormField key={field.key} {...shared}><FormChoice label={field.label} look={field.look} onChange={choose} options={field.options} testId={id} value={chosenOf(field, form.getValues())?.value ?? ""} /></FormField>;
    }
    if (field.kind === "checks") {
      return <FormField key={field.key} {...shared}><FormChecks label={field.label} onChange={set} options={field.options} testId={id} value={listOf(held)} /></FormField>;
    }
    if (field.kind === "emails") {
      const refused = (errors as Record<string, FieldError | undefined>)[field.key]?.types?.[EMAILS_NOT_VALID];
      return <FormField key={field.key} {...shared}><FormEmails label={field.label} notValid={listOf(refused)} onChange={set} testId={id} value={listOf(held)} /></FormField>;
    }
    if (field.kind === "numbers") {
      // Started again after a save, from what the API answered.
      return <FormField key={`${field.key}-${String(saves)}`} {...shared}><FormNumbers onChange={set} testId={id} value={listOf(held)} /></FormField>;
    }
    if (field.kind === "lines") {
      return <FormField key={`${field.key}-${String(saves)}`} {...shared}><FormLines onChange={set} testId={id} value={listOf(held)} /></FormField>;
    }
    if (field.kind === "money") {
      return (
        <FormField key={`${field.key}-${String(saves)}`} {...shared}>
          <FormMoney isTaken={(cents) => takes(inForce, field.key, cents)} onChange={set} takesNegative={takes(inForce, field.key, -1)} testId={id} value={typeof held === "number" ? held : textOf(held)} />
        </FormField>
      );
    }
    if (field.kind === "dateTime") {
      return <FormField key={`${field.key}-${String(saves)}`} {...shared}><FormDateTime onChange={set} testId={id} timeZone={field.timeZone} value={textOf(held)} /></FormField>;
    }
    if (field.kind === "timeZone") {
      return <FormField key={field.key} {...shared}><TimeZoneSelect data-testid={id} {...form.register(name)} value={textOf(held)} /></FormField>;
    }
    if (field.kind === "text") {
      const look = field.as === "email"
        ? { autoCapitalize: "none", autoCorrect: "off", inputMode: "email", spellCheck: false } as const
        : field.as === "code" ? { autoCapitalize: "characters", autoCorrect: "off", as: "code", className: "tracking-widest", spellCheck: false } as const : {};
      const registered = form.register(name);
      const box = field.as === "code" ? { ...registered, onChange: (event: ChangeEvent<HTMLInputElement>) => { holdCapitals(event.target); return registered.onChange(event); } } : registered;
      return <FormField key={field.key} {...shared}><InputFrame autoComplete={field.autoComplete ?? (field.as === "email" ? "email" : undefined)} data-testid={id} type="text" {...look} {...box} /></FormField>;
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
            {offersNoChoice(inForce, field.key, (values as FieldValues)[field.key]) ? <option value="">{field.noChoice ?? displayString('page.shared.formNoChoice')}</option> : null}
            {field.options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </Select>
        </FormField>
      );
    }
    if (field.kind === "number") {
      return (
        <FormField key={field.key} {...shared}>
          {/* A text box the form reads as a number: a number box changes its value under a scroll. The numeric keyboard has no minus key, so it is asked for only where the API takes nothing below zero. */}
          <Input autoComplete="off" data-testid={id} inputMode={takes(inForce, field.key, -1) || (field.min !== undefined && field.min < 0) ? "text" : "decimal"} type="text" {...form.register(name, { setValueAs: numberTyped })} />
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
              key={field.locked === undefined ? "open" : "locked"}
              {...(field.locked === undefined ? form.register(name) : { checked: answeredNow[field.key] === true, readOnly: true })}
            />
            <Text variant="strong">{field.label}</Text>
          </label>
          {(field.locked ?? field.helperText) === undefined ? null : <Text id={`${id}-helper`} tone="muted" variant="caption">{field.locked ?? field.helperText}</Text>}
          {error === undefined ? null : <Text id={`${id}-error`} tone="danger" variant="caption">{error}</Text>}
        </div>
      );
    }
    return <FormField key={field.key} {...shared}><Textarea data-testid={id} {...form.register(name)} /></FormField>;
  };
  /** The field at `index`, or two dates and times in a row side by side on a computer: a start and its end. */
  const drawAt = (fieldsInOrder: readonly (FormFieldEntry | FormSectionEntry)[], index: number) => {
    const field = fieldsInOrder[index];
    if (field.kind === "section") return null;
    if (field.kind !== "dateTime") return drawField(field);
    let first = index;
    while (first > 0 && fieldsInOrder[first - 1].kind === "dateTime") first -= 1;
    // The second of a pair is drawn with its first.
    if ((index - first) % 2 === 1) return null;
    const next = fieldsInOrder.at(index + 1);
    return next?.kind === "dateTime" ? <div className="grid gap-4 sm:grid-cols-2" key={field.key}>{drawField(field)}{drawField(next)}</div> : drawField(field);
  };

  return {
    isChanged,
    actionLabel,
    canSave: actionLabel !== undefined || isChanged,
    hasParts: entries.some((entry) => entry.kind === "section"),
    isBusy: save.isPending,
    isHeld: group.isWaitedOn && !save.isPending,
    leave,
    holdKeyboard: () => afterQuestion(holdKeyboard),
    focusFirstField,
    submit,
    message: (
      // Always there, so it can take the keyboard the moment a refusal fills it.
      <div className="rounded-lg focus-ring" data-testid={`${testId}-message`} ref={message} tabIndex={-1}>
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
        {entries.map((entry, index) => {
          if (entry.kind !== "section") return drawAt(entries, index);
          // Every field of the part is hidden for these values: there is no part.
          if (entry.fields.every((field) => field.kind !== "icon" && field.hidden === true)) return null;
          return (
            <FormSection help={entry.help} key={entry.title} step={entry.step} testId={`${testId}-part-${String(index + 1)}`} title={entry.title}>
              <div className="space-y-4">{entry.fields.map((_field, place) => drawAt(entry.fields, place))}</div>
            </FormSection>
          );
        })}
      </fieldset>
    ),
    checkButton: check === undefined ? null : (
      <CheckButton data-testid={`${testId}-check`} isWaiting={save.isPending} label={check.label} onClick={() => void checkAndOpen()} refusal={check.refusal ?? null} />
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
