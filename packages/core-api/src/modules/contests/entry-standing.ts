/**
 * One entry's row on its contest's leaderboard, opened (#4096): its place and total in the contest,
 * and its scored picks in one covered slot. It never works a board out for it:
 *
 * - A slot in play, and the contest's place while the contest runs, are a slice of the board the
 *   leaderboard already keeps (`ContestService.keptBoardOf`).
 * - A settled slot, and a completed contest's place, are the entry's own saved rows, read by its id,
 *   with the result lines of its own picks alone asked of the events owner by id. No other entry's
 *   row is read, and no total, score or place is worked out from a result.
 *
 * The row's place and total are always the contest's; the slot's own are beside them.
 *
 * Who may see what is asked here, of each request, after the slice. A lineup's or a bracket's picks
 * are revealed all together, so until then there is no leaderboard and no row to open, the viewer's
 * own included (`getContestEntry` and the pick screens show those). A pick'em or survivor pick is
 * its own team's until its game has kicked off.
 */
import type { FastifyBaseLogger } from 'fastify';
import {
  slotsPlayed,
  CodedError,
  ContestStatus,
  LeaderboardKind,
  LineupValue,
  PickOutcome,
  ScoringDefinition,
  ScoringFamily,
  SeasonSlotStatus,
  isEntrySubmittedOn,
  contestEntrySlotTiebreaker,
  contestRoundCoverage,
  contestSetChoice,
  entryOnlySlotOf,
  firstCoveredSlotOfEvent,
  hasMissedCoveredSlot,
  hasSeveralResults,
  hasSubmittedSlot,
  contestPodiumPlace,
  countedForContest,
  currentRoundNumber,
  finalSlotOf,
  isActiveSquadMembership,
  lineupSpent,
  scoreRankOf,
  settledSideOutcome,
  type ContestCoveredSlot,
  type ContestWithDraw,
  type SportEvent,
  boardCheckTimesOf,
} from '@poolmaster/shared/domain';
import {
  RosterPickPool,
  type ContestEntryRoundMatchPredictionRepository,
  type ContestEntrySlotStandingRepository,
  type ContestEntrySlotStandingResult,
  type ContestEntryStandingRepository,
  type ContestEntryStandingResult,
  type ContestEntryWithSquad,
  type ContestRepository,
  type SettledSlotPick,
  type SportEventParticipantRepository,
  type SportEventRepository,
  type SportLeagueParticipantRepository,
  type SquadMembershipRepository,
} from '@poolmaster/shared/db';
import type { EntryWithSquadReads } from '../contest-entries';
import type { ContestEntryStandingDetailDto } from '@poolmaster/shared/dto';
import type { Clock } from '../../core/clock';
import type { EventGamesReads } from '../events/event-games-reader';
import type { PickedRowReads } from '../events/event-field-reader';
import type { SportEventTierService } from '../events/sport-event-tier-service';
import { weeklyTeamPicks } from '../scoring-families/head-to-head/game-picks';
import { unplayedRoundToParOf } from '../scoring-families/stroke-play/unplayed-rounds';
import { knockoutStandingWithNoFieldRow } from '../scoring-families/head-to-head/score-team';
import { gamePickTeamOf, settledWeekGameSidesOf, teamByFieldRow, weekGameFieldRowIds, weekGameKickoff } from '../selections/week-games';
import { scoreText } from '../../mappers/contests.mapper';
import { toLineupPickScore } from '../../mappers/lineup-leaderboard.mapper';
import type { PickEmBoardGameRow } from '../../mappers/pick-em-leaderboard.mapper';
import {
  pickedParticipantOfRow,
  shownRoundNumbers,
  toContestEntryStandingDetail,
  toEntryBracketGame,
  toEntryStandingPick,
  toPickEmStandingPick,
  toSurvivorStandingPick,
  type EntrySlotDetail,
  type EntryStandingRow,
  type LineupTotals,
  type OpponentOf,
  type PickedParticipant,
} from '../../mappers/contest-entry-standing.mapper';
import type { LineupPickScore, LiveLineups } from './board-detail';
import { bracketSheetOf, type ShownBracketPick } from './bracket-sheet';
import { loadBracketGames, type BracketGames, type BracketStandingsReadDeps } from './bracket-standings';
import {
  buildContestEntryStanding,
  hasUpsetBonus,
  resolveContestCountingRule,
  resolveContestScoringDefinition,
  settledContestEntryStandings,
} from './contest-leaderboard-calculator';
import {
  loadContestScoringConfiguration,
  loadEventPicks,
  loadScoredMatches,
  pickedRowScores,
  submittedLeaderboardEntries,
  type ContestLeaderboardReadDeps,
} from './contest-leaderboard-reads';
import { shownPickValue, shownPriceRosterSize } from './entry-lineup';
import { areMatchPicksRevealed } from './entry-window';
import { DEFAULT_BOARD, leaderboardKindOf } from './leaderboard-kinds';
import type { LeaderboardRow } from './leaderboard-narrowing';
import { leaderboardScoringRefusal, type ContestService, type KeptBoard, type StoredBoardOf } from './service';
import { toSettledStanding } from './settled-contest-checks';
import type { GamePicks } from '../contest-entry-picks/game-picks';

