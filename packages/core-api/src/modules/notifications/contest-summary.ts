/**
 * A contest as its emails describe it (#845): its events, its rules in a sentence, its entry
 * limit and where its picks close. The rules sentence is the one the web app shows, from
 * `formatContestRules`, so an email never words a contest differently from its page.
 */

import type {
  ContestConfigurationRepository,
  SportEventRepository,
  SportLeagueRepository,
} from '@poolmaster/shared/db';
import type { EventGamesReads } from '../events/event-games-reader';
import {
  type ContestWithDraw,
  contestRoundCoverage,
  eventSportDefinition,
  formatContestRules,
  formatEntriesPerTeamSentence,
  ContestType,
  type SportEvent,
  sportVocabulary,
  contestSetChoice,
  picksByTier,
  contestTierCounts,
  isPicksByTierRules,
  type SportEventWithRoundCount,
} from '@poolmaster/shared/domain';
import { displayString } from '@poolmaster/shared/display-strings';
import { contestCutoff, cutoffTiming, type ContestCutoff } from '../contests/entry-window';
import { readCutoffLocks } from '../contests/cutoff-locks';
import { readEventsOnce, readSportLeagueNamesOnce, readTiersOnce } from '../events/event-reads';
import type { SportEventTierService } from '../events/sport-event-tier-service';
import { withScoringOfType } from '../../mappers/contest-management.mapper';

export interface ContestSummaryDeps {
  configurations: Pick<ContestConfigurationRepository, 'findSummarySettingsByContest'>;
  sportEvents: Pick<SportEventRepository, 'findContestEvents'>;
  /** The first event's sport league, for its name. */
  sportLeagues: Pick<SportLeagueRepository, 'findNames'>;
  tiers: Pick<SportEventTierService, 'countTiersOfSet' | 'salaryCaps'>;
}

export interface ContestSummary {
  /** The contest's events, in sequence order. */
  sportEvents: SportEvent[];
  firstEvent: SportEvent;
  /** The first event's sport league's name; '' when it is gone. */
  sportLeagueName: string;
  /** "Pick 1 golfer from each of 6 tiers. The best 4 scores count.", in a recipient's locale (#1962). */
  rules: (locale?: string | null) => string;
  /** "1 entry per member", or "No limit on entries per member", in a recipient's locale. */
  entriesPerMember: (locale?: string | null) => string;
  /** Where the contest's picks close (`contestCutoff`), for an email that says when (`contestClosesAt`). */
  cutoff: ContestCutoff;
}

/**
 * The summary's event reads, each made once however many contests a fan-out summarizes (#1199):
 * the events (`known` ones are not read at all), their sport leagues and tiers. Build it
 * before the fan-out's loop and summarize each contest with it.
 */
export function shareSummaryReads(
  deps: ContestSummaryDeps,
  known: readonly SportEvent[] = [],
): ContestSummaryDeps {
  return {
    configurations: deps.configurations,
    sportEvents: readEventsOnce(deps.sportEvents, known),
    sportLeagues: readSportLeagueNamesOnce(deps.sportLeagues),
    tiers: readTiersOnce(deps.tiers),
  };
}

/** The contest's summary, or null when its configuration or events are gone. */
export async function summarizeContest(deps: ContestSummaryDeps, contest: ContestWithDraw): Promise<ContestSummary | null> {
  const [settings, found] = await Promise.all([
    deps.configurations.findSummarySettingsByContest(contest.id),
    deps.sportEvents.findContestEvents(contest.sportEventIds),
  ]);
  const byId = new Map(found.map((sportEvent) => [sportEvent.id, sportEvent]));
  const sportEvents = contest.sportEventIds
    .map((id) => byId.get(id))
    .filter((sportEvent): sportEvent is SportEvent => sportEvent !== undefined);
  const first = sportEvents.at(0);
  if (!first || settings === null) return null;
  const { rules, scoring, maxEntriesPerSquad } = settings;

  const sportLeagueNames = await deps.sportLeagues.findNames([first.sportLeagueId]);
  const tierCount = picksByTier(rules.contestType)
    // The set the contest picks from: the first slot it covers holding one (#2044, #2030).
    ? await deps.tiers.countTiersOfSet(first.id, contestSetChoice(rules.contestType, contestRoundCoverage(contest).slotDefinitionIds))
    : 0;
  const sportDefinition = eventSportDefinition(first);
  // A budget contest's cap is its first covered slot's pricing (#2050), never its rules'.
  const salaryCap = rules.contestType === ContestType.BUDGET_PICK
    ? (await deps.tiers.salaryCaps([first.id], contestSetChoice(rules.contestType, contestRoundCoverage(contest).slotDefinitionIds))).get(first.id) ?? null
    : null;
  return {
    sportEvents,
    firstEvent: first,
    sportLeagueName: sportLeagueNames.get(first.sportLeagueId) ?? '',
    rules: (locale) => formatContestRules(withScoringOfType(rules, scoring, `Contest ${contest.id}`), contestTierCounts(tierCount, isPicksByTierRules(rules) ? rules.picksPerTier : null), sportVocabulary(sportDefinition, locale).participant, salaryCap, locale),
    entriesPerMember: (locale) => formatEntriesPerTeamSentence(maxEntriesPerSquad, locale),
    cutoff: contestCutoff(rules, contest),
  };
}

/**
 * When the contest's picks close on its first event: the stored lock of the slots it covers there
 * or of a squares contest's Game (#3078), and null while none has a lock yet. Called by the "New
 * contest open" email, the one that says it. A Game's lock is read only for a squares contest.
 *
 * Don't use for: several contests at once (`readCutoffLocks` with `cutoffTiming`, as the draft
 * notices do); a reminder, which knows the window it is about.
 */
export async function contestClosesAt(
  deps: { eventGames: Pick<EventGamesReads, 'gameLocks'> },
  { cutoff, firstEvent }: Pick<ContestSummary, 'cutoff' | 'firstEvent'>,
): Promise<Date | null> {
  return cutoffTiming(cutoff, firstEvent, await readCutoffLocks(deps.eventGames, [cutoff])).startDate;
}

/**
 * How the event plays, as E1 lists it: "16 games" or "4 rounds", worded in a recipient's locale
 * (#1962); null when neither is known.
 */
export async function describeEventFormat(
  deps: { eventGames: Pick<EventGamesReads, 'gameCounts'> },
  sportEvent: Pick<SportEventWithRoundCount, 'id' | 'roundCount'>,
): Promise<((locale?: string | null) => string) | null> {
  const games = (await deps.eventGames.gameCounts([sportEvent.id])).get(sportEvent.id)?.games ?? 0;
  if (games > 0) return (locale) => displayString('word.gameCount', { count: games }, locale);
  const rounds = sportEvent.roundCount;
  return rounds === 0 ? null : (locale) => displayString('word.roundCount', { count: rounds }, locale);
}
