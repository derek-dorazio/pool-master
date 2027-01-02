/**
 * Writes a provider's game scores into an event's matches (#1496) and their Games (#2007). A
 * provider game is the Game its id is mapped to (`SportEventRoundMatchGameProviderMapping`); the
 * Game holds the provider's score of that game, and the match takes its result from its Games,
 * only once the provider calls them final. Every result goes through
 * `MatchResultService.recordResults`, in one batch for the event (#3800), checked by the admin's own path's checks, so they hold for a provider's
 * result too: both teams known, scores that fit the winner, no tie in a bracket, and a locked
 * result once the next match has one. A result an admin entered stands (#1531): a provider's
 * different final is logged and not written. An admin who clears it hands the match back to the
 * provider.
 *
 * The provider lists its own home and away teams. Each is matched to a side of the match through
 * the team's provider mapping, so a game the provider lists the other way round from the match
 * still scores the right side, and a game whose teams are not the match's is refused.
 *
 * A bracket game level after extra time is settled by its shoot-out (#1532): a provider that
 * reports the shoot-out's scores names the winner by them, and the match keeps them apart from
 * its score, as an admin's result does.
 *
 * Nobody maps a game by hand. A provider game no Game is mapped to yet is placed by its match and
 * game number: the one match of the event with both sides known whose two teams are the game's,
 * and that match's Game of the game's number (`GameScoreUpdate.gameNumber`, 1 for a single game),
 * created when the match has none yet. In a single-game round two teams meet once in a week or a
 * playoff, and in a best-of series once a playoff. A game two matches would fit, or a Game two
 * games would, is left for a later sync, never guessed at. A match whose side a result of the
 * batch fills takes its game in the same batch, written again for the games left (#3290). Two changes the provider makes to its own ids raise a finding:
 * - A re-issued id (#2007): the Game the new id is placed at is mapped to another id the batch no
 *   longer carries. The mapping moves to the new id (GAME_ID_REISSUED).
 * - A moved game (#2007): the id is mapped to a Game of another event, a game the provider moved
 *   to another week. The old Game is kept, with whatever is tied to it, and marked moved to the
 *   Game it is placed at here; the mapping moves with it (GAME_MOVED). Voiding picks on the old
 *   Game is #2016's.
 *
 * A best-of series (#1545: the NBA's best of seven, its round's slot `seriesGames`) is one match
 * with a Game for each game played. Its score is games won, counted from its Games as this sync
 * leaves them: the series takes its result once a side has won more than half of its games.
 *
 * Each Game holds each side's score and where it played that game (#2046): HOME or AWAY as the
 * provider lists its teams, or NONE at a neutral site. The match's sides never move: a game the
 * provider lists the other way round only changes `homeAway`. The match's own status follows its
 * Games while it is played (in progress, back to scheduled, postponed); its score is its Games'.
 *
 * A play-in game (the First Four's) is a match of the bracket's first round like any other, and
 * its winner advances into the next round's side its match feeds (#2184).
 */
import {
  SeriesFormat,
  type ProviderCode,
  compareMatchPlaces,
  describeMatchPlace,
  matchPlaceOf,
  HomeAway,
  MatchStatus,
  gameNumbered,
  countsToSeries,
  movesTiebreakerTotal,
  seriesGameStateOf,
  homeAwayOf,
  isMatchDecided,
  winningSide,
  ProviderGameState,
  ProviderSyncFindingKind,
  ProviderSyncFindingReason,
  type SportEventRoundMatchResults,
  type SportEventRoundMatchStructure,
  type SportEventRoundMatchGame,
  matchIsNeutralSite,
  sidesSetAt,
  CompetitionFieldSource,
  PeriodKind,
  AdminOverrideFact,
  AdminOverrideSubject,
  AdminOverrideKind,
  type AdminOverrideSyncEffect,
  type StandingAdminOverride,
  type GamePeriodScore,
  soleItem,
  SyncWriteSubject,
  winnerOfSides,
  isMatchStarted,
  SCORED_STATES,
  AutoWriteDecision,
} from '@poolmaster/shared/domain';
import { seriesStandingOf, type SeriesCount, type SeriesGameState } from './series-standing';
import { randomUUID } from 'node:crypto';
import type { Clock } from '../../../core/clock';
import type { GamePeriodScoreUpdate, GameScoreUpdate, ProviderGameTeams } from '@poolmaster/shared/dto';
import type { FastifyBaseLogger } from 'fastify';
import type {
  AdminOverrideRepository,
  GamePeriodScoresWrite,
  GameSideScoreWrite,
  MatchStatusWrite,
  SportLeagueParticipantProviderMappingRepository,
  GameHeldElsewhere,
  ProviderMappedGame,
  SportEventRoundMatchGameCreate,
  SportEventRoundMatchGameRepository,
  SportEventRoundMatchGameScoreWrite,
  SportEventRoundMatchRepository,
  SportEventParticipantRepository,
} from '@poolmaster/shared/db';
import { combineJobsForWrite } from '../../background-jobs/background-job-queue';
import { DomainEventType, type DomainEvents } from '../../domain-events';
import type { LiveScoreGameFinding, LiveScorePersistenceResult, LiveScoreRefusedFinal, LiveScoreSeriesFinding } from '../../ingestion/core/score-publisher';
import { hasUnreadOfPair, mayStillBeListed, seriesNotWholeRow, seriesWaitsOnUnread, type UnreadGame } from '../../ingestion/core/short-game-list';
import { mergeSyncWriteDiagnostics, OVERRIDE_DISPOSITIONS, summarizeSyncWriteRows, type SyncWriteDetailRow } from '../../ingestion/core/sync-write-diagnostics';
import { decideAutoWrite, type AdminOverrideFlagRaise } from '../../admin-overrides/decide-auto-write';
import { ADMIN_OVERRIDE_FACT_POLICIES, sideFinalScoreOf, sidePeriodScoresOf } from '../../admin-overrides/fact-policies';
import type { LiveScoreTargetEvent } from '../scoring-family-module';
import type { SettledSlotCorrections } from '../settled-slot-corrections';
import { holdsResult, storedResultSides, type FedFinalRefusalCode, type MatchResultService } from './match-result-service';
import { EventWrite } from '../../events/event-derivations';
import { standingOverridesToWrite } from '../../admin-overrides/scope-locks';

export interface GameScoreWriterDeps {
  providerCode: ProviderCode;
  matches: Pick<SportEventRoundMatchRepository, 'findResultsByGameIds' | 'findResultsBySportEvent' | 'applyStatuses'>;
  games: Pick<SportEventRoundMatchGameRepository, 'findBySportEvent' | 'findGameIdsByProviderExternalIds' | 'findGamesHeldElsewhere' | 'applySync'>;
  eventParticipants: Pick<SportEventParticipantRepository, 'findByIds'>;
  mappings: Pick<SportLeagueParticipantProviderMappingRepository, 'findByExternalIdsOnEvent'>;
  results: Pick<MatchResultService, 'recordResults' | 'writeFedGameStatuses'>;
  /** The standing overrides of the event's period scores and side scores (#3281, #3284): read once, under the event's lock (#3501), each side's values decided by `decideAutoWrite`. */
  overrides: Pick<AdminOverrideRepository, 'standingOverridesToWrite'>;
  /** The step every result writer takes before changing a COMPLETED slot's play (18.B): a decided Game's periods changing. */
  settledSlots: Pick<SettledSlotCorrections, 'raiseIfSettled'>;
  /** What follows a Game moved out of its event (#2048): the app's one map. */
  domainEvents: Pick<DomainEvents, 'collect'>;
  now: Clock;
  logger?: FastifyBaseLogger;
}

/** One side's score in a provider game, where it played, and its shoot-out kicks. */
type FeedSideScore = GameSideScoreWrite & { score: number; homeAway: HomeAway };

/** A game's result on the match's sides: the side that won, or null when level and undecided. */
interface MatchResultFromGame {
  winnerSideNumber: number | null;
  sides: readonly FeedSideScore[];
}

/** A provider game placed at its Game: the Game's id, its number and its match. */
interface PlacedGame {
  feed: GameScoreUpdate;
  gameId: string;
  gameNumber: number;
  match: SportEventRoundMatchResults;
  /** The Game as stored, or null for one this sync creates. */
  stored: SportEventRoundMatchGame | null;
}

/**
 * Places each provider game at its Game, then writes each Game's provider score, each final
 * single-game match's result and each series a side has won, then each live game's score, and
 * each series' wins so far, on a match with no result yet (read-only: it decides nothing). A game
 * the provider says has not started, or was postponed or cancelled, takes a live score back off
 * its match; only an admin cancels a match.
 * Earlier rounds go first, and each result is read against the bracket the last one wrote, so a
 * semifinal and the final it feeds, both final in one sync, both record.
 *
 * `unread` are the provider's games of the batch that could not be read (#4494, #4602): each Game
 * stays as stored and is still listed by the feed, so no other game is taken for its re-issue, and
 * a series one of them may be of has its stored Games scored by their ids and no new game placed
 * (`short-game-list.ts`): each such game is a FAILED row, SERIES_NOT_WHOLE.
 */
export async function writeGameScores(
  deps: GameScoreWriterDeps,
  event: LiveScoreTargetEvent,
  games: readonly GameScoreUpdate[],
  unread: readonly UnreadGame[],
): Promise<LiveScorePersistenceResult> {
  const first = await writeGameScoresOnce(deps, event, games, unread);
  const passes: PassResult[] = [first.result];
  let { unplaced, resultsRecorded } = first;
  let left = games;
  // A result that fills a later match's side lets a game of the batch that no match could hold be
  // placed (#3290): the batch is written again for those games alone, against the bracket the
  // results left, so a feed that states a round's last final and the next round's first game in one
  // batch places both. Each pass places at least one game or stops, so it ends.
  while (resultsRecorded && unplaced.length > 0 && unplaced.length < left.length) {
    left = unplaced;
    const pass = await writeGameScoresOnce(deps, event, left, unread);
    passes.push(pass.result);
    ({ unplaced, resultsRecorded } = pass);
  }
  return passes.length === 1 ? first.result : mergedPasses(games.length, passes);
}

