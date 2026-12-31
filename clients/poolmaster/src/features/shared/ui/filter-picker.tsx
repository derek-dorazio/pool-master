import { displayString } from '@poolmaster/contract/display-strings';
import { ChevronDown } from "lucide-react";
import { useId } from "react";
import { useNavigate } from "react-router";
import { SelectFrame } from "./form-field";
import { IconFrame } from "./icon";
import { useAddressChoice } from "./use-address-choice";

/** One choice a filter picker offers. */
export type FilterPickerOption = {
  label: string;
  value: string;
  /** Shown as the current value but not offered in the list (a value the choices leave out). */
  hidden?: boolean;
  /** Words after the name, such as "used this year": what a `ChoiceList` line draws as a tick. */
  mark?: string;
};

/** A choice that goes to an address, marked by the page while it is the one shown. */
export type FilterPickerLink = { isChosen: boolean; label: string; mark?: string; to: string };

/** A run of choices under a name, such as a sport's leagues under the sport. */
export type FilterPickerGroup<TOption = FilterPickerOption> = { label: string; options: readonly TOption[] };

type FilterPickerBase = { label: string; testId?: string };

/** The picker keeps its choice in the address, under `param`; the first choice is the default. */
type FilterPickerInAddressProps = FilterPickerBase & {
  onChange?: never;
  options: readonly (FilterPickerOption | FilterPickerGroup)[];
  param: string;
  value?: never;
};

/** Each choice is a link of its own, for a choice the page keeps in more than one parameter. */
type FilterPickerOfLinksProps = FilterPickerBase & {
  onChange?: never;
  /** Runs as a choice is followed, before the page shows it. */
  onPick?: () => void;
  options: readonly (FilterPickerLink | FilterPickerGroup<FilterPickerLink>)[];
  param?: never;
  value?: never;
};

/** The page holds the choice and is handed the new one. */
type FilterPickerHeldProps = FilterPickerBase & {
  onChange: (value: string) => void;
  options: readonly (FilterPickerOption | FilterPickerGroup)[];
  param?: never;
  /** The value being shown; it must be among `options` (a `hidden` one shows without being offered). */
  value: string;
};

export type FilterPickerProps = FilterPickerHeldProps | FilterPickerInAddressProps | FilterPickerOfLinksProps;

/**
 * The one filter picker: one box holding a quiet label, the chosen value in bold and a down
 * arrow, gold-edged while it has the focus. It is for a filter that changes what a whole page or
 * section shows, such as a season or a sport. On a page it goes in the header's
 * `tabsEnd`; inside a section, at the end of the section's title row.
 *
 * It takes one of three forms: `param` keeps the choice in the address by itself; options with a
 * `to` each go to their own address; `value` with `onChange` leaves the choice to the page.
 *
 * Choices may come in named groups. A group may start with its own "All" line, a short pinned
 * group ("Your leagues") goes first, and one choice may stand in two groups: it shows as chosen
 * once, where it is listed first.
 *
 * - Where it goes: a filter that changes every tab or the whole page goes in the header's
 *   `tabsEnd`; one that narrows a grid's chosen view goes in its `viewFilter`; else at the end of
 *   its section's title row. On a phone it stands in for a side column of sports and leagues
 *   (`ChoiceList`).
 * - Props that matter: `label`, `options` (flat, or in named groups), and one of three ways to
 *   choose: `param`, and the picker keeps the choice in the page's address; options with `to` and
 *   `isChosen`, and it goes to the choice's link (`onPick` for what else happens then); or `value`
 *   with `onChange`. An option's `mark` is a fact written as words after its name.
 */
export function FilterPicker(props: FilterPickerProps) {
  if (props.param !== undefined) {
    return <PickerInAddress {...props} />;
  }
  return props.onChange === undefined ? <PickerOfLinks {...props} /> : <PickerBox {...props} />;
}

function flatten<TOption extends object>(options: readonly (TOption | FilterPickerGroup<TOption>)[]): TOption[] {
  return options.flatMap((option) => ("options" in option ? option.options : [option]));
}

function PickerInAddress({ options, param, ...rest }: FilterPickerInAddressProps) {
  const [chosen, choose] = useAddressChoice(param, flatten(options).map((option) => option.value));
  return <PickerBox {...rest} onChange={choose} options={options} value={chosen ?? ""} />;
}

function PickerOfLinks({ onPick, options, ...rest }: FilterPickerOfLinksProps) {
  const navigate = useNavigate();
  // The list's own value for a choice is the link it follows; which is chosen is the page's answer.
  const asOption = ({ label, mark, to }: FilterPickerLink): FilterPickerOption => ({ label, mark, value: to });
  const chosen = flatten(options).find((option) => option.isChosen);
  return (
    <PickerBox
      {...rest}
      onChange={(to) => {
        onPick?.();
        void navigate(to, { replace: true });
      }}
      options={options.map((option) => ("options" in option ? { label: option.label, options: option.options.map(asOption) } : asOption(option)))}
      value={chosen?.to ?? ""}
    />
  );
}

function PickerOption({ option }: { option: FilterPickerOption }) {
  return (
    <option hidden={option.hidden} value={option.value}>
      {option.mark === undefined ? option.label : displayString('page.shared.filterPickerMarked', { label: option.label, mark: option.mark })}
    </option>
  );
}

function PickerBox({ label, onChange, options, testId, value }: Omit<FilterPickerHeldProps, "param">) {
  const id = useId();
  return (
    <div className="relative inline-flex max-w-full items-center rounded-md border border-border bg-card text-sm text-muted-foreground transition focus-within:border-primary focus-within:ring-2 focus-within:ring-ring hover:border-foreground/50 focus-within:hover:border-primary">
      <label className="shrink-0 pl-3" htmlFor={id}>{label}</label>
      <SelectFrame
        className="h-9 w-auto min-w-0 max-w-[16rem] cursor-pointer max-sm:max-w-none appearance-none truncate rounded-md border-0 bg-transparent py-0 pl-2 pr-9 font-semibold max-sm:h-11"
        data-testid={testId}
        id={id}
        onChange={(event) => onChange(event.target.value)}
        value={value}
      >
        {options.map((option) => ("options" in option ? (
          <optgroup key={option.label} label={option.label}>
            {option.options.map((choice) => <PickerOption key={choice.value} option={choice} />)}
          </optgroup>
        ) : (
          <PickerOption key={option.value} option={option} />
        )))}
      </SelectFrame>
      <IconFrame className="pointer-events-none absolute right-3 h-4 w-4" icon={ChevronDown} tone="default" />
    </div>
  );
}