export interface ContestEntryStandingServiceDeps extends Pick<ContestLeaderboardReadDeps, 'compositeTotals' | 'fieldGames' | 'configurations' | 'picks'> {
  /** The boards the leaderboards answer from, kept by their one cache. */
  boards: Pick<ContestService, 'keptBoardOf'>;
  contests: Pick<ContestRepository, 'findWithDrawById'>;
  entriesWithSquads: Pick<EntryWithSquadReads, 'findByIdWithSquad'>;
  squadMemberships: Pick<SquadMembershipRepository, 'findByLeagueAndUser'>;
  standings: Pick<ContestEntryStandingRepository, 'findOfEntry' | 'findSettledChampionOfEntry' | 'findSettledSurvivorSeasonOfEntry'>;
  slotStandings: Pick<ContestEntrySlotStandingRepository, 'findOfEntryInSlot' | 'findSettledPicksOfEntry' | 'findSettledSeasonTeamPicksOfEntry' | 'findSettledSurvivorOutcomeOfEntry' | 'findSlotsSettled'>;
  sportEvents: Pick<SportEventRepository, 'findContestEvents'>;
  /** The entry's own picks' rows and result lines, and what explaining their scores reads of the rest of the field. */
  eventField: PickedRowReads;
  eventGames: Pick<EventGamesReads, 'eventShapes' | 'matchSchedules'>;
  seats: BracketStandingsReadDeps['seats'];
  predictions: Pick<ContestEntryRoundMatchPredictionRepository, 'findByEntryAndEvent'>;
  gamePicks: Pick<GamePicks, 'findInSeasonSlots'>;
  fieldRows: Pick<SportEventParticipantRepository, 'findByIds' | 'isSeated'>;
  participants: Pick<SportLeagueParticipantRepository, 'findByIds'>;
  tiers: Pick<SportEventTierService, 'pickValuesOfRows'>;
  logger: Pick<FastifyBaseLogger, 'debug' | 'info'>;
  now: Clock;
}

/** Which entry's row is opened, on which covered slot, and who asks. */
export interface EntryStandingRequest {
  contestId: string;
  entryId: string;
  contestSeasonSlotId: string;
  viewerUserId: string;
}

/** An entry of a contest, on the covered slot shown. */
interface OpenedRow {
  contest: ContestWithDraw;
  entry: ContestEntryWithSquad;
  slot: ContestCoveredSlot;
  /** Whether the contest's place and total are saved rows: it completed, and something in it counted. */
  completed: boolean;
}

/** Opens one entry's row on its contest's leaderboard; see the file comment for what it reads. */
export class ContestEntryStandingService {
  constructor(private readonly deps: ContestEntryStandingServiceDeps) {}

  /**
   * One entry's standing in its contest and its scored picks in one covered slot, for its row opened
   * on a leaderboard, whatever the contest type.
   * Returns: the row (place, total, its type's own facts), the slot's own place and total, and the
   * picks there the viewer may see.
   * Don't use for: a leaderboard's rows (`ContestService.getLeaderboard` and its siblings), or an
   * entry's picks on a pick screen (`ContestService.getEntryDetail`, `PredictionService`).
   */
  async getEntryStanding(request: EntryStandingRequest): Promise<ContestEntryStandingDetailDto> {
    const { contestId, entryId, contestSeasonSlotId, viewerUserId } = request;
    this.deps.logger.debug({ contestId, entryId, contestSeasonSlotId }, 'contest entry standing start');
    const contest = await this.deps.contests.findWithDrawById(contestId);
    if (contest === null) throw new CodedError('CONTEST_NOT_FOUND', `Contest not found: ${contestId}`);
    const kind = leaderboardKindOf(contest);
    if (kind === null) {
      throw new CodedError('CONTEST_FORMAT_MISMATCH', 'A squares contest\'s entries claim boxes: its grid is its leaderboard, and has no rows to open.');
    }
    const slot = slotsPlayed(contest.coveredSlots).find((covered) => covered.contestSeasonSlotId === contestSeasonSlotId);
    if (slot === undefined) throw new CodedError('CONTEST_SLOT_NOT_IN_CONTEST', 'That slot is not one this contest plays.');
    const entry = await this.deps.entriesWithSquads.findByIdWithSquad(entryId);
    if (entry?.contestId !== contestId) throw new CodedError('CONTEST_ENTRY_NOT_FOUND', `Contest entry not found for contest ${contestId} and squad ${entryId}`);

    const opened: OpenedRow = { contest, entry, slot, completed: contest.status === ContestStatus.COMPLETED && countedForContest(contest) };
    const { row, shown, settled } = await this.open(kind, opened, viewerUserId);
    // A settled slot's results are saved and no longer move, so nothing asks for them again.
    const now = this.deps.now();
    const times = boardCheckTimesOf(settled ? ContestStatus.COMPLETED : contest.status, now);
    const eliminatedInSlotId = row.standing.kind === LeaderboardKind.SURVIVOR ? row.standing.eliminatedInSlotId : null;
    const slotMissed = hasMissedCoveredSlot(contest, entry, slot, eliminatedInSlotId, now);
    this.deps.logger.info({ contestId, entryId, contestSeasonSlotId, kind, completed: opened.completed }, 'contest entry standing completed');
    return toContestEntryStandingDetail(entry, contestSeasonSlotId, row, { ...shown, slotResult: hasSeveralResults(contest) ? shown.slotResult : null, slotMissed }, times);
  }