/** A pass's write: every list it can answer is stated, so passes merge without a missing list. */
type PassResult = LiveScorePersistenceResult & Required<Pick<LiveScorePersistenceResult, 'gameFindings' | 'resolvedGameFindings' | 'overrideFlags' | 'closedOverrideIds'>>;

/** One batch written in passes, said as one write: its rows, findings and changes each pass's together. */
function mergedPasses(updatesReturned: number, passes: readonly PassResult[]): LiveScorePersistenceResult {
  const updatesPersisted = passes.reduce((total, pass) => total + pass.updatesPersisted, 0);
  return {
    updatesReturned,
    updatesPersisted,
    updatesSkipped: updatesReturned - updatesPersisted,
    writeDiagnostics: mergeSyncWriteDiagnostics(passes.map((pass) => pass.writeDiagnostics)),
    changed: passes.flatMap((pass) => pass.changed),
    gameFindings: passes.flatMap((pass) => pass.gameFindings),
    resolvedGameFindings: passes.flatMap((pass) => pass.resolvedGameFindings),
    overrideFlags: passes.flatMap((pass) => pass.overrideFlags),
    closedOverrideIds: passes.flatMap((pass) => pass.closedOverrideIds),
  };
}

/** One pass of a batch: what it wrote, the games no match could hold, and whether it recorded a result. */
async function writeGameScoresOnce(
  deps: GameScoreWriterDeps,
  event: LiveScoreTargetEvent,
  games: readonly GameScoreUpdate[],
  unread: readonly UnreadGame[],
): Promise<{ result: PassResult; unplaced: readonly GameScoreUpdate[]; resultsRecorded: boolean }> {
  const sportEventId = event.id;
  const providerCode = deps.providerCode;
  // The standing overrides of the event's side scores and periods (#3281, #3284), read first, under
  // the event's lock in the batch's unit of work (#3501): no root admin's entry or action comes
  // between this read, the stored values read next, and the write. One read, however many Games.
  const standing = await standingOverridesToWrite(deps.overrides, [AdminOverrideFact.GAME_PERIOD_SCORES, AdminOverrideFact.GAME_SIDE_SCORE, AdminOverrideFact.GAME_STATUS], { sportEventId });
  const [loaded, storedGames] = await Promise.all([
    deps.matches.findResultsBySportEvent(sportEventId),
    deps.games.findBySportEvent(sportEventId, providerCode),
  ]);
  const mappedHere = new Map(storedGames.flatMap((each) => (each.externalId === null ? [] : [[each.externalId, each.game] as const])));
  const matchById = new Map(loaded.map((match) => [match.id, match]));
  const unmapped = games.filter((game) => !mappedHere.has(game.providerGameId));
  const elsewhere = new Map((await deps.games.findGamesHeldElsewhere(sportEventId, providerCode, unmapped.map((game) => game.providerGameId)))
    .map((each) => [each.providerGameId, each]));
  const sidedMatches = unmapped.length === 0 ? [] : loaded.filter(hasBothSides);
  // A final or live game has a score to place on its match's sides; a game not under way has none.
  const scoredOfMapped = games.filter((game) => SCORED_STATES.has(game.state) && mappedHere.has(game.providerGameId));
  const matchesOfScored = [...new Set(scoredOfMapped.flatMap((game) => {
    const match = matchById.get(mappedHere.get(game.providerGameId)?.sportEventRoundMatchId ?? '');
    return match === undefined ? [] : [match];
  }))];
  // One read of the sides and one of the team mappings for the whole batch.
  const sidesOf = await participantsOfSides(deps, [...matchesOfScored, ...sidedMatches]);
  const teamsOf = await participantsOfTeams(deps, sportEventId, [...scoredOfMapped, ...(sidedMatches.length === 0 ? [] : unmapped)]);

  // A seats-fed competition's feed marks no game as its own (10h.2d): its games link only after both sides were set.
  const fits = event.fieldSource === CompetitionFieldSource.SEATS ? kicksOffAfterSidesSet : anyGameFits;
  const placement = placeUnmappedGames(unmapped, sidedMatches, storedGames, new Set(games.map((game) => game.providerGameId)), unread, elsewhere, sidesOf, teamsOf, sportEventId, fits);
  for (const skipped of placement.ambiguous) {
    deps.logger?.warn(
      { action: 'liveScore.game.ambiguous', data: { sportEventId, providerGameId: skipped.providerGameId } },
      'Left a provider game unplaced: two matches or two games fit it, so a later sync or an admin settles it',
    );
  }
  if (placement.seriesWaiting.size > 0) {
    deps.logger?.warn(
      { action: 'liveScore.series.notWhole', data: { sportEventId, providerGameIds: [...placement.seriesWaiting.values()].flat().map((game) => game.providerGameId) } },
      'Left new games of a series unplaced: a game that could not be read may be one of them, and a series is numbered from all of them',
    );
  }
  for (const { feed, match, gameNumber } of placement.placed) {
    deps.logger?.info(
      { action: 'liveScore.game.linked', data: { sportEventId, ...matchPlaceOf(match), gameNumber, providerGameId: feed.providerGameId } },
      'Linked a provider game to the Game its teams play',
    );
  }
  const placedByFeed: PlacedGame[] = [
    ...games.flatMap((feed) => {
      const stored = mappedHere.get(feed.providerGameId);
      const match = stored === undefined ? undefined : matchById.get(stored.sportEventRoundMatchId);
      return stored === undefined || match === undefined ? [] : [{ feed, gameId: stored.id, gameNumber: stored.gameNumber, match, stored }];
    }),
    ...placement.placed,
  ];
  // A game whose status a root admin's correction holds (#3284) takes nothing from the feed while it differs: no score, result or status.
  const statuses = decideGameStatuses(deps.providerCode, standing, placedByFeed);
  // A single game's status the feed states apart from its scores (#3748): a game it calls off is
  // cancelled with its match, and one it called off and lists again is put back where it lists it,
  // each through the single game's status owner, as a root admin's entry is: never a bracket's
  // game, nor a played one. A game a root admin's status holds takes nothing from the feed. Written
  // before the scores, so a game put back takes its live score in the same batch.
  const fedStatuses = await writeFedGameStatuses(deps, sportEventId, placedByFeed.filter(({ gameId }) => !statuses.heldGameIds.has(gameId)));
  const placed = placedByFeed.filter(({ gameId }) => !statuses.heldGameIds.has(gameId))
    .map((each) => ({ ...each, match: fedStatuses.matches.get(each.match.id) ?? each.match }));

  const now = deps.now();
  const standingOf: StandingOf = (fact, gameId, sideNumber) => standing.find(({ fact: standingFact, where }) => standingFact === fact && where.subject === AdminOverrideSubject.GAME_SIDE && where.gameId === gameId && where.sideNumber === sideNumber) ?? null;
  const sideScoreOverrides = emptyOverrideOutcomes();
  const scored = placed.flatMap(({ feed, gameId, gameNumber, match, stored }) => {
    const score = gameScoreOf(feed, gameNumber, match, sidesOf, teamsOf, stored, now, (sides) => {
      const decided = decideSideScores(deps.providerCode, standingOf, gameId, feed.providerGameId, stored, sides);
      addOutcomes(sideScoreOverrides, decided);
      return decided.sides;
    });
    if (score === null) return [];
    const { winnerSideNumber, ...write } = score;
    return [{ write: { id: gameId, ...write }, winnerSideNumber }];
  });
  const scores = scored.map((each) => each.write);
  const periods = gamePeriods(deps, placed, sidesOf, teamsOf, standingOf);
  const { standings: series, unfit: unfitSeries, fitMatchIds: fitSeriesMatchIds, tiebreakerMovedSlotIds } = seriesStandings(placed, placement.overLength, storedGames, scored, unread);
  // A decided Game's periods changing may move a settled squares contest's box (#2019), and a decided
  // series' Game rescored the total its slot's tiebreakers were measured against (#4622): raised before the write.
  await deps.settledSlots.raiseIfSettled(sportEventId, tiebreakerMovedSlotIds, periods.decided.map(({ gameId, match }) => ({ id: gameId, seasonSlotId: match.slot.seasonSlotId })));
  const decidedAt = deps.now();
  // A Game made in a slot, or moved out of one, changes the games its event's slots choose their tiebreaker games from.
  // A Game moved out of an event voids the picks on it there (#2016). A decided Game's periods
  // arriving may be the last a squares contest on it waits for (#2476), as an admin's entry is.
  const gamesChanged = combineJobsForWrite(...await Promise.all([
    ...[...placement.gamesChangedEventIds]
      .map((changedEventId) => deps.domainEvents.collect({ type: DomainEventType.SPORT_EVENT_GAMES_CHANGED, sportEventId: changedEventId })),
    ...[...placement.movedFromEventIds]
      .map((movedFromEventId) => deps.domainEvents.collect({ type: DomainEventType.GAMES_POSTPONED_OR_MOVED, sportEventId: movedFromEventId })),
    ...periods.decided.map(({ gameId }) => deps.domainEvents.collect({ type: DomainEventType.MATCH_GAME_DECIDED, sportEventId, sportEventRoundMatchGameId: gameId, decidedAt })),
  ]));
  await deps.games.applySync({ sportEventId, providerCode, created: placement.created, mapped: placement.mapped, moved: placement.moved, rescheduled: [], scores, periods: periods.writes,
    enterableFacts: { source: { kind: 'FEED', providerCode }, at: decidedAt, overrideEffects: [...periods.overrideEffects, ...sideScoreOverrides.effects, ...statuses.effects] },
  }, gamesChanged.jobs);
  gamesChanged.queued();

  const finals: FinalResult[] = [
    ...placed.flatMap(({ feed, match }) => (match.slot.seriesGames === 1 && feed.state === ProviderGameState.FINAL
      ? [{ match, externalId: feed.providerGameId, resultOn: (current: SportEventRoundMatchResults) => resultFromGame(feed, current, sidesOf, teamsOf, 1, matchIsNeutralSite(current)) }]
      : [])),
    ...series.flatMap((each) => {
      if (each.winnerSideNumber === null) return [];
      const result: MatchResultFromGame = {
        winnerSideNumber: each.winnerSideNumber,
        sides: [...each.scores].map(([sideNumber, score]) => ({ sideNumber, score, shootoutScore: each.shootoutScores?.get(sideNumber) ?? null, homeAway: HomeAway.NONE })),
      };
      return [{ match: each.match, externalId: each.externalId, resultOn: () => result }];
    }),
  ].sort((left, right) => compareMatchPlaces(left.match, right.match));
  /** Each match as the latest result in this batch wrote it. */
  const rewritten = new Map<string, SportEventRoundMatchResults>();

  const rows: SyncWriteDetailRow[] = [...fedStatuses.rows];
  /** What the finals did to the standing overrides of their side scores: each written with its result, or after the loop where no result was written. */
  const finalOverrides = emptyOverrideOutcomes();
  const unwrittenFinalEffects: AdminOverrideSyncEffect[] = [];
  let resultsRecorded = false;
  // Each match a final decided, raised by the publisher's derivation with the batch's results (#3113).
  const matchesDecided: string[] = [...fedStatuses.decidedMatchIds];
  // The matches whose fed final was written or already held, and those whose final was refused (#3833).
  const appliedFinalMatchIds: string[] = [];
  const refusedFinals: LiveScoreRefusedFinal[] = [];
  // A Game moved out of CANCELLED, which its slot's lock reads: the feed's final on a cancelled game. A live
  // status never moves a cancelled match (`liveStatusOf`, `seriesLiveStatusOf`).
  let cancelMoved = false;
  // One batch for the event's finals (#3800): each read off its match as the finals before it left
  // it, so a final's teams can be the ones its semifinals in this batch sent on.
  const at = deps.now();
  /** A final read off `match`: no result that fits it, the result it holds already, or one to write. */
  const resolve = (final: (typeof finals)[number], match: SportEventRoundMatchResults) => {
    const fed = final.resultOn(match);
    if (fed === null) return null;
    // A single game's final names its Game 1's side scores: each decided against its standing
    // override (#3284), the winner the one the scores it leaves name. A series' result is its wins.
    const gameOne = match.slot.seriesGames === 1 ? gameNumbered(match, 1) : null;
    const decided = gameOne === null ? null : decideSideScores(deps.providerCode, standingOf, gameOne.id, final.externalId, gameOne, fed.sides);
    const result = decided === null ? fed : { winnerSideNumber: winnerOfSides(decided.sides), sides: decided.sides };
    const before = { winnerSideNumber: winningSide(match)?.sideNumber ?? null, sides: storedResultSides(match, result) };
    const row = { entityType: SyncWriteSubject.SPORT_EVENT_ROUND_MATCH, providerCode: deps.providerCode, externalId: final.externalId, internalId: match.id, name: describeMatchPlace(match, { sentenceStart: true }), before, after: { ...result } };
    return { decided, result, row, holds: holdsResult(match, result) };
  };
  /** What each final the batch is asked to write decided, by its index in `finals`. */
  const asked = new Map<number, { match: SportEventRoundMatchResults; row: NonNullable<ReturnType<typeof resolve>>['row']; decided: NonNullable<ReturnType<typeof resolve>>['decided'] }>();
  const resultOn = (final: (typeof finals)[number], index: number) => (match: SportEventRoundMatchResults) => {
    const resolved = resolve(final, match);
    if (resolved === null) {
      deps.logger?.warn(
        { action: 'liveScore.game.teamsDoNotFit', data: { sportEventId, ...matchPlaceOf(match), providerGameId: final.externalId } },
        'Skipped a final game that cannot score the linked match: its teams are not the match\'s, or it has no score',
      );
      return null;
    }
    const { decided, result, row, holds } = resolved;
    if (holds) {
      appliedFinalMatchIds.push(match.id);
      rows.push({ ...row, disposition: 'UNCHANGED' });
      if (decided !== null) {
        addOutcomes(finalOverrides, decided);
        unwrittenFinalEffects.push(...decided.effects);
      }
      return null;
    }
    asked.set(index, { match, row, decided });
    return {
      input: { winnerSideNumber: result.winnerSideNumber, sides: result.sides.map(({ sideNumber, score, shootoutScore }) => ({ sideNumber, score, shootoutScore })) },
      facts: { source: { kind: 'FEED' as const, providerCode }, at, overrideEffects: decided?.effects ?? [] },
    };
  };
  // A batch none of whose finals changes a stored result writes nothing, so its finals read their
  // stored matches, and the event is not locked or read for it.
  const writes = finals.some((final) => {
    const resolved = resolve(final, final.match);
    return resolved !== null && !resolved.holds;
  });
  if (!writes) finals.forEach((final, index) => resultOn(final, index)(final.match));
  const { bracket, recorded, wrote: resultsWrote } = writes
    ? await deps.results.recordResults(sportEventId, finals.map((final, index) => ({ place: matchPlaceOf(final.match), resultOn: resultOn(final, index) })))
    : { bracket: [], recorded: [], wrote: [] };
  // A later side a final filled is the results' own report (#3913).
  const sidesFilled = resultsWrote.includes(EventWrite.SIDES_CHANGED);
  for (const each of bracket) rewritten.set(each.id, each);
  for (const [index, answer] of recorded.entries()) {
    const final = asked.get(index);
    if (final === undefined) continue;
    const { match, row, decided } = final;
    if (answer.outcome === 'WRITTEN') {
      resultsRecorded = true;
      matchesDecided.push(match.id);
      appliedFinalMatchIds.push(match.id);
      if (match.status === MatchStatus.CANCELLED) cancelMoved = true;
      rows.push({ ...row, disposition: 'UPDATED' });
      if (decided !== null) addOutcomes(finalOverrides, decided);
      continue;
    }
    if (answer.outcome === 'REFUSED') {
      deps.logger?.warn(
        { action: 'liveScore.game.refused', data: { sportEventId, ...matchPlaceOf(match), providerGameId: finals[index]?.externalId, code: answer.refusal.code } },
        'The match refused a provider\'s final result',
      );
      // Only a final that would change the stored result is asked to write, so a refused one differs from it.
      const reason = FED_FINAL_REFUSAL_REASON[answer.refusal.code];
      if (reason !== null) refusedFinals.push({ sportEventRoundMatchId: match.id, reason });
    }
    // A refused final wrote nothing: the feed's final still holds out on, or closes, its sides'
    // overrides and flags what it disagrees with, so it never stalls silently.
    if (decided !== null) {
      addOutcomes(finalOverrides, decided);
      unwrittenFinalEffects.push(...decided.effects);
    }
  }

  // A final whose result the batch did not write still holds a value out on, or closes, its sides' overrides.
  if (unwrittenFinalEffects.length > 0) {
    await deps.games.applySync({ sportEventId, providerCode, created: [], mapped: [], moved: [], rescheduled: [], scores: [], periods: [],
      enterableFacts: { source: { kind: 'FEED', providerCode }, at: deps.now(), overrideEffects: unwrittenFinalEffects },
    });
  }

  const scoredGameIds = new Set(scores.map((score) => score.id));
  const liveStatuses = [
    ...placed.flatMap(({ feed, gameId, gameNumber, match: placedMatch }) => {
      if (placedMatch.slot.seriesGames !== 1 || feed.state === ProviderGameState.FINAL) return [];
      const match = rewritten.get(placedMatch.id) ?? placedMatch;
      return [{ match, externalId: feed.providerGameId, status: liveStatusOf(feed, gameNumber, match, sidesOf, teamsOf), gameScored: scoredGameIds.has(gameId) }];
    }),
    ...series.flatMap((each) => {
      if (each.winnerSideNumber !== null) return [];
      const match = rewritten.get(each.match.id) ?? each.match;
      return [{ match, externalId: each.externalId, status: seriesLiveStatusOf(each, match), gameScored: each.gameIds.some((id) => scoredGameIds.has(id)) }];
    }),
  ];
  const live: MatchStatusWrite[] = [];
  for (const { match, externalId, status, gameScored } of liveStatuses) {
    if (status === null && !gameScored) continue;
    const statusChanges = status !== null && status !== match.status;
    if (statusChanges) live.push({ id: match.id, status });
    // The live score is the Game's, written with the sync's Games above.
    rows.push({
      entityType: SyncWriteSubject.SPORT_EVENT_ROUND_MATCH, providerCode: deps.providerCode, externalId, internalId: match.id, name: describeMatchPlace(match, { sentenceStart: true }),
      before: { status: match.status }, after: { status: status ?? match.status }, disposition: statusChanges || gameScored ? 'UPDATED' : 'UNCHANGED',
    });
  }
  // A match the feed postpones voids the picks on it (#2016); a status move derives its slot in the
  // publisher (#3111), so it raises nothing else.
  const statusChanged = combineJobsForWrite(...await Promise.all([
    ...(live.some((write) => write.status === MatchStatus.POSTPONED) ? [deps.domainEvents.collect({ type: DomainEventType.GAMES_POSTPONED_OR_MOVED, sportEventId })] : []),
  ]));
  await deps.matches.applyStatuses(live, statusChanged.jobs);
  statusChanged.queued();

  const persisted = rows.filter((row) => row.disposition === 'UPDATED').length;
  // A game no stored match held: unmapped and placed nowhere. An ambiguous one waits for a later
  // sync or an admin, one past its series' length is the series' to report, and one of a series that
  // waits on an unread game is a FAILED row.
  const placedIds = new Set([
    ...placement.placed.map(({ feed }) => feed.providerGameId),
    ...placement.ambiguous.map((game) => game.providerGameId),
    ...[...placement.overLength.values()].flatMap(({ games: overGames }) => overGames).map((game) => game.providerGameId),
    ...[...placement.seriesWaiting.values()].flat().map((game) => game.providerGameId),
  ]);
  const unplaced = unmapped.filter((game) => !placedIds.has(game.providerGameId));
  return { unplaced, resultsRecorded, result: {
    updatesReturned: games.length,
    updatesPersisted: persisted,
    // What the batch changed in each event it reached, as the domain events above name it: the
    // publisher derives each after the batch (#3111). A result recorded moves its match's status and
    // decides its game (`MatchResultService.recordResults`).
    changed: [
      ...[...placement.gamesChangedEventIds].map((changedEventId) => ({ sportEventId: changedEventId, wrote: [EventWrite.GAMES_CHANGED] })),
      ...[...placement.movedFromEventIds].map((movedFromEventId) => ({ sportEventId: movedFromEventId, wrote: [EventWrite.GAMES_POSTPONED_OR_MOVED] })),
      {
        sportEventId,
        wrote: [...new Set([
          ...(resultsRecorded || live.length > 0 ? [EventWrite.MATCH_STATUS_MOVED] : []),
          ...(resultsRecorded || periods.decided.length > 0 ? [EventWrite.GAME_DECIDED] : []),
          ...(live.some((write) => write.status === MatchStatus.POSTPONED) ? [EventWrite.GAMES_POSTPONED_OR_MOVED] : []),
          ...(cancelMoved ? [EventWrite.GAMES_CANCELLED] : []),
          ...(sidesFilled ? [EventWrite.SIDES_CHANGED] : []),
          ...fedStatuses.wrote,
        ])],
        // The results the batch changed (#3113), raised by the derivations' results step: each match
        // a final decided, a decided Game's periods, and any Game's score or periods the write moved.
        // A batch that moved none gives the event no new results version.
        results: [
          ...matchesDecided.map((sportEventRoundMatchId) => ({ type: DomainEventType.GAME_DECIDED, sportEventId, sportEventRoundMatchId, decidedAt })),
          ...periods.decided.map(({ match }) => ({ type: DomainEventType.GAME_DECIDED, sportEventId, sportEventRoundMatchId: match.id, decidedAt })),
          ...(scores.length > 0 || periods.writes.length > 0 ? [{ type: DomainEventType.SPORT_EVENT_RESULTS_CHANGED, sportEventId }] : []),
        ],
      },
    ],
    updatesSkipped: games.length - persisted,
    writeDiagnostics: summarizeSyncWriteRows([...rows, ...periods.overrideRows, ...sideScoreOverrides.rows, ...finalOverrides.rows, ...statuses.rows,
      ...[...placement.seriesWaiting.values()].flat().map((game) => seriesNotWholeRow(game.providerGameId, providerCode))]),
    gameFindings: [
      ...placement.findings,
      ...periods.disagree.map((providerValue) => ({ kind: ProviderSyncFindingKind.PERIOD_SCORES_DISAGREE, providerValue })),
    ],
    resolvedGameFindings: [
      ...periods.agree.map((providerValue) => ({ kind: ProviderSyncFindingKind.PERIOD_SCORES_DISAGREE, providerValue })),
    ],
    seriesFindings: unfitSeries,
    fitSeriesMatchIds,
    refusedFinals,
    appliedFinalMatchIds,
    overrideFlags: [...periods.overrideFlags, ...sideScoreOverrides.flags, ...finalOverrides.flags, ...statuses.flags],
    closedOverrideIds: [...periods.overrideEffects, ...sideScoreOverrides.effects, ...finalOverrides.effects, ...statuses.effects].flatMap((effect) => (effect.effect === 'CLOSE' ? [effect.overrideId] : [])),
  } };
}

