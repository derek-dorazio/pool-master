/**
 * A contest as its emails describe it (#845): its events, its rules in a sentence, its entry
 * limit and when picks close. The rules sentence is the one the web app shows, from
 * `formatContestRules`, so an email never words a contest differently from its page.
 */

import type {
  ContestConfigurationRepository,
  SportEventRoundMatchRepository,
  SportEventRepository,
  SportLeagueRepository,
} from '@poolmaster/shared/db';
import type { EventGamesReads } from '../events/event-games-reader';
import {
  type ContestWithDraw,
  type ContestRules,
  contestRoundCoverage,
  eventSportDefinition,
  formatContestRules,
  formatEntriesPerTeamSentence,
  ContestType,
  type SportEvent,
  type SportEventRoundMatchResults,
  sportVocabulary,
  contestSetChoice,
  picksByTier,
  contestTierCounts,
  isPicksByTierRules,
} from '@poolmaster/shared/domain';
import { displayString } from '@poolmaster/shared/display-strings';
import { ContestCutoffKind, contestCutoff, cutoffTiming } from '../contests/entry-window';
import { readEventMatchesOnce, readEventsOnce, readOncePerKey, readTiersOnce } from '../events/event-reads';
import type { SportEventTierService } from '../events/sport-event-tier-service';
import { withScoringOfType } from '../../mappers/contest-management.mapper';

export interface ContestSummaryDeps {
  configurations: Pick<ContestConfigurationRepository, 'findScoringSetupByContest' | 'findEntryLimitByContest'>;
  sportEvents: Pick<SportEventRepository, 'findByIds'>;
  /** The first event's sport league, for its name. */
  sportLeagues: Pick<SportLeagueRepository, 'findById'>;
  matches: Pick<SportEventRoundMatchRepository, 'findBySportEvent' | 'findBySportEvents'>;
  tiers: Pick<SportEventTierService, 'listTiers' | 'salaryCaps'>;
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
  /** When the first event's picks close: its first covered Game or a squares game's kickoff; null while the slot it covers is not scheduled yet (#2013). */
  closesAt: Date | null;
}

/**
 * The summary's event reads, each made once however many contests a fan-out summarizes (#1199):
 * the events (`known` ones are not read at all), their matches, sport leagues and tiers. Build it
 * before the fan-out's loop and summarize each contest with it.
 */
export function shareSummaryReads(
  deps: ContestSummaryDeps,
  known: readonly SportEvent[] = [],
): ContestSummaryDeps {
  return {
    configurations: deps.configurations,
    sportEvents: readEventsOnce(deps.sportEvents, known),
    sportLeagues: { findById: readOncePerKey((id) => deps.sportLeagues.findById(id)) },
    matches: readEventMatchesOnce(deps.matches),
    tiers: readTiersOnce(deps.tiers),
  };
}

/** The contest's summary, or null when its configuration or events are gone. */
export async function summarizeContest(deps: ContestSummaryDeps, contest: ContestWithDraw): Promise<ContestSummary | null> {
  const [setup, entryLimit, found] = await Promise.all([
    // The rules sentence words the scoring too: what a pick is worth, or a finish's points.
    deps.configurations.findScoringSetupByContest(contest.id),
    deps.configurations.findEntryLimitByContest(contest.id),
    deps.sportEvents.findByIds(contest.sportEventIds),
  ]);
  const byId = new Map(found.map((sportEvent) => [sportEvent.id, sportEvent]));
  const sportEvents = contest.sportEventIds
    .map((id) => byId.get(id))
    .filter((sportEvent): sportEvent is SportEvent => sportEvent !== undefined);
  const first = sportEvents.at(0);
  if (!first || setup === null || entryLimit === null) return null;
  const { rules, scoring } = setup;

  const [closesAt, sportLeague] = await Promise.all([
    contestClosesAt(deps, contest, rules, first),
    deps.sportLeagues.findById(first.sportLeagueId),
  ]);
  const tierCount = picksByTier(rules.contestType)
    // The set the contest picks from: the first slot it covers holding one (#2044, #2030). Only
    // its tiers are counted, so only its tier rows are read, never who is placed in them.
    ? (await deps.tiers.listTiers(first.id, contestSetChoice(rules.contestType, contestRoundCoverage(contest).slotDefinitionIds))).length
    : 0;
  const sportDefinition = eventSportDefinition(first);
  // A budget contest's cap is its first covered slot's pricing (#2050), never its rules'.
  const salaryCap = rules.contestType === ContestType.BUDGET_PICK
    ? (await deps.tiers.salaryCaps([first.id], contestSetChoice(rules.contestType, contestRoundCoverage(contest).slotDefinitionIds))).get(first.id) ?? null
    : null;
  return {
    sportEvents,
    firstEvent: first,
    sportLeagueName: sportLeague?.name ?? '',
    rules: (locale) => formatContestRules(withScoringOfType(rules, scoring, `Contest ${contest.id}`), contestTierCounts(tierCount, isPicksByTierRules(rules) ? rules.picksPerTier : null), sportVocabulary(sportDefinition, locale).participant, salaryCap, locale),
    entriesPerMember: (locale) => formatEntriesPerTeamSentence(entryLimit.maxEntriesPerSquad, locale),
    closesAt,
  };
}

/**
 * When the contest's picks close on its first event: the stored lock of the slots it covers there
 * or of a squares game (#3078), and null while none has a lock yet.
 */
async function contestClosesAt(
  deps: { matches: Pick<SportEventRoundMatchRepository, 'findBySportEvent'> },
  contest: ContestWithDraw,
  rules: ContestRules,
  first: SportEvent,
): Promise<Date | null> {
  return contestClosesAtGiven(contest, rules, first, closesOnAGame(contest, rules) ? await deps.matches.findBySportEvent(first.id) : []);
}

/** Whether the contest's picks close at one of its first event's games, so its close needs the event's games. */
export function closesOnAGame(contest: ContestWithDraw, rules: ContestRules): boolean {
  return contestCutoff(rules, contest).kind === ContestCutoffKind.GAME_START;
}

/** `contestClosesAt` with the first event's games already read, for a sweep that reads every contest's at once. */
export function contestClosesAtGiven(
  contest: ContestWithDraw,
  rules: ContestRules,
  first: SportEvent,
  games: readonly SportEventRoundMatchResults[],
): Date | null {
  return cutoffTiming(contestCutoff(rules, contest), first, games).startDate;
}

/**
 * How the event plays, as E1 lists it: "16 games" or "4 rounds", worded in a recipient's locale
 * (#1962); null when neither is known.
 */
export async function describeEventFormat(
  deps: { eventGames: Pick<EventGamesReads, 'gameCounts'> },
  sportEvent: SportEvent,
): Promise<((locale?: string | null) => string) | null> {
  const games = (await deps.eventGames.gameCounts([sportEvent.id])).get(sportEvent.id)?.games ?? 0;
  if (games > 0) return (locale) => displayString('word.gameCount', { count: games }, locale);
  const rounds = sportEvent.roundCount;
  return rounds === 0 ? null : (locale) => displayString('word.roundCount', { count: rounds }, locale);
}