  private async open(kind: LeaderboardKind, opened: OpenedRow, viewerUserId: string): Promise<{ row: EntryStandingRow; shown: EntrySlotDetail; settled: boolean }> {
    const settled = opened.completed || opened.slot.gamesSettled;
    switch (kind) {
      case LeaderboardKind.ROSTER:
        return this.openRoster(opened);
      case LeaderboardKind.BRACKET:
        return { ...await this.openBracket(opened), settled };
      case LeaderboardKind.PICK_EM:
        return { ...await this.openPickEm(opened, viewerUserId), settled };
      case LeaderboardKind.SURVIVOR:
        return { ...await this.openSurvivor(opened, viewerUserId), settled };
    }
  }

  // --- A lineup ---

  private async openRoster(opened: OpenedRow): Promise<{ row: EntryStandingRow; shown: EntrySlotDetail; settled: boolean }> {
    const { contest, entry, slot, completed } = opened;
    // An event's standings, and its board, are kept on its first covered slot (#2016).
    const sportEventId = eventOf(slot);
    const eventSlotId = firstCoveredSlotOfEvent(contest, sportEventId) ?? slot.contestSeasonSlotId;
    let slotStanding = await this.deps.slotStandings.findOfEntryInSlot(entry.id, eventSlotId);
    // The entry's own saved result says the event has settled; without one, whether any entry has.
    const settled = completed || slotStanding !== null || (await this.deps.slotStandings.findSlotsSettled([{ contestId: contest.id, contestSeasonSlotId: eventSlotId }])).has(eventSlotId);
    if (!settled) {
      const kept = await this.rosterBoardShowing(contest.id, sportEventId, eventSlotId);
      if (kept.detail !== null) return { row: rosterRowOf(kept.board, entry), shown: await this.liveRosterSlot(contest, entry, sportEventId, kept.detail), settled };
      // The event settled between the two reads, so its board holds no live picks: read what was saved.
      slotStanding = await this.deps.slotStandings.findOfEntryInSlot(entry.id, eventSlotId);
    }
    const configuration = await loadContestScoringConfiguration(this.deps, contest);
    const scoring = resolveContestScoringDefinition(configuration);
    if (!scoring.ok) throw leaderboardScoringRefusal(contest.id, scoring.reason);
    const [row, shown] = await Promise.all([
      completed
        ? this.savedRow(opened, slotStanding, (standing) => ({ totalText: scoreText(scoring.id, standing.totalScore), standing: { kind: LeaderboardKind.ROSTER } }), { kind: LeaderboardKind.ROSTER })
        : this.deps.boards.keptBoardOf(contest.id, LeaderboardKind.ROSTER, DEFAULT_BOARD).then(({ board }) => rosterRowOf(board, entry)),
      this.savedRosterSlot(contest, entry, { sportEventId, eventSlotId, slotStanding }, scoring, resolveContestCountingRule(configuration)),
    ]);
    return { row, shown, settled: true };
  }

  /** The kept board that shows the event: the one a leaderboard read naming no event gets where it does, so no second is worked out, else the event's own. */
  private async rosterBoardShowing(contestId: string, sportEventId: string, eventSlotId: string): Promise<KeptBoard<typeof LeaderboardKind.ROSTER>> {
    const kept = await this.deps.boards.keptBoardOf(contestId, LeaderboardKind.ROSTER, DEFAULT_BOARD);
    return kept.board.sportEventId === sportEventId ? kept : this.deps.boards.keptBoardOf(contestId, LeaderboardKind.ROSTER, eventSlotId);
  }