/**
 * The finding reason of each way the feed's batch can refuse a final (#3833), so a refused final is
 * raised as FEED_RESULT_NOT_APPLIED on its match with why: a new refusal code does not compile until
 * it is named here. Null raises nothing, for a refusal that is not a fed result standing against a
 * stored one on a match:
 * - BRACKET_MATCH_NOT_FOUND: there is no match to hang it on; an unplaced game is GAMES_UNPLACED's.
 * - SPORT_EVENT_NOT_RELEASED, SPORT_EVENT_TAKES_NO_SCORES: the publisher asks the same rule
 *   (`eventTakesScores`) before the write, and raises the event's late correction itself where the
 *   batch is one; the write asks again only for a batch that crosses the window's end while it runs,
 *   and the next send is decided before the write.
 */
const FED_FINAL_REFUSAL_REASON: { readonly [Code in FedFinalRefusalCode]: ProviderSyncFindingReason | null } = {
  SPORT_EVENT_ROUND_MATCH_RESULT_LOCKED: ProviderSyncFindingReason.RESULT_LOCKED_BY_NEXT_MATCH,
  MATCH_SIDES_NOT_SET: ProviderSyncFindingReason.MATCH_SIDES_NOT_SET,
  MATCH_RESULT_INVALID: ProviderSyncFindingReason.MATCH_RESULT_INVALID,
  BRACKET_MATCH_NOT_FOUND: null,
  SPORT_EVENT_NOT_RELEASED: null,
  SPORT_EVENT_TAKES_NO_SCORES: null,
};

