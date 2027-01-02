/**
 * The games a root admin confirms on a Season slot (#2349). A game whose feed names no place for it
 * (college football's bowls and conference title games) is placed only explicitly, never by its
 * date: a root admin, or the skill through the same API, confirms each slot's games from the
 * published schedule, choosing from the Season's own feed games. The slot's window only proposes
 * games. The events sync then places exactly the confirmed games, and never moves one.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { BracketSeatRepository, EventOnSlot, ProviderDefinitionMappingRepository, ProviderSyncFindingRepository, SeasonSlotGameChoices, SlotPlayReader, SportLeagueParticipantProviderMappingRepository, SportLeagueSeasonRepository, UnitOfWork } from '@poolmaster/shared/db';
import { CodedError, isRoundlessPostseason, isWholeSeasonWeek, ProviderSyncFindingKind } from '@poolmaster/shared/domain';
import type { ProviderSyncFindingService, ProviderSyncFindingView } from '../ingestion/findings/provider-sync-finding-service';
import type { ProviderSeasonScheduleReader } from './provider-season-schedule-reader';
import { ServerBusyError } from '../../core/unit-of-work';
import { requireYearOpen, type ChampionshipYearFrozenRead } from '../championship/year-open';

export interface SeasonSlotGamesServiceDeps {
  /** Whether the row's championship year takes no change any more (#4017): each root admin write here is refused then (`requireYearOpen`). */
  years: ChampionshipYearFrozenRead;
  seasons: Pick<SportLeagueSeasonRepository, 'findSlotGameChoices' | 'setSlotGames'>;
  /** Whether the league's provider places the slot by confirmed games: only such a slot takes them. */
  placements: Pick<ProviderDefinitionMappingRepository, 'isPlacedByConfirmedGames'>;
  /** The event playing the slot, and the slots whose released event locks their games. */
  slotPlays: Pick<SlotPlayReader, 'findEventOnSlot' | 'findReleasedSlotIds'>;
  /** The names of the teams the feed's games list. */
  participantMappings: Pick<SportLeagueParticipantProviderMappingRepository, 'findTeamsOfFeedIds'>;
  /** Which of them are teams of the slot's Season. */
  seasonTeams: Pick<BracketSeatRepository, 'findSeasonTeamIdsOf'>;
  seasonSchedule: Pick<ProviderSeasonScheduleReader, 'listSeasonEvents'>;
  /** The slot's open findings (#2375), read with its games. */
  findings: Pick<ProviderSyncFindingRepository, 'findOpenOfLeagueValues'>;
  /** Each finding with the actions it offers now, as the Findings page has it (#3349). */
  findingViews: Pick<ProviderSyncFindingService, 'viewsOf'>;
  /** A confirmation's write, opened after the feed is read: nothing leaves the process inside one (#3005). */
  unitOfWork: UnitOfWork;
  logger?: FastifyBaseLogger;
}

/** The slot, with how its provider places it and the event on it. */
interface SlotChoices extends SeasonSlotGameChoices {
  /** Whether its league's provider places the slot by confirmation (REST_OF_PHASE): only such a slot takes confirmed games. */
  confirmable: boolean;
  /** The event playing the slot; null while none does. */
  event: EventOnSlot | null;
}

/** One of the Season's feed games with no code, as a root admin chooses it for a slot. */
export interface SeasonSlotGameChoice {
  /** The provider's id for the game. */
  gameId: string;
  startsAt: Date;
  /** Its teams by the provider's feed id, named where the team is one of the Season's. */
  teams: Array<{ feedId: string; name: string | null }>;
  /** The Season slot it is confirmed on; null while it is on none. */
  seasonSlotId: string | null;
  /** Whether the slot's window holds its start: a proposal, never a placement. */
  proposed: boolean;
}

/** A Season slot's confirmed games and the Season's feed games it can take. */
export interface SeasonSlotGames {
  seasonSlotId: string;
  /** Whether the league's provider places the slot by confirmation: only such a slot takes games here. */
  confirmable: boolean;
  /** Whether a root admin can change its games now: a confirmable slot, until the event playing it is released. */
  editable: boolean;
  window: { startsAt: Date; endsAt: Date } | null;
  /** The Season's feed games with no code, by start; none for a slot that is not confirmable. */
  games: SeasonSlotGameChoice[];
  /**
   * The open findings the slot's games answer (#2375): its Season's GAMES_UNPLACED, and a
   * GAME_PLACEMENT_CONFLICT on any game it lists. None for a slot that is not confirmable.
   */
  findings: ProviderSyncFindingView[];
}

export class SeasonSlotGamesService {
  constructor(private readonly deps: SeasonSlotGamesServiceDeps) {}