  /** The entry's picks in an event in play, off what the kept board holds beside its rows: the event's field names them and says how each did. */
  private async liveRosterSlot(contest: ContestWithDraw, entry: ContestEntryWithSquad, sportEventId: string, { field, lineupsByEntry, upsetBonus, unplayedRoundToParText }: LiveLineups): Promise<EntrySlotDetail> {
    const { slotResult, picks, picksOutsideField } = itemById(lineupsByEntry, entry.id, 'lineup beside its board');
    const opponentOf: OpponentOf = (rowId) => {
      const opponent = rowId === null ? undefined : field.get(rowId);
      return opponent === undefined ? null : { name: opponent.name, shortName: opponent.shortName };
    };
    return {
      slotResult,
      picks: {
        kind: LeaderboardKind.ROSTER,
        ...await this.lineupPicks(contest, sportEventId, picks, (rowId) => itemById(field, rowId, 'board field row'), opponentOf),
        upsetBonus,
        unplayedRoundToParText,
        picksOutsideField,
      },
    };
  }

  /**
   * The entry's picks in a settled event: each at its saved score, with its own row's result lines
   * read by id. A covered event of a completed contest that counted for nothing has nothing saved,
   * and lists its picks unscored.
   */
  private async savedRosterSlot(
    contest: ContestWithDraw,
    entry: ContestEntryWithSquad,
    { sportEventId, eventSlotId, slotStanding }: { sportEventId: string; eventSlotId: string; slotStanding: ContestEntrySlotStandingResult | null },
    scoring: Extract<ReturnType<typeof resolveContestScoringDefinition>, { ok: true }>,
    countingRule: ReturnType<typeof resolveContestCountingRule>,
  ): Promise<EntrySlotDetail> {
    if (countingRule === null) throw new Error(`Roster contest ${contest.id} has no counting rule.`);
    const [event, picks, settledPicks] = await Promise.all([
      this.readEvent(sportEventId),
      loadEventPicks(this.deps, [entry.id], [sportEventId], scoring.rosterPickPool),
      slotStanding === null ? [] : this.settledPicksOf(scoring.rosterPickPool, entry.id, eventSlotId),
    ]);
    const submitted = submittedLeaderboardEntries([entry], { sportEventId, entrySlotId: entryOnlySlotOf(contest) }, picks.inField);
    const pickedRowIds = submitted.flatMap((input) => input.picks.map((pick) => pick.sportEventParticipantId));
    const outsideField = submitted.length === 0 ? [] : picks.outsideField.get(sportEventId)?.get(entry.id) ?? [];
    const matches = pickedRowIds.length === 0 && outsideField.length === 0 ? [] : await loadScoredMatches(this.deps, event, scoring.scoring);
    const [rows, teams, seated] = await Promise.all([
      this.deps.eventField.pickedRows(sportEventId, pickedRowIds),
      // A knockout's seeds say what an upset was, and its opponents' names show beside each win.
      matches.length === 0 ? [] : this.deps.eventField.bracketTeams(sportEventId),
      outsideField.length === 0 ? false : this.deps.fieldRows.isSeated(sportEventId),
    ]);
    const scores = await pickedRowScores(this.deps, { contestId: contest.id, sportEventId, rows, teams, matches, event, scoring: scoring.scoring, coverage: scoring.coverage });
    const { direction } = scoring.definition;
    const standingRows = slotStanding === null
      ? submitted.map((input) => buildContestEntryStanding(input, new Map(scores.map((score) => [score.sportEventParticipantId, score])), countingRule, direction))
      : settledContestEntryStandings({ submitted, standings: [toSettledStanding(slotStanding)], settledPicks, scores, direction });
    const shownPicks = standingRows.flatMap((standing) => standing.picks).map((pick) => toLineupPickScore(pick, scoring.id));

    const participantOfRow = new Map(rows.map((row) => [row.entry.id, pickedParticipantOfRow(row)]));
    const opponentOf = await this.opponentNames(shownPicks, teams);
    const standing = knockoutStandingWithNoFieldRow(seated, matches, event);
    return {
      slotResult: slotStanding === null ? null : { displayPosition: slotStanding.displayPosition, totalText: scoreText(scoring.id, slotStanding.totalScore) },
      picks: {
        kind: LeaderboardKind.ROSTER,
        ...await this.lineupPicks(contest, sportEventId, shownPicks, (rowId) => itemById(participantOfRow, rowId, 'picked field row'), opponentOf),
        upsetBonus: hasUpsetBonus(scoring.scoring),
        unplayedRoundToParText: scoreText(ScoringDefinition.STROKES_TO_PAR_TOTAL, unplayedRoundToParOf(scoring.scoring)),
        picksOutsideField: outsideField.map((pick) => ({ pickId: pick.id, participantId: pick.seasonTeam.participantId, participantName: pick.seasonTeam.participantName, standing })),
      },
    };
  }

