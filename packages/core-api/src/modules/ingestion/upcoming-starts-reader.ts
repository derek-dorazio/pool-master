/**
 * What the root admin's Upcoming starts read (#3065, epic #3063) and the kickoff entry a start
 * finding offers (#3497) are judged from. The open findings and how a provider places a slot are
 * the provider data's, the slots and their leagues the sport catalog's, the events and Games the
 * events', the sides' names the participants' and the contests the contests'. This joins them, in
 * a fixed few reads however many rows there are.
 */
import type {
  EventNameReader,
  NamedStartGame,
  ProviderDefinitionMappingRepository,
  ProviderSyncFindingRepository,
  SportEventContestReader,
  SportLeagueParticipantRepository,
  SportLeagueRepository,
  SportLeagueSeasonRepository,
  StartFindingGameView,
  StartFindingSubject,
  StartGameRow,
  StartWatchGameReader,
  UpcomingStartFindingView,
  UpcomingStartSlotView,
  WatchedGame,
} from '@poolmaster/shared/db';
import { ProviderSyncFindingKind, ProviderSyncKind, gameScheduleNaming, type EventName } from '@poolmaster/shared/domain';

export interface UpcomingStartsReaderDeps {
  findings: Pick<ProviderSyncFindingRepository, 'findOpenStartFindings'>;
  definitionMappings: Pick<ProviderDefinitionMappingRepository, 'findEventsPlacements'>;
  sportLeagues: Pick<SportLeagueRepository, 'findMappingsSyncing'>;
  seasons: Pick<SportLeagueSeasonRepository, 'findSlotsToWatch'>;
  games: StartWatchGameReader;
  eventNames: Pick<EventNameReader, 'namesOf'>;
  participants: Pick<SportLeagueParticipantRepository, 'findNamesInOrder'>;
  contests: Pick<SportEventContestReader, 'findSlotsUnderContest'>;
}

export class UpcomingStartsReader {
  constructor(private readonly deps: UpcomingStartsReaderDeps) {}

  /**
   * Every synced slot whose posted start is in [from, to], or that holds an open start finding, or
   * one of whose Games' kickoff is in [from, to] or holds one; by posted start, undated last.
   *
   * Called by: `UpcomingStartsService`.
   * Don't use for: whether a row has started, never decided here: its state is the domain's
   * (`startWatchStateOf`).
   * Due: a root admin watches each posted start from 12 hours ago to 48 hours ahead, before and as picks lock.
   *
   * Cases:
   * - in-window: a slot whose posted start, or one of whose Games' kickoff, is in the window, with those Games
   * - finding-held: a slot or Game holding an open start finding, whatever its start
   */
  async findUpcomingStarts(window: { from: Date; to: Date }): Promise<UpcomingStartSlotView[]> {
    // The findings first, so a slot or Game holding one shows at any age.
    const findings = await this.deps.findings.findOpenStartFindings();
    const named = await this.namedGames(findings);
    const slotsOfGames = await this.deps.games.findSlotsOfNamedGames(named);
    const holding = findings.flatMap((finding) => (finding.seasonSlotId === null ? [] : [finding.seasonSlotId]));
    const slots = await this.deps.seasons.findSlotsToWatch(window, [...new Set([...holding, ...slotsOfGames])]);
    const events = await this.deps.games.findWatchedEvents(slots.map((slot) => slot.id), window, named);
    const shown = slots.filter((slot) => (
      // A slot under way since before the window shows only for its Games in it.
      (slot.startsAt !== null && slot.startsAt >= window.from && slot.startsAt <= window.to) || holding.includes(slot.id) || (events.get(slot.id)?.games.length ?? 0) > 0
    ));
    const shownEvents = shown.flatMap((slot) => events.get(slot.id) ?? []);
    const sideIds = shownEvents.flatMap((event) => event.games.flatMap((game) => game.sides.flatMap((side) => side.participantId ?? [])));
    const [names, participants, placements, covered] = await Promise.all([
      this.deps.eventNames.namesOf(shownEvents),
      this.deps.participants.findNamesInOrder([...new Set(sideIds)]),
      this.deps.definitionMappings.findEventsPlacements([...new Set(shown.map((slot) => slot.slotDefinitionId))]),
      this.deps.contests.findSlotsUnderContest(shown.map((slot) => slot.id)),
    ]);
    const participantNames = new Map(participants.map((participant) => [participant.id, participant.name]));
    const findingViews = new Map(findings.map(({ id, kind, status }) => [id, { id, kind, status }]));

    return shown.map(({ id: seasonSlotId, slotDefinitionId, ...slot }): UpcomingStartSlotView => {
      const event = events.get(seasonSlotId) ?? null;
      const placement = placements.get(slotDefinitionId);
      return {
        seasonSlotId,
        ...slot,
        event: event === null ? null : { id: event.id, name: nameOf(names, event.id), status: event.status },
        placedByWindow: placement?.byWindow ?? false,
        placedByConfirmedGames: placement?.byConfirmedGames ?? false,
        covered: covered.has(seasonSlotId),
        openFindings: findings.filter((finding) => finding.seasonSlotId === seasonSlotId).map(({ id, kind, status }) => ({ id, kind, status })),
        games: (event?.games ?? []).map((game) => toGameView(game, participantNames, named, findingViews)).sort(byStart((game) => game.kickoff)),
      };
    }).sort(byStart((slot) => slot.startsAt));
  }

