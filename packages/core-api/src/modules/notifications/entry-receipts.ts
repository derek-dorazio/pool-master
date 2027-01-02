/**
 * Entry receipts (#867, catalog row D3) for the formats whose members pick games, a pick'em week,
 * a bracket and a survivor week, and for squares. When an entry's picks for an event are
 * submitted, every active owner of its squad gets a receipt listing them, from the contest's
 * league and no other. A squares entry has no submit: its receipt goes when the numbers are drawn,
 * listing its boxes with their numbers.
 *
 * A receipt is queued once per submission: its outbox idempotency key is the entry, the event and
 * the submit time, so submitting a week, changing it back to a draft and submitting it again
 * sends a second one. A squares draw is final, so its receipt is keyed by the entry alone.
 */

import type { EmailSubjectByTemplate } from '../email/email-subjects';
import { displayString, eventNameLabel, roundLabels, type DisplayStringKey } from '@poolmaster/shared/display-strings';
import type { FastifyBaseLogger } from 'fastify';
import type {
  ContestEntryWithSquad,
  EntryNameWithSquad,
  LeagueRepository,
  SportEventRepository,
  SquadMembershipRepository,
  UserRepository,
  EmailTemplateDefinitionReader,
} from '@poolmaster/shared/db';
import {
  EmailSubjectKind,
  isActiveAccount,
  formatPersonName,
  type ContestRow,
  formatSpread,
  type League,
  PickEmMode,
  type SeriesFormat,
  ContestType,
  type SportEvent,
  type SportEventRoundMatchStructure,
  sportVocabulary,
  type SquadMembership,
  type User,
  matchSpread,
  sideOfParticipant,
  itemAt,
  PickHolderKind,
  type EmailTemplateDefinitionOf,
  EntryReceiptKind,
} from '@poolmaster/shared/domain';
import {
  emailRecipientOf,
  buildEmailEventHeader,
  buildEntryUrl,
  type ContestEntryCompletedEmailData,
  type EmailEventHeader,
  type EmailSendInput,
  type EmailService,
  type EntryReceipt,
  type GamePickLine,
} from '../email';
import { pickedSideOf, type GamePickGame, type GamePickTeam, type GamePicksView } from '../selections/prediction-service';
import { holderOf } from '../scoring-families/head-to-head/pick-holder';
import type { SquaresBoard } from '../selections/squares-service';
import { errorMessage } from '../../core/error-message';

const TEMPLATE_KEY = 'CONTEST_ENTRY_COMPLETED';

/**
 * A receipt is sent from what its caller already loaded (#1201): the contest and its entries are
 * never read again here. The league and the owners are, with a submitted week's sport league, and a
 * squares draw's event, which no board reads (#3981).
 */
export interface EntryReceiptDeps {
  /** How many of a bracket's rounds its receipt lists (#4441). */
  emailTemplateDefinitions: Pick<EmailTemplateDefinitionReader, 'definitionOf'>;
  leagues: Pick<LeagueRepository, 'findById'>;
  squadMemberships: Pick<SquadMembershipRepository, 'findBySquads'>;
  users: Pick<UserRepository, 'findByIds'>;
  /** The event a squares receipt is headed with. */
  sportEvents: Pick<SportEventRepository, 'findNoticeEvents'>;
  email: Pick<EmailService, 'sendMany'>;
  appBaseUrl: string;
  logger?: FastifyBaseLogger;
}

/** The submitted week as PredictionService already holds it: the contest, the entry, the event and the entry's owners. */
export interface SubmittedWeek {
  contest: ContestRow;
  entry: ContestEntryWithSquad;
  sportEvent: SportEvent;
  /** The active memberships of the entry's squad, as the submit read them: not read again (#2600). */
  squadMemberships: readonly SquadMembership[];
}

/** The seam PredictionService calls once an entry's picks for an event are submitted. */
export interface GamePicksReceiptNotice {
  /** Never throws: a receipt that cannot be queued is logged, and the submit stands. */
  gamePicksSubmitted(view: GamePicksView, week: SubmittedWeek): Promise<void>;
}

/** What a squares receipt reads of the drawn board. */
export type DrawnSquaresBoard = Pick<SquaresBoard, 'contest' | 'rowTeamName' | 'columnTeamName' | 'boxes' | 'digits'>;