  private settledPicksOf(pool: RosterPickPool, entryId: string, contestSeasonSlotId: string): Promise<SettledSlotPick[]> {
    switch (pool) {
      case RosterPickPool.EVENT_FIELD:
        return this.deps.slotStandings.findSettledPicksOfEntry(entryId, contestSeasonSlotId);
      case RosterPickPool.SEASON_TEAMS:
        return this.deps.slotStandings.findSettledSeasonTeamPicksOfEntry(entryId, contestSeasonSlotId);
    }
  }

  /** Each opponent's name, for the teams the picks played or play next alone: their short names are read by id. */
  private async opponentNames(picks: readonly LineupPickScore[], teams: readonly { id: string; participantId: string; name: string }[]): Promise<OpponentOf> {
    const opponentIds = new Set(picks.flatMap(({ detail }) => ('scoringFamily' in detail && detail.scoringFamily === ScoringFamily.HEAD_TO_HEAD ? [...detail.games.map((game) => game.opponentId), detail.nextGame?.opponentId ?? null] : [])));
    const opponents = teams.filter((team) => opponentIds.has(team.id));
    const participants = opponents.length === 0 ? [] : await this.deps.participants.findByIds([...new Set(opponents.map((team) => team.participantId))]);
    const shortNameOf = new Map(participants.map((participant) => [participant.id, participant.shortName ?? null]));
    const byRow = new Map(opponents.map((team) => [team.id, { name: team.name, shortName: shortNameOf.get(team.participantId) ?? null }]));
    return (rowId) => (rowId === null ? null : byRow.get(rowId) ?? null);
  }

  /** The lineup's picks with their tiers or prices, and what a budget lineup spent: the one place a live and a settled slot's picks meet. */
  private async lineupPicks(
    contest: ContestWithDraw,
    sportEventId: string,
    picks: readonly LineupPickScore[],
    participantOf: (rowId: string) => PickedParticipant,
    opponentOf: OpponentOf,
  ): Promise<LineupTotals & { picks: ReturnType<typeof toEntryStandingPick>[] }> {
    const lineupValue = contest.typeDefinition.lineupValueShown;
    const values = lineupValue === null || picks.length === 0
      ? null
      : await this.deps.tiers.pickValuesOfRows(sportEventId, contestSetChoice(contest.typeDefinition, contestRoundCoverage(contest).slotDefinitionIds), picks.map((pick) => pick.sportEventParticipantId), await shownPriceRosterSize(this.deps.configurations, contest));
    const shown = picks.map((pick) => toEntryStandingPick(pick, participantOf(pick.sportEventParticipantId), shownPickValue(lineupValue, values ?? undefined, pick.sportEventParticipantId), opponentOf));
    return {
      lineupValue,
      spend: lineupValue !== LineupValue.PRICE ? null : { spent: lineupSpent(shown.map((pick) => pick.price)), salaryCap: values?.salaryCap ?? null },
      roundNumbers: shownRoundNumbers(shown),
      picks: shown,
    };
  }

  // --- A bracket ---

  private async openBracket(opened: OpenedRow): Promise<{ row: EntryStandingRow; shown: EntrySlotDetail }> {
    const { contest, entry, slot, completed } = opened;
    const shownOf = (bracket: BracketGames, picks: readonly ShownBracketPick[]): EntrySlotDetail => ({
      slotResult: null,
      picks: { kind: LeaderboardKind.BRACKET, currentRoundNumber: currentRoundNumber(bracket.games), games: bracketSheetOf(bracket, picks).map(toEntryBracketGame), tiebreakerSeriesFormat: finalSlotOf(contest.coveredSlots)?.seriesFormat ?? null, tiebreakerValue: contestEntrySlotTiebreaker(entry, entryOnlySlotOf(contest)) },
    });
    if (!completed) {
      const { board, detail } = await this.deps.boards.keptBoardOf(contest.id, LeaderboardKind.BRACKET, DEFAULT_BOARD);
      const boardRow = boardRowOf(contest.id, board, entry);
      const row: EntryStandingRow = { ...placeOf(boardRow), totalText: boardRow.totalText, standing: boardRow.standing };
      if (detail !== null) return { row, shown: shownOf(detail.bracket, detail.picksByEntry.get(entry.id) ?? []) };
      // A completed bracket that counted for nothing keeps no live picks beside its board.
      const { bracket, picks } = await this.savedBracket(contest, entry, slot);
      return { row, shown: shownOf(bracket, picks) };
    }
    const [{ bracket, picks }, champion] = await Promise.all([this.savedBracket(contest, entry, slot), this.deps.standings.findSettledChampionOfEntry(entry.id)]);
    const team = champion === null ? undefined : bracket.teams.find((each) => each.id === champion.sportEventParticipantId);
    const row = await this.savedRow(opened, null, (standing) => ({
      totalText: textOf(standing.totalScore),
      standing: {
        kind: LeaderboardKind.BRACKET,
        maxPossiblePoints: standing.totalScore ?? 0,
        champion: champion === null || team === undefined ? null : { sportEventParticipantId: team.id, name: team.name, seedNumber: team.seedNumber ?? null, outcome: champion.result },
      },
    }), { kind: LeaderboardKind.BRACKET, maxPossiblePoints: 0, champion: null });
    return { row, shown: shownOf(bracket, picks) };
  }