  /**
   * The placed Games each start finding may fill a kickoff for (#3497), by finding id, in a fixed
   * few reads however many findings: a GAME_KICKOFF_MISSING finding's own Game, found by its
   * league's events provider's id for it on its event, and every Game a START_TIME_MISSING slot's
   * event places in it. Which one the entry fills, and whether it can be filled now, is the
   * domain's (`kickoffGameOfStartFinding`, `gameKickoffEnterable`). A Game moved to another is left out.
   *
   * Called by: `AdminOverrideOffers`.
   * Don't use for: the Games a slot shows on Upcoming starts (`findUpcomingStarts`).
   *
   * Cases:
   * - game-finding: the Game the finding's provider id names on its event, none when no Game holds it
   * - slot-finding: every Game placed in the slot, none while no event plays it or none is placed
   * - other-kind: a finding of any other kind is not answered
   */
  async findStartFindingGames(findings: readonly StartFindingSubject[]): Promise<ReadonlyMap<string, StartFindingGameView[]>> {
    const named = await this.namedGames(findings);
    const slotFindings = findings.flatMap(({ id, kind, seasonSlotId }) => (kind === ProviderSyncFindingKind.START_TIME_MISSING && seasonSlotId !== null ? [{ id, seasonSlotId }] : []));
    const [namedGames, placedGames] = await Promise.all([
      this.deps.games.findNamedGames(named),
      this.deps.games.findPlacedGames([...new Set(slotFindings.map((finding) => finding.seasonSlotId))]),
    ]);
    return new Map([
      ...named.map((finding) => [finding.findingId, namedGames.filter((game) => namesGame(finding, game)).map(toFindingGame)] as const),
      ...slotFindings.map((finding) => [finding.id, placedGames.filter((game) => game.seasonSlotId === finding.seasonSlotId).map(toFindingGame)] as const),
    ]);
  }

  /** The Game each GAME_KICKOFF_MISSING finding names: by its league's events provider's id for it, on its event (#3064, #3288). */
  private async namedGames(findings: readonly StartFindingSubject[]): Promise<FindingGame[]> {
    const ofGames = findings.flatMap(({ id, kind, sportLeagueId, sportEventId, providerValue }) => (
      kind === ProviderSyncFindingKind.GAME_KICKOFF_MISSING && sportEventId !== null && providerValue !== null ? [{ findingId: id, sportLeagueId, sportEventId, externalId: providerValue }] : []));
    const mappings = await this.deps.sportLeagues.findMappingsSyncing([...new Set(ofGames.map((finding) => finding.sportLeagueId))], ProviderSyncKind.EVENTS);
    return ofGames.flatMap(({ sportLeagueId, ...finding }) => {
      const mapping = mappings.get(sportLeagueId);
      return mapping === undefined ? [] : [{ ...finding, sportLeagueProviderMappingId: mapping.id }];
    });
  }
}

/** A Game a finding names, with the finding. */
interface FindingGame extends NamedStartGame {
  findingId: string;
}

/** The shown name of an event among those whose names were asked. */
function nameOf(names: ReadonlyMap<string, EventName>, eventId: string): EventName {
  const name = names.get(eventId);
  if (name === undefined) throw new Error(`Sport event ${eventId} has no shown name`);
  return name;
}

/** Whether a Game read is the one a finding names. */
function namesGame(named: NamedStartGame, game: Pick<StartGameRow, 'sportEventId' | 'namedBy'>): boolean {
  return game.sportEventId === named.sportEventId
    && game.namedBy.some((mapping) => mapping.sportLeagueProviderMappingId === named.sportLeagueProviderMappingId && mapping.externalId === named.externalId);
}

function toGameView(game: WatchedGame, participantNames: ReadonlyMap<string, string>, named: readonly FindingGame[], findings: ReadonlyMap<string, UpcomingStartFindingView>): UpcomingStartSlotView['games'][number] {
  const { namedBy, sides: gameSides, ...rest } = game;
  const { isNeutralSite, sides } = gameScheduleNaming(game, gameSides);
  return {
    ...rest,
    isNeutralSite,
    sides: sides.map(({ sideNumber, participantId }) => ({ sideNumber, participantName: participantId === null ? null : participantNames.get(participantId) ?? null })),
    openFindings: named.filter((finding) => namesGame(finding, { sportEventId: rest.sportEventId, namedBy })).flatMap((finding) => findings.get(finding.findingId) ?? []),
  };
}

function toFindingGame({ namedBy: _namedBy, seasonSlotId: _seasonSlotId, ...game }: StartGameRow): StartFindingGameView {
  return game;
}

/** Earliest start first, undated last. */
function byStart<T>(startOf: (row: T) => Date | null): (left: T, right: T) => number {
  return (left, right) => {
    const [leftStart, rightStart] = [startOf(left), startOf(right)];
    if (leftStart === null || rightStart === null) return (leftStart === null ? 1 : 0) - (rightStart === null ? 1 : 0);
    return leftStart.getTime() - rightStart.getTime();
  };
}