  /**
   * A Season slot's games with the Season's feed games it can take, read from the provider now. Not
   * editable once the Season's championship year is closing or settled (#4017).
   * 404 SEASON_SLOT_NOT_FOUND; 409 SPORT_LEAGUE_SEASON_NOT_MAPPED when the provider has no id for
   * the Season; a provider failure as the events sync's.
   */
  async slotGames(seasonSlotId: string): Promise<SeasonSlotGames> {
    const choices = await this.readSlot(seasonSlotId);
    const feedGames = choices.confirmable ? await this.feedGames(choices) : [];
    const [findings, yearClosed, teamNames] = await Promise.all([this.openFindings(choices, feedGames), this.deps.years.isFrozen({ seasonSlotId }), this.teamNames(choices, feedGames)]);
    const view = viewOf(choices, feedGames, choices.confirmed, findings, teamNames);
    return { ...view, editable: view.editable && !yearClosed };
  }

  /**
   * A root admin confirms the games a Season slot holds (#2349): the slot keeps exactly these, and a
   * listed game confirmed on another slot moves here. The events sync then places them, and the
   * field sync makes the slot's event's Matches from them. 404 as `slotGames`; 409
   * SEASON_SLOT_TAKES_NO_CONFIRMED_GAMES for a slot its provider places by code or seat, and
   * SPORT_EVENT_GAMES_LOCKED once the event playing the slot is released, or the event playing the
   * slot a listed game is confirmed on; 422
   * SEASON_SLOT_GAME_NOT_IN_FEED for an id that is not one of the Season's feed games with no code.
   * 409 CHAMPIONSHIP_YEAR_CLOSED once its championship year is closing or settled (#4017).
   */
  async setSlotGames(seasonSlotId: string, gameIds: readonly string[], userId: string): Promise<SeasonSlotGames> {
    // The feed is read first, with no unit of work open (#3005); the slot is then read again, held
    // to the same refusals, and written in one unit.
    const read = await this.readSlot(seasonSlotId);
    await requireYearOpen(this.deps.years, { seasonSlotId });
    await this.refuseSlotGames(read, gameIds);
    const feedGames = await this.feedGames(read);
    return this.deps.unitOfWork.run(async () => {
      const choices = await this.readSlot(seasonSlotId);
      await requireYearOpen(this.deps.years, { seasonSlotId });
      const provider = await this.refuseSlotGames(choices, gameIds);
      if (provider.providerSeasonId !== read.provider?.providerSeasonId) {
        throw new ServerBusyError(new Error(`Season slot ${seasonSlotId}'s provider Season changed while its feed was read.`));
      }
      const known = new Set(feedGames.map((game) => game.gameId));
      const listed = [...new Set(gameIds)];
      const unknown = listed.filter((gameId) => !known.has(gameId));
      if (unknown.length > 0) {
        this.deps.logger?.warn({ seasonSlotId, unknown }, 'Refused a root admin\'s slot games: not the Season\'s feed games');
        throw new CodedError('SEASON_SLOT_GAME_NOT_IN_FEED', `Games ${unknown.join(', ')} are not games of the Season's feed with no place of their own.`);
      }
      await this.deps.seasons.setSlotGames({
        sportLeagueId: choices.sportLeagueId,
        sportLeagueProviderMappingId: provider.sportLeagueProviderMappingId,
        seasonSlotId,
        externalIds: listed,
      });
      this.deps.logger?.info({ action: 'events.seasonSlotGames.set', seasonSlotId, userId, gameIds: listed }, 'A root admin confirmed a Season slot\'s games');
      const confirmed = new Map([...choices.confirmed].filter(([gameId, slotId]) => slotId !== seasonSlotId && !listed.includes(gameId)));
      for (const gameId of listed) confirmed.set(gameId, seasonSlotId);
      return viewOf(choices, feedGames, confirmed, await this.openFindings(choices, feedGames), await this.teamNames(choices, feedGames));
    });
  }

  /**
   * Refuses a confirmation the slot cannot take now: one its provider places by code or seat, or
   * one that would move a game of a released event. Answers the slot's provider.
   */
  private async refuseSlotGames(choices: SlotChoices, gameIds: readonly string[]): Promise<NonNullable<SeasonSlotGameChoices['provider']>> {
    const seasonSlotId = choices.seasonSlotId;
    if (!choices.confirmable || choices.provider === null) {
      throw new CodedError('SEASON_SLOT_TAKES_NO_CONFIRMED_GAMES', `Season slot ${seasonSlotId} is placed by its provider's codes or seats, not by confirmed games.`);
    }
    if (choices.event !== null && !choices.event.isDraft) {
      throw new CodedError('SPORT_EVENT_GAMES_LOCKED', `Sport event ${choices.event.id} has been released, so its games are locked.`);
    }
    // A listed game confirmed on another slot would leave that slot's event: never a released one's.
    const elsewhere = [...new Set(gameIds)].flatMap((gameId) => {
      const slotId = choices.confirmed.get(gameId);
      return slotId === undefined || slotId === seasonSlotId ? [] : [{ gameId, slotId }];
    });
    const released = await this.deps.slotPlays.findReleasedSlotIds(elsewhere.map(({ slotId }) => slotId));
    const lockedElsewhere = elsewhere.filter(({ slotId }) => released.has(slotId)).map(({ gameId }) => gameId);
    if (lockedElsewhere.length > 0) {
      throw new CodedError('SPORT_EVENT_GAMES_LOCKED', `Games ${lockedElsewhere.join(', ')} are confirmed on a slot whose event has been released, so they are locked there.`);
    }
    return choices.provider;
  }