  /** The entry's bracket picks as its settle saved them, over the bracket's games: a pick with nothing saved was never decided. */
  private async savedBracket(contest: ContestWithDraw, entry: ContestEntryWithSquad, slot: ContestCoveredSlot): Promise<{ bracket: BracketGames; picks: ShownBracketPick[] }> {
    const event = await this.readEvent(eventOf(slot));
    const [bracket, predictions] = await Promise.all([loadBracketGames(this.deps, contest, event), this.deps.predictions.findByEntryAndEvent(entry.id, event.id)]);
    const picks = predictions.map(({ sportEventRoundMatchId, sportEventParticipantId, fedSeasonSeatId, settled }) => ({
      sportEventRoundMatchId, sportEventParticipantId, fedSeasonSeatId, outcome: settled?.result ?? PickOutcome.PENDING, points: settled?.points ?? null,
    }));
    return { bracket, picks };
  }

  // --- The weekly pools ---

  private async openPickEm(opened: OpenedRow, viewerUserId: string): Promise<{ row: EntryStandingRow; shown: EntrySlotDetail }> {
    const { contest, entry, slot, completed } = opened;
    const weekId = slot.contestSeasonSlotId;
    const slotStanding = slot.gamesSettled ? await this.deps.slotStandings.findOfEntryInSlot(entry.id, weekId) : null;
    const kept = completed ? null : await this.deps.boards.keptBoardOf(contest.id, LeaderboardKind.PICK_EM, DEFAULT_BOARD);
    const boardRow = kept === null ? null : boardRowOf(contest.id, kept.board, entry);
    const row: EntryStandingRow = boardRow === null
      ? await this.savedRow(opened, slotStanding, (standing) => ({ totalText: textOf(standing.totalScore), standing: { kind: LeaderboardKind.PICK_EM, correctPickCount: standing.correctPickCount ?? 0, winningInPlayPickCount: null } }), { kind: LeaderboardKind.PICK_EM, correctPickCount: 0, winningInPlayPickCount: null })
      : { ...placeOf(boardRow), totalText: boardRow.totalText, standing: boardRow.standing };
    const own = await this.isOwnEntry(contest, entry, viewerUserId);
    const liveWeek = kept?.detail.get(weekId);
    const guess = contestEntrySlotTiebreaker(entry, weekId);
    if (liveWeek !== undefined) {
      return {
        row,
        shown: {
          slotResult: liveWeek.resultByEntry.get(entry.id) ?? null,
          picks: {
            kind: LeaderboardKind.PICK_EM,
            picks: (liveWeek.picksByEntry.get(entry.id) ?? []).filter((pick) => own || pick.revealed).map((pick) => toPickEmStandingPick(pick, itemById(liveWeek.games, pick.sportEventRoundMatchId, 'week game'))),
            tiebreakerValue: own || liveWeek.tiebreakerRevealed ? guess : null,
          },
        },
      };
    }
    const picks = await this.weekPicks(contest, entry, slot, own);
    return {
      row,
      shown: {
        slotResult: slotStanding === null ? null : { displayPosition: slotStanding.displayPosition, totalText: textOf(slotStanding.totalScore) },
        picks: { kind: LeaderboardKind.PICK_EM, picks: picks.map(({ pick, game }) => toPickEmStandingPick(pick, game)), tiebreakerValue: own || slot.gamesSettled ? guess : null },
      },
    };
  }

