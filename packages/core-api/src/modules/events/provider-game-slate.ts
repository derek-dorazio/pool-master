import type { FastifyBaseLogger } from 'fastify';
import { EventWrite, type EventDerivations } from './event-derivations';
import { randomUUID } from 'node:crypto';
import type {
  AdminOverrideRepository,
  SportLeagueParticipantProviderMappingRepository,
  SportEventRoundMatchGameCreate,
  SportEventRoundMatchGameRepository,
  SportEventParticipantRepository,
  SportEventRepository,
  UnitOfWork,
  BracketSyncTarget,
  EventSeasonReader,
} from '@poolmaster/shared/db';
import type { ApiErrorCode } from '@poolmaster/contract';
import {
  ProviderSyncFindingKind,
  ProviderSyncKind,
  compareMatchPlaces,
  eventPlaysMatches,
  eventPlaysOnlyRoundsOfGames,
  isAtPlace,
  isProviderSyncedEvent,
  isMatchUnplayed,
  gameNumbered,
  HomeAway,
  homeAwayOf,
  matchSpread,
  sideParticipantId,
  type MatchPlace,
  MatchPlaceMap,
  matchPlaceOf,
  type SportEventRound,
  type SportEventRoundMatchSchedule,
  type SportEventRoundMatchScheduledGame,
  isSportEventStatusFinished,
  matchIsNeutralSite,
  isRoundlessPostseason,
  matchParticipantIds,
  samePlace,
  type ProviderDateSpan,
  type ProviderCode,
  type ProviderPlace,
  StartPrecision,
  type StartWithPrecision,
  AdminOverrideFact,
  AdminOverrideSubject,
  type AdminOverrideSyncEffect,
  type StandingAdminOverride,
  sidesSetAt,
  providerRowOf,
  soleItem,
  SyncRowFailureReason,
  SyncWriteDisposition,
  SyncWriteSubject,
  gameKickoffWithPrecisionOf, UnplacedProviderGameReason,
  isEventReleased,
  isCodedError,
  AutoWriteDecision,
} from '@poolmaster/shared/domain';
import { DomainEventType } from '../domain-events/domain-event';
import type { DomainEvents } from '../domain-events/domain-events';
import type { ProviderGameTeams, ProviderScheduledGame } from '../ingestion/core/provider-interface';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import { decideAutoWrite, type AdminOverrideFlagRaise } from '../admin-overrides/decide-auto-write';
import { ADMIN_OVERRIDE_FACT_POLICIES } from '../admin-overrides/fact-policies';
import { hasUnreadOfPair, mayStillBeListed, seriesNotWholeRow, seriesWaitsOnUnread, type UnreadGame } from '../ingestion/core/short-game-list';
import { OVERRIDE_DISPOSITIONS, summarizeSyncWriteRows, type FailedSyncRow, type SyncWriteDetailRow, type SyncWriteDiagnostics } from '../ingestion/core/sync-write-diagnostics';
import type { Clock } from '../../core/clock';
import { reseededRounds, roundLooksPlaceable } from './bracket-reseed';
import type { EventGamesReads } from './event-games-reader';
import type { BracketSeatService, SeatedBracket } from './bracket-seat-service';
import { roundTakesMoreGames, type BracketMatchInput, type BracketSideInput, type FeedBracketMatchInput, type SportEventBracketService } from './sport-event-bracket-service';
import { slotRoundsOf, type SlotRounds, type SportEventRoundService } from './sport-event-round-service';
import { standingOverridesToWrite } from '../admin-overrides/scope-locks';

/** The event's rounds as a slate places games in them: its neutral-site rounds, and the round each provider place's slot is. */
interface EventRounds {
  /** The event's rounds, with their slots: whether its rounds of games take later games (`roundTakesMoreGames`). */
  rounds: ReadonlyArray<Pick<SportEventRound, 'slot' | 'roundNumber'>>;
  neutralRounds: ReadonlySet<number>;
  /** The Season slot each of the event's provider places maps to (#2341). */
  slotOfPlace: ReadonlyArray<{ place: ProviderPlace; seasonSlotId: string }>;
  /** The slot each confirmed game is on (#2349, #2442), by the provider's game id. */
  slotOfGame: ReadonlyMap<string, string>;
  /** Each calendar-week slot of the event, with its week (26.4d): a game starting in the week is in it. */
  slotOfWeek: ReadonlyArray<SlotSpan>;
  /** Each date-window slot of the event, with its window (#2241): a game starting in the window is in it. */
  slotOfWindow: ReadonlyArray<SlotSpan>;
  /** The round of a slot a game is in, by the round it states within the slot (#3653): the rounds' own answer. */
  slotRounds: SlotRounds;
  /**
   * Whether the event's competition's field comes from its seats (10h.2d, #3175): its feed lists
   * other games too, so only a game its seated teams play after their seats were set is the event's.
   */
  seatsFed: boolean;
}

/** A provider game listed with both its teams: the only kind a slate pairs, places by its teams, or maps to a Game. */
type PairedScheduledGame = ProviderScheduledGame & { teams: ProviderGameTeams };

/** A provider game listed before its teams are known (#3252): it gives its round's one match a kickoff, and nothing else. */
type TeamlessScheduledGame = ProviderScheduledGame & { teams: null };

/** A slate's input with only the games that name their teams. */
type PairedSlateInput = Omit<ProviderGameSlateInput, 'games'> & { games: readonly PairedScheduledGame[] };

/**
 * The event's stored games as a sync reads them: every match with its Games as they are scheduled,
 * and the provider's id of each Game that holds one. No score is in it, as no placement reads one.
 */
interface StoredGames {
  matches: readonly SportEventRoundMatchSchedule[];
  /** The provider's id of each Game that holds one, by the Game's id. */
  providerIdOf: ReadonlyMap<string, string>;
}

/**
 * The stored games one sync works from (#4035): read once before it writes, passed to every step,
 * and read again only after a step that wrote matches or Games (`afterWrite`).
 */
interface HeldGames extends StoredGames {
  /**
   * The provider ids the feed lists that another event's Game holds (a moved game, which the score
   * sync settles with GAME_MOVED): never written on this event's Games. Read once a sync.
   */
  heldElsewhere: ReadonlySet<string>;
  /**
   * The provider ids the feed lists of the games this sync set aside (#4494) or could not read
   * (#4602): still listed, so each Game holding one keeps it, and its match is no other game's.
   */
  setAside: ReadonlySet<string>;
  /** The games the feed lists that could not be read (#4602): what the rest of the list may not decide (`short-game-list.ts`). */
  unread: readonly UnreadGame[];
}

/** What the games a feed lists are placed by: the event's rounds, its teams' field rows, and its stored games. */
interface Placement {
  eventRounds: EventRounds;
  fieldRows: FieldRows;
  stored: StoredGames & Pick<HeldGames, 'setAside' | 'unread'>;
}

/** Each team's field row, by its provider id, and the listed games the slate reads. */
interface FieldRows {
  rowOf: (teamExternalId: string) => string;
  onField: readonly PairedScheduledGame[];
}

/** A Season slot with the span of time it holds games by: a calendar week's, or a date window's. */
interface SlotSpan {
  span: ProviderDateSpan;
  seasonSlotId: string;
}

/**
 * A provider game as the event's match, with its fed start as one value: a time, or a day only
 * (#3068), the provider's id of its Game 1, which a root admin's entered kickoff is held by (#3066),
 * every game the feed lists for it (a series' later games too), by which the stored match it
 * is is found (`storedMatchesOf`, #3265) and its Games are mapped, and its two teams by the
 * provider's ids, null for a game listed before they are known.
 */
type SlateMatch = BracketMatchInput & { scheduledAt: StartWithPrecision | null; gameOneProviderId: string | null; feedGames: ProviderScheduledGame['games']; teams: ProviderGameTeams | null };

/**
 * One sync's view of the kickoffs root admins entered (#3281): the standing override of each Game's
 * kickoff, read once, and what the sync's kickoff writes did to them, written when it ends.
 */
interface KickoffOverrides {
  standingOf(gameId: string | undefined): StandingAdminOverride | null;
  effects: AdminOverrideSyncEffect[];
  flags: AdminOverrideFlagRaise[];
  /** The change row of each override a fed kickoff met (#3283), as the score sync's period scores have them. */
  rows: SyncWriteDetailRow[];
  providerCode: ProviderCode;
}

const KICKOFF = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_KICKOFF];

/**
 * Whether the sync writes the kickoff the feed sends for a Game (#3281): `decideAutoWrite` against
 * the Game's standing override, whose effect and flag are kept for the sync's end. With none
 * standing the Game takes whatever the feed sends that differs from what it holds; a feed that
 * sends none changes nothing.
 */
function writesFedKickoff(kickoffs: KickoffOverrides, gameId: string | undefined, stored: StartWithPrecision | null, fed: StartWithPrecision | null | undefined): boolean {
  if (fed === null || fed === undefined) return false;
  const standing = kickoffs.standingOf(gameId);
  const outcome = decideAutoWrite(KICKOFF, standing, stored, fed);
  if (outcome.effect !== null) kickoffs.effects.push(outcome.effect);
  if (standing !== null && outcome.flag !== null) kickoffs.flags.push({ overrideId: standing.id, flag: outcome.flag });
  if (standing !== null && gameId !== undefined) {
    kickoffs.rows.push({
      adminOverrideId: standing.id,
      entityType: SyncWriteSubject.ADMIN_OVERRIDE, providerCode: kickoffs.providerCode, internalId: gameId,
      before: { kickoff: stored === null ? null : KICKOFF.toStored(stored) }, after: { kickoff: KICKOFF.toStored(fed) }, disposition: OVERRIDE_DISPOSITIONS[outcome.decision],
    });
  }
  if (outcome.decision === AutoWriteDecision.CLOSE_ENTRY_AND_WRITE) return true;
  return outcome.decision === AutoWriteDecision.WRITE && (stored === null || !KICKOFF.equal(stored, fed));
}


/** The provider's games as the event's matches, and the rounds every one of whose games the feed itself placed (#2241). */
interface Slate {
  matches: SlateMatch[];
  /**
   * The rounds whose games were each placed by the feed, by a place it names or by the window its
   * start falls in, never by a confirmed slot, a calendar week or a stored pair: a round with no
   * matches yet among these is written from the feed's games (`openFeedRounds`).
   */
  feedPlacedRounds: ReadonlySet<number>;
}

/**
 * What one slate sync wrote (#3283): a change row for each of the event's Games it added, moved or
 * removed, and for each kickoff override its fed kickoffs met. A refused or skipped slate wrote none.
 */
export interface ProviderGameSlateWrite {
  writeDiagnostics: SyncWriteDiagnostics;
  /**
   * The provider's games that read and were not written: one naming a round its slot does not have
   * (#4494), set aside before the write, and each game new to a series another of whose games could
   * not be read (#4602). The games that could not be read are the caller's own rows.
   */
  failedRows: FailedSyncRow[];
  /** How many of the listed games (`games`) were set aside whole, nothing of them used. */
  gamesSetAside: number;
}

