/**
 * How a button that waits for another piece's write says so: off to a screen reader and in look,
 * still in the tab order, and without the busy mark, since the work under way is not its own.
 * For the two shared pieces that hold a button: `Button` given its write, and a form frame's
 * main button.
 */
export const HELD = { "aria-disabled": true, "data-held": true } as const;
