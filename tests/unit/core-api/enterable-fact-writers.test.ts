/**
 * A write of a Game's kickoff or period scores, or of a field row's ranking, seed, odds or status,
 * names who writes it (#3281, #3286;
 * rules/domain-model-conventions-rules.md §17 *A fed value and an admin's override*): each case
 * below is a write that leaves the source out, and the compiler refuses it. The cases are checked
 * when the tests are type-checked (`npm run typecheck:tests`); removing a `@ts-expect-error` line
 * makes that check fail.
 */
import type { FedFieldWrite, SeasonScheduleStateWrite, SportEventParticipantFieldUpdates, SportEventRoundMatchGameSync, SportEventRoundMatchPatch, SportEventRoundMatchRepository } from '@poolmaster/shared/db';
import { PeriodKind, SeasonScheduleState, StartPrecision, type EnterableFactsWrite } from '@poolmaster/shared/domain';
import type { BracketMatchEdit } from '../../../packages/core-api/src/modules/events/sport-event-bracket-service';
import type { MatchResultService } from '../../../packages/core-api/src/modules/scoring-families/head-to-head/match-result-service';
import { ADMIN_SOURCE, FEED_SOURCE, TEST_DATA_SOURCE } from '../../support/fed-facts';

const KICKOFF = new Date('2027-01-10T18:00:00.000Z');
const NOTHING_ELSE = { sportEventId: 'event', providerCode: null, created: [], mapped: [], moved: [], scores: [] } as const;
const PERIODS = [{ sportEventRoundMatchId: 'match', gameId: 'game', sides: [{ sideNumber: 1, periodScores: [{ kind: PeriodKind.REGULAR, periodNumber: 1, score: 7 }] }] }];
const RESCHEDULED = [{ id: 'game', scheduledDate: KICKOFF, scheduledDatePrecision: StartPrecision.DATE_TIME }];

describe('the writers of a Game\'s kickoff and period scores', () => {
  it('refuse at compile time a Game write that carries a kickoff or periods and names no source', () => {
    // @ts-expect-error A later Game's kickoff with no source.
    const kickoffUnsourced: SportEventRoundMatchGameSync = { ...NOTHING_ELSE, rescheduled: RESCHEDULED, periods: [], enterableFacts: null };
    // @ts-expect-error Periods with no source.
    const periodsUnsourced: SportEventRoundMatchGameSync = { ...NOTHING_ELSE, rescheduled: [], periods: PERIODS, enterableFacts: null };
    const neither: SportEventRoundMatchGameSync = { ...NOTHING_ELSE, rescheduled: [], periods: [], enterableFacts: null };
    const sourced: SportEventRoundMatchGameSync = { ...NOTHING_ELSE, rescheduled: RESCHEDULED, periods: PERIODS, enterableFacts: { source: FEED_SOURCE, at: KICKOFF, overrideEffects: [] } };
    expect([kickoffUnsourced, periodsUnsourced, neither, sourced]).toHaveLength(4);
  });

  it('refuse at compile time an admin\'s or a test event\'s Game write that carries override effects, which only a feed\'s write has', () => {
    const effect = { overrideId: 'override', effect: 'CLOSE', reason: 'FEED_AGREED', closedValue: null } as const;
    // @ts-expect-error An admin's entry opens and closes its own overrides.
    const admin: EnterableFactsWrite = { source: ADMIN_SOURCE, at: KICKOFF, overrideEffects: [effect] };
    // @ts-expect-error A test event has no overrides.
    const testData: EnterableFactsWrite = { source: TEST_DATA_SOURCE, at: KICKOFF, overrideEffects: [effect] };
    const feed: EnterableFactsWrite = { source: FEED_SOURCE, at: KICKOFF, overrideEffects: [effect] };
    expect([admin, testData, feed]).toHaveLength(3);
  });

  it('refuse at compile time a match edit whose kickoff names no source, in the service\'s edit and in the repository\'s patch', () => {
    // @ts-expect-error The bracket service's edit: a kickoff with no source.
    const edit: BracketMatchEdit = { kickoff: { scheduled: { at: KICKOFF, precision: StartPrecision.DATE_TIME } } };
    // @ts-expect-error The repository's patch: a kickoff with no source.
    const patch: SportEventRoundMatchPatch = { kickoff: { scheduled: null } };
    const keepsKickoff: BracketMatchEdit = { isNeutralSite: true };
    expect([edit, patch, keepsKickoff]).toHaveLength(3);
  });

  it('refuse at compile time a period score, final score or result write that names no source, in the repository and in the result service', () => {
    const repositoryWrite = (matches: Pick<SportEventRoundMatchRepository, 'saveGamePeriodScores'>) =>
      // @ts-expect-error The repository's write with no source.
      matches.saveGamePeriodScores(PERIODS[0]);
    const serviceEntry = (results: Pick<MatchResultService, 'saveSideLine'>) =>
      // @ts-expect-error A side's line with no source.
      results.saveSideLine('event', 'game', 1, { periodScores: [] });
    const sideWrite = (results: Pick<MatchResultService, 'saveSidePeriodScores'>) =>
      // @ts-expect-error A side's whole set with no source.
      results.saveSidePeriodScores('event', 'game', 1, []);
    const finalWrite = (results: Pick<MatchResultService, 'saveSideFinal'>) =>
      // @ts-expect-error A side's final score with no source.
      results.saveSideFinal('event', 'game', 1, null);
    const enteredResult = (results: Pick<MatchResultService, 'enterResult'>) =>
      // @ts-expect-error A result entered by hand with no source.
      results.enterResult('event', { roundNumber: 1, matchNumber: 1 }, { winnerSideNumber: 1, sides: [] });
    expect([repositoryWrite, serviceEntry, sideWrite, finalWrite, enteredResult].map((each) => each.length)).toEqual([1, 1, 1, 1, 1]);
  });

  it('refuse at compile time a field save that writes a row\'s ranking, seed, odds or status and names no source, and a field sync\'s write that names none (#3286)', () => {
    // @ts-expect-error A save with no source that writes a ranking.
    const rankingUnsourced: SportEventParticipantFieldUpdates = { enterableFacts: null, entries: [{ id: 'row', updates: { ranking: 3 } }] };
    const priceOnly: SportEventParticipantFieldUpdates = { enterableFacts: null, entries: [{ id: 'row', updates: {} }] };
    // @ts-expect-error A field sync's write with no source.
    const fedUnsourced: FedFieldWrite = { sportEventId: 'event', created: [], updated: [{ id: 'row', values: { ranking: 3 } }], withdrawn: [] };
    const fed: FedFieldWrite = { sportEventId: 'event', enterableFacts: { source: FEED_SOURCE, at: KICKOFF, overrideEffects: [] }, created: [], updated: [{ id: 'row', values: { ranking: 3 } }], withdrawn: [] };
    expect([rankingUnsourced, priceOnly, fedUnsourced, fed]).toHaveLength(4);
  });
});

describe('the writer of a Season\'s schedule state (#2644)', () => {
  it('refuses at compile time a Season schedule write that names no source', () => {
    // @ts-expect-error A Season's schedule state with no source.
    const unsourced: SeasonScheduleStateWrite = { sportLeagueSeasonId: 'season', scheduleState: SeasonScheduleState.COMPLETE };
    const sourced: SeasonScheduleStateWrite = { sportLeagueSeasonId: 'season', scheduleState: SeasonScheduleState.COMPLETE, enterableFacts: { source: ADMIN_SOURCE, at: KICKOFF, overrideEffects: [] } };
    expect([unsourced, sourced]).toHaveLength(2);
  });
});