/**
 * Whether a final game's periods fit its Game (#2476): as many periods of play as its slot's
 * period count, and every side's periods, overtime included, adding up to its final score.
 */
function periodsFit(game: GameScoreUpdate, periods: readonly GamePeriodScoreUpdate[], match: SportEventRoundMatchResults): boolean {
  const count = match.slot.periods?.count;
  const regular = periods.filter((period) => period.kind === PeriodKind.REGULAR);
  const sum = (points: (period: GamePeriodScoreUpdate) => number) => periods.reduce((total, period) => total + points(period), 0);
  return regular.length === count && sum((period) => period.home) === game.homeScore && sum((period) => period.away) === game.awayScore;
}

/** What the sync writes to its Games' periods, and the findings their fit raises or resolves. */
interface GamePeriodsPlan {
  writes: GamePeriodScoresWrite[];
  /** The Games already decided whose periods this sync changes: a squares contest on one may now settle. */
  decided: PlacedGame[];
  /** The provider's ids of the final games whose periods do not fit them. */
  disagree: string[];
  /** The provider's ids of the final games whose periods fit them. */
  agree: string[];
  /** What the write does to the standing overrides of the sides it reached, written with it. */
  overrideEffects: AdminOverrideSyncEffect[];
  /** The overrides the findings list hears about: a correction the feed differs from, a fill it replaced. */
  overrideFlags: AdminOverrideFlagRaise[];
  /** One change row per side whose override the write kept, agreed with or replaced. */
  overrideRows: SyncWriteDetailRow[];
}

const PERIOD_SCORES = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_PERIOD_SCORES];

/**
 * Each placed game's periods (#2476), as the feed says they stand: those over while it is played,
 * and every one once it is final where they fit the Game, the feed being the source; none for a
 * final whose periods do not fit, so a squares contest waits rather than settling on a wrong box,
 * and PERIOD_SCORES_DISAGREE is raised about the feed. Each is on the match's sides through the
 * same team mapping as its score. A final the feed sends no periods for, on a slot that takes
 * squares, counts as having none, so it does not fit and is raised. A Game whose periods are
 * unchanged is not written; neither is any other game the feed sends no periods for, one whose
 * teams are not the match's, one of a slot kept by no period, or a decided Game the feed still
 * calls in play.
 *
 * A side whose period scores a root admin entered (#3281) is decided by `decideAutoWrite`, side by
 * side: a correction stands while the feed's whole set for the side differs (the feed's set is
 * held out on the override, a set that does not fit the Game like any other), and closes when it
 * agrees; a fill is replaced by the feed's set, and left where the feed's final set does not fit
 * the Game, which is less than a full value. The standing overrides are the batch's, read once.
 */
function gamePeriods(
  deps: Pick<GameScoreWriterDeps, 'providerCode'>,
  placed: readonly PlacedGame[],
  sidesOf: ReadonlyMap<string, string>,
  teamsOf: ReadonlyMap<string, string>,
  standingOf: StandingOf,
): GamePeriodsPlan {
  const candidates = placed.flatMap((each) => {
    const { feed, match, stored } = each;
    const final = feed.state === ProviderGameState.FINAL;
    // A final the feed sends no periods for, on a slot that takes squares, has none: it fails to fit and is raised.
    const periods = feed.periodScores ?? (final && match.slot.squaresEligible ? [] : undefined);
    const sides = periods === undefined || match.slot.periods === null ? null : feedSidesOf(feed, match, sidesOf, teamsOf);
    if (periods === undefined || sides === null) return [];
    if (!final && (feed.state !== ProviderGameState.IN_PROGRESS || stored?.status === MatchStatus.COMPLETED)) return [];
    return [{ placed: each, sides, periods, final, fits: final && periodsFit(feed, periods, match) }];
  });
  const plan: GamePeriodsPlan = {
    writes: [],
    decided: [],
    disagree: candidates.filter((each) => each.final && !each.fits).map((each) => each.placed.feed.providerGameId),
    agree: candidates.filter((each) => each.fits).map((each) => each.placed.feed.providerGameId),
    overrideEffects: [],
    overrideFlags: [],
    overrideRows: [],
  };
  for (const { placed: each, sides, periods, final, fits } of candidates) {
    const unfit = final && !fits;
    const fed = [
      { sideNumber: sides.home, periodScores: periods.map(({ kind, periodNumber, home }) => ({ kind, periodNumber, score: home })) },
      { sideNumber: sides.away, periodScores: periods.map(({ kind, periodNumber, away }) => ({ kind, periodNumber, score: away })) },
    ];
    const feedWrites = fed.flatMap(({ sideNumber, periodScores }) => {
      const override = standingOf(AdminOverrideFact.GAME_PERIOD_SCORES, each.gameId, sideNumber);
      const stored = (each.stored?.sideResults.find((result) => result.sideNumber === sideNumber)?.periodScores ?? []).filter((period) => period.kind !== PeriodKind.SHOOTOUT);
      // The feed states none this run when it sends no period, and less than a full value to a fill when its final set does not fit the Game.
      const incoming = periodScores.length === 0 || (unfit && override?.kind === AdminOverrideKind.FILL) ? null : periodScores;
      const outcome = decideAutoWrite(PERIOD_SCORES, override, stored, incoming);
      if (outcome.effect !== null) plan.overrideEffects.push(outcome.effect);
      if (override !== null && outcome.flag !== null) plan.overrideFlags.push({ overrideId: override.id, flag: outcome.flag });
      if (override !== null && incoming !== null) {
        plan.overrideRows.push({
          adminOverrideId: override.id,
          entityType: SyncWriteSubject.ADMIN_OVERRIDE, providerCode: deps.providerCode, externalId: each.feed.providerGameId, internalId: each.gameId,
          before: { periodScores: PERIOD_SCORES.toStored(stored) }, after: { periodScores: PERIOD_SCORES.toStored(incoming) }, disposition: OVERRIDE_DISPOSITIONS[outcome.decision],
        });
      }
      const writes = outcome.decision === AutoWriteDecision.WRITE || outcome.decision === AutoWriteDecision.CLOSE_ENTRY_AND_WRITE;
      return writes ? [{ sideNumber, periodScores: unfit ? [] : periodScores }] : [];
    });
    const write: GamePeriodScoresWrite = { sportEventRoundMatchId: each.match.id, gameId: each.gameId, sides: feedWrites };
    if (write.sides.length === 0 || holdsPeriods(each.stored, write)) continue;
    plan.writes.push(write);
    if (each.stored?.status === MatchStatus.COMPLETED) plan.decided.push(each);
  }
  return plan;
}

