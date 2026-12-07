/**
 * The automatic draws' shared timing: how long before its cutoff a contest nobody has drawn is
 * drawn for it. A squares board draws its numbers this long before its game's kickoff (#1760), and
 * a Sweepstakes deals its entries this long before its covered slot starts (#2700), so a draw
 * whose first try fails is tried again by the next minute's sweep before the cutoff.
 */
export const AUTO_DRAW_LEAD_MS = 5 * 60 * 1000;
