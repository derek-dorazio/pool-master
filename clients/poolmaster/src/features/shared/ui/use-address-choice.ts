import { useSearchParams } from "react-router";

/** What is chosen while the address names nothing: the first option, or nothing until someone chooses. */
export type OpensOn = "first" | "nothing";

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
  const fallback = opensOn === "first" ? values.at(0) ?? null : null;
  const choose = (value: string) => setSearchParams((current) => addressWith(current, param, value, fallback), { replace: true });
  return [values.find((value) => value === named) ?? fallback, choose];
}