/** Whether the Game already holds exactly these periods of play on each side, its shoot-out aside; a Game not yet stored holds none. */
function holdsPeriods(stored: SportEventRoundMatchGame | null, write: GamePeriodScoresWrite): boolean {
  return write.sides.every(({ sideNumber, periodScores }) => !sidePeriodsDiffer(stored, sideNumber, periodScores));
}

/**
 * Whether the feed's periods of play for a side differ from the ones its Game holds, its shoot-out
 * aside (#3798): the side's period scores fact's own equality (GAME_PERIOD_SCORES). The one
 * comparison of a side's periods: the writer's (`holdsPeriods`) and a refused batch's count
 * (`countGameResultsDiffering`) both ask it.
 */
function sidePeriodsDiffer(stored: Pick<SportEventRoundMatchGame, 'sideResults'> | null, sideNumber: number, periodScores: readonly GamePeriodScore[]): boolean {
  const held = (stored === null ? null : sidePeriodScoresOf(stored, sideNumber)) ?? [];
  return !PERIOD_SCORES.equal(periodScores.filter((period) => period.kind !== PeriodKind.SHOOTOUT), held);
}

/**
 * Whether the feed's score of a side differs from the one its Game holds, with its shoot-out kicks
 * (#3798): the side's final score fact's own equality (GAME_SIDE_SCORE). The one comparison of a
 * side's score: the writer's (`gameScoreOf`) and a refused batch's count (`countGameResultsDiffering`)
 * both ask it.
 */
function sideScoreDiffers(stored: Pick<SportEventRoundMatchGame, 'sideResults'>, side: GameSideScoreWrite): boolean {
  const held = sideFinalScoreOf(stored, side.sideNumber);
  const incoming = side.score === null ? null : { score: side.score, shootoutScore: side.shootoutScore };
  return held === null || incoming === null ? held !== incoming : !SIDE_SCORE.equal(incoming, held);
}

/**
 * How many of a batch's results differ from the stored ones (#3798), for a batch the publisher
 * refuses (an event past its correction window, every Game of it decided): each final game the
 * feed maps to one of the event's Games, by each side's score and each side's periods of play,
 * through the same comparisons the writer decides by (`sideScoreDiffers`, `sidePeriodsDiffer`). It
 * writes nothing. A game the feed maps to no Game of the event, or whose teams are not its match's,
 * is not counted: the writer would not write it either. Four statements at most: the ids
 * of the Games the finals name and those Games' results, then their matches' sides and the feed's teams.
 */
export async function countGameResultsDiffering(
  deps: Pick<GameScoreWriterDeps, 'providerCode' | 'matches' | 'games' | 'eventParticipants' | 'mappings'>,
  event: LiveScoreTargetEvent,
  games: readonly GameScoreUpdate[],
): Promise<number> {
  const finals = games.filter((game) => game.state === ProviderGameState.FINAL);
  if (finals.length === 0) return 0;
  const feedByExternalId = new Map(finals.map((feed) => [feed.providerGameId, feed] as const));
  const feedByGameId = new Map((await deps.games.findGameIdsByProviderExternalIds(event.id, deps.providerCode, [...feedByExternalId.keys()])).flatMap(({ gameId, externalId }) => {
    const feed = feedByExternalId.get(externalId);
    return feed === undefined ? [] : [[gameId, feed] as const];
  }));
  const placed = (await deps.matches.findResultsByGameIds([...feedByGameId.keys()])).flatMap(({ match, game: stored }) => {
    const feed = feedByGameId.get(stored.id);
    return feed === undefined ? [] : [{ feed, stored, match }];
  });
  if (placed.length === 0) return 0;
  const sidesOf = await participantsOfSides(deps, placed.map(({ match }) => match));
  const teamsOf = await participantsOfTeams(deps, event.id, placed.map(({ feed }) => feed));
  return placed.reduce((count, { feed, stored, match }) => {
    const result = resultFromGame(feed, match, sidesOf, teamsOf, stored.gameNumber, stored.isNeutralSite);
    if (result === null) return count;
    const scores = result.sides.filter((side) => sideScoreDiffers(stored, side)).length;
    const { periodScores: feedPeriods } = feed;
    const feedSides = match.slot.periods === null || feedPeriods === undefined ? null : feedSidesOf(feed, match, sidesOf, teamsOf);
    const periods = feedSides === null || feedPeriods === undefined ? 0 : [
      { sideNumber: feedSides.home, periodScores: feedPeriods.map(({ kind, periodNumber, home }) => ({ kind, periodNumber, score: home })) },
      { sideNumber: feedSides.away, periodScores: feedPeriods.map(({ kind, periodNumber, away }) => ({ kind, periodNumber, score: away })) },
    ].filter(({ sideNumber, periodScores }) => sidePeriodsDiffer(stored, sideNumber, periodScores)).length;
    return count + scores + periods;
  }, 0);
}

/** The standing override of one fact of one side of one Game in the batch, or null. */
type StandingOf = (fact: AdminOverrideFact, gameId: string, sideNumber: number) => StandingAdminOverride | null;

/** What the batch's writes do to standing overrides: written with the values, flagged and recorded after. */
interface OverrideOutcomes {
  effects: AdminOverrideSyncEffect[];
  flags: AdminOverrideFlagRaise[];
  rows: SyncWriteDetailRow[];
}

function emptyOverrideOutcomes(): OverrideOutcomes {
  return { effects: [], flags: [], rows: [] };
}

function addOutcomes(into: OverrideOutcomes, from: OverrideOutcomes): void {
  into.effects.push(...from.effects);
  into.flags.push(...from.flags);
  into.rows.push(...from.rows);
}

/** One side's score in a Game as the write names it, and where the side played. */
type WrittenSideScore = GameSideScoreWrite & { homeAway: HomeAway };

const SIDE_SCORE = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_SIDE_SCORE];

/**
 * Each side's score in one Game as the feed's write leaves it (#3284): the feed's, unless a root
 * admin's correction of the side's final holds it out (`decideAutoWrite`), when the side keeps
 * the stored score. Where the side played is always the feed's. With what the write does to each
 * override it reached, the flag the findings list hears, and one change row per such side.
 */
function decideSideScores(
  providerCode: ProviderCode,
  standingOf: StandingOf,
  gameId: string,
  externalId: string,
  stored: SportEventRoundMatchGame | null,
  sides: readonly WrittenSideScore[],
): OverrideOutcomes & { sides: WrittenSideScore[] } {
  const outcomes = emptyOverrideOutcomes();
  const decided = sides.map((side) => {
    const override = standingOf(AdminOverrideFact.GAME_SIDE_SCORE, gameId, side.sideNumber);
    if (override === null) return side;
    const held = stored === null ? null : sideFinalScoreOf(stored, side.sideNumber);
    const incoming = side.score === null ? null : { score: side.score, shootoutScore: side.shootoutScore };
    const outcome = decideAutoWrite(SIDE_SCORE, override, held, incoming);
    if (outcome.effect !== null) outcomes.effects.push(outcome.effect);
    if (outcome.flag !== null) outcomes.flags.push({ overrideId: override.id, flag: outcome.flag });
    if (incoming !== null) {
      outcomes.rows.push({
        adminOverrideId: override.id,
        entityType: SyncWriteSubject.ADMIN_OVERRIDE, providerCode, externalId, internalId: gameId,
        before: { sideScore: held === null ? null : SIDE_SCORE.toStored(held) }, after: { sideScore: SIDE_SCORE.toStored(incoming) }, disposition: OVERRIDE_DISPOSITIONS[outcome.decision],
      });
    }
    // The admin's score stands: the side keeps what is stored.
    return outcome.decision === AutoWriteDecision.KEEP_ENTRY && held !== null ? { ...side, score: held.score, shootoutScore: held.shootoutScore } : side;
  });
  return { ...outcomes, sides: decided };
}

const GAME_STATUS = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_STATUS];

/**
 * Each placed game's status against a root admin's standing correction of it (#3284), decided by
 * `decideAutoWrite`: while the feed's status differs the game is held, and takes nothing from the
 * feed (no score, result or status); the feed's same status closes the correction. A single game's
 * status is its match's, which its Game 1 takes with it. With what the write does to each override
 * it reached, the flag the findings list hears, and one change row per such game.
 */
