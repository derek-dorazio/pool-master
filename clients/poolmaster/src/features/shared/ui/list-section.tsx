import { List, type ListProps } from "./list-page";
import { SectionCard } from "./section-card";
import { useListCreate, type ListCreate } from "./use-list-create";

type ListSectionProps<TRow extends { id: string }> = ListProps<TRow> & {
  /** What the list is for making: its one Create button, in the title bar. */
  create?: ListCreate;
  /** The title's (i), for what is not on the list or why. */
  help?: string;
  title: string;
};

/**
 * The same list as `ListPage`, as one section of a page: its title and Create in the title bar,
 * the grid under it. Two on one page take different `urlKey`s.
 *
 * Use it for: a list that can grow and stands beside other sections (a league's invites under its
 * join link).
 *
 * Do not use it for: a page that is the list (`ListPage`); a short list that is not searched or
 * sorted (`SectionCard` rows, or `SimpleTable`).
 */
export function ListSection<TRow extends { id: string }>({ create, help, title, ...list }: ListSectionProps<TRow>) {
  const making = useListCreate(create, list.testId);
  return (
    <SectionCard bare help={help} testId={list.testId} title={title} trailing={making.actions}>
      <List {...list} />
      {making.dialog}
    </SectionCard>
  );
}
