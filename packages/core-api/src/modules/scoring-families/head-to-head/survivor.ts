/**
 * Survivor (#719, the #599 knockout plan §5.5): one entry's season of weekly picks,
 * read in week order. A "week" is one round of one of the contest's events: a regular-season week
 * is an event of one round, and a playoff bracket's rounds are each a week of their own (#785), so
 * a playoff survivor pool picks one team per round. The pure rules, all here:
 *
 * - **Each week** the entry picks one team to win. It survives the week when that team wins, and
 *   when its game is cancelled, or its pick is voided because the game was postponed or moved to
 *   another week (#2016): the entry did nothing wrong.
 * - **It loses a life** with a loss, a tie (no winner, as in pick'em), or a week that started with
 *   no submitted pick, and **it is out** when that was its last (#1754): a contest gives each
 *   entry one life, or two. A week that costs a life the entry keeps playing with is LIFE_LOST.
 *   Once out it plays no later week, whatever it picked there. A playoff round that starts with
 *   no pick costs a life too, as does running out of unused teams.
 * - **Each team once:** a team picked in a week the entry submitted (a voided pick's team aside) is used for the rest of the
 *   season, by its participant, since each week has its own field rows. When the contest lets
 *   teams be picked again once every team is used (#787), the season runs in cycles: each team
 *   once a cycle, and a cycle ends when the entry has used every team (`survivorTeamsUsedInCycle`).
 * - **A settled week is not worked out again** (#4052): how it went and why were saved when it
 *   settled, and the run reads them. The run works out only the weeks still open: one under way, or
 *   one waiting on a postponed game while later weeks have settled. Each week that cost a life,
 *   saved or open, counts one, so the entry is out where its last life goes.
 * - **A settled week with nothing saved** is one the entry was already out for, or one it let pass:
 *   an entry has no standing until it first submits a week, so the weeks settled before then hold
 *   no row for it, and each costs a life as any week with no pick does.
 * - **A settled week with nothing saved for an entry that submitted it and is still in** stays
 *   undecided until it is settled again. Either the entry was out when it settled, by a week still
 *   open then: it is settled again once that week settles or is cancelled. Or its pick's game had
 *   no result when a root admin completed the week by hand: a Re-settle decides it.
 * - **The score** is the weeks survived: entries out in the same week tie, and entries still
 *   standing at the end with the same lives left share the win.
 * - **It ends** with the week that leaves one entry in, or none (#4625, `survivorSeasonEnd`), else
 *   with its last week. Once ended it does not start again.
 */
import { MatchStatus, PickOutcome, SurvivorWeekCause, SurvivorWeekOutcome, winnerParticipantId, type PredictionVoid, type SettledPick, type SportEventRoundMatchStructure } from '@poolmaster/shared/domain';
import type { EntrySettledSurvivorWeek } from '@poolmaster/shared/db';

/** How a settled week went for the entry, and why, as its settle saved it. */
export type SurvivorSavedWeek = Pick<EntrySettledSurvivorWeek, 'outcome' | 'cause'>;

/** One week of the entry's season, as its read sees it. */
export interface SurvivorWeek {
  /** The covered slot the week is (#2016): a regular-season week, or one round of a playoff. */
  contestSeasonSlotId: string;
  sportEventId: string;
  /** Whether the week's first game has kicked off: a week not started decides nothing yet. */
  started: boolean;
  /** The week was cancelled: it counts for nothing, so nobody is out for it. */
  cancelled: boolean;
  /** Whether the entry submitted the week: each week, a playoff's rounds included, is submitted on its own slot (18.A0). */
  submitted: boolean;
  /** Whether the week has settled: how it went is in `saved`, never worked out from games. */
  settled: boolean;
  /** What a settled week saved for the entry; null for an entry already out, or that had submitted no week when it settled, and for a week not settled. */
  saved: SurvivorSavedWeek | null;
  /** An open week's games, cancelled ones included: a pick on a cancelled game survives. None for a settled week, or one not started. */
  games: readonly SportEventRoundMatchStructure[];
  /** The entry's pick in the week, when it has one: the game, the team's field row, whether it was voided, and its saved result. */
  pick: SurvivorPick | null;
  /** The picked team's participant, which "each team once" is checked on; null for a voided pick, whose team is not used up. */
  pickedParticipantId: string | null;
}