function decideGameStatuses(
  providerCode: ProviderCode,
  standing: readonly StandingAdminOverride[],
  placed: readonly PlacedGame[],
): OverrideOutcomes & { heldGameIds: ReadonlySet<string> } {
  const outcomes = emptyOverrideOutcomes();
  const heldGameIds = new Set<string>();
  for (const { feed, gameId, match } of placed) {
    const override = standing.find(({ fact, where }) => fact === AdminOverrideFact.GAME_STATUS && where.gameId === gameId);
    if (override === undefined) continue;
    const incoming = GAME_STATUS_BY_STATE[feed.state];
    const outcome = decideAutoWrite(GAME_STATUS, override, match.status, incoming);
    if (outcome.effect !== null) outcomes.effects.push(outcome.effect);
    if (outcome.flag !== null) outcomes.flags.push({ overrideId: override.id, flag: outcome.flag });
    outcomes.rows.push({
      adminOverrideId: override.id,
      entityType: SyncWriteSubject.ADMIN_OVERRIDE, providerCode, externalId: feed.providerGameId, internalId: gameId,
      before: { status: match.status }, after: { status: incoming }, disposition: OVERRIDE_DISPOSITIONS[outcome.decision],
    });
    if (outcome.decision === AutoWriteDecision.KEEP_ENTRY) heldGameIds.add(gameId);
  }
  return { ...outcomes, heldGameIds };
}

/** A match's final result in this batch, read against the match as the batch last wrote it. */
interface FinalResult {
  match: SportEventRoundMatchResults;
  /** The provider game it comes from; a series' games, comma-separated. */
  externalId: string;
  resultOn(match: SportEventRoundMatchResults): MatchResultFromGame | null;
}

/** Whether a provider game can be this match's game, by when it kicks off. */
type GameFit = (game: GameScoreUpdate, match: SportEventRoundMatchResults) => boolean;

/** Any game of the match's two teams can be its game: a fed competition's feed lists only its own games. */
const anyGameFits: GameFit = () => true;

/**
 * A game is the match's only if it kicks off after both sides were set (10h.2d), so an earlier
 * meeting of the two teams (a regular-season game) never links; a game whose kickoff the feed does
 * not give is not linked. A match whose sides' times are not known (set before they were stored)
 * takes any game of its two teams, as before.
 */
const kicksOffAfterSidesSet: GameFit = (game, match) => {
  const setAt = sidesSetAt(match);
  if (setAt === null) return true;
  return game.scheduledAt !== undefined && Date.parse(game.scheduledAt) > setAt.getTime();
};

/** What placing the unmapped games writes, and the findings it raises. */
interface GamePlacement {
  placed: PlacedGame[];
  created: SportEventRoundMatchGameCreate[];
  mapped: { sportEventRoundMatchGameId: string; externalId: string }[];
  moved: { id: string; movedToGameId: string }[];
  /** The events a Game was made in or moved out of: their slots choose their tiebreaker games again (#2048). */
  gamesChangedEventIds: Set<string>;
  /** The events a Game moved out of: their picks on it are voided (#2016). */
  movedFromEventIds: Set<string>;
  findings: LiveScoreGameFinding[];
  ambiguous: GameScoreUpdate[];
  /** Each series' games numbered past its length, with its match, by match id: the feed and the bracket disagree. */
  overLength: Map<string, OverLengthGames>;
  /** The new games of each series that waits on a game that could not be read (#4602), by match id: placed nowhere this batch. */
  seriesWaiting: Map<string, GameScoreUpdate[]>;
}

/** A series' games the feed numbers past its length, with the series' match. */
interface OverLengthGames {
  match: SportEventRoundMatchResults;
  games: GameScoreUpdate[];
}

/**
 * Each unmapped game at the Game of its number in the one match with both sides known whose two
 * teams are its own, where no other game of the batch claims that Game. A Game mapped to another
 * id the batch does not carry takes the new id (re-issued); a game mapped to a Game of another
 * event marks that Game moved to this one. What a batch with a game that could not be read may not
 * decide (#4602) is `short-game-list.ts`'s: no new game of a series it may be of is placed, no id
 * that may still be listed is re-issued, and a pair's one match is not given to one of its two games.
 */
function placeUnmappedGames(
  games: readonly GameScoreUpdate[],
  matches: readonly SidedMatch[],
  storedGames: readonly ProviderMappedGame[],
  batchIds: ReadonlySet<string>,
  unread: readonly UnreadGame[],
  elsewhere: ReadonlyMap<string, GameHeldElsewhere>,
  sidesOf: ReadonlyMap<string, string>,
  teamsOf: ReadonlyMap<string, string>,
  sportEventId: string,
  fits: GameFit,
): GamePlacement {
  const placement: GamePlacement = { placed: [], created: [], mapped: [], moved: [], gamesChangedEventIds: new Set(), movedFromEventIds: new Set(), findings: [], ambiguous: [], overLength: new Map(), seriesWaiting: new Map() };
  if (games.length === 0) return placement;
  const matchesByTeams = groupByTeams(matches, (match) => {
    const [first, second] = match.sides.map((side) => (side.sportEventParticipantId === null ? undefined : sidesOf.get(side.sportEventParticipantId)));
    return [first, second];
  });
  const gamesByTeams = groupByTeams(games, (game) => [teamsOf.get(game.homeTeamExternalId), teamsOf.get(game.awayTeamExternalId)]);
  const mayBeListed = (providerGameId: string) => batchIds.has(providerGameId) || mayStillBeListed(unread, providerGameId);
  const storedByPlace = new Map(storedGames.map((each) => [gamePlaceKey(each.game.sportEventRoundMatchId, each.game.gameNumber), each]));
  for (const [teams, fitting] of gamesByTeams) {
    const matchesOfTeams = matchesByTeams.get(teams) ?? [];
    for (const feed of fitting) {
      const gameNumber = feed.gameNumber ?? 1;
      const candidates = matchesOfTeams.filter((match) => fits(feed, match));
      const targets = candidates.filter((match) => gameNumber <= match.slot.seriesGames);
      const onlyCandidate = soleItem(candidates);
      if (onlyCandidate !== undefined && onlyCandidate.slot.seriesGames > 1 && seriesOfFeedWaits(feed, onlyCandidate, storedGames, unread)) {
        placement.seriesWaiting.set(onlyCandidate.id, [...(placement.seriesWaiting.get(onlyCandidate.id) ?? []), feed]);
        continue;
      }
      if (onlyCandidate !== undefined && targets.length === 0 && onlyCandidate.slot.seriesGames > 1) {
        placement.overLength.set(onlyCandidate.id, { match: onlyCandidate, games: [...(placement.overLength.get(onlyCandidate.id)?.games ?? []), feed] });
        continue;
      }
      const match = soleItem(targets);
      const claimants = match === undefined ? [] : fitting.filter((other) => (other.gameNumber ?? 1) === gameNumber && fits(other, match));
      if (match === undefined || claimants.length !== 1) {
        if (targets.length > 1 || claimants.length > 1) {
          placement.ambiguous.push(feed);
          // Where games link by time, two fitting games are an admin's to settle (10h.2d): never by order.
          if (fits === kicksOffAfterSidesSet) placement.findings.push({ kind: ProviderSyncFindingKind.GAME_MATCH_AMBIGUOUS, providerValue: feed.providerGameId });
        }
        continue;
      }
      const stored = storedByPlace.get(gamePlaceKey(match.id, gameNumber));
      // The Game's own id is still in the feed, or may be: two provider games for one Game. So are a
      // pair's two games for its one match when only one of them read (#4602).
      if ((stored?.externalId != null && mayBeListed(stored.externalId)) || (match.slot.seriesGames === 1 && hasUnreadOfPair(unread, teamsOfFeed(feed), isStoredIn(storedGames)))) {
        placement.ambiguous.push(feed);
        continue;
      }
      const gameId = stored?.game.id ?? randomUUID();
      if (stored === undefined) {
        placement.created.push({ id: gameId, sportEventId, sportEventRoundMatchId: match.id, sportEventSlotId: slotOfMatch(match, storedGames), gameNumber, isNeutralSite: matchIsNeutralSite(match), scheduledDate: null, scheduledDatePrecision: null });
        placement.gamesChangedEventIds.add(sportEventId);
      }
      placement.mapped.push({ sportEventRoundMatchGameId: gameId, externalId: feed.providerGameId });
      placement.placed.push({ feed, gameId, gameNumber, match, stored: stored?.game ?? null });
      const movedFrom = elsewhere.get(feed.providerGameId);
      if (movedFrom !== undefined) {
        placement.moved.push({ id: movedFrom.sportEventRoundMatchGameId, movedToGameId: gameId });
        placement.gamesChangedEventIds.add(movedFrom.sportEventId);
        placement.movedFromEventIds.add(movedFrom.sportEventId);
        placement.findings.push({ kind: ProviderSyncFindingKind.GAME_MOVED, providerValue: feed.providerGameId });
      } else if (stored?.externalId != null) {
        placement.findings.push({ kind: ProviderSyncFindingKind.GAME_ID_REISSUED, providerValue: feed.providerGameId });
      }
    }
  }
  return placement;
}

/** A feed game's two teams by the provider's ids. */
function teamsOfFeed(feed: GameScoreUpdate): ProviderGameTeams {
  return { homeExternalId: feed.homeTeamExternalId, awayExternalId: feed.awayTeamExternalId };
}

/** Whether a Game of the event holds a provider id. */
function isStoredIn(storedGames: readonly ProviderMappedGame[]): (providerGameId: string) => boolean {
  const ids = new Set(storedGames.flatMap(({ externalId }) => externalId ?? []));
  return (providerGameId) => ids.has(providerGameId);
}

/** Whether the series a feed game is of waits on a game of the batch that could not be read (`seriesWaitsOnUnread`, #4602). */
function seriesOfFeedWaits(feed: GameScoreUpdate, match: SportEventRoundMatchResults, storedGames: readonly ProviderMappedGame[], unread: readonly UnreadGame[]): boolean {
  if (unread.length === 0) return false;
  const storedGameIds = new Set(storedGames.flatMap(({ game, externalId }) => (game.sportEventRoundMatchId === match.id && externalId !== null ? [externalId] : [])));
  return seriesWaitsOnUnread(unread, { teams: teamsOfFeed(feed), storedGameIds }, isStoredIn(storedGames));
}