/** What one slate sync did to the event's games, and why when it did nothing. */
export type ProviderGameSlateOutcome =
  | { outcome: 'LOADED'; sportEventId: string; matchCount: number }
  | { outcome: 'MATCHES_UPDATED'; sportEventId: string; matches: MatchPlace[] }
  | { outcome: 'UNCHANGED'; sportEventId: string }
  | { outcome: 'SKIPPED'; reason: 'NO_EVENT' | 'NOT_SYNCED' | 'PLAYS_NO_GAMES' | 'FINISHED' | 'TEAMS_NOT_IN_FIELD' }
  /** A domain rule refused the slate (#3061): its writes were undone, and the event's GAMES_NOT_SYNCED finding is raised. */
  | { outcome: 'REFUSED'; sportEventId: string; code: ApiErrorCode; message: string };

export interface ProviderGameSlateDeps {
  /** The event, its feed scope (the Season slot each of its provider places names, #2341). */
  sportEvents: Pick<SportEventRepository, 'findBracketSyncTarget' | 'findFeedScope'>;
  /** The games of the feed confirmed on the event's Season slots (#2442). */
  eventSeasons: Pick<EventSeasonReader, 'findPlacedGames'>;
  /** The event's games as they are scheduled and the provider's ids for them, read once a sync and again only after it writes them (#4035). */
  eventGames: Pick<EventGamesReads, 'gameSchedules' | 'gameProviderIds' | 'providerIdsHeldElsewhere'>;
  /** The Game write: a later game of a series, a provider id, a kickoff. */
  games: Pick<SportEventRoundMatchGameRepository, 'applySync'>;
  field: Pick<SportEventParticipantRepository, 'findBySportEvent'>;
  mappings: Pick<SportLeagueParticipantProviderMappingRepository, 'findByExternalIdsOnEvent'>;
  /** A postseason event's Season seats (#2182), which its bracket is built from. */
  seats: Pick<BracketSeatService, 'seatedBracket' | 'followLoadedBracket' | 'isSeatsFed'>;
  bracket: Pick<SportEventBracketService, 'loadBracket' | 'addRoundMatches' | 'updateMatch' | 'carrySpread' | 'proposeOpenRound' | 'setRoundMatchups'>;
  rounds: Pick<SportEventRoundService, 'listRounds' | 'reschedule'>;
  /** Which Games' kickoffs a root admin entered (#3281): each Game's standing override, read once a sync. */
  overrides: Pick<AdminOverrideRepository, 'standingOverridesToWrite'>;
  /** Where a fill the feed's kickoff replaced is flagged for a root admin, and a refused slate is the event's GAMES_NOT_SYNCED finding. */
  findings: Pick<ProviderSyncFindingService, 'raiseOverrideFlags' | 'resolveOfClosedOverrides' | 'checkEvent'>;
  now: Clock;
  /** What follows a series' later Game given a kickoff (#2773). */
  domainEvents: Pick<DomainEvents, 'collect'>;
  /** The slate's writes and the facts they move, in one unit of work (#3111). */
  derivations: Pick<EventDerivations, 'writeAndDerive'>;
  /** The field sync's unit of work, whose refused slate undoes only its own writes (#3061). */
  unitOfWork: Pick<UnitOfWork, 'runOrUndo'>;
  logger?: FastifyBaseLogger;
}

/**
 * A provider game's home and away teams as a match's sides: the sync puts the away team on side 1
 * and the home team on side 2, each playing Game 1 where the provider says, or NONE when its slot is
 * played at a neutral site (#2154).
 */
function sidesOfProviderGame(home: string | null, away: string | null, isNeutralSite: boolean): BracketSideInput[] {
  return [
    { sideNumber: 1, sportEventParticipantId: away, homeAway: isNeutralSite ? HomeAway.NONE : HomeAway.AWAY },
    { sideNumber: 2, sportEventParticipantId: home, homeAway: isNeutralSite ? HomeAway.NONE : HomeAway.HOME },
  ];
}

/** What a provider gives for an event's games: its games so far, and for a fixed-shape playoff its whole bracket. */
export interface ProviderGameSlateInput {
  /**
   * The event whose field the provider just synced: one of the events its provider event's games
   * reach, one per competition (#2154).
   */
  sportEventId: string;
  providerCode: ProviderCode;
  /** The Provider row the field sync read, as the slate's findings are raised against it (#3406). */
  providerRowId: string;
  externalId: string;
  games: readonly ProviderScheduledGame[];
  /** The games the provider lists beside them that could not be read (#4602). */
  unreadGames: readonly UnreadGame[];
}

/**
 * One of the provider's games of an event that is in no match of it (#3737), as
 * `ProviderGameSlateService.unplacedGames` answers it: what the event's GAMES_UNPLACED finding is
 * about, and what a root admin reads behind it.
 */
export interface UnplacedProviderGame {
  /** The provider's id for the game's first game. */
  providerGameId: string | null;
  /** The event's round the game's slot or teams put it in; null where it names none (ROUND_NOT_STATED). */
  roundNumber: number | null;
  /** Its two teams by the provider's ids; null for a game listed before its teams are known. */
  teams: ProviderGameTeams | null;
  reason: UnplacedProviderGameReason;
}

/**
 * A synced sport league's event takes its games from its provider (domain-model-concepts §1 *The sync owns events*, #1728): a game
 * week's games (an NFL week, a Premier League matchweek) become the event's matches, as an admin
 * would load them through `loadBracket`. Each provider game is matched to a stored match by the
 * provider game id its Game holds; a game no Game holds yet is matched by its two teams, whichever
 * side each is on, to the one match of its round whose Games hold no id the provider still lists
 * (`storedMatchesOf`). In a round of games (a week, a matchday: a slot that plays no knockout round,
 * #3265) a team may play several games and a pair may meet more than once, each game its own match;
 * two stored matches a game could be is logged, never guessed. A feed load writes each match's
 * Game 1 provider id with the bracket. While the event is a draft and the provider's pairings
 * differ from the stored ones, the slate replaces them: the provider wins, and nobody can have
 * picked yet, unless a draft round of games already holds play (a rating week's finished games):
 * then the stored matches stay and the feed's new games join them. A rebuilt match whose two teams the week already paired keeps its spread (#1737,
 * `carrySpreads`). Otherwise each match is kept, with its sides and spread, and takes the provider's
 * kickoff if it has not started. A match the sync creates puts the provider's away team on side 1
 * and its home team on side 2 (#2046); a game the provider later lists the other way round changes
 * only where each side plays Game 1 (`homeAway`), never the sides. Once the event is released its
 * pairings are fixed: a pairing the provider changes after release is logged for an admin.
 *
 * A seated postseason's draft loads its bracket from its Season seats (#2182), every match from the
 * first round to the final, whenever its shape or teams differ from the stored one; the games then
 * keep its kickoffs current. Once released, a reseeded round whose
 * teams the provider's games name is placed by the server's own reseed (`proposeRoundMatchups`)
 * when the provider pairs the teams the same way; a different pairing is logged for an admin.
 *
 * One sync reads the event's games once, as their schedule and provider ids, and again only after a
 * step that wrote them (`HeldGames`, #4035), so a sync that changes nothing reads them once.
 *
 * After a sync that loaded or changed matches, each round whose matches have a kickoff starts at
 * the earliest of them; a round with none yet keeps its date.
 *
 * Then each provider game is mapped to its Game (#2007): the Game of its number in the match of
 * its two teams, created for a series game the match has no Game for yet. A provider webhook about
 * the game routes to that Game from then on. Only an id no Game holds is mapped here: a Game that
 * holds another id, or an id another event's Game holds, is a re-issued or a moved game, which the
 * score sync settles with a finding.
 *
 * A list with a game that could not be read (#4602) is a short one, and `short-game-list.ts` says
 * what it may still decide: a Game already stored is found by its provider id and dated as ever; no
 * draft is reloaded, no id re-issued and no GAMES_UNPLACED finding resolved, as a game's absence
 * says nothing; and a series the unread game may belong to has no game numbered or placed, each new
 * game of it a FAILED row (SERIES_NOT_WHOLE), until a list in which every game reads.
 *
 * A finished or cancelled event, an event whose league is not synced to this provider, and one
 * whose teams are not all in its field yet (the field load comes first) are left alone.
 */
export class ProviderGameSlateService {
  constructor(private readonly deps: ProviderGameSlateDeps) {}

  /**
   * Syncs the games a field sync's detail lists, inside the caller's unit of work (#3061), the field sync's;
   * it throws with none open. A slate a domain rule refuses (a bracket the seats cannot load, a pairing the event cannot take) undoes
   * only its own writes and answers REFUSED; the field and the seats stand, and the refusal is the
   * event's GAMES_NOT_SYNCED finding, raised with them and resolved by the next sync whose slate
   * is not refused. Any other failure throws, so the whole sync rolls back and runs again.
   */
  async syncGames(input: ProviderGameSlateInput): Promise<ProviderGameSlateOutcome & ProviderGameSlateWrite> {
    const event = await this.deps.sportEvents.findBracketSyncTarget(input.sportEventId);
    const { outcome, rows, placement, failedRows, gamesSetAside } = await this.slateOf(event, input);
    if (event !== null) {
      await this.deps.findings.checkEvent({
        kind: ProviderSyncFindingKind.GAMES_NOT_SYNCED,
        sportLeagueId: event.sportLeagueId,
        sportEventId: event.id,
        provider: providerRowOf(input),
        found: outcome.outcome === 'REFUSED',
      });
      // A provider game the event's matches do not hold, as the slate's writes left them, is the
      // event's GAMES_UNPLACED (#3653, #3737), until a later sync places it; `unplacedIn` alone decides.
      if (placement !== null) {
        const unplaced = await this.unplacedIn(event, input.games, placement);
        // A game set aside is no unplaced game, and one that was unplaced is placed nowhere yet.
        if (unplaced.length > 0 || (failedRows.length === 0 && input.unreadGames.length === 0)) await this.deps.findings.checkEvent({ kind: ProviderSyncFindingKind.GAMES_UNPLACED, sportLeagueId: event.sportLeagueId, sportEventId: event.id, provider: providerRowOf(input), found: unplaced.length > 0 });
      }
    }
    this.deps.logger?.info({ providerCode: input.providerCode, externalId: input.externalId, slate: outcome }, 'Synced event games from provider');
    return { ...outcome, writeDiagnostics: summarizeSyncWriteRows(rows), failedRows, gamesSetAside };
  }