/** The entry's outcome for one week, or null for a week it no longer plays or that decides nothing. */
export interface SurvivorWeekResult {
  /** The covered slot the week is (#2016). */
  contestSeasonSlotId: string;
  outcome: SurvivorWeekOutcome | null;
  /** What decided the week (#3969): its pick, or no pick submitted; null where `outcome` is. */
  cause: SurvivorWeekCause | null;
  /** How the week's pick stands: its saved result in a settled week, else `survivorPickResult`; null with no pick, or a voided one, or where `outcome` is null. */
  pickResult: PickOutcome | null;
  /** The lives the entry had lost by the end of the week, this week's included. */
  livesLost: number;
}

export interface SurvivorRun {
  weeks: SurvivorWeekResult[];
  /** The index in `weeks` of the week that put the entry out; null while it is still standing. */
  eliminatedAt: number | null;
  /** The covered slot of the week that put the entry out (#2634); null while it is still standing. */
  eliminatedInSlotId: string | null;
  /** How many weeks the entry survived: its score. */
  weeksSurvived: number;
  /** The weeks that cost the entry a life, the one that put it out included. */
  livesLost: number;
  /** The lives the entry has left: 0 once it is out. */
  livesLeft: number;
  /** The participants the entry picked in the weeks it submitted, before it went out. */
  usedParticipantIds: Set<string>;
  /**
   * The covered slot of the first settled week whose saved result a cancelled week before it has
   * undone (#4052): the entry was out, or a life down, by the week since cancelled. The contest's
   * next settle settles the weeks again from there. Null when every saved result holds. With any
   * week cancelled before it, a week completed by hand with this entry's pick undecided is named
   * too, so each later settle saves it again until the pick's game has a result.
   */
  settleAgainFromSlotId: string | null;
}

/** A survivor pick as its week's outcome reads it; `settled` is what the week's settle saved on it. */
export type SurvivorPick = {
  sportEventRoundMatchId: string;
  sportEventParticipantId: string;
  void: PredictionVoid | null;
  settled: Pick<SettledPick, 'result'> | null;
};

/**
 * How a submitted pick stands against its game, as a pick (#3969): CORRECT when its team won,
 * BUSTED when it lost or tied, PUSH when its game was cancelled or is no longer in the week (it
 * neither won nor lost), PENDING until its game is played. Null for a voided pick, which counts
 * for nothing (#2016). Settlement saves it as the pick's result; don't use for: a settled week
 * (read the pick's saved result), or the week's outcome (`survivorRun`).
 */
export function survivorPickResult(games: readonly SportEventRoundMatchStructure[], pick: SurvivorPick): PickOutcome | null {
  if (pick.void !== null) return null;
  const game = games.find((candidate) => candidate.id === pick.sportEventRoundMatchId);
  if (!game || game.status === MatchStatus.CANCELLED) return PickOutcome.PUSH;
  if (game.status !== MatchStatus.COMPLETED) return PickOutcome.PENDING;
  return winnerParticipantId(game) === pick.sportEventParticipantId ? PickOutcome.CORRECT : PickOutcome.BUSTED;
}

/** How a submitted pick decides its week, from how the pick stands (`survivorPickResult`). */
function weekOutcomeOfPick(result: PickOutcome | null): SurvivorWeekOutcome {
  switch (result) {
    // A voided pick (its game postponed or moved away, #2016), a cancelled game, or a game no
    // longer in the week: the entry has nothing to lose.
    case null:
    case PickOutcome.PUSH:
    case PickOutcome.CORRECT:
      return SurvivorWeekOutcome.SURVIVED;
    case PickOutcome.PENDING:
      return SurvivorWeekOutcome.PENDING;
    case PickOutcome.BUSTED:
      return SurvivorWeekOutcome.ELIMINATED;
  }
}

