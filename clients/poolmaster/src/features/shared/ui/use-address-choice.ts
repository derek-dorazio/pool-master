import { useSearchParams } from "react-router";

/**
 * One choice kept in the page's address under a named parameter: the value the address names when
 * it is among `values`, else the first of them, and a way to choose another. The first is the
 * default, so choosing it leaves the parameter out. Every other parameter stays, and a new choice
 * replaces the history entry: the arrow keys choose as they move, so each would otherwise be one
 * more press of Back. Null only when there is nothing to choose from.
 *
 * The one mechanism behind a list's views (`views` on `DataGrid` and `SectionCard`) and a
 * `FilterPicker` given `param`; a page whose read depends on the choice reads it here too.
 */
export function useAddressChoice<TValue extends string>(param: string, values: readonly [TValue, ...TValue[]]): [TValue, (value: string) => void];
export function useAddressChoice<TValue extends string>(param: string, values: readonly TValue[]): [TValue | null, (value: string) => void];
export function useAddressChoice<TValue extends string>(param: string, values: readonly TValue[]): [TValue | null, (value: string) => void] {
  const [searchParams, setSearchParams] = useSearchParams();
  const named = searchParams.get(param);
  const fallback = values.at(0) ?? null;
  const choose = (value: string) => setSearchParams((current) => {
    const params = new URLSearchParams(current);
    if (value === fallback) params.delete(param);
    else params.set(param, value);
    return params;
  }, { replace: true });
  return [values.find((value) => value === named) ?? fallback, choose];
}