  /**
   * The slate's outcome and change rows, and what its games were placed by, which the check for any
   * left unplaced reads (#3737): null where the slate was skipped or refused, which says nothing of
   * its games.
   */
  private async slateOf(event: BracketSyncTarget | null, input: ProviderGameSlateInput): Promise<{ outcome: ProviderGameSlateOutcome; rows: SyncWriteDetailRow[]; placement: Placement | null; failedRows: FailedSyncRow[]; gamesSetAside: number }> {
    const skipped = skipReason(event);
    if (skipped !== null || event === null) {
      return { outcome: { outcome: 'SKIPPED', reason: skipped ?? 'NO_EVENT' }, rows: [], placement: null, failedRows: [], gamesSetAside: 0 };
    }

    // The event's kickoff overrides first, under its lock (#3501), before any read the write decides on.
    const kickoffs = await this.kickoffOverrides(event.id, input.providerCode);
    const [rounds, seatsFed] = await Promise.all([this.eventRounds(event.id, input), this.deps.seats.isSeatsFed(event.id)]);
    // A game naming a round its slot does not have is set aside (#4494): nothing may be worked out in
    // its place, and the event's other games are written without it.
    const [games, setAside] = partition(input.games, (game) => feedRoundOf(game, rounds) !== 'ROUND_NOT_IN_SLOT');
    const notWritten = { failedRows: setAside.map((game) => notInSlotRow(game, input.providerCode)), gamesSetAside: setAside.length };
    // A game listed before its teams are known (#3252) is never paired, placed by its teams or mapped:
    // it gives a kickoff to its round's one match (`teamlessKickoffsOf`), and nothing else.
    const paired = games.filter((game): game is PairedScheduledGame => game.teams !== null);
    const teamless = games.filter((game): game is TeamlessScheduledGame => game.teams === null);
    // A seats-fed event's feed lists the league's other games too: only its field's teams' are read.
    const fieldRows = await this.fieldRows(event, { ...input, games: paired }, seatsFed);
    if (fieldRows === null) {
      return { outcome: { outcome: 'SKIPPED', reason: 'TEAMS_NOT_IN_FIELD' }, rows: [], placement: null, ...notWritten };
    }
    const ownInput: PairedSlateInput = { ...input, games: fieldRows.onField };
    const eventRounds: EventRounds = { ...rounds, seatsFed };
    // A draft's seats are read, and the field and the empty-seat finding follow them, before the
    // slate's unit: they stand whatever the load does, as a bracket the seats cannot load yet is
    // refused (BRACKET_INVALID) and rolls the load back.
    const seeded = isEventReleased(event) ? null : await this.deps.seats.seatedBracket(event, eventRounds.neutralRounds);
    // The sync's one read of the event's games, under the event's lock; each step is handed them.
    const before = await this.heldGames(event.id, ownInput, new Set(setAside.flatMap((game) => game.games.map((each) => each.providerGameId))));
    // The slate's writes and what they move commit with the field sync (#3111, #3061); a refusal
    // undoes them alone, so the field and the seats stand beside its finding.
    try {
      const { outcome, after, seriesWaiting } = await this.deps.unitOfWork.runOrUndo(() => this.deps.derivations.writeAndDerive(async () => {
        const synced = await this.syncMatches(event, ownInput, teamless, fieldRows.rowOf, eventRounds, kickoffs, seeded, before);
        const moved = synced.outcome !== 'UNCHANGED';
        const held = moved ? await this.afterWrite(event.id, ownInput, before) : before;
        if (moved) await this.dateRoundsByKickoff(event.id, held.matches);
        const mapped = await this.mapProviderGames(event, ownInput, fieldRows.rowOf, kickoffs, eventRounds, held);
        await this.recordKickoffOverrides(event, input, kickoffs);
        return {
          outcome: synced,
          after: mapped.wroteGames ? await this.afterWrite(event.id, ownInput, held) : held,
          seriesWaiting: mapped.seriesWaiting,
          changed: mapped.kicksOff ? [{ sportEventId: event.id, wrote: [EventWrite.GAMES_CHANGED] }] : [],
        };
      }));
      return { outcome, rows: [...gameChangeRows(input.providerCode, before, after), ...kickoffs.rows], placement: { eventRounds, fieldRows, stored: after }, ...notWritten, failedRows: [...notWritten.failedRows, ...seriesWaiting] };
    } catch (error) {
      if (!isCodedError(error)) throw error;
      return { outcome: { outcome: 'REFUSED', sportEventId: event.id, code: error.code, message: error.message }, rows: [], placement: null, ...notWritten };
    }
  }

  /** The event's games as they stand, and the provider's ids for them: what placing a feed game reads of the event. */
  private async storedGames(sportEventId: string, providerCode: ProviderCode): Promise<StoredGames> {
    const [matches, ids] = await Promise.all([this.deps.eventGames.gameSchedules([sportEventId]), this.deps.eventGames.gameProviderIds(sportEventId, providerCode)]);
    return { matches, providerIdOf: new Map(ids.map(({ gameId, externalId }) => [gameId, externalId])) };
  }

  /** The games a sync starts from: the event's, and which ids the feed lists that no Game of it holds another event's does. */
  private async heldGames(sportEventId: string, input: Pick<PairedSlateInput, 'providerCode' | 'games' | 'unreadGames'>, setAsideIds: ReadonlySet<string>): Promise<HeldGames> {
    const stored = await this.storedGames(sportEventId, input.providerCode);
    const own = new Set(stored.providerIdOf.values());
    const notHeldHere = input.games.flatMap((game) => game.games.map((each) => each.providerGameId)).filter((id) => !own.has(id));
    // A game id is held within this league's mapping only (#2678): another league's same id is its own.
    const setAside = new Set([...setAsideIds, ...unreadIdsOf(input.unreadGames)]);
    return { ...stored, setAside, unread: input.unreadGames, heldElsewhere: await this.deps.eventGames.providerIdsHeldElsewhere(sportEventId, input.providerCode, notHeldHere) };
  }

  /** The event's games again, after a step of the sync wrote its matches or Games. */
  private async afterWrite(sportEventId: string, input: Pick<PairedSlateInput, 'providerCode'>, before: HeldGames): Promise<HeldGames> {
    return { ...await this.storedGames(sportEventId, input.providerCode), heldElsewhere: before.heldElsewhere, setAside: before.setAside, unread: before.unread };
  }

  /**
   * The standing kickoff overrides of the event's Games, read once, under the event's lock in the
   * field sync's unit of work (#3501): no root admin's entry or action comes between it and the write.
   */
  private async kickoffOverrides(sportEventId: string, providerCode: ProviderCode): Promise<KickoffOverrides> {
    const standing = await standingOverridesToWrite(this.deps.overrides, [AdminOverrideFact.GAME_KICKOFF], { sportEventId });
    return { standingOf: (gameId) => standing.find(({ where }) => where.subject === AdminOverrideSubject.GAME && where.gameId === gameId) ?? null, effects: [], flags: [], rows: [], providerCode };
  }

  /**
   * Writes what the sync's kickoffs did to the overrides they met (#3281): a fill the feed's timed
   * kickoff replaced or agreed with closes, and one it replaced with a different kickoff is flagged.
   */
  private async recordKickoffOverrides(event: BracketSyncTarget, provider: Pick<ProviderGameSlateInput, 'providerCode'>, kickoffs: KickoffOverrides): Promise<void> {
    if (kickoffs.effects.length === 0) return;
    const providerCode = provider.providerCode;
    await this.deps.games.applySync({
      sportEventId: event.id, providerCode, created: [], mapped: [], moved: [], rescheduled: [], scores: [], periods: [],
      enterableFacts: { source: { kind: 'FEED', providerCode }, at: this.deps.now(), overrideEffects: kickoffs.effects },
    });
    await this.deps.findings.raiseOverrideFlags({ sportLeagueId: event.sportLeagueId, sportEventId: event.id, flags: kickoffs.flags });
    await this.deps.findings.resolveOfClosedOverrides(kickoffs.effects.flatMap((effect) => (effect.effect === 'CLOSE' ? [effect.overrideId] : [])));
    this.deps.logger?.info({ sportEventId: event.id, providerCode: provider.providerCode, overrides: kickoffs.effects.length }, 'The feed\'s own kickoffs closed kickoffs a root admin entered');
  }

  /**
   * Maps each provider game no Game holds to the Game of its number in the match its slate entry
   * is (`storedMatchesOf`, #3265), in place of an id that Game holds and the feed no longer lists
   * (a re-issued game, #3770), and gives
   * a series' later Game the start the feed lists for it (#2773): its kickoff, which its slot is
   * dated from (`gameKickoffOf`). Game 1's kickoff is its match's, which the match sync writes.
   * Answers whether it wrote a Game or an id, and whether a Game was given a kickoff, which moves
   * what `EventWrite.GAMES_CHANGED` reaches.
   *
   * A series that waits on a game that could not be read (`waitsOnUnread`, #4602) has each later Game
   * the list still shows, found by its id, take its start; no number of the list's is read, and each
   * game no Game of it holds is answered in `seriesWaiting`, its FAILED row.
   */
  private async mapProviderGames(event: BracketSyncTarget, input: PairedSlateInput, fieldRowOf: (teamExternalId: string) => string, kickoffs: KickoffOverrides, eventRounds: EventRounds, held: HeldGames): Promise<{ wroteGames: boolean; kicksOff: boolean; seriesWaiting: FailedSyncRow[] }> {
    const providerGameIds = input.games.flatMap((game) => game.games.map((each) => each.providerGameId));
    if (providerGameIds.length === 0) return { wroteGames: false, kicksOff: false, seriesWaiting: [] };
    const { providerCode } = input;
    const { matches, providerIdOf } = held;
    const heldIds = new Set([...providerIdOf.values(), ...held.heldElsewhere]);
    const listedIds = new Set([...providerGameIds, ...held.setAside]);
    const slate = slateOf(eventRounds.seatsFed ? seatedGamesOf(input.games, matches, fieldRowOf) : input.games, fieldRowOf, eventRounds, matches).matches;
    const { matchOf } = storedMatchesOf(slate, held);
    const created: SportEventRoundMatchGameCreate[] = [];
    const mapped: { sportEventRoundMatchGameId: string; externalId: string }[] = [];
    const rescheduled: { id: string; scheduledDate: Date; scheduledDatePrecision: StartPrecision }[] = [];
    const seriesWaiting: FailedSyncRow[] = [];
    // A later Game takes its game number's start in its series, whichever provider id it holds
    // (#2773): the series and the game number are its identity, the id only a mapping. A Game
    // whose play moved to another Game (`movedToGameId`) keeps its own kickoff. A kickoff a root
    // admin entered stands until the feed sends a timed one (`writesFedKickoff`, #3281).
    const reschedule = (match: SportEventRoundMatchSchedule, target: SportEventRoundMatchScheduledGame, startsAt: StartWithPrecision | null | undefined) => {
      if (target.movedToGameId !== null || startsAt === undefined || startsAt === null || target.gameNumber === 1) return;
      if (writesFedKickoff(kickoffs, target.id, gameKickoffWithPrecisionOf(target, match), startsAt)) rescheduled.push({ id: target.id, scheduledDate: startsAt.at, scheduledDatePrecision: startsAt.precision });
    };
    for (const entry of slate) {
      const match = matchOf(entry);
      if (waitsOnUnread(entry, match, held, eventRounds.rounds)) {
        for (const { providerGameId, gameNumber, startsAt } of entry.feedGames) {
          const target = match?.games.find((game) => providerIdOf.get(game.id) === providerGameId);
          // The list's own Game 1 states its start as its match's.
          if (match !== undefined && target !== undefined) reschedule(match, target, gameNumber === 1 ? entry.scheduledAt : startsAt);
          // A game another Game holds is that one's, as in a list read whole.
          else if (!heldIds.has(providerGameId)) seriesWaiting.push(seriesNotWholeRow(providerGameId, providerCode));
        }
        continue;
      }
      const gameOne = match === undefined ? null : gameNumbered(match, 1);
      if (match === undefined || gameOne === null) continue;
      for (const { providerGameId, gameNumber, startsAt } of entry.feedGames) {
        if (gameNumber > match.slot.seriesGames) continue;
        const target = gameNumbered(match, gameNumber);
        const targetId = target === null ? undefined : providerIdOf.get(target.id);
        if (target !== null) reschedule(match, target, startsAt);
        // A Game keeps an id the feed still lists; one the feed no longer lists was re-issued, and the
        // Game takes the new one (#3770): the adapter moves the old id off it.
        if (heldIds.has(providerGameId) || (targetId !== undefined && (listedIds.has(targetId) || mayStillBeListed(held.unread, targetId)))) continue;
        const id = target?.id ?? randomUUID();
        if (target === null) {
          created.push({ id, sportEventId: event.id, sportEventRoundMatchId: match.id, sportEventSlotId: gameOne.sportEventSlotId, gameNumber, isNeutralSite: gameOne.isNeutralSite, scheduledDate: startsAt?.at ?? null, scheduledDatePrecision: startsAt?.precision ?? null });
        }
        mapped.push({ sportEventRoundMatchGameId: id, externalId: providerGameId });
      }
    }
    if (mapped.length === 0 && rescheduled.length === 0) return { wroteGames: false, kicksOff: false, seriesWaiting };
    // A new Game with a kickoff, or a moved one, moves its slot's dates, derived with the slate's writes.
    const kicksOff = rescheduled.length > 0 || created.some((each) => each.scheduledDate !== null);
    const gamesChanged = kicksOff ? await this.deps.domainEvents.collect({ type: DomainEventType.SPORT_EVENT_GAMES_CHANGED, sportEventId: event.id }) : undefined;
    // The overrides the kickoffs met are written when the sync ends (`recordKickoffOverrides`), Game 1's with them.
    await this.deps.games.applySync({
      sportEventId: event.id, providerCode, created, mapped, moved: [], rescheduled, scores: [], periods: [],
      enterableFacts: { source: { kind: 'FEED', providerCode }, at: this.deps.now(), overrideEffects: [] },
    }, gamesChanged?.jobs);
    gamesChanged?.queued();
    this.deps.logger?.info({ sportEventId: event.id, providerCode: input.providerCode, mapped: mapped.length, created: created.length, rescheduled: rescheduled.length }, 'Mapped a synced event\'s provider games to its Games');
    return { wroteGames: true, kicksOff, seriesWaiting };
  }