/** The entry's season so far, its weeks in week order, with the contest's `lives` (`survivorLivesOf`): settled weeks as they were saved, open ones worked out. */
export function survivorRun(weeks: readonly SurvivorWeek[], lives: number): SurvivorRun {
  const results: SurvivorWeekResult[] = [];
  const usedParticipantIds = new Set<string>();
  let eliminatedAt: number | null = null;
  let eliminatedInSlotId: string | null = null;
  let weeksSurvived = 0;
  let livesLost = 0;
  let settleAgainFromSlotId: string | null = null;
  /** Whether a week before this one was cancelled, so it may have undone what this one saved. */
  let earlierWeekCancelled = false;
  for (const week of weeks) {
    if (week.cancelled) earlierWeekCancelled = true;
    if (eliminatedAt !== null || week.cancelled) {
      results.push({ contestSeasonSlotId: week.contestSeasonSlotId, outcome: null, cause: null, pickResult: null, livesLost });
      continue;
    }
    if (week.submitted && week.pickedParticipantId !== null) {
      usedParticipantIds.add(week.pickedParticipantId);
    }
    let outcome: SurvivorWeekOutcome | null;
    let cause: SurvivorWeekCause | null = null;
    let pickResult: PickOutcome | null = null;
    if (week.saved !== null) {
      ({ outcome, cause } = week.saved);
      pickResult = week.pick?.settled?.result ?? null;
    } else if (week.settled && week.submitted) {
      // Undecided for the entry when the week settled, or settled with the entry out by a week since undone.
      outcome = SurvivorWeekOutcome.PENDING;
    } else if (!week.started) {
      outcome = null;
    } else if (!week.submitted || week.pick === null) {
      outcome = SurvivorWeekOutcome.ELIMINATED;
      cause = SurvivorWeekCause.NO_PICK;
    } else {
      pickResult = survivorPickResult(week.games, week.pick);
      outcome = weekOutcomeOfPick(pickResult);
      cause = SurvivorWeekCause.PICK;
    }
    if (outcome === SurvivorWeekOutcome.SURVIVED) weeksSurvived += 1;
    if (outcome === SurvivorWeekOutcome.ELIMINATED || outcome === SurvivorWeekOutcome.LIFE_LOST) {
      livesLost += 1;
      if (livesLost < lives) {
        outcome = SurvivorWeekOutcome.LIFE_LOST;
      } else {
        outcome = SurvivorWeekOutcome.ELIMINATED;
        eliminatedAt = results.length;
        eliminatedInSlotId = week.contestSeasonSlotId;
      }
    }
    // A settled week saved nothing where the entry is back in, or saved the entry out where the week now costs it one life of two.
    if (week.settled && earlierWeekCancelled && settleAgainFromSlotId === null && (outcome === SurvivorWeekOutcome.PENDING || (week.saved !== null && week.saved.outcome !== outcome))) {
      settleAgainFromSlotId = week.contestSeasonSlotId;
    }
    results.push({ contestSeasonSlotId: week.contestSeasonSlotId, outcome, cause, pickResult, livesLost });
  }
  return { weeks: results, eliminatedAt, eliminatedInSlotId, weeksSurvived, livesLost, livesLeft: Math.max(lives - livesLost, 0), usedParticipantIds, settleAgainFromSlotId };
}

/** A covered slot of the season as its end is judged: DECIDED once it has settled, SKIPPED where it counts for nothing (cancelled, or played by no event), OPEN until then. */
export interface SurvivorSeasonSlot {
  contestSeasonSlotId: string;
  state: 'DECIDED' | 'SKIPPED' | 'OPEN';
}