  private async openSurvivor(opened: OpenedRow, viewerUserId: string): Promise<{ row: EntryStandingRow; shown: EntrySlotDetail }> {
    const { contest, entry, slot, completed } = opened;
    const weekId = slot.contestSeasonSlotId;
    const kept = completed ? null : await this.deps.boards.keptBoardOf(contest.id, LeaderboardKind.SURVIVOR, DEFAULT_BOARD);
    const boardRow = kept === null ? null : boardRowOf(contest.id, kept.board, entry);
    const liveWeek = kept?.detail.get(weekId)?.get(entry.id);
    const row: EntryStandingRow = boardRow === null
      ? await this.savedSurvivorRow(opened)
      : { ...placeOf(boardRow), totalText: boardRow.totalText, standing: boardRow.standing };
    const shownOf = (outcome: Extract<EntrySlotDetail['picks'], { kind: typeof LeaderboardKind.SURVIVOR }>['outcome'], pick: Extract<EntrySlotDetail['picks'], { kind: typeof LeaderboardKind.SURVIVOR }>['pick']) =>
      ({ row, shown: { slotResult: null, picks: { kind: LeaderboardKind.SURVIVOR, outcome, pick } } });

    // A week in play shows its pick off the board, scores and all, from its game's kickoff.
    if (!slot.gamesSettled && liveWeek !== undefined && liveWeek.pick !== null) return shownOf(liveWeek.outcome, liveWeek.pick);
    const [own, savedOutcome] = await Promise.all([
      this.isOwnEntry(contest, entry, viewerUserId),
      slot.gamesSettled ? this.deps.slotStandings.findSettledSurvivorOutcomeOfEntry(entry.id, weekId) : null,
    ]);
    const outcome = slot.gamesSettled ? savedOutcome : liveWeek?.outcome ?? null;
    const picked = (await this.weekPicks(contest, entry, slot, own)).at(0);
    if (picked === undefined) return shownOf(outcome, null);
    const { pick, scheduledDate } = picked;
    const isPicked = (side: PickEmBoardGameRow['sides'][number]) => side.team?.sportEventParticipantId === pick.sportEventParticipantId;
    const game: PickEmBoardGameRow = { ...picked.game, sides: picked.game.sides.map((side) => (isPicked(side) ? { ...side, outcome: settledSideOutcome(pick.outcome, side.outcome) } : side)) };
    return shownOf(outcome, toSurvivorStandingPick(game, scheduledDate, pick.sportEventParticipantId));
  }

  /** A completed season's saved place, and how many weeks the entry survived. */
  private async savedSurvivorRow(opened: OpenedRow): Promise<EntryStandingRow> {
    const season = await this.deps.standings.findSettledSurvivorSeasonOfEntry(opened.entry.id);
    return this.savedRow(opened, null, () => {
      if (season === null) throw new Error(`Completed contest ${opened.contest.id} saved no survivor season for entry ${opened.entry.id}.`);
      return { totalText: String(season.weeksSurvived), standing: { kind: LeaderboardKind.SURVIVOR, alive: season.outContestSeasonSlotId === null, eliminatedInSlotId: season.outContestSeasonSlotId, livesLeft: null, currentWeekPick: null } };
    }, { kind: LeaderboardKind.SURVIVOR, alive: false, eliminatedInSlotId: null, livesLeft: null, currentWeekPick: null });
  }

  /**
   * The entry's own stored picks in a week that is not in play (settled, cancelled or still to
   * come), with their games' teams and no score. In a settled week each pick its settle saved a
   * result for; in any other, a pick the viewer may see. A week the entry did not submit counts for
   * nothing, so none of its picks show, as on the board.
   */
  private async weekPicks(contest: ContestWithDraw, entry: ContestEntryWithSquad, slot: ContestCoveredSlot, own: boolean) {
    if (!isEntrySubmittedOn(entry, slot.contestSeasonSlotId)) return [];
    const picks = weeklyTeamPicks(await this.deps.gamePicks.findInSeasonSlots([entry.id], [slot.seasonSlotId]));
    if (picks.length === 0) return [];
    const [event, matches] = await Promise.all([this.readEvent(eventOf(slot)), this.deps.eventGames.matchSchedules(picks.map((pick) => pick.sportEventRoundMatchId))]);
    const now = this.deps.now();
    const matchById = new Map(matches.map((match) => [match.id, match]));
    const visible = picks.flatMap((pick) => {
      const match = matchById.get(pick.sportEventRoundMatchId);
      if (match === undefined) return [];
      const seen = slot.gamesSettled ? pick.settled !== null || slot.status === SeasonSlotStatus.CANCELLED : own || areMatchPicksRevealed(contest.typeDefinition.pickWindow, contest, event, match, now);
      return seen ? [{ pick, match }] : [];
    });
    const rows = visible.length === 0 ? [] : await this.deps.fieldRows.findByIds(weekGameFieldRowIds(visible.map(({ match }) => match)));
    const participants = rows.length === 0 ? [] : await this.deps.participants.findByIds([...new Set(rows.map((row) => row.participantId))]);
    const participantById = new Map(participants.map((participant) => [participant.id, participant]));
    const teamOf = teamByFieldRow(new Map(rows.map((row) => [row.id, gamePickTeamOf(row, participantById.get(row.participantId))])));
    return visible
      .map(({ pick, match }) => {
        const game: PickEmBoardGameRow = { sportEventRoundMatchId: match.id, ...weekGameKickoff(match, event.startDate), status: match.status, ...settledWeekGameSidesOf(match)(teamOf) };
        return {
          pick: { sportEventParticipantId: pick.sportEventParticipantId, confidence: pick.confidence, outcome: pick.settled?.result ?? PickOutcome.PENDING, points: pick.settled?.points ?? null },
          game,
          scheduledDate: match.scheduledDate,
        };
      })
      .sort((left, right) => left.game.kickoff.getTime() - right.game.kickoff.getTime());
  }