  /**
   * Which of the provider's games of the event are in no match of it, and why (#3737): the one
   * answer the event's GAMES_UNPLACED finding is raised and resolved by, and the one a root admin
   * reads behind it, from the provider's games and the event's matches as they stand, for any
   * sport and bracket.
   * - A game whose slot plays several rounds and which names none: ROUND_NOT_STATED (#3653).
   * - Once released: a game of a reseeded round whose round before is final, which the provider
   *   pairs differently from the reseed: RESEED_PAIRED_DIFFERENTLY. A game the reseed pairs alike is
   *   not unplaced, whether or not the provider lists the rest of its round yet: a sync places the
   *   round once it lists every game.
   * - Once released: a game of a round whose matches all have their teams, which no match of the
   *   round pairs: FITS_NO_MATCH.
   * A game of a round still waiting on the round before, a draft's (its bracket loads whole), a
   * game two matches could be, and an event the slate skips are not answered. Reads only. Called by
   * a root admin's read of the finding.
   *
   * Don't use for: a sync's own check of the games it just placed (`unplacedIn`, which reads none of
   * this again).
   */
  async unplacedGames(event: BracketSyncTarget, input: Pick<ProviderGameSlateInput, 'providerCode' | 'games' | 'unreadGames'>): Promise<UnplacedProviderGame[]> {
    if (skipReason(event) !== null) return [];
    const [rounds, seatsFed] = await Promise.all([this.eventRounds(event.id, input), this.deps.seats.isSeatsFed(event.id)]);
    const eventRounds: EventRounds = { ...rounds, seatsFed };
    if (!isEventReleased(event)) return gamesWithNoRoundStated(input.games, eventRounds);
    const paired = input.games.filter((game): game is PairedScheduledGame => game.teams !== null);
    const fieldRows = await this.fieldRows(event, { providerCode: input.providerCode, games: paired }, seatsFed);
    if (fieldRows === null) return gamesWithNoRoundStated(input.games, eventRounds);
    return this.unplacedIn(event, input.games, { eventRounds, fieldRows, stored: { ...await this.storedGames(event.id, input.providerCode), setAside: new Set(unreadIdsOf(input.unreadGames)), unread: input.unreadGames } });
  }

  /** `unplacedGames`' answer from what the games are placed by, already read: a sync's, as its writes left the event. */
  private async unplacedIn(event: BracketSyncTarget, listed: ProviderGameSlateInput['games'], { eventRounds, fieldRows, stored: held }: Placement): Promise<UnplacedProviderGame[]> {
    const notStated = gamesWithNoRoundStated(listed, eventRounds);
    if (!isEventReleased(event)) return notStated;
    const stored = held.matches;
    const games = eventRounds.seatsFed ? seatedGamesOf(fieldRows.onField, stored, fieldRows.rowOf) : fieldRows.onField;
    const { matches: slate } = slateOf(games, fieldRows.rowOf, eventRounds, stored);
    const { matchOf, ambiguous } = storedMatchesOf(slate, held);
    const reseeded = reseededRounds(stored);
    const unplaced: UnplacedProviderGame[] = [];
    const reseedWaiting = new Map<number, SlateMatch[]>();
    for (const entry of slate.filter((each) => matchOf(each) === undefined && !ambiguous.has(each))) {
      const open = stored.some((match) => match.roundNumber === entry.roundNumber && match.sides.some((side) => side.sportEventParticipantId === null));
      if (!open) unplaced.push(unplacedOf(entry, games, UnplacedProviderGameReason.FITS_NO_MATCH));
      else if (reseeded.has(entry.roundNumber) && roundLooksPlaceable(stored, entry.roundNumber)) reseedWaiting.set(entry.roundNumber, [...(reseedWaiting.get(entry.roundNumber) ?? []), entry]);
    }
    // Only a provider pair the reseed does not make is unplaced: a round the provider lists in part,
    // each game as the reseed pairs it, waits for the rest of its games, as the slate does.
    for (const [roundNumber, entries] of reseedWaiting) {
      const proposal = await this.deps.bracket.proposeOpenRound(event.id, roundNumber);
      if (proposal === null) continue;
      const proposed = new Set(proposal.map(pairKey));
      unplaced.push(...entries.filter((entry) => !proposed.has(pairKey(entry))).map((entry) => unplacedOf(entry, games, UnplacedProviderGameReason.RESEED_PAIRED_DIFFERENTLY)));
    }
    return [...notStated, ...unplaced];
  }

  /**
   * What the event's rounds tell a slate: those played in a slot whose definition says neutral site
   * (#2154), where a provider game is played by neither side at home, whatever the feed says, so it
   * shows "vs"; where a game names its place, the round of the Season slot each of the event's
   * places maps to (#2341), from its feed scope; and where a game names none, the round of the
   * slot a root admin confirmed it on (#2349, #2442), read only when a game carries no place, else
   * the round of the calendar-week slot whose week holds its start (26.4d; never for a game the feed
   * marks as the postseason with no round, #3214), else the round of the
   * date-window slot whose window holds it (#2241), both from its feed scope, read whenever a game
   * is listed. Each way finds a slot; the round within it is the one the game states, where the
   * slot plays several (#3653, `slotRoundsOf`).
   */
  private async eventRounds(sportEventId: string, input: Pick<ProviderGameSlateInput, 'providerCode' | 'games'>): Promise<Omit<EventRounds, 'seatsFed'>> {
    const uncoded = input.games.some((game) => game.slotPlace === undefined || isRoundlessPostseason(game.slotPlace));
    const [rounds, scope, placed] = await Promise.all([
      this.deps.rounds.listRounds(sportEventId),
      input.games.length > 0 ? this.deps.sportEvents.findFeedScope(sportEventId, input.providerCode, ProviderSyncKind.FIELD) : Promise.resolve(null),
      uncoded ? this.deps.eventSeasons.findPlacedGames(sportEventId, input.providerCode) : Promise.resolve([]),
    ]);
    return {
      rounds,
      neutralRounds: new Set(rounds.filter((round) => round.slot.isNeutralSite).map((round) => round.roundNumber)),
      slotOfPlace: (scope?.slotPlaces ?? []).map(({ seasonSlotId, place }) => ({ place, seasonSlotId })),
      slotOfGame: new Map(placed.map(({ seasonSlotId, providerGameId }) => [providerGameId, seasonSlotId] as const)),
      slotOfWeek: (scope?.weeks ?? []).map(({ seasonSlotId, week }) => ({ span: week, seasonSlotId })),
      slotOfWindow: (scope?.windows ?? []).map(({ seasonSlotId, window }) => ({ span: window, seasonSlotId })),
      slotRounds: slotRoundsOf(rounds),
    };
  }

