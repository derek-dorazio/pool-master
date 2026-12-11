/**
 * The automatic Sweepstakes draw's window (#2700, #3078): the draw is due from its contest's lock,
 * and stays due this long after it, so a draw whose first try fails (a field short of golfers) is
 * tried again by each minute's sweep, and then no more: a contest still undrawn after it is left
 * to the commissioner, as a board the field cannot deal raises SWEEPSTAKES_CANNOT_DRAW for.
 */
export const AUTO_DRAW_WINDOW_MS = 5 * 60 * 1000;
