import { displayString } from '@poolmaster/contract/display-strings';
import { Lock, X } from "lucide-react";
import { useState, type ClipboardEvent, type KeyboardEvent, type ReactNode } from "react";
import { ChoiceCard, ChoiceCardText } from "./choice-card";
import { cn } from "./class-names";
import { Checkbox, Input } from "./form-field";
import { Icon } from "./icon";
import { SegmentedControl } from "./tabs";
import { Text } from "./text";

/**
 * What the form's group kinds draw (`form.tsx`): a choice, a set of ticks, many emails, and a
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
  /** Why it cannot be chosen, as the API gave it. It stays visible and says so. */
  unavailable?: string;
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
          <ChoiceCard isDisabled={option.unavailable !== undefined} isSelected={option.value === value} key={option.value} onSelect={() => onChange(option.value)} testId={`${testId}-${option.value}`}>
            {option.picture}
            <ChoiceCardText description={option.unavailable ?? option.description} label={option.label} />
          </ChoiceCard>
        ))}
      </div>
    );
  }
  const unavailable = options.filter((option) => option.unavailable !== undefined);
  return (
    <div className="space-y-1">
      <SegmentedControl
        aria-label={label}
        onChange={onChange}
        options={options.map((option) => ({ disabled: option.unavailable !== undefined, label: option.label, testId: `${testId}-${option.value}`, value: option.value }))}
        value={value}
        {...link}
      />
      {unavailable.map((option) => (
        <Text data-testid={`${testId}-${option.value}-unavailable`} key={option.value} tone="muted" variant="caption">
          <Text as="span" size="inherit" tone="inherit" weight="semibold">{option.label}</Text> {option.unavailable}
        </Text>
      ))}
    </div>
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

/** Addresses out of typed or pasted text: split on commas, semicolons, spaces and line ends. */
function addressesIn(text: string): string[] {
  return text.split(/[\s,;]+/).filter((address) => address !== "");
}

/**
 * Many email addresses in one box. A comma, a space, Enter or leaving the box turns what was
 * typed into an item; a pasted list becomes an item each. An address already there is not added
 * twice. Which addresses are wrong is the API's check, marked after Save.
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
  const add = (text: string) => {
    const known = new Set(value.map((address) => address.toLowerCase()));
    const added: string[] = [];
    for (const address of addressesIn(text)) {
      if (known.has(address.toLowerCase())) continue;
      known.add(address.toLowerCase());
      added.push(address);
    }
    if (added.length > 0) onChange([...value, ...added]);
    setTyped("");
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if ((event.key === "Enter" || event.key === "," || event.key === " " || event.key === ";") && typed.trim() !== "") {
      // Enter here finishes the address; it saves the form only from an empty box.
      event.preventDefault();
      add(typed);
    } else if (event.key === "Backspace" && typed === "" && value.length > 0) {
      onChange(value.slice(0, -1));
    }
  };
  const onPaste = (event: ClipboardEvent<HTMLInputElement>) => {
    const pasted = event.clipboardData.getData("text");
    if (addressesIn(pasted).length < 2) return;
    event.preventDefault();
    add(`${typed} ${pasted}`);
  };
  return (
    <div className="space-y-2">
      {value.length === 0 ? null : (
        <ul aria-label={label} className="m-0 flex list-none flex-wrap gap-1.5 p-0" data-testid={`${testId}-items`}>
          {value.map((address) => {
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
                  className="grid size-6 shrink-0 place-items-center rounded-full hover:bg-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => onChange(value.filter((each) => each !== address))}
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
        onBlur={() => add(typed)}
        onChange={(event) => setTyped(event.target.value)}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        spellCheck={false}
        type="text"
        value={typed}
        {...link}
      />
    </div>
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