function gamePlaceKey(sportEventRoundMatchId: string, gameNumber: number): string {
  return JSON.stringify([sportEventRoundMatchId, gameNumber]);
}

/** The slot a match is played in, as its Games carry it: every match has its Game 1. */
function slotOfMatch(match: SportEventRoundMatchResults, storedGames: readonly ProviderMappedGame[]): string {
  const game = storedGames.find((each) => each.game.sportEventRoundMatchId === match.id);
  if (game === undefined) throw new Error(`Match ${match.id} has no Game: every match is loaded with its Game 1.`);
  return game.game.sportEventSlotId;
}

/** A best-of series this batch scored, counted by the one series count (`seriesStandingOf`). */
interface SeriesStanding extends SeriesCount {
  match: SportEventRoundMatchResults;
  externalId: string;
  /** The series' Games this batch placed a game at. */
  gameIds: readonly string[];
}

/** The series this batch counted: those it decides from, and those whose Games do or do not fit them. */
interface SeriesCounts {
  standings: SeriesStanding[];
  /** Each series whose Games do not fit it: SERIES_GAMES_DO_NOT_FIT is raised on its match. */
  unfit: LiveScoreSeriesFinding[];
  /** The match of each other series counted: its SERIES_GAMES_DO_NOT_FIT, if open, is resolved. */
  fitMatchIds: string[];
  /** The slot of each decided series whose Games' new scores move its tiebreaker total (`movesTiebreakerTotal`), whether or not its winner changes. */
  tiebreakerMovedSlotIds: string[];
}

/**
 * Each series match this batch placed a game at, from its Games as this sync leaves them: stored,
 * with this sync's scores over them. A series whose Games do not fit it is left alone and raised
 * (#3656, §17: a mismatch is raised, not bridged), in play or decided: one with more decided games
 * than it can have (more than its length, or a side past the wins it takes), and a decided one they
 * leave with no winner. A decided series they give to the other side is no mismatch: its result is
 * written. A series that may have a game of this batch that could not be read (#4494, #4602) is
 * counted, but neither raised nor cleared: whether its Games fit it is not known until that game reads.
 */
function seriesStandings(
  placed: readonly PlacedGame[],
  overLength: ReadonlyMap<string, OverLengthGames>,
  storedGames: readonly ProviderMappedGame[],
  scored: readonly ScoredGameWrite[],
  unread: readonly UnreadGame[],
): SeriesCounts {
  // Each series match with a game of it this batch placed, or one past its length.
  const seriesMatches = new Map([...placed.filter(({ match }) => match.slot.seriesGames > 1), ...overLength.values()].map(({ match }) => [match.id, match]));
  const scoreOf = new Map(scored.map(({ write, winnerSideNumber }): [string, Omit<SeriesGameState, 'id' | 'gameNumber'>] => [write.id, {
    status: write.status,
    winnerSideNumber,
    sides: write.sides.map(({ sideNumber, score, shootoutScore }) => ({ sideNumber, score, shootoutScore })),
  }]));
  // Each series Game by id, with its match: a Game this sync scores reads as this sync writes it.
  const gamesById = new Map<string, { matchId: string; game: SeriesGameState }>();
  const add = (matchId: string, game: SeriesGameState) => gamesById.set(game.id, { matchId, game: { ...game, ...scoreOf.get(game.id) } });
  for (const { game } of storedGames) {
    if (seriesMatches.has(game.sportEventRoundMatchId)) add(game.sportEventRoundMatchId, seriesGameStateOf(game));
  }
  for (const each of placed) {
    if (!seriesMatches.has(each.match.id)) continue;
    add(each.match.id, each.stored === null
      ? { id: each.gameId, gameNumber: each.gameNumber, status: MatchStatus.SCHEDULED, winnerSideNumber: null, sides: [] }
      : seriesGameStateOf(each.stored));
  }
  const counts: SeriesCounts = { standings: [], unfit: [], fitMatchIds: [], tiebreakerMovedSlotIds: [] };
  for (const match of seriesMatches.values()) {
    const placedHere = placed.filter((each) => each.match.id === match.id);
    const beyond = overLength.get(match.id)?.games ?? [];
    const games = [...gamesById.values()].flatMap((each) => (each.matchId === match.id ? [each.game] : []));
    const before = storedGames.flatMap(({ game }) => (game.sportEventRoundMatchId === match.id ? [seriesGameStateOf(game)] : []));
    if (movesTiebreakerTotal(match, before, games)) counts.tiebreakerMovedSlotIds.push(match.slot.seasonSlotId);
    const count = beyond.length > 0 ? null : seriesStandingOf(match, games);
    const gameUnread = [...placedHere.map((each) => each.feed), ...beyond].some((feed) => seriesOfFeedWaits(feed, match, storedGames, unread));
    if (count === null || (match.status === MatchStatus.COMPLETED && count.winnerSideNumber === null)) {
      // The Games that count toward it (`countsToSeries`: won in a best-of series, played legs of a tie), with any past its length.
      const decidedGames = games.filter((game) => countsToSeries(match, game)).length + beyond.length;
      if (!gameUnread) counts.unfit.push({ sportEventRoundMatchId: match.id, decidedGames });
      continue;
    }
    if (!gameUnread) counts.fitMatchIds.push(match.id);
    const externalId = placedHere.map((each) => each.feed.providerGameId).join(',');
    counts.standings.push({ match, externalId, ...count, gameIds: placedHere.map((each) => each.gameId) });
  }
  return counts;
}

/** A side's score in a played game, and its shoot-out. */
interface ScoredSide {
  sideNumber: number;
  score: number;
  shootoutScore: number | null;
}

/** A Game's score as this sync writes it, with the side that won it: null until it is final, or when level. */
interface ScoredGameWrite {
  write: SportEventRoundMatchGameScoreWrite;
  winnerSideNumber: number | null;
}

/** Items by their two teams, in either order; an item with a team not known is left out. */
function groupByTeams<T>(items: readonly T[], teamsOf: (item: T) => readonly [string | undefined, string | undefined]): Map<string, T[]> {
  const byTeams = new Map<string, T[]>();
  for (const item of items) {
    const [first, second] = teamsOf(item);
    if (first === undefined || second === undefined) continue;
    const key = [first, second].sort().join('|');
    byTeams.set(key, [...(byTeams.get(key) ?? []), item]);
  }
  return byTeams;
}

/**
 * The status a series puts on its match while no side has won it: in progress once a game has
 * started, scheduled again while none has. Null when there is nothing to write.
 */
function seriesLiveStatusOf(series: SeriesStanding, match: SportEventRoundMatchResults): MatchStatusWrite['status'] | null {
  if (isMatchDecided(match.status)) return null;
  if (!series.started) return match.status === MatchStatus.IN_PROGRESS ? MatchStatus.SCHEDULED : null;
  return MatchStatus.IN_PROGRESS;
}

/** A match with both sides known. */
type SidedMatch = SportEventRoundMatchResults;

function hasBothSides(match: SportEventRoundMatchResults): match is SidedMatch {
  return match.sides.length > 0 && match.sides.every((side) => side.sportEventParticipantId !== null);
}

/** The participant behind each match side, by event-participant id. */
async function participantsOfSides(deps: Pick<GameScoreWriterDeps, 'eventParticipants'>, matches: readonly SportEventRoundMatchStructure[]): Promise<Map<string, string>> {
  const ids = [...new Set(matches.flatMap((match) => match.sides.flatMap((side) => (side.sportEventParticipantId === null ? [] : [side.sportEventParticipantId]))))];
  if (ids.length === 0) return new Map();
  const rows = await deps.eventParticipants.findByIds(ids);
  return new Map(rows.map((row) => [row.id, row.participantId]));
}

/** The participant each provider team is mapped to in the event's sport league, by the provider's team id. */
async function participantsOfTeams(deps: Pick<GameScoreWriterDeps, 'providerCode' | 'mappings'>, sportEventId: string, games: readonly GameScoreUpdate[]): Promise<Map<string, string>> {
  const ids = [...new Set(games.flatMap((game) => [game.homeTeamExternalId, game.awayTeamExternalId]))];
  if (ids.length === 0) return new Map();
  const mappings = await deps.mappings.findByExternalIdsOnEvent(sportEventId, deps.providerCode, ids);
  return new Map(mappings.map((mapping) => [mapping.externalId, mapping.participantId]));
}

/**
 * The match's side numbers the provider's home and away teams are, through each team's provider
 * mapping; null when its teams are not the match's two (a side still to be decided, an unmapped
 * team, or a link to the wrong game).
 */
function feedSidesOf(
  game: GameScoreUpdate,
  match: SportEventRoundMatchStructure,
  sidesOf: ReadonlyMap<string, string>,
  teamsOf: ReadonlyMap<string, string>,
): { home: number; away: number } | null {
  const gameHome = teamsOf.get(game.homeTeamExternalId);
  const gameAway = teamsOf.get(game.awayTeamExternalId);
  const teamOf = (side: SportEventRoundMatchStructure['sides'][number]) => (side.sportEventParticipantId === null ? undefined : sidesOf.get(side.sportEventParticipantId));
  const homeSide = match.sides.find((side) => gameHome !== undefined && teamOf(side) === gameHome);
  const awaySide = match.sides.find((side) => gameAway !== undefined && teamOf(side) === gameAway);
  if (homeSide === undefined || awaySide === undefined || homeSide.sideNumber === awaySide.sideNumber) return null;
  return { home: homeSide.sideNumber, away: awaySide.sideNumber };
}

/**
 * Whether a shoot-out the feed states beside this game decides something (#3839): a level game of
 * its own, or a tie over legs, whose shoot-out follows its last leg when the aggregate is level,
 * whatever that leg's own score. A provider's shoot-out beside anything else is ignored.
 */
function shootoutDecides(match: Pick<SportEventRoundMatchStructure, 'slot'>, game: Pick<GameScoreUpdate, 'homeScore' | 'awayScore'>, gameNumber: number): boolean {
  const format: SeriesFormat = match.slot.seriesFormat;
  switch (format) {
    case SeriesFormat.SINGLE_GAME:
    case SeriesFormat.BEST_OF:
      return game.homeScore === game.awayScore;
    case SeriesFormat.AGGREGATE:
      return gameNumber === match.slot.seriesGames;
  }
}