/** The drawn board with the contest's entries, as SquaresService already holds them, and the event it is on. */
export interface DrawnSquares {
  board: DrawnSquaresBoard;
  entries: readonly EntryNameWithSquad[];
  sportEventId: string;
}

/** The seam SquaresService calls once a squares contest's numbers are drawn. */
export interface SquaresDrawnNotice {
  /** Never throws: a receipt that cannot be queued is logged, and the draw stands. */
  squaresDrawn(drawn: DrawnSquares): Promise<void>;
}

/** What every receipt of one contest shares: its league and the squads' active owners. */
interface ReceiptSetting {
  league: League;
  ownersBySquad: ReadonlyMap<string, User[]>;
}

export class EntryReceipts implements GamePicksReceiptNotice, SquaresDrawnNotice {
  constructor(private readonly deps: EntryReceiptDeps) {}

  /**
   * Queues the receipt for a submitted week to every active owner of the entry's squad, in one
   * batch. A failure is logged and never fails the submit: the picks are already saved.
   */
  async gamePicksSubmitted(view: GamePicksView, week: SubmittedWeek): Promise<void> {
    try {
      await this.sendGamePicksReceipt(view, week);
    } catch (error) {
      this.deps.logger?.error({
        action: 'email.entryReceipt.failed',
        data: { contestId: view.contestId, entryId: view.entryId, sportEventId: view.sportEventId, error: errorMessage(error) },
      }, 'Failed to queue an entry receipt');
    }
  }

  private async sendGamePicksReceipt(view: GamePicksView, { contest, entry, sportEvent, squadMemberships }: SubmittedWeek): Promise<void> {
    const setting = await this.loadSetting(contest, squadMemberships);
    if (!setting || view.submittedAt === null) {
      this.deps.logger?.warn({
        action: 'email.entryReceipt.skipped',
        data: { contestId: view.contestId, entryId: view.entryId, sportEventId: view.sportEventId },
      }, 'Skipped an entry receipt because its league is gone or the week is not submitted');
      return;
    }
    const submittedAt = view.submittedAt;
    const receipt = this.receiptOf(view, sportEvent);
    const tiebreaker = describeTiebreaker(view, sportEvent);
    await this.deps.email.sendMany(TEMPLATE_KEY, this.ownerEmails(setting, {
      contest,
      entry,
      event: buildEmailEventHeader(this.deps.appBaseUrl, sportEvent, sportEvent.sportLeagueName),
      about: { kind: EmailSubjectKind.ENTRY_SUBMISSION, entryId: entry.id, sportEventId: sportEvent.id, submittedAt },
      data: { submittedAt, ...(tiebreaker !== null && { tiebreaker }), receipt },
    }));
  }

  /**
   * Queues each entry with a box a receipt of its boxes' numbers, once the squares draw is in.
   * Rows take the away team's score and columns the home team's, as the grid shows them. Every
   * receipt goes to the outbox in one batch (#1171), however many entries hold boxes.
   */
  async squaresDrawn({ board, entries, sportEventId }: DrawnSquares): Promise<void> {
    const { contest, digits } = board;
    try {
      const holding = new Set(board.boxes.map((box) => box.contestEntryId));
      const holders = entries.filter((entry) => holding.has(entry.id));
      const squadIds = [...new Set(holders.map((entry) => entry.squadId))];
      const [memberships, sportEvents] = await Promise.all([
        squadIds.length === 0 ? [] : this.deps.squadMemberships.findBySquads(squadIds),
        this.deps.sportEvents.findNoticeEvents([sportEventId]),
      ]);
      const sportEvent = sportEvents.at(0);
      const setting = sportEvent === undefined ? null : await this.loadSetting(contest, memberships);
      if (sportEvent === undefined || !setting || digits === null) {
        this.deps.logger?.warn({ action: 'email.entryReceipt.skipped', data: { contestId: contest.id } }, 'Skipped squares receipts because the league, the event or the draw is gone');
        return;
      }
      const event = buildEmailEventHeader(this.deps.appBaseUrl, sportEvent, sportEvent.sportLeagueName);
      await this.deps.email.sendMany(TEMPLATE_KEY, holders.flatMap((entry) => {
        const boxes = board.boxes
          .filter((box) => box.contestEntryId === entry.id)
          .map((box) => ({ rowNumber: itemAt(digits.rowDigits, box.rowIndex, 'row digit'), columnNumber: itemAt(digits.columnDigits, box.columnIndex, 'column digit') }))
          .sort((left, right) => left.rowNumber - right.rowNumber || left.columnNumber - right.columnNumber);
        return this.ownerEmails(setting, {
          contest,
          entry,
          event,
          // The draw is final: one receipt per entry.
          about: { kind: EmailSubjectKind.ENTRY, entryId: entry.id },
          data: {
            receipt: {
              kind: EntryReceiptKind.SQUARES,
              rowTeam: board.rowTeamName,
              columnTeam: board.columnTeamName,
              boxes,
            },
          },
        });
      }));
    } catch (error) {
      this.deps.logger?.error({
        action: 'email.entryReceipt.failed',
        data: { contestId: contest.id, error: errorMessage(error) },
      }, 'Failed to queue an entry receipt');
    }
  }