  private async syncMatches(
    event: BracketSyncTarget,
    input: PairedSlateInput,
    teamless: readonly TeamlessScheduledGame[],
    fieldRowOf: (teamExternalId: string) => string,
    eventRounds: EventRounds,
    kickoffs: KickoffOverrides,
    /** A draft's seated bracket, read before the slate's unit; null for a released event. */
    seededDraft: SeatedBracket | null,
    held: HeldGames,
  ): Promise<ProviderGameSlateOutcome> {
    const { providerCode } = input;
    const stored = held.matches;
    // A seats-fed event's games are those its seated matches' teams play after their seats were set.
    const gamesOf = (matches: readonly SportEventRoundMatchSchedule[]) => (eventRounds.seatsFed ? seatedGamesOf(input.games, matches, fieldRowOf) : input.games);
    const { matches: listed, feedPlacedRounds } = slateOf(gamesOf(stored), fieldRowOf, eventRounds, stored);
    const { matchOf: storedOf } = storedMatchesOf(listed, held);
    // What may be placed: every listed match but a series waiting on a game that could not be read (#4602).
    const slate = listed.filter((entry) => !waitsOnUnread(entry, storedOf(entry), held, eventRounds.rounds));
    // The kickoffs the matches take: the paired games', and those teamless games give their round's one match (#3252).
    const kickoffsOf = (matches: readonly SportEventRoundMatchSchedule[], paired: readonly SlateMatch[]) => [...paired, ...teamlessKickoffsOf(teamless, held.unread, eventRounds, matches)];
    if (seededDraft !== null) {
      // A seated postseason's bracket is its seats' (#2182), never the provider's. Otherwise games
      // load only into a one-round event (a game week): on a longer event they are one round's
      // games, and loading them would wipe the bracket an admin built.
      const seeded = seededDraft;
      const load = seeded.kind === 'SEATED' ? withFeedRounds(seeded.bracket, slate, feedPlacedRounds)
        : seeded.kind === 'UNREADABLE' || event.roundCount !== 1 ? null : slate;
      const same = load === null || (seeded.kind === 'SEATED' ? sameBracket(stored, load) : samePairings(stored, load));
      // A draft round of games is replaced whole only while none of its Games is played (#3265): a
      // reload would delete their scores and box scores, which a rating window reads. After that a
      // game the feed adds joins the round, and a match no feed game is any more is logged. Such a
      // draft is the one that takes the feed's scores (`eventPlaysOnlyRoundsOfGames`, #3278).
      const keepsPlay = seeded.kind === 'NONE' && load !== null && eventPlaysOnlyRoundsOfGames(event) && stored.some(hasPlay);
      // Nor while a listed game is set aside (#4494) or could not be read (#4602): a reload would take its
      // match for one dropped. A seated draft's rounds come from its seats, so only a match in a round
      // the feed places is held: one holding a set-aside game, or that no game read is and an unread one may be.
      const seatedRounds = seeded.kind === 'SEATED' ? new Set(seeded.bracket.map((match) => match.roundNumber)) : null;
      const keepsPairings = keepsPlay || (seatedRounds === null
        ? (held.setAside.size > 0 || held.unread.length > 0) && stored.length > 0
        : stored.some((match) => !seatedRounds.has(match.roundNumber)
          && (holdsSetAside(match, held) || (held.unread.length > 0 && !slate.some((entry) => storedOf(entry)?.id === match.id)))));
      if (!same && !keepsPairings) {
        const { kept } = await this.deps.bracket.loadBracket(event.id, { providerCode, matches: withGameOneIds(load, slate, held.heldElsewhere) }, held);
        if (seeded.kind === 'SEATED') await this.deps.seats.followLoadedBracket(event.id, seeded);
        const loaded = await this.afterWrite(event.id, input, held);
        if (seeded.kind === 'SEATED') {
          // The seats give the matches, the feed their kickoffs (#2773): a seated round's match takes
          // its game's start now, as a later sync would, so its Games date its slot from the first. A
          // game the feed names no place for is found by the pair it holds, so the slate is read
          // again from the matches just loaded.
          await this.updateMatches(event, loaded, kickoffsOf(loaded.matches, slateOf(gamesOf(loaded.matches), fieldRowOf, eventRounds, loaded.matches).matches), [], kickoffs, providerCode);
        } else if (kept.some((match) => match.keepsKickoff)) {
          // A match kept because an override holds it kept its stored kickoff (#3500): the feed's is
          // decided against the override (`writesFedKickoff`), as on any sync, now that it is loaded.
          await this.updateMatches(event, loaded, kickoffsOf(loaded.matches, slate), [], kickoffs, providerCode);
        }
        await this.carrySpreads(event, stored, loaded.matches);
        this.deps.logger?.info(
          { sportEventId: event.id, providerCode: input.providerCode, externalId: input.externalId, matchCount: load.length, replaced: stored.length },
          'Loaded a synced event\'s games from its provider',
        );
        return { outcome: 'LOADED', sportEventId: event.id, matchCount: load.length };
      }
      // A seated event's draft loads its feed-placed rounds with its seats' bracket (`withFeedRounds`),
      // and one whose seats cannot be read waits for them: the feed opens rounds only where there are none.
      const joinable = keepsPairings && seeded.kind === 'NONE' && load !== null ? new Set([...feedPlacedRounds, ...stored.map((match) => match.roundNumber)]) : feedPlacedRounds;
      const opened = seeded.kind === 'NONE' ? await this.openFeedRounds(event, held, slate, joinable, eventRounds.rounds, providerCode) : [];
      const current = opened.length === 0 ? held : await this.afterWrite(event.id, input, held);
      return this.updateMatches(event, current, kickoffsOf(current.matches, listed), opened, kickoffs, providerCode, keepsPlay);
    }
    const placed = await this.placeReseededRounds(event, stored, slate);
    // The feed's rounds are opened against the bracket as it stands, a round just placed with its teams.
    const afterPlaced = placed.length === 0 ? held : await this.afterWrite(event.id, input, held);
    const opened = await this.openFeedRounds(event, afterPlaced, slate, feedPlacedRounds, eventRounds.rounds, providerCode);
    const current = opened.length === 0 ? afterPlaced : await this.afterWrite(event.id, input, held);
    return this.updateMatches(event, current, kickoffsOf(current.matches, listed), [...placed, ...opened], kickoffs, providerCode);
  }

  /**
   * Writes the feed's games in the rounds whose games the feed itself placed (#2241), in a draft and
   * after release alike: each such round that holds no match yet (a tournament's group matchdays,
   * placed by window, and its knockout rounds, by the places the feed names), and each game the
   * feed places later in a round of games already written (`roundTakesMoreGames`) that no stored
   * match is (`storedMatchesOf`, #3265), numbered after the round's stored matches. A draft week
   * whose games are played joins its round the same way. A stored match is never touched, so
   * released pairings stay fixed and a bracket an admin built or a seated one stays whole; a game
   * placed only by its stored pair opens no round. Returns the matches written.
   */
  private async openFeedRounds(
    event: BracketSyncTarget,
    held: HeldGames,
    slate: readonly SlateMatch[],
    joinable: ReadonlySet<number>,
    rounds: EventRounds['rounds'],
    providerCode: ProviderCode,
  ): Promise<MatchPlace[]> {
    const stored = held.matches;
    const storedRounds = new Set(stored.map((match) => match.roundNumber));
    const fresh = slate.filter((match) => joinable.has(match.roundNumber) && !storedRounds.has(match.roundNumber));
    const joiningRounds = [...joinable].filter((roundNumber) => storedRounds.has(roundNumber) && roundTakesMoreGames(stored, roundNumber, rounds, event.status));
    const { matchOf, ambiguous } = joiningRounds.length === 0
      ? { matchOf: () => undefined, ambiguous: new Set<SlateMatch>() }
      : storedMatchesOf(slate, held);
    const joining = joiningRounds.flatMap((roundNumber) => {
      const round = stored.filter((match) => match.roundNumber === roundNumber);
      let matchNumber = Math.max(...round.map((match) => match.matchNumber));
      // A knockout round names a team once (#2241); a round of games names it as often as it plays (#3265).
      const ofGames = rounds.some((each) => each.roundNumber === roundNumber && !each.slot.kindDefinition.playsKnockoutRounds);
      const playing = new Set(ofGames ? [] : round.flatMap(matchParticipantIds));
      return slate
        .filter((match) => match.roundNumber === roundNumber && matchOf(match) === undefined && !ambiguous.has(match)
          && match.sides.every((side) => side.sportEventParticipantId !== null && !playing.has(side.sportEventParticipantId)))
        .map((match) => {
          matchNumber += 1;
          return { ...match, matchNumber };
        });
    });
    const opened = [...fresh, ...joining];
    if (opened.length === 0) return [];
    await this.deps.bracket.addRoundMatches(event.id, { providerCode, matches: withGameOneIds(opened, opened, held.heldElsewhere) }, stored);
    this.deps.logger?.info(
      { sportEventId: event.id, rounds: [...new Set(opened.map((match) => match.roundNumber))], matchCount: opened.length },
      'Wrote a synced event\'s new rounds from the games its provider placed',
    );
    return opened.map(matchPlaceOf);
  }

  /** Moves each round whose matches have a kickoff to the earliest of them; a round with none keeps its date. */
  private async dateRoundsByKickoff(sportEventId: string, matches: readonly SportEventRoundMatchSchedule[]): Promise<void> {
    const rounds = await this.deps.rounds.listRounds(sportEventId);
    const firstKickoff = new Map<number, number>();
    for (const match of matches) {
      if (match.scheduledDate === null) continue;
      const earliest = firstKickoff.get(match.roundNumber);
      if (earliest === undefined || match.scheduledDate.getTime() < earliest) firstKickoff.set(match.roundNumber, match.scheduledDate.getTime());
    }
    const moved = rounds.flatMap((round) => {
      const kickoff = firstKickoff.get(round.roundNumber);
      return kickoff === undefined || kickoff === round.scheduledDate.getTime()
        ? []
        : [{ roundNumber: round.roundNumber, scheduledDate: new Date(kickoff), scheduledEndAt: round.scheduledEndAt }];
    });
    if (moved.length > 0) await this.deps.rounds.reschedule(sportEventId, moved);
  }

  /**
   * Each team's field row, by its provider id, and the games the slate reads: every listed game, or
   * for a seats-fed event (10h.2d) only the games both of whose teams are on its field. Null when a
   * game's team is not on the field yet (an event's field is its feed's teams, so its games wait).
   */
  private async fieldRows(event: BracketSyncTarget, input: Pick<PairedSlateInput, 'providerCode' | 'games'>, seatsFed: boolean): Promise<FieldRows | null> {
    const teamIds = [...new Set(input.games.flatMap((game) => [game.teams.homeExternalId, game.teams.awayExternalId]))];
    const [mappings, field] = await Promise.all([
      this.deps.mappings.findByExternalIdsOnEvent(event.id, input.providerCode, teamIds),
      this.deps.field.findBySportEvent(event.id),
    ]);
    const participantByTeam = new Map(mappings.map((mapping) => [mapping.externalId, mapping.participantId]));
    const fieldRowByParticipant = new Map(field.map((row) => [row.participantId, row.id]));
    const rowByTeam = new Map(teamIds.flatMap((teamId) => {
      const participantId = participantByTeam.get(teamId);
      const row = participantId === undefined ? undefined : fieldRowByParticipant.get(participantId);
      return row === undefined ? [] : [[teamId, row] as const];
    }));
    const rowOf = (teamExternalId: string) => {
      const row = rowByTeam.get(teamExternalId);
      if (row === undefined) throw new Error(`Team ${teamExternalId} was not among the slate's teams.`);
      return row;
    };
    if (seatsFed) {
      return { rowOf, onField: input.games.filter((game) => rowByTeam.has(game.teams.homeExternalId) && rowByTeam.has(game.teams.awayExternalId)) };
    }
    const missing = teamIds.filter((teamId) => !rowByTeam.has(teamId));
    if (missing.length > 0) {
      this.deps.logger?.warn(
        { sportEventId: event.id, providerCode: input.providerCode, missingTeams: missing },
        'Left a synced event\'s games unloaded: some teams are not in its field yet',
      );
      return null;
    }
    return { rowOf, onField: input.games };
  }

  /**
   * Places each reseeded round of a released bracket that is still open and whose every game the
   * provider lists with both teams, once the round before is played: the server's reseed proposes
   * the pairing, and it is set when the provider pairs the same teams. Returns the matches placed.
   */
  private async placeReseededRounds(event: BracketSyncTarget, stored: readonly SportEventRoundMatchSchedule[], slate: readonly BracketMatchInput[]): Promise<MatchPlace[]> {
    const placed: MatchPlace[] = [];
    for (const roundNumber of [...reseededRounds(stored)].sort((left, right) => left - right)) {
      const round = stored.filter((match) => match.roundNumber === roundNumber);
      const games = slate.filter((game) => game.roundNumber === roundNumber);
      const open = round.some((match) => match.sides.some((side) => side.sportEventParticipantId === null));
      if (!open || games.length !== round.length || !roundLooksPlaceable(stored, roundNumber)) continue;
      const proposal = await this.deps.bracket.proposeOpenRound(event.id, roundNumber);
      if (proposal === null) continue;
      const providerPairs = new Set(games.map(pairKey));
      // A provider pairing the round differently leaves it, as the event's GAMES_UNPLACED (`unplacedGames`).
      if (!proposal.every((matchup) => providerPairs.has(pairKey(matchup)))) continue;
      await this.deps.bracket.setRoundMatchups(event.id, roundNumber, proposal);
      placed.push(...proposal.map((matchup) => ({ roundNumber, matchNumber: matchup.matchNumber })));
      this.deps.logger?.info({ sportEventId: event.id, roundNumber }, 'Placed a synced event\'s reseeded round from its provider\'s games');
    }
    return placed;
  }

