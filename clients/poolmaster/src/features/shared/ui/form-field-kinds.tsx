import { displayString } from '@poolmaster/contract/display-strings';
import { Lock, X } from "lucide-react";
import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ChoiceCard, ChoiceCardText } from "./choice-card";
import { addressesIn } from "./email-addresses";
import { cn } from "./class-names";
import { Checkbox, Input } from "./form-field";
import { Icon } from "./icon";
import type { StatedRefusal } from "./refusal";
import { SegmentedControl } from "./tabs";
import { Text } from "./text";

/**
 * What the form's group kinds draw (`form.tsx`): a choice, a set of ticks, many emails, a few numbers, and a
 * value that cannot change. Used by the form engine only. A screen names a kind through a frame's
 * `fields` and never draws one of these.
 */

/** What `FormField` hands the control it wraps. */
type FieldLink = { "aria-describedby"?: string; "aria-invalid"?: boolean; id?: string };

export type ChoiceOption = {
  value: string;
  label: string;
  /** One line under the label, on the cards look. */
  description?: string;
  /** Why the API says it cannot be chosen now. It stays visible and says so. */
  refusal?: StatedRefusal | null;
  picture?: ReactNode;
};

/** One of a few, all visible: a row of segments, or a card each where an option needs a line or a picture. */
export function FormChoice({ label, look, onChange, options, testId, value, ...link }: FieldLink & {
  label: string;
  look: "compact" | "cards";
  onChange: (value: string) => void;
  options: readonly ChoiceOption[];
  testId: string;
  value: string;
}) {
  if (look === "cards") {
    return (
      <div aria-label={label} className="grid gap-2" role="radiogroup" {...link}>
        {options.map((option) => (
          <ChoiceCard isSelected={option.value === value} key={option.value} onSelect={() => onChange(option.value)} refusal={option.refusal} testId={`${testId}-${option.value}`}>
            {option.picture}
            <ChoiceCardText description={option.description} label={option.label} />
          </ChoiceCard>
        ))}
      </div>
    );
  }
  return (
    <SegmentedControl
      aria-label={label}
      onChange={onChange}
      options={options.map((option) => ({ label: option.label, refusal: option.refusal, testId: `${testId}-${option.value}`, value: option.value }))}
      value={value}
      {...link}
    />
  );
}

export type CheckOption = {
  value: string;
  label: string;
  /** Why this tick cannot change, as the API gave it. */
  locked?: string;
};

/** Any number of a list, a tick each. */
export function FormChecks({ label, onChange, options, testId, value, ...link }: FieldLink & {
  label: string;
  onChange: (value: string[]) => void;
  options: readonly CheckOption[];
  testId: string;
  value: readonly string[];
}) {
  return (
    <div aria-label={label} className="grid gap-1" role="group" {...link}>
      {options.map((option) => {
        const id = `${testId}-${option.value}`;
        return (
          <div key={option.value}>
            <label className="flex min-h-11 items-center gap-3 sm:min-h-8" htmlFor={id}>
              <Checkbox
                aria-describedby={option.locked === undefined ? undefined : `${id}-locked`}
                checked={value.includes(option.value)}
                data-testid={id}
                disabled={option.locked !== undefined}
                id={id}
                // Kept in the options' order, so the same ticks always send the same list.
                onChange={(event) => onChange(options.map((each) => each.value).filter((each) => (each === option.value ? event.target.checked : value.includes(each))))}
              />
              <Text>{option.label}</Text>
            </label>
            {option.locked === undefined ? null : <div className="pl-9 sm:pl-7"><Text id={`${id}-locked`} tone="muted" variant="caption">{option.locked}</Text></div>}
          </div>
        );
      })}
    </div>
  );
}

/**
 * Many email addresses in one box. A comma, a space or Enter turns what was typed into an item,
 * and a pasted list becomes an item each; the split is on the text, so it works whatever key a
 * keyboard reports. What is still in the box is already the list's last value, so it counts as a
 * change and goes with the save: nothing is added on leaving the box, which would move the
 * button under the press. Which addresses are wrong is the API's check, marked after Save.
 */
