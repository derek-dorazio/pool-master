/**
 * The automatic Sweepstakes draw's window (#2700, #3078): the draw is due from its contest's lock,
 * and stays due this long after it, so a draw whose first try fails (a field short of golfers) is
 * tried again by each minute's sweep, and then no more. By then the go-live job has made the contest
 * ACTIVE, which the commissioner's draw refuses (CONTEST_DRAW_NOT_OPEN), so a contest still undrawn
 * after it stays undealt; a field the draw cannot deal raises SWEEPSTAKES_CANNOT_DRAW.
 */
export const AUTO_DRAW_WINDOW_MS = 5 * 60 * 1000;