  /**
   * An admin's spreads on a draft's matches outlive a rebuild of its pairings (#1737): each rebuilt
   * match whose round still pairs the same two teams takes the spread its match had, turned
   * around when the two teams swap sides, so it still favours the same team. A pairing the rebuild
   * made new has no spread. A draft has no picks, so the spread is only carried, never judged.
   */
  private async carrySpreads(event: BracketSyncTarget, before: readonly SportEventRoundMatchSchedule[], after: readonly SportEventRoundMatchSchedule[]): Promise<void> {
    const spreads = new Map<number, Map<string, { sideOne: string | null; spread: number }>>();
    // A pair its round held more than once carries no spread: which meeting it was on is not known by the pair (#3265).
    const meetings = new Map<string, number>();
    for (const match of before) meetings.set(roundPairKey(match), (meetings.get(roundPairKey(match)) ?? 0) + 1);
    for (const match of before.filter((each) => meetings.get(roundPairKey(each)) === 1)) {
      const spread = matchSpread(match);
      if (spread === null || !match.sides.every((side) => side.sportEventParticipantId !== null)) continue;
      const round = spreads.get(match.roundNumber) ?? new Map<string, { sideOne: string | null; spread: number }>();
      spreads.set(match.roundNumber, round.set(pairKey(match), { sideOne: sideParticipantId(match, 1), spread }));
    }
    if (spreads.size === 0) return;
    const carried: MatchPlace[] = [];
    const meetingsAfter = new Map<string, number>();
    for (const match of after) meetingsAfter.set(roundPairKey(match), (meetingsAfter.get(roundPairKey(match)) ?? 0) + 1);
    for (const match of after.filter((each) => meetingsAfter.get(roundPairKey(each)) === 1)) {
      const kept = spreads.get(match.roundNumber)?.get(pairKey(match));
      if (kept === undefined) continue;
      const spread = sideParticipantId(match, 1) === kept.sideOne ? kept.spread : 0 - kept.spread;
      await this.deps.bracket.carrySpread(match, spread);
      carried.push(matchPlaceOf(match));
    }
    this.deps.logger?.info({ sportEventId: event.id, carried, dropped: [...spreads.values()].reduce((sum, round) => sum + round.size, 0) - carried.length }, 'Carried an admin\'s spreads onto a synced draft\'s rebuilt matches');
  }

  /**
   * Each stored match a provider game is (`storedMatchesOf`, #3265) takes the game's kickoff while
   * it has not started (a postponed game's new time too, #1791), and where each side plays Game 1
   * (#2046): a game the provider lists the other way round changes only `homeAway`, never the
   * match's sides. Where a draft week keeps its play (`keepsPlay`), a stored match no feed game is
   * any more is kept and logged for an admin, as a released week's changed game is.
   */
  private async updateMatches(
    event: BracketSyncTarget,
    held: HeldGames,
    slate: readonly SlateMatch[],
    placed: readonly MatchPlace[],
    kickoffs: KickoffOverrides,
    providerCode: ProviderCode,
    keepsPlay = false,
  ): Promise<ProviderGameSlateOutcome> {
    const { matchOf, ambiguous } = storedMatchesOf(slate, held);
    const unlisted = keepsPlay ? held.matches.filter((match) => !slate.some((entry) => matchOf(entry)?.id === match.id) && !holdsSetAside(match, held) && held.unread.length === 0) : [];
    if (unlisted.length > 0) {
      this.deps.logger?.warn({ sportEventId: event.id, matches: unlisted.map(matchPlaceOf) }, 'Kept a synced draft week\'s matches, with their play, that no game of its provider is any more; an admin decides');
    }
    if (ambiguous.size > 0) {
      this.deps.logger?.warn(
        { sportEventId: event.id, ambiguousGames: [...ambiguous].map((entry) => entry.gameOneProviderId ?? pairKey(entry)) },
        'Left games out of a synced event: two of its matches, or two of the feed\'s games, fit each by its teams; a later sync or an admin settles it',
      );
    }
    const updated: MatchPlace[] = [...placed];
    for (const game of slate) {
      const match = matchOf(game);
      // A game no match holds is the event's GAMES_UNPLACED, once its round has its teams (`unplacedGames`).
      if (match === undefined) continue;
      const fedKickoff = game.scheduledAt;
      // A kickoff a root admin entered stands until the feed sends a timed one (#3066).
      const gameOne = gameNumbered(match, 1);
      // The first game a short list shows of a series is its Game 1 only by the id Game 1 holds (#4602).
      if (seriesWaits(game, match, held) && (gameOne === null || held.providerIdOf.get(gameOne.id) !== game.gameOneProviderId)) continue;
      const storedKickoff = match.scheduledDate === null || match.scheduledDatePrecision === null ? null : { at: match.scheduledDate, precision: match.scheduledDatePrecision };
      const movesKickoff = fedKickoff !== null && isMatchUnplayed(match.status) && writesFedKickoff(kickoffs, gameOne?.id, storedKickoff, fedKickoff);
      const homeAway = match.sides.map(({ sideNumber, sportEventParticipantId }) => ({
        sideNumber,
        homeAway: game.sides.find((side) => side.sportEventParticipantId === sportEventParticipantId)?.homeAway ?? HomeAway.NONE,
      }));
      // A match with a side still to be set has no team to put at home (a teamless game's kickoff, #3252).
      const sidesSet = match.sides.every((side) => side.sportEventParticipantId !== null);
      const movesHomeAway = gameOne !== null && sidesSet && homeAway.some((side) => homeAwayOf(gameOne, side.sideNumber) !== side.homeAway);
      const patch = {
        ...(movesKickoff && { kickoff: { scheduled: fedKickoff, source: { kind: 'FEED' as const, providerCode } } }),
        ...(movesHomeAway && { gameOneHomeAway: homeAway }),
      };
      if (Object.keys(patch).length === 0) continue;
      await this.deps.bracket.updateMatch(match, patch);
      if (!updated.some((place) => isAtPlace(match, place))) updated.push(matchPlaceOf(match));
    }
    if (updated.length === 0) return { outcome: 'UNCHANGED', sportEventId: event.id };
    this.deps.logger?.info({ sportEventId: event.id, matches: updated }, 'Kept a synced event\'s matches current with its provider\'s games');
    return { outcome: 'MATCHES_UPDATED', sportEventId: event.id, matches: updated.sort(compareMatchPlaces) };
  }
}

/** A Game as its change row compares it: where it is, the provider's id for it, its kickoff and who plays at home. */
function gameSnapshot({ game, match, externalId }: StoredGame): Record<string, unknown> {
  const kickoff = gameKickoffWithPrecisionOf(game, match);
  return {
    sportEventRoundMatchId: game.sportEventRoundMatchId,
    gameNumber: game.gameNumber,
    externalId,
    scheduledDate: kickoff?.at.toISOString() ?? null,
    scheduledDatePrecision: kickoff?.precision ?? null,
    homeAway: game.sides.map((side) => ({ sideNumber: side.sideNumber, homeAway: side.homeAway })),
  };
}

/** One stored Game with its match, whose row holds Game 1's kickoff, and the provider's id for it. */
interface StoredGame {
  game: SportEventRoundMatchScheduledGame;
  match: SportEventRoundMatchSchedule;
  externalId: string | null;
}

/** The event's stored Games one by one, for the change rows. */
function gamesOfStored({ matches, providerIdOf }: StoredGames): StoredGame[] {
  return matches.flatMap((match) => match.games.map((game) => ({ game, match, externalId: providerIdOf.get(game.id) ?? null })));
}

/**
 * The slate's change rows (#3283): the event's Games before its writes and after, by id. A Game
 * only after is created, only before deleted (a draft's pairings replaced), and in both updated
 * where it moved, took a provider id or a kickoff, or unchanged. A sync that wrote no game hands the
 * same games for both.
 */
function gameChangeRows(providerCode: ProviderCode, before: StoredGames, after: StoredGames): SyncWriteDetailRow[] {
  const [gamesBefore, gamesAfter] = [gamesOfStored(before), gamesOfStored(after)];
  const beforeById = new Map(gamesBefore.map((each) => [each.game.id, each]));
  const afterIds = new Set(gamesAfter.map((each) => each.game.id));
  const row = (each: StoredGame) => ({
    entityType: SyncWriteSubject.SPORT_EVENT_ROUND_MATCH_GAME,
    providerCode,
    ...(each.externalId !== null && { externalId: each.externalId }),
    internalId: each.game.id,
  });
  return [
    ...gamesAfter.map((each): SyncWriteDetailRow => {
      const was = beforeById.get(each.game.id);
      const now = gameSnapshot(each);
      if (was === undefined) return { ...row(each), disposition: SyncWriteDisposition.CREATED, after: now };
      const then = gameSnapshot(was);
      return JSON.stringify(then) === JSON.stringify(now)
        ? { ...row(each), disposition: SyncWriteDisposition.UNCHANGED }
        : { ...row(each), disposition: SyncWriteDisposition.UPDATED, before: then, after: now };
    }),
    ...gamesBefore.filter((each) => !afterIds.has(each.game.id)).map((each): SyncWriteDetailRow => ({ ...row(each), disposition: SyncWriteDisposition.DELETED, before: gameSnapshot(each) })),
  ];
}

/**
 * Matches about to be written from the feed, each with the provider id its Game 1 is written
 * holding (#3265): a slate match's own Game 1 id, except one a Game of another event holds (a
 * moved game, which the score sync settles with GAME_MOVED); a seated match holds none yet.
 */
function withGameOneIds(matches: readonly BracketMatchInput[], slate: readonly SlateMatch[], heldElsewhere: ReadonlySet<string>): FeedBracketMatchInput[] {
  // Keyed by the slate entry itself: `matches` must be those same objects (filtered, never copied
  // or spread), or every match would be written holding no id.
  const idOf = new Map<BracketMatchInput, string | null>(slate.map((entry) => [entry, entry.gameOneProviderId]));
  return matches.map((match) => {
    const id = idOf.get(match) ?? null;
    return { ...match, gameOneExternalId: id !== null && !heldElsewhere.has(id) ? id : null };
  });
}

/** The FAILED row of a game naming a round its slot does not have, under the provider id of its lowest numbered Game. */
function notInSlotRow(game: ProviderScheduledGame, providerCode: ProviderCode): FailedSyncRow {
  const lowest = game.games.reduce<ProviderScheduledGame['games'][number] | undefined>((low, each) => (low === undefined || each.gameNumber < low.gameNumber ? each : low), undefined);
  return {
    entityType: SyncWriteSubject.SPORT_EVENT_ROUND_MATCH_GAME,
    disposition: SyncWriteDisposition.FAILED,
    failureReason: SyncRowFailureReason.ROUND_NOT_IN_SLOT,
    error: `The game states round ${String(game.roundInPlace)} of its place, whose slot has no such round of the event.`,
    providerCode,
    externalId: lowest?.providerGameId,
  };
}

/** The provider ids of the games that could not be read, where that much of each read. */
function unreadIdsOf(unread: readonly UnreadGame[]): string[] {
  return unread.flatMap(({ failedRow: { externalId } }) => (externalId === undefined ? [] : [externalId]));
}

