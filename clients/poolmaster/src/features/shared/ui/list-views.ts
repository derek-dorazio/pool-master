import { useAddressChoice } from "./use-address-choice";

/** One of a list's views: which of its rows, or which side of a card's subject, is shown. */
export type ListView<TValue extends string = string> = {
  /** The line in place of the rows when this view holds none; the grid's `emptyMessage` otherwise. */
  empty?: string;
  label: string;
  testId?: string;
  value: TValue;
};

/** Two to four of something: a longer set, or one that comes from data, is a `FilterPicker`. */
export type TwoToFour<TItem> =
  | readonly [TItem, TItem]
  | readonly [TItem, TItem, TItem]
  | readonly [TItem, TItem, TItem, TItem];

/**
 * A list's views as data, which `DataGrid` and `SectionCard` draw as a switch in their own title
 * bar. The first choice is the default. Declare it once, outside the component, and give that one
 * object to the grid or card and, when the page's read depends on the choice, to `useListView`:
 * a second copy could disagree with the first.
 */
export type ListViews<TValue extends string = string, TView extends ListView<TValue> = ListView<TValue>> = {
  choices: TwoToFour<TView>;
  /** The switch's name for a screen reader, such as "Invites to show". */
  label: string;
  /** The address parameter that holds the choice. Two on one page take different names. */
  param: string;
};

/** The view the address has chosen, for a page whose read or columns depend on it. */
export function useListView<TValue extends string>(views: ListViews<TValue>): TValue {
  const [first, ...others] = views.choices;
  const [chosen] = useAddressChoice(views.param, [first.value, ...others.map((view) => view.value)]);
  return chosen;
}
