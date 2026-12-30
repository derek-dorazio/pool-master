/**
 * A screen's one primary action as data, for a template that draws it twice: in its place on the
 * page, and in the phone's `StickyActionBar` while that place is out of view.
 */
export type PrimaryAction = {
  disabled: boolean;
  isBusy: boolean;
  label: string;
  onClick: () => void;
  /** The button's test id; the phone bar's copy is this with `-sticky`. */
  testId: string;
};