/**
 * The covered slot a survivor season is over on before its last (#4625): the first week with at most
 * one entry left after it. With one left it wins; with none, those who went out that week share
 * first, as the season's ranking already has it. Null while two or more are left, and for a season
 * that runs to its last week.
 *
 * It goes no further than the first open week, one waiting on a postponed game included, nor past
 * a week an entry's pick is still undecided in: who is left is not known there. It never answers a week before `settledThroughSlotId`, the
 * last one the contest has already settled: those weeks were played. An entry that never submitted
 * (`neverSubmitted`, how many) has lost a life each week, and is left while it has one.
 *
 * Called by: settlement alone, which saves it as it completes the contest. Every other reader reads
 * what was saved (`slotsPlayed`).
 */
export function survivorSeasonEnd(
  slots: readonly SurvivorSeasonSlot[],
  runs: readonly Pick<SurvivorRun, 'weeks' | 'eliminatedInSlotId'>[],
  { lives, neverSubmitted, settledThroughSlotId }: { lives: number; neverSubmitted: number; settledThroughSlotId: string | null },
): string | null {
  const placeOf = new Map(slots.map((slot, index) => [slot.contestSeasonSlotId, index]));
  const outAt = runs.map(({ eliminatedInSlotId }) => (eliminatedInSlotId === null ? slots.length : placeOf.get(eliminatedInSlotId) ?? slots.length));
  const earliest = settledThroughSlotId === null ? 0 : placeOf.get(settledThroughSlotId) ?? 0;
  const lastPlayed = slots.reduce((last, slot, index) => (slot.state === 'SKIPPED' ? last : index), 0);
  let weeksDecided = 0;
  // The weeks before the last one played: ending on that one is no early end.
  for (const [index, { contestSeasonSlotId, state }] of slots.slice(0, lastPlayed).entries()) {
    if (state === 'OPEN') return null;
    if (state === 'SKIPPED') continue;
    weeksDecided += 1;
    const undecided = runs.some((run) => run.weeks.some((week) => week.contestSeasonSlotId === contestSeasonSlotId && week.outcome === SurvivorWeekOutcome.PENDING));
    if (undecided) return null;
    if (index < earliest) continue;
    const left = outAt.filter((place) => place > index).length + (weeksDecided < lives ? neverSubmitted : 0);
    if (left <= 1) return contestSeasonSlotId;
  }
  return null;
}

/**
 * The teams an entry has used, by participant, around one of its weeks: what that week's pick may
 * not repeat (#787). `picks` holds each week's picked participant in week order, null for a week
 * with none that counts (not submitted, or cancelled); the week at `weekIndex` is the one being
 * picked, and its own pick is left out. With `teamCount` null each team is used once all season,
 * so every other week's pick counts. Otherwise the weeks run in cycles, the week being picked
 * taking one place in its cycle: a cycle ends once it holds `teamCount` teams, and only the picks
 * of the week's own cycle, before it or picked ahead after it, count. Each used team maps to the
 * index of the week it was picked in, so the pick screen can say when (#1757).
 */
export function survivorTeamsUsedInCycle(
  picks: readonly (string | null)[],
  weekIndex: number,
  teamCount: number | null,
): Map<string, number> {
  if (teamCount === null) {
    return new Map(picks.flatMap((pick, index) => (index !== weekIndex && pick !== null ? [[pick, index] as const] : [])));
  }
  let cycle = new Map<string, number>();
  let holdsWeek = false;
  for (const [index, pick] of picks.entries()) {
    if (index === weekIndex) {
      holdsWeek = true;
    } else if (pick !== null) {
      cycle.set(pick, index);
    } else {
      continue;
    }
    if (cycle.size + (holdsWeek ? 1 : 0) >= teamCount) {
      if (holdsWeek) return cycle;
      cycle = new Map<string, number>();
    }
  }
  return cycle;
}