  /**
   * The league and the active owners of the given memberships' squads, each read once however many
   * entries there are (#1201). The memberships come from the caller, which read them already or
   * reads them alongside (#2600). Null when the league is gone.
   */
  private async loadSetting(contest: ContestRow, memberships: readonly SquadMembership[]): Promise<ReceiptSetting | null> {
    const league = await this.deps.leagues.findById(contest.leagueId);
    if (!league) return null;
    const userIds = [...new Set(memberships.map((membership) => membership.userId))];
    const users = userIds.length === 0 ? [] : await this.deps.users.findByIds(userIds);
    const activeUserById = new Map(users.filter(isActiveAccount).map((user) => [user.id, user]));
    const ownersBySquad = new Map<string, User[]>();
    for (const membership of memberships) {
      const user = activeUserById.get(membership.userId);
      if (user === undefined) continue;
      ownersBySquad.set(membership.squadId, [...(ownersBySquad.get(membership.squadId) ?? []), user]);
    }
    return { league, ownersBySquad };
  }

  /** The receipt for every active owner of the entry's squad, to queue in one batch with the others. */
  private ownerEmails(setting: ReceiptSetting, input: {
    contest: ContestRow;
    entry: EntryNameWithSquad;
    event: EmailEventHeader;
    about: EmailSubjectByTemplate[typeof TEMPLATE_KEY];
    data: Pick<ContestEntryCompletedEmailData, 'submittedAt' | 'tiebreaker' | 'receipt'>;
  }): Array<EmailSendInput<typeof TEMPLATE_KEY>> {
    const { contest, entry, event } = input;
    const { league } = setting;
    const entryUrl = buildEntryUrl(this.deps.appBaseUrl, league.leagueCode, contest.id, entry.id);
    return (setting.ownersBySquad.get(entry.squadId) ?? []).map((user) => ({
      to: emailRecipientOf(user),
      about: input.about,
      league: { id: league.id, name: league.name, leagueCode: league.leagueCode, plan: league.plan },
      refs: { contestId: contest.id },
      data: {
        userName: formatPersonName(user),
        leagueName: league.name,
        event,
        contestName: contest.name,
        teamName: entry.squadName,
        entryName: entry.name,
        entryUrl,
        ...input.data,
      },
    }));
  }

  private receiptOf(view: GamePicksView, sportEvent: SportEvent): EntryReceipt {
    // A pick names its team (#2016); one whose team the game no longer shows is left off, and so is
    // every game outside a ranked pick'em's slate (#2165), which takes no pick.
    const picked = view.games.filter((game) => game.inSlate && pickedTeam(game) !== null);
    switch (view.contestType) {
      case ContestType.PICK_EM:
        return {
          kind: EntryReceiptKind.GAME_PICKS,
          eventName: eventNameLabel(sportEvent),
          games: picked.flatMap((game): GamePickLine[] => {
            const confidence = view.mode === PickEmMode.CONFIDENCE ? game.pick?.confidence ?? undefined : undefined;
            const pick = describePick(game, view.againstTheSpread);
            return pick === null ? [] : [{
              matchup: describeMatchup(game),
              pick,
              ...(confidence !== undefined && { confidence }),
            }];
          }),
        };
      case ContestType.BRACKET:
        return {
          kind: EntryReceiptKind.BRACKET,
          eventName: eventNameLabel(sportEvent),
          rounds: bracketRounds(picked, this.deps.emailTemplateDefinitions.definitionOf(TEMPLATE_KEY)),
          // A bracket's picks lock together, at the event's start.
          changeUntil: view.picksCloseAt,
        };
      case ContestType.SURVIVOR:
        return {
          kind: EntryReceiptKind.SURVIVOR,
          eventName: eventNameLabel(sportEvent),
          picks: picked.flatMap((game) => {
            const team = describePick(game, false);
            return team === null ? [] : [{ team, matchup: describeMatchup(game), kickoff: game.kickoff }];
          }),
        };
    }
  }
}