  // --- Shared ---

  /**
   * The entry's place and total as its completed contest's settle saved them. An entry that
   * submitted but was ranked nowhere has no place, as on the board; one that never submitted has no
   * row. A slot result with no contest standing beside it is a broken settle, and refused.
   */
  private async savedRow(
    { contest, entry }: OpenedRow,
    slotStanding: ContestEntrySlotStandingResult | null,
    ofStanding: (standing: ContestEntryStandingResult) => Pick<EntryStandingRow, 'totalText' | 'standing'>,
    unranked: EntryStandingRow['standing'],
  ): Promise<EntryStandingRow> {
    const standing = await this.deps.standings.findOfEntry(entry.id);
    if (standing !== null) {
      const { position, displayPosition } = standing;
      // A shared place is saved as it is shown (`scoreRankOf`): any other text than the place alone is a tie's.
      return { position, displayPosition, podiumPlace: contestPodiumPlace(contest, position), tied: position !== null && displayPosition !== scoreRankOf(position, false).displayPosition, ...ofStanding(standing) };
    }
    if (slotStanding !== null) throw new Error(`Completed contest ${contest.id} saved no standing for entry ${entry.id}.`);
    if (!hasSubmittedSlot(entry)) throw new CodedError('CONTEST_ENTRY_NOT_FOUND', `Contest entry not found for contest ${contest.id} and squad ${entry.id}`);
    return { position: null, displayPosition: null, podiumPlace: null, tied: false, totalText: null, standing: unranked };
  }

  private async isOwnEntry(contest: ContestWithDraw, entry: ContestEntryWithSquad, viewerUserId: string): Promise<boolean> {
    const membership = await this.deps.squadMemberships.findByLeagueAndUser(contest.leagueId, viewerUserId);
    return isActiveSquadMembership(membership) && membership.squadId === entry.squadId;
  }

  private async readEvent(sportEventId: string): Promise<SportEvent> {
    const event = (await this.deps.sportEvents.findContestEvents([sportEventId])).at(0);
    // A covered slot points at its event by a foreign key.
    if (event === undefined) throw new Error(`Event ${sportEventId} of a covered slot is not stored.`);
    return event;
  }
}

/** The event playing a covered slot. A slot nothing plays yet has no picks to show. */
function eventOf(slot: ContestCoveredSlot): string {
  if (slot.sportEventId === null) throw new CodedError('CONTEST_LEADERBOARD_PICKS_HIDDEN', 'No event plays that slot yet, so it has no picks to show.');
  return slot.sportEventId;
}

/** The entry's row on a kept board; an entry with none has not submitted, so it has no row to open. */
function boardRowOf<Row extends LeaderboardRow>(contestId: string, board: { entries: readonly Row[] }, entry: Pick<ContestEntryWithSquad, 'id'>): Row {
  const row = board.entries.find((each) => each.id === entry.id);
  if (row === undefined) throw new CodedError('CONTEST_ENTRY_NOT_FOUND', `Contest entry not found for contest ${contestId} and squad ${entry.id}`);
  return row;
}

/** The row an id names on a board or read that holds every row its picks name. */
function itemById<T>(items: ReadonlyMap<string, T>, id: string, what: string): T {
  const item = items.get(id);
  if (item === undefined) throw new Error(`Expected a ${what} for ${id}.`);
  return item;
}

function placeOf({ position, tied, displayPosition, podiumPlace }: Pick<EntryStandingRow, 'position' | 'tied' | 'displayPosition' | 'podiumPlace'>): Pick<EntryStandingRow, 'position' | 'tied' | 'displayPosition' | 'podiumPlace'> {
  return { position, tied, displayPosition, podiumPlace };
}

function rosterRowOf(board: StoredBoardOf<typeof LeaderboardKind.ROSTER>, entry: ContestEntryWithSquad): EntryStandingRow {
  const { position, tied, displayPosition, podiumPlace, totalText, standing } = boardRowOf(board.contestId, board, entry);
  return { position, tied, displayPosition, podiumPlace, totalText, standing };
}

/** A saved total of points as shown; null while there is none. */
function textOf(total: number | null): string | null {
  return total === null ? null : String(total);
}