/**
 * The game's result on the match's sides, or null when its teams are not the match's two (a side
 * still to be decided, an unmapped team, or a link to the wrong game). The provider's home team's
 * side played at HOME and the other AWAY, or both NONE at a neutral site. Level scores with a
 * shoot-out go to the shoot-out's winner; level scores without one are a tie, which only a game
 * that can end level accepts.
 */
function resultFromGame(
  game: GameScoreUpdate,
  match: SportEventRoundMatchStructure,
  sidesOf: ReadonlyMap<string, string>,
  teamsOf: ReadonlyMap<string, string>,
  /** The Game's number in its match, as the game is placed at it. */
  gameNumber: number,
  isNeutralSite: boolean,
): MatchResultFromGame | null {
  if (game.homeScore === null || game.awayScore === null) return null;
  const feedSides = feedSidesOf(game, match, sidesOf, teamsOf);
  if (feedSides === null) return null;
  const shootout = game.homeShootoutScore === undefined || game.homeShootoutScore === null
    || game.awayShootoutScore === undefined || game.awayShootoutScore === null
    ? null
    : { home: game.homeShootoutScore, away: game.awayShootoutScore };
  const kept = shootout !== null && shootoutDecides(match, game, gameNumber) ? shootout : null;
  const home: ScoredSide = { sideNumber: feedSides.home, score: game.homeScore, shootoutScore: kept?.home ?? null };
  const away: ScoredSide = { sideNumber: feedSides.away, score: game.awayScore, shootoutScore: kept?.away ?? null };
  const sides: FeedSideScore[] = [
    { ...home, homeAway: isNeutralSite ? HomeAway.NONE : HomeAway.HOME },
    { ...away, homeAway: isNeutralSite ? HomeAway.NONE : HomeAway.AWAY },
  ].sort((left, right) => left.sideNumber - right.sideNumber);
  return { winnerSideNumber: winnerOfSides([home, away]), sides };
}

/** The Game's status for each state the provider reports a game in. */
const GAME_STATUS_BY_STATE: Readonly<Record<ProviderGameState, MatchStatus>> = {
  [ProviderGameState.SCHEDULED]: MatchStatus.SCHEDULED,
  [ProviderGameState.IN_PROGRESS]: MatchStatus.IN_PROGRESS,
  [ProviderGameState.FINAL]: MatchStatus.COMPLETED,
  [ProviderGameState.POSTPONED]: MatchStatus.POSTPONED,
  [ProviderGameState.CANCELLED]: MatchStatus.CANCELLED,
};

/**
 * The provider's score of the game as its Game holds it, on the match's sides: a played game's
 * score, where each side played and its shoot-out; none for one not under way. Null when there is
 * nothing to write: the Game already holds it, a played game has no score or teams that are not
 * the match's, or the Game is a single game's that the result writes (a final, or a match decided
 * or cancelled). A final Game carries the side that won it, for its series.
 */
function gameScoreOf(
  game: GameScoreUpdate,
  /** The Game's number in its match, as the game is placed at it. */
  gameNumber: number,
  match: SportEventRoundMatchResults,
  sidesOf: ReadonlyMap<string, string>,
  teamsOf: ReadonlyMap<string, string>,
  stored: SportEventRoundMatchGame | null,
  now: Date,
  /** Each side's score as the write leaves it, against the standing overrides of the sides' finals (#3284). */
  decideSides: (sides: readonly WrittenSideScore[]) => WrittenSideScore[],
): Omit<SportEventRoundMatchGameScoreWrite, 'id'> & Pick<ScoredGameWrite, 'winnerSideNumber'> | null {
  const status = GAME_STATUS_BY_STATE[game.state];
  // A single game's Game 1 is its match: its final score is the result's to write (recordResults),
  // and a match with a result, or cancelled, takes no live score.
  if (match.slot.seriesGames === 1 && (status === MatchStatus.COMPLETED || isMatchDecided(match.status))) return null;
  const played = isMatchStarted(status);
  const score = played ? resultFromGame(game, match, sidesOf, teamsOf, gameNumber, matchIsNeutralSite(match)) : null;
  if (played && score === null) return null;
  // A game not under way keeps where its sides play, and has no score.
  const sides = decideSides(score?.sides ?? match.sides.map(({ sideNumber }) => ({
    sideNumber, score: null, shootoutScore: null, homeAway: stored === null ? defaultHomeAway(match, sideNumber) : homeAwayOf(stored, sideNumber),
  })));
  const unchanged = stored !== null && stored.status === status && sides.every((side) => !sideScoreDiffers(stored, side) && homeAwayOf(stored, side.sideNumber) === side.homeAway);
  if (unchanged) return null;
  const completed = status === MatchStatus.COMPLETED;
  return { sportEventRoundMatchId: match.id, status, sides, completedAt: completed ? now : null, winnerSideNumber: completed && score !== null ? winnerOfSides(sides) : null };
}

/** Where a side plays a new Game of its match before the provider says: as it played Game 1. */
function defaultHomeAway(match: SportEventRoundMatchResults, sideNumber: number): HomeAway {
  const gameOne = gameNumbered(match, 1);
  return gameOne === null ? HomeAway.NONE : homeAwayOf(gameOne, sideNumber);
}

/**
 * The status the feed's game moves a single game's match into by its status owner (#3748):
 * CANCELLED once the feed calls off a game not decided; the status the feed lists a game the match
 * holds cancelled in, scheduled, postponed or under way, once it no longer calls it off. Null
 * otherwise: every other move is a score's or a live status's, and the feed's final is the result
 * writer's, which takes it on a cancelled game too (`recordResults`).
 */
function fedGameStatusOf(game: GameScoreUpdate, match: SportEventRoundMatchResults): MatchStatus | null {
  if (game.state === ProviderGameState.CANCELLED) return isMatchDecided(match.status) ? null : MatchStatus.CANCELLED;
  if (match.status !== MatchStatus.CANCELLED || game.state === ProviderGameState.FINAL) return null;
  return GAME_STATUS_BY_STATE[game.state];
}

/**
 * Each single game's status the feed states apart from its scores, written by the status owner
 * (#3748): each match as its write left it, what the writes raise, the matches they decided, and a
 * change row per game. A status the owner refuses (a bracket's game) leaves the game as it was,
 * warned and rowed as unchanged.
 */
async function writeFedGameStatuses(
  deps: GameScoreWriterDeps,
  sportEventId: string,
  placed: readonly PlacedGame[],
): Promise<{ matches: ReadonlyMap<string, SportEventRoundMatchResults>; wrote: EventWrite[]; decidedMatchIds: string[]; rows: SyncWriteDetailRow[] }> {
  const asked = placed.flatMap(({ feed, gameId, match }) => {
    if (match.slot.seriesGames !== 1) return [];
    const status = fedGameStatusOf(feed, match);
    return status === null ? [] : [{ gameId, status, feed, match }];
  });
  const outcomes = await deps.results.writeFedGameStatuses(sportEventId, asked, { source: { kind: 'FEED', providerCode: deps.providerCode }, at: deps.now(), overrideEffects: [] });
  const matches = new Map<string, SportEventRoundMatchResults>();
  const wrote: EventWrite[] = [];
  const decidedMatchIds: string[] = [];
  const rows: SyncWriteDetailRow[] = [];
  for (const outcome of outcomes) {
    const { feed, match } = outcome;
    const row = { entityType: SyncWriteSubject.SPORT_EVENT_ROUND_MATCH, providerCode: deps.providerCode, externalId: feed.providerGameId, internalId: match.id, name: describeMatchPlace(match, { sentenceStart: true }), before: { status: match.status }, after: { status: outcome.status } };
    if ('refused' in outcome) {
      deps.logger?.warn(
        { action: 'liveScore.game.statusRefused', data: { sportEventId, ...matchPlaceOf(match), providerGameId: feed.providerGameId, status: outcome.status, code: outcome.refused.code } },
        'The match refused the status a provider states for its game',
      );
      rows.push({ ...row, after: { status: match.status }, disposition: 'UNCHANGED' });
      continue;
    }
    for (const each of outcome.written.after) matches.set(each.id, each);
    wrote.push(...outcome.written.wrote);
    if (outcome.written.decided) decidedMatchIds.push(match.id);
    rows.push({ ...row, disposition: 'UPDATED' });
  }
  return { matches, wrote, decidedMatchIds, rows };
}

/**
 * The status a game puts on a match that has no result: in progress while it is played, scheduled
 * again once the provider says it has not started, POSTPONED (#1791) when the provider postpones
 * it, and scheduled again once the provider says so. Null when there is nothing to write: the
 * match has a result or was cancelled, a live game has no score yet or teams that are not the
 * match's, or a game not under way meets a match already in its state.
 */
function liveStatusOf(
  game: GameScoreUpdate,
  /** The Game's number in its match, as the game is placed at it. */
  gameNumber: number,
  match: SportEventRoundMatchResults,
  sidesOf: ReadonlyMap<string, string>,
  teamsOf: ReadonlyMap<string, string>,
): MatchStatusWrite['status'] | null {
  if (isMatchDecided(match.status)) return null;
  if (game.state === ProviderGameState.POSTPONED) return match.status === MatchStatus.POSTPONED ? null : MatchStatus.POSTPONED;
  if (game.state !== ProviderGameState.IN_PROGRESS) {
    const backToScheduled = match.status === MatchStatus.IN_PROGRESS
      || (match.status === MatchStatus.POSTPONED && game.state === ProviderGameState.SCHEDULED);
    return backToScheduled ? MatchStatus.SCHEDULED : null;
  }
  if (resultFromGame(game, match, sidesOf, teamsOf, gameNumber, matchIsNeutralSite(match)) === null) return null;
  return match.status === MatchStatus.IN_PROGRESS ? null : MatchStatus.IN_PROGRESS;
}
