import { fireEvent, within } from '@testing-library/react';

/** Chooses a line of a drop-down by the words it shows, the first where a league is listed in two groups. */
export function chooseOption(select: HTMLElement, name: string) {
  const [option] = within(select).getAllByRole<HTMLOptionElement>('option', { name });
  fireEvent.change(select, { target: { value: option.value } });
}