/** The bracket's picks for its last rounds, the final first, each round named by the slot it is played in. */
function bracketRounds(picked: GamePickGame[], { bracketRoundsShown }: EmailTemplateDefinitionOf<typeof TEMPLATE_KEY>): Array<{ name: string; picks: string[] }> {
  const roundNumbers = [...new Set(picked.map((game) => game.match.roundNumber))].sort((left, right) => right - left);
  const roundName = roundLabels(picked.map((game) => game.match));
  return roundNumbers.slice(0, bracketRoundsShown).map((roundNumber) => ({
    name: roundName(roundNumber),
    picks: picked
      .filter((game) => game.match.roundNumber === roundNumber)
      .sort((left, right) => left.match.matchNumber - right.match.matchNumber)
      .flatMap((game) => describePick(game, false) ?? []),
  }));
}

/**
 * The team a game's pick names: the team on the side the entry's own picks put it on in a bracket
 * (a seat pick's, the team that came through its play-in, #3843), else the game's own team picked;
 * null while a seat's play-in is unplayed.
 */
function pickedTeam(game: GamePickGame): GamePickTeam | null {
  if (game.pick === null) return null;
  const onPickedSide = pickedSideOf(game.sides, game.pick)?.predictedTeam ?? null;
  if (onPickedSide !== null) return onPickedSide;
  const holder = holderOf(game.pick);
  if (holder.kind !== PickHolderKind.TEAM) return null;
  return game.sides.map((side) => side.team).find((team) => team?.sportEventParticipantId === holder.participantId) ?? null;
}

/** "Bears", or "Bears -3.5" against the spread; null when the game no longer shows the team picked. */
function describePick(game: GamePickGame, againstTheSpread: boolean): string | null {
  const team = pickedTeam(game);
  if (team === null) return null;
  const spread = againstTheSpread ? teamSpread(game.match, team) : null;
  return spread === null ? team.name : `${team.name} ${formatSpread(spread)}`;
}

/** The spread the team plays the game at: side 1's spread for side 1's team, its opposite for the other (#2046). */
function teamSpread(match: SportEventRoundMatchStructure, team: GamePickTeam): number | null {
  const spread = matchSpread(match);
  if (spread === null) return null;
  return sideOfParticipant(match, team.sportEventParticipantId)?.spread === spread ? spread : 0 - spread;
}

/**
 * "Bills at Chiefs", or "Bills vs Chiefs" at a neutral site: the sides in the order a schedule
 * names them, as the app lists a game.
 */
function describeMatchup(game: GamePickGame): string {
  const names = game.sides.map((side) => (side.predictedTeam ?? side.team)?.name ?? 'To be decided');
  return names.join(game.isNeutralSite ? ' vs ' : ' at ');
}

/** The guess in words, by how its match is won (#4622). */
const TIEBREAKER_GUESS = {
  SINGLE_GAME: 'email.contestEntryCompleted.tiebreakerGuessSINGLE_GAME',
  BEST_OF: 'email.contestEntryCompleted.tiebreakerGuessBEST_OF',
  AGGREGATE: 'email.contestEntryCompleted.tiebreakerGuessAGGREGATE',
} as const satisfies Record<SeriesFormat, DisplayStringKey>;

/** "45 total points (Bills at Chiefs)": the guess, in the sport's unit, and its game; "212 total points in the last game (Celtics at Lakers)" for a series. None while no match is named for it to guess. */
function describeTiebreaker(view: GamePicksView, sportEvent: SportEvent): string | null {
  if (view.tiebreakerValue === null || view.tiebreakerSeriesFormat === null) return null;
  const vocabulary = sportVocabulary(sportEvent.sport);
  const game = view.games.find((candidate) => candidate.match.id === view.tiebreakerMatchId);
  const total = displayString(TIEBREAKER_GUESS[view.tiebreakerSeriesFormat], { value: view.tiebreakerValue, unit: vocabulary.scoreUnit, match: vocabulary.match.one });
  return game === undefined ? total : `${total} (${describeMatchup(game)})`;
}