/** Whether the series a listed match is waits on a game that could not be read (`seriesWaitsOnUnread`, #4602): `match` is the stored match it is, if any. */
function seriesWaits({ teams }: SlateMatch, match: SportEventRoundMatchSchedule | undefined, { providerIdOf, unread }: Pick<HeldGames, 'providerIdOf' | 'unread'>): boolean {
  if (teams === null || unread.length === 0) return false;
  const stored = new Set(providerIdOf.values());
  const storedGameIds = new Set((match?.games ?? []).flatMap((game) => providerIdOf.get(game.id) ?? []));
  return (match === undefined || match.slot.seriesGames > 1) && seriesWaitsOnUnread(unread, { teams, storedGameIds }, (id) => stored.has(id));
}

/** As `seriesWaits`, for a listed match no stored match may be yet: its round's slot says whether it is a series. */
function waitsOnUnread(entry: SlateMatch, match: SportEventRoundMatchSchedule | undefined, held: Pick<HeldGames, 'providerIdOf' | 'unread'>, rounds: EventRounds['rounds']): boolean {
  const ofSeries = match !== undefined || rounds.some(({ roundNumber, slot }) => roundNumber === entry.roundNumber && slot.seriesGames > 1);
  return ofSeries && seriesWaits(entry, match, held);
}

/** Whether a Game of the match holds the provider id of a game the sync set aside. */
function holdsSetAside(match: SportEventRoundMatchSchedule, held: HeldGames): boolean {
  return match.games.some((game) => held.setAside.has(held.providerIdOf.get(game.id) ?? ''));
}

/** The items a test takes, and the rest, each in order. */
function partition<Item>(items: readonly Item[], takes: (item: Item) => boolean): [Item[], Item[]] {
  return [items.filter(takes), items.filter((item) => !takes(item))];
}

/** The listed games whose slot plays several rounds and which name none (#3653), as the unplaced games they are. */
function gamesWithNoRoundStated(games: ProviderGameSlateInput['games'], eventRounds: EventRounds): UnplacedProviderGame[] {
  return games.filter((game) => feedRoundOf(game, eventRounds) === 'ROUND_NOT_STATED')
    .map((game) => ({ providerGameId: gameOneIdOf(game), roundNumber: null, teams: game.teams, reason: UnplacedProviderGameReason.ROUND_NOT_STATED }));
}

/** Whether any of a match's Games has been played or settled: a score, a result or a box score may hang on it (#3265). */
function hasPlay(match: SportEventRoundMatchSchedule): boolean {
  return match.games.some((game) => !isMatchUnplayed(game.status));
}

function skipReason(event: BracketSyncTarget | null): Extract<ProviderGameSlateOutcome, { outcome: 'SKIPPED' }>['reason'] | null {
  if (event === null) return 'NO_EVENT';
  if (!isProviderSyncedEvent(event)) return 'NOT_SYNCED';
  if (!eventPlaysMatches(event)) return 'PLAYS_NO_GAMES';
  if (isSportEventStatusFinished(event.status)) return 'FINISHED';
  return null;
}

/** The provider's id for a game's first game. */
function gameOneIdOf(game: ProviderScheduledGame): string | null {
  return game.games.find((each) => each.gameNumber === 1)?.providerGameId ?? null;
}

/** A slate match no stored match holds, as the provider game it was read from (`unplacedGames`). */
function unplacedOf(entry: SlateMatch, games: readonly PairedScheduledGame[], reason: UnplacedProviderGameReason): UnplacedProviderGame {
  const game = games.find((each) => each.games === entry.feedGames);
  return { providerGameId: entry.gameOneProviderId, roundNumber: entry.roundNumber, teams: game?.teams ?? null, reason };
}

/** The slots a game's provider ids are confirmed on (#2442). */
function confirmedSlotsOf(game: ProviderScheduledGame, slotOfGame: ReadonlyMap<string, string>): string[] {
  return game.games.flatMap(({ providerGameId }) => {
    const seasonSlotId = slotOfGame.get(providerGameId);
    return seasonSlotId === undefined ? [] : [seasonSlotId];
  });
}

/**
 * The slots whose span holds a game's start, from its start inclusive to its end exclusive: the
 * calendar-week slot's week (26.4d) or the date-window slot's window (#2241).
 */
function spanSlotsOf(game: ProviderScheduledGame, slots: ReadonlyArray<SlotSpan>): string[] {
  const { scheduledAt } = game;
  if (scheduledAt === null) return [];
  return slots.filter(({ span }) => scheduledAt.at >= span.startsAt && scheduledAt.at < span.endsAt).map(({ seasonSlotId }) => seasonSlotId);
}

/** A game's round in the first of `slots` that plays one of the event's rounds (#3653): its own when the slot plays one, else the one it states. */
type GameRound = { roundNumber: number } | 'ROUND_NOT_STATED' | 'ROUND_NOT_IN_SLOT' | undefined;

/**
 * The round of the first of `slots` that plays any of the event's rounds, by the round the game
 * states within it (#3653): the rounds' own answer, `slotRoundsOf`. A round the slot does not have
 * is `ROUND_NOT_IN_SLOT`, since nothing may be worked out in its place: the sync sets the game aside;
 * a game naming no round of a slot that plays several is `ROUND_NOT_STATED`.
 */
function roundInSlotsOf(game: ProviderScheduledGame, slots: readonly string[], slotRounds: SlotRounds): GameRound {
  for (const seasonSlotId of slots) {
    const answer = slotRounds.roundInSlot(seasonSlotId, game.roundInPlace);
    switch (answer.kind) {
      case 'NO_ROUND':
        continue;
      case 'ROUND':
        return { roundNumber: answer.roundNumber };
      case 'ROUND_NOT_STATED':
        return 'ROUND_NOT_STATED';
      case 'NOT_IN_SLOT':
        return 'ROUND_NOT_IN_SLOT';
    }
  }
  return undefined;
}

/**
 * The provider's games as the event's matches, in round and kickoff order, numbered within each
 * round (#2161). A game whose feed names its place is in the round of the event's slot that place
 * maps to (#2341). A game whose feed names no place is in the round of the slot a root
 * admin confirmed it on (a bowl, a conference title game, #2349, #2442), else in the round of the
 * calendar-week slot whose week holds its start (a rating window's week, 26.4d), else in the round
 * of the date-window slot whose window holds it (a tournament's group matchday, #2241), else (a
 * series playoffs', #2182) the round of the stored match its two teams hold; one none of these
 * holds yet is left out until its teams are placed, so no round is worked out from the games.
 */
/**
 * A seats-fed event's games (10h.2d, #3175): each game whose two teams hold one of its matches and
 * that kicks off after both sides were set, so an earlier meeting of the two teams is not the
 * match's. This is the live-score link's own rule (`kicksOffAfterSidesSet` in the head-to-head game
 * score writer), ambiguity included: a match whose sides' times are not known (set before they were
 * stored) takes any game of its teams, and where two of the pair's listed games then fit, neither is
 * read, as the score writer links neither and raises GAME_MATCH_AMBIGUOUS for a root admin to settle.
 */
function seatedGamesOf(
  games: readonly PairedScheduledGame[],
  matches: readonly SportEventRoundMatchSchedule[],
  fieldRowOf: (teamExternalId: string) => string,
): PairedScheduledGame[] {
  const setAtByPair = new Map(matches.map((match) => [pairKey(match), sidesSetAt(match)]));
  const pairOf = (game: PairedScheduledGame) => pairKey({ sides: sidesOfProviderGame(fieldRowOf(game.teams.homeExternalId), fieldRowOf(game.teams.awayExternalId), false) });
  const fitting = games.filter((game) => {
    const pair = pairOf(game);
    if (!setAtByPair.has(pair)) return false;
    const setAt = setAtByPair.get(pair) ?? null;
    return setAt === null || (game.scheduledAt !== null && game.scheduledAt.at.getTime() > setAt.getTime());
  });
  const claims = new Map<string, number>();
  for (const game of fitting) claims.set(pairOf(game), (claims.get(pairOf(game)) ?? 0) + 1);
  return fitting.filter((game) => claims.get(pairOf(game)) === 1);
}

/**
 * The round a game's feed puts it in without its teams: by the place it names (#2341), else the slot
 * a root admin confirmed it on, else the calendar week (never for a roundless postseason game, #3214),
 * else the date window holding its start, each
 * with whether the feed itself placed it. Undefined when none does: a game with its teams is then
 * found by the stored match they hold (`slateOf`), and one without stays out. `ROUND_NOT_STATED`
 * for a game whose slot plays several rounds and which names none (#3653): it stays out, and is
 * the event's GAMES_UNPLACED finding. `ROUND_NOT_IN_SLOT` for one naming a round its slot does not
 * have (#4494): it stays out too, a FAILED row of its sync's run.
 */
function feedRoundOf(
  game: ProviderScheduledGame,
  { slotOfPlace, slotOfGame, slotOfWeek, slotOfWindow, slotRounds }: Pick<EventRounds, 'slotOfPlace' | 'slotOfGame' | 'slotOfWeek' | 'slotOfWindow' | 'slotRounds'>,
): { roundNumber: number; byFeed: boolean } | 'ROUND_NOT_STATED' | 'ROUND_NOT_IN_SLOT' | null | undefined {
  // A game in a slot that plays several rounds, naming none of them, is nowhere (#3653): never placed by its teams instead.
  const placed = (round: GameRound, byFeed: boolean) => (typeof round === 'string' || round === undefined ? round : { ...round, byFeed });
  // A placed game is in the round its place's slot is (#2341), and nowhere (null) when no slot takes the place.
  const { slotPlace } = game;
  if (slotPlace !== undefined) {
    const byPlace = placed(roundInSlotsOf(game, slotOfPlace.filter(({ place }) => samePlace(place, slotPlace)).map(({ seasonSlotId }) => seasonSlotId), slotRounds), true);
    if (byPlace !== undefined) return byPlace;
    // A postseason game with no round no mapping names (a series', #3214) is placed as one with no
    // place is, but never by the week its start falls in.
    if (!isRoundlessPostseason(slotPlace)) return null;
  }
  const confirmed = placed(roundInSlotsOf(game, confirmedSlotsOf(game, slotOfGame), slotRounds), false);
  if (confirmed !== undefined) return confirmed;
  if (slotPlace === undefined) {
    const byWeek = placed(roundInSlotsOf(game, spanSlotsOf(game, slotOfWeek), slotRounds), false);
    if (byWeek !== undefined) return byWeek;
  }
  return placed(roundInSlotsOf(game, spanSlotsOf(game, slotOfWindow), slotRounds), true);
}

/**
 * The kickoffs games listed before their teams are known give the event's matches (#3252, owner
 * 12-14): a round's only match takes the kickoff the feed posts for the round's game, as a Super
 * Bowl's time is known before its teams. Each teamless game's round is the one the feed puts it in
 * (`feedRoundOf`), never one found by teams. It counts only where that round holds exactly one
 * stored match, with neither side set yet, and exactly one teamless game claims the round. A round
 * of several matches takes nothing: the feed does not say which match the time belongs to, and no
 * round does while a game whose teams could not be read may be another of its games (#4602). A round
 * with no stored match stays empty: a round's size is read from stored matches (a seated bracket,
 * an admin's), never from the feed's games. A listing with a day and no time leaves a match's timed
 * kickoff, a root admin's included (#3063): a day only is a kickoff missing its time. Each answer is a slate match of two empty sides, found
 * in `updateMatches` by that empty pair, so the kickoff is written by the one kickoff writer.
 */