  private async readSlot(seasonSlotId: string): Promise<SlotChoices> {
    const choices = await this.deps.seasons.findSlotGameChoices(seasonSlotId);
    if (choices === null) throw new CodedError('SEASON_SLOT_NOT_FOUND', `Season slot ${seasonSlotId} was not found.`);
    const [confirmable, event] = await Promise.all([
      choices.provider === null ? false : this.deps.placements.isPlacedByConfirmedGames(choices.provider.sportLeagueProviderMappingId, choices.slotDefinitionId),
      this.deps.slotPlays.findEventOnSlot(seasonSlotId),
    ]);
    return { ...choices, confirmable, event };
  }

  /**
   * The open findings a root admin settles here (#2375), in one read: the Season's GAMES_UNPLACED
   * (raised per league and provider Season) and a GAME_PLACEMENT_CONFLICT on any listed game (raised
   * per game). None for a slot that takes no confirmed games.
   */
  private async openFindings(choices: SlotChoices, feedGames: ReadonlyArray<{ gameId: string }>): Promise<ProviderSyncFindingView[]> {
    const providerSeasonId = choices.provider?.providerSeasonId ?? null;
    if (!choices.confirmable || providerSeasonId === null) return [];
    return this.deps.findingViews.viewsOf(await this.deps.findings.findOpenOfLeagueValues([
      { kind: ProviderSyncFindingKind.GAMES_UNPLACED, sportLeagueId: choices.sportLeagueId, providerValues: [providerSeasonId] },
      { kind: ProviderSyncFindingKind.GAME_PLACEMENT_CONFLICT, sportLeagueId: choices.sportLeagueId, providerValues: feedGames.map((game) => game.gameId) },
    ]));
  }

  /** The names of the Season's teams these feed games list, by the provider's id: a team that is not of the Season has none. */
  private async teamNames(choices: SlotChoices, feedGames: ReadonlyArray<{ teams: readonly string[] }>): Promise<ReadonlyMap<string, string>> {
    if (choices.provider === null || feedGames.length === 0) return new Map();
    const teams = await this.deps.participantMappings.findTeamsOfFeedIds(
      { sportLeagueId: choices.sportLeagueId, sportLeagueProviderMappingId: choices.provider.sportLeagueProviderMappingId },
      feedGames.flatMap((game) => game.teams),
    );
    const inSeason = await this.deps.seasonTeams.findSeasonTeamIdsOf(choices.sportLeagueSeasonId, teams.map((team) => team.participantId));
    return new Map(teams.flatMap((team) => (inSeason.has(team.participantId) ? [[team.externalId, team.name] as const] : [])));
  }

  /**
   * The Season's feed games with no place, or only a week of a feed naming no season type (#2165)
   * or the postseason with no round (#3214),
   * one per provider game id, by start.
   */
  private async feedGames(choices: SlotChoices): Promise<Array<{ gameId: string; startsAt: Date; teams: readonly string[] }>> {
    const providerSeasonId = choices.provider?.providerSeasonId ?? null;
    if (providerSeasonId === null) {
      throw new CodedError('SPORT_LEAGUE_SEASON_NOT_MAPPED', `The provider has no id for Season slot ${choices.seasonSlotId}'s Season.`);
    }
    // A game that could not be read is not one to choose: the events sync's run names it (#4602).
    const { rows: providerEvents } = await this.deps.seasonSchedule.listSeasonEvents(choices.sportLeagueId, providerSeasonId);
    const games = new Map<string, { gameId: string; startsAt: Date; teams: readonly string[] }>();
    for (const play of providerEvents.flatMap((providerEvent) => providerEvent.providerSlots)) {
      if (play.place !== null && !isWholeSeasonWeek(play.place) && !isRoundlessPostseason(play.place)) continue;
      for (const gameId of play.gameIds ?? []) games.set(gameId, { gameId, startsAt: play.startsAt, teams: play.teams ?? [] });
    }
    return [...games.values()].sort((one, other) => one.startsAt.getTime() - other.startsAt.getTime() || one.gameId.localeCompare(other.gameId));
  }
}

function viewOf(
  choices: SlotChoices,
  feedGames: ReadonlyArray<{ gameId: string; startsAt: Date; teams: readonly string[] }>,
  confirmed: ReadonlyMap<string, string>,
  findings: ProviderSyncFindingView[],
  teamNames: ReadonlyMap<string, string>,
): SeasonSlotGames {
  const { window } = choices;
  return {
    seasonSlotId: choices.seasonSlotId,
    confirmable: choices.confirmable,
    editable: choices.confirmable && (choices.event === null || choices.event.isDraft),
    window,
    games: feedGames.map((game) => ({
      gameId: game.gameId,
      startsAt: game.startsAt,
      teams: game.teams.map((feedId) => ({ feedId, name: teamNames.get(feedId) ?? null })),
      seasonSlotId: confirmed.get(game.gameId) ?? null,
      proposed: window !== null && game.startsAt >= window.startsAt && game.startsAt < window.endsAt,
    })),
    findings,
  };
}
