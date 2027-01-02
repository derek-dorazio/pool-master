import { useSearchParams } from "react-router";
import type { StatedRefusal } from "./refusal";

/**
 * What is chosen while the address names nothing: the first option, nothing until someone chooses,
 * or the one the API names as the default, which gives way to the first when it is not on offer.
 */
export type OpensOn = "first" | "nothing" | { value: string };

/** The option chosen while the address names none, by `opensOn`. */
export function fallbackOf<TValue extends string>(values: readonly TValue[], opensOn: OpensOn): TValue | null {
  if (opensOn === "nothing") return null;
  const named = opensOn === "first" ? undefined : values.find((value) => value === opensOn.value);
  return named ?? values.at(0) ?? null;
}

/** The page's address with one choice changed and every other parameter kept. The default is left out. */
export function addressWith(search: string | URLSearchParams, param: string, value: string, fallback: string | null | undefined): string {
  const params = new URLSearchParams(search);
  if (value === fallback) params.delete(param);
  else params.set(param, value);
  return params.toString();
}

/**
 * One choice kept in the page's address under a named parameter: the value the address names when
 * it is among `values`, else the first of them, and a way to choose another. The first is the
 * default, so choosing it leaves the parameter out. Every other parameter stays, and a new choice
 * replaces the history entry: the arrow keys choose as they move, so each would otherwise be one
 * more press of Back. Null only when there is nothing to choose from, or with `opensOn` `nothing`
 * while the address names none: then no option is the default and every one is written out.
 *
 * The one mechanism behind a list's views (`views` on `DataGrid` and `SectionCard`) and a
 * `FilterPicker` given `param`, and `ChoiceCards`; a page whose read depends on the choice reads it here too.
 */
export function useAddressChoice<TValue extends string>(param: string, values: readonly [TValue, ...TValue[]]): [TValue, (value: string) => void];
export function useAddressChoice<TValue extends string>(param: string, values: readonly TValue[], opensOn?: OpensOn): [TValue | null, (value: string) => void];
export function useAddressChoice<TValue extends string>(param: string, values: readonly TValue[], opensOn: OpensOn = "first"): [TValue | null, (value: string) => void] {
  const [searchParams, setSearchParams] = useSearchParams();
  const named = searchParams.get(param);
  const fallback = fallbackOf(values, opensOn);
  const choose = (value: string) => setSearchParams((current) => addressWith(current, param, value, fallback), { replace: true });
  return [values.find((value) => value === named) ?? fallback, choose];
}

/**
 * The choice `ChoiceCards` shows, for the cards and for the page that draws the rest from it, so
 * the two cannot differ: give both the same `param`, options and `opensOn`. An option the API
 * refuses is never the choice, neither as the first one nor where the address names it.
 */
export function useChosenCard<TValue extends string>(param: string, options: readonly { value: TValue; refusal?: StatedRefusal | null }[], opensOn: OpensOn = "first"): TValue | null {
  const [chosen] = useAddressChoice(param, choosableOf(options), opensOn);
  return chosen;
}

/** The values that can be chosen: those the API does not refuse. */
export function choosableOf<TValue extends string>(options: readonly { value: TValue; refusal?: StatedRefusal | null }[]): TValue[] {
  return options.filter((option) => !option.refusal).map((option) => option.value);
}