function teamlessKickoffsOf(
  teamless: readonly ProviderScheduledGame[],
  unread: readonly UnreadGame[],
  eventRounds: Pick<EventRounds, 'neutralRounds' | 'slotOfPlace' | 'slotOfGame' | 'slotOfWeek' | 'slotOfWindow' | 'slotRounds'>,
  stored: ReadonlyArray<{ roundNumber: number; matchNumber: number; scheduledDatePrecision: StartPrecision | null; sides: ReadonlyArray<{ sportEventParticipantId: string | null }> }>,
): SlateMatch[] {
  if (unread.some((game) => game.teams === null)) return [];
  const claims = new Map<number, ProviderScheduledGame[]>();
  for (const game of teamless) {
    const round = feedRoundOf(game, eventRounds);
    if (round === null || round === undefined || typeof round === 'string') continue;
    claims.set(round.roundNumber, [...(claims.get(round.roundNumber) ?? []), game]);
  }
  return [...claims].flatMap(([roundNumber, games]) => {
    const round = stored.filter((match) => match.roundNumber === roundNumber);
    const game = soleItem(games);
    const only = soleItem(round);
    if (game === undefined || only === undefined || only.sides.some((side) => side.sportEventParticipantId !== null)) return [];
    // A day with no time is a kickoff missing its time (#3063, #3068): it never replaces a timed one.
    if (game.scheduledAt?.precision !== StartPrecision.DATE_TIME && only.scheduledDatePrecision === StartPrecision.DATE_TIME) return [];
    const isNeutralSite = eventRounds.neutralRounds.has(roundNumber);
    return [{
      matchNumber: only.matchNumber,
      roundNumber,
      sides: sidesOfProviderGame(null, null, isNeutralSite),
      isNeutralSite,
      scheduledDate: game.scheduledAt?.at ?? null,
      scheduledDatePrecision: game.scheduledAt?.precision ?? null,
      scheduledAt: game.scheduledAt,
      gameOneProviderId: game.games.find((each) => each.gameNumber === 1)?.providerGameId ?? null,
      feedGames: game.games,
      teams: null,
      advancesTo: null,
    }];
  });
}

function slateOf(
  games: readonly PairedScheduledGame[],
  fieldRowOf: (teamExternalId: string) => string,
  eventRounds: EventRounds,
  stored: readonly SportEventRoundMatchSchedule[],
): Slate {
  const { neutralRounds } = eventRounds;
  const storedRoundOf = new Map(stored.map((match) => [pairKey(match), match.roundNumber]));
  const numbered = new Map<number, number>();
  const placedGames = games.flatMap((game): Array<{ game: PairedScheduledGame; roundNumber: number; byFeed: boolean }> => {
    const byFeed = feedRoundOf(game, eventRounds);
    if (byFeed === null || typeof byFeed === 'string') return [];
    if (byFeed !== undefined) return [{ game, ...byFeed }];
    const roundNumber = storedRoundOf.get(pairKey({ sides: sidesOfProviderGame(fieldRowOf(game.teams.homeExternalId), fieldRowOf(game.teams.awayExternalId), false) }));
    return roundNumber === undefined ? [] : [{ game, roundNumber, byFeed: false }];
  });
  const notByFeed = new Set(placedGames.filter((each) => !each.byFeed).map((each) => each.roundNumber));
  const feedPlacedRounds = new Set(placedGames.map((each) => each.roundNumber).filter((roundNumber) => !notByFeed.has(roundNumber)));
  const matches = placedGames
    .sort(byRoundThenKickoff)
    .map(({ game, roundNumber }) => {
      const matchNumber = (numbered.get(roundNumber) ?? 0) + 1;
      numbered.set(roundNumber, matchNumber);
      return {
        matchNumber,
        roundNumber,
        sides: sidesOfProviderGame(fieldRowOf(game.teams.homeExternalId), fieldRowOf(game.teams.awayExternalId), neutralRounds.has(roundNumber)),
        isNeutralSite: neutralRounds.has(roundNumber),
        scheduledDate: game.scheduledAt?.at ?? null,
        scheduledDatePrecision: game.scheduledAt?.precision ?? null,
        scheduledAt: game.scheduledAt ?? null,
        gameOneProviderId: game.games.find((each) => each.gameNumber === 1)?.providerGameId ?? null,
        feedGames: game.games,
        teams: game.teams,
        advancesTo: null,
      };
    });
  return { matches, feedPlacedRounds };
}

/**
 * A seated draft's bracket (#2241): its seats' rounds as the seats lay them, and the slate's
 * feed-placed rounds the seats lay none of (a tournament's group matchdays, placed by window), so
 * loading the seats never wipes the group stage, and the group stage is loaded with them.
 */
function withFeedRounds(seated: readonly BracketMatchInput[], slate: readonly BracketMatchInput[], feedPlacedRounds: ReadonlySet<number>): BracketMatchInput[] {
  const seatedRounds = new Set(seated.map((match) => match.roundNumber));
  return [...seated, ...slate.filter((match) => feedPlacedRounds.has(match.roundNumber) && !seatedRounds.has(match.roundNumber))];
}

function byRoundThenKickoff(left: { game: ProviderScheduledGame; roundNumber: number }, right: { game: ProviderScheduledGame; roundNumber: number }): number {
  return left.roundNumber - right.roundNumber
    || (left.game.scheduledAt?.at.getTime() ?? Number.MAX_SAFE_INTEGER) - (right.game.scheduledAt?.at.getTime() ?? Number.MAX_SAFE_INTEGER)
    || gameOneId(left.game).localeCompare(gameOneId(right.game));
}

/** The provider's id for the match's Game 1, which orders matches that kick off together. */
function gameOneId(game: ProviderScheduledGame): string {
  return game.games.find((each) => each.gameNumber === 1)?.providerGameId ?? '';
}

/** A match's two teams, whichever side each is on. */
/** A match's round and pair, as a map key only (never parsed): two meetings of one pair in a round share it. */
function roundPairKey(match: { roundNumber: number; sides: readonly { sportEventParticipantId: string | null }[] }): string {
  return `${String(match.roundNumber)}:${pairKey(match)}`;
}

function pairKey(match: { sides: readonly { sportEventParticipantId: string | null }[] }): string {
  return match.sides.map((side) => side.sportEventParticipantId ?? '-').sort().join('|');
}

/** Whether the stored bracket has the provider's shape and teams, match by match, kickoffs aside. */
function sameBracket(stored: readonly SportEventRoundMatchSchedule[], bracket: readonly BracketMatchInput[]): boolean {
  if (stored.length !== bracket.length) return false;
  const storedById = new Map(stored.map((match) => [match.id, match]));
  const storedByPlace = new MatchPlaceMap(stored.map((match) => [match, match] as const));
  return bracket.every((slot) => {
    const match = storedByPlace.get(slot);
    if (match === undefined) return false;
    const next = match.advancesToMatchId === null ? undefined : storedById.get(match.advancesToMatchId);
    const advancesAlike = slot.advancesTo === null
      ? match.advancesToMatchId === null
      : next !== undefined && isAtPlace(next, slot.advancesTo) && match.advancesToSideNumber === slot.advancesTo.sideNumber;
    return advancesAlike
      && slot.sides.every((side) => sideParticipantId(match, side.sideNumber) === side.sportEventParticipantId)
      && matchIsNeutralSite(match) === slot.isNeutralSite
      && match.seedGroupId === (slot.seedGroupId ?? null);
  });
}

/**
 * Whether the stored matches pair the same teams as the provider's games, round by round, kickoffs
 * and sides aside. Pairs are counted with repeats (#3265): a week in which two teams meet twice
 * holds two matches of the pair.
 */
function samePairings(stored: readonly SportEventRoundMatchSchedule[], slate: readonly BracketMatchInput[]): boolean {
  if (stored.length !== slate.length) return false;
  const counts = new Map<string, number>();
  for (const match of stored) counts.set(roundPairKey(match), (counts.get(roundPairKey(match)) ?? 0) + 1);
  for (const match of slate) counts.set(roundPairKey(match), (counts.get(roundPairKey(match)) ?? 0) - 1);
  return [...counts.values()].every((count) => count === 0);
}

/**
 * Which stored match each feed game is (#3265), the one answer every reader of the slate uses:
 * first the match of the stored Game that holds one of the game's provider ids; else the one match
 * of the game's round with its two teams whose Games hold no id the feed still lists (a seated
 * bracket, an admin's, a series before its first sync, or a game whose id the feed re-issued);
 * else none. Where two feed games could be one such match, or one could be two, none is chosen:
 * the order of the games never settles it, and the games are `ambiguous`: neither added nor updated.
 * So is a game whose match may be one that could not be read (#4602): another of the same two teams
 * that no Game holds, or a stored id that may still be listed by a row that names none.
 */
function storedMatchesOf(
  entries: readonly SlateMatch[],
  { matches: stored, providerIdOf, setAside, unread }: StoredGames & Pick<HeldGames, 'setAside' | 'unread'>,
): { matchOf: (entry: SlateMatch) => SportEventRoundMatchSchedule | undefined; ambiguous: ReadonlySet<SlateMatch> } {
  const listed = new Set([...entries.flatMap((entry) => entry.feedGames.map((each) => each.providerGameId)), ...setAside]);
  const matchOfId = new Map(stored.flatMap((match) => match.games.flatMap((game) => {
    const externalId = providerIdOf.get(game.id);
    return externalId === undefined ? [] : [[externalId, match] as const];
  })));
  const holdingListedId = new Set([...matchOfId].flatMap(([externalId, match]) => (listed.has(externalId) ? [match.id] : [])));
  const found = new Map<SlateMatch, SportEventRoundMatchSchedule>();
  const byTeams = new Map<string, SlateMatch[]>();
  for (const entry of entries) {
    const match = entry.feedGames.map((each) => matchOfId.get(each.providerGameId)).find((each) => each !== undefined);
    if (match !== undefined) found.set(entry, match);
    else byTeams.set(roundPairKey(entry), [...(byTeams.get(roundPairKey(entry)) ?? []), entry]);
  }
  const taken = new Set([...found.values()].map((match) => match.id));
  const ambiguous = new Set<SlateMatch>();
  const mayBeUnread = ({ teams }: SlateMatch, match: SportEventRoundMatchSchedule) => (teams !== null && hasUnreadOfPair(unread, teams, (id) => matchOfId.has(id)))
    || match.games.some((game) => {
      const id = providerIdOf.get(game.id);
      return id !== undefined && mayStillBeListed(unread, id);
    });
  for (const [key, games] of byTeams) {
    const candidates = stored.filter((match) => roundPairKey(match) === key && !holdingListedId.has(match.id) && !taken.has(match.id));
    if (candidates.length === 0) continue;
    // One feed game and one stored match of its pair: that is its match; anything more is logged.
    const game = soleItem(games);
    const only = soleItem(candidates);
    if (game !== undefined && only !== undefined && !mayBeUnread(game, only)) found.set(game, only);
    else for (const entry of games) ambiguous.add(entry);
  }
  return { matchOf: (entry) => found.get(entry), ambiguous };
}