export function FormEmails({ label, notValid, onChange, testId, value, ...link }: FieldLink & {
  label: string;
  /** The addresses the API's check refused. */
  notValid: readonly string[];
  onChange: (value: string[]) => void;
  testId: string;
  value: readonly string[];
}) {
  const [typed, setTyped] = useState("");
  const box = useRef<HTMLInputElement>(null);
  const removes = useRef<Record<string, HTMLButtonElement | null>>({});
  const inBox = typed.trim();
  // The list's last value is the text in the box, while there is any.
  const items = inBox !== "" && value.at(-1) === inBox ? value.slice(0, -1) : value;
  const withNew = (found: readonly string[]) => {
    const known = new Set(items.map((address) => address.toLowerCase()));
    return [...items, ...found.filter((address) => !known.has(address.toLowerCase()) && known.add(address.toLowerCase()))];
  };
  const onTyped = (text: string) => {
    if (/[\s,;]/.test(text.trim()) || /[\s,;]$/.test(text)) {
      setTyped("");
      onChange(withNew(addressesIn(text)));
      return;
    }
    setTyped(text);
    onChange(text.trim() === "" ? [...items] : [...items, text.trim()]);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" && inBox !== "") {
      // Enter here finishes the address; it saves the form only from an empty box.
      event.preventDefault();
      setTyped("");
      onChange(withNew([inBox]));
    } else if (event.key === "Backspace" && typed === "" && items.length > 0) {
      onChange(items.slice(0, -1));
    }
  };
  const remove = (address: string) => {
    // The keyboard stays in the field: on the next item's button, or on the box after the last.
    const next = items.at(items.indexOf(address) + 1);
    (next === undefined ? box.current : removes.current[next])?.focus();
    onChange([...items.filter((each) => each !== address), ...(inBox === "" ? [] : [inBox])]);
  };
  return (
    <div className="space-y-2">
      {items.length === 0 ? null : (
        <ul aria-label={label} className="m-0 flex list-none flex-wrap gap-1.5 p-0" data-testid={`${testId}-items`}>
          {items.map((address) => {
            const isWrong = notValid.includes(address);
            return (
              <li
                className={cn("inline-flex max-w-full items-center gap-1 rounded-full border py-0.5 pl-3 pr-1 text-sm", isWrong ? "border-danger text-danger" : "border-border text-foreground")}
                data-not-valid={isWrong || undefined}
                key={address}
              >
                <span className="truncate">{address}</span>
                {isWrong ? <span className="sr-only">{displayString('page.shared.formItemNotValid')}</span> : null}
                <button
                  aria-label={displayString('page.shared.formRemoveItem', { item: address })}
                  // Drawn small; on a phone its press target reaches 44px without moving the items apart.
                  className="relative grid size-6 shrink-0 place-items-center rounded-full after:absolute after:-inset-2.5 hover:bg-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:after:inset-0"
                  onClick={() => remove(address)}
                  ref={(button) => {
                    removes.current[address] = button;
                  }}
                  type="button"
                >
                  <X aria-hidden size={14} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <Input
        autoCapitalize="none"
        autoComplete="off"
        autoCorrect="off"
        data-testid={testId}
        inputMode="email"
        onChange={(event) => onTyped(event.target.value)}
        onKeyDown={onKeyDown}
        onPaste={(event) => {
          // A one-line box drops a pasted list's line ends, which would join two addresses: read the list itself.
          const pasted = event.clipboardData.getData("text");
          if (!/[\r\n]/.test(pasted)) return;
          event.preventDefault();
          onTyped(`${typed} ${pasted} `);
        }}
        ref={box}
        spellCheck={false}
        type="text"
        value={typed}
        {...link}
      />
    </div>
  );
}

/** What was typed as the list it means: an item between each comma, a whole or decimal number as itself and anything else as its text, for the schema to refuse. */
function numbersIn(text: string): (number | string)[] {
  return text.split(",").map((item) => item.trim()).filter((item) => item !== "").map((item) => (Number.isFinite(Number(item)) ? Number(item) : item));
}

/**
 * A few whole numbers in one box, separated by commas. The text stays as typed: spaces and a comma
 * at the end change nothing. The keyboard is the ordinary one, since a phone's number keyboard may
 * have no comma. Which numbers are allowed is the API's check, said after Save.
 */
export function FormNumbers({ onChange, testId, value, ...link }: FieldLink & { onChange: (value: (number | string)[]) => void; testId: string; value: readonly string[] }) {
  const [typed, setTyped] = useState(value.join(", "));
  return (
    <Input
      autoComplete="off"
      data-testid={testId}
      inputMode="text"
      onChange={(event) => {
        setTyped(event.target.value);
        onChange(numbersIn(event.target.value));
      }}
      type="text"
      value={typed}
      {...link}
    />
  );
}

/** A value the API says cannot change: shown as fixed text behind a lock. Why is the line under it. */
export function LockedValue({ testId, value, ...link }: FieldLink & { testId: string; value: string }) {
  return (
    <div className="flex min-h-10 items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2" data-testid={testId} {...link}>
      <Icon icon={Lock} size={14} tone="default" />
      <span className="sr-only">{displayString('page.shared.formLocked')}</span>
      <Text>{value}</Text>
    </div>
  );
}
