/**
 * A postseason event's Season bracket seats (#2182): the one writer of a seat's team. Every seat is
 * set by a root admin, per Season slot, before or after the postseason's event exists: keyed in or
 * pasted from the published bracket (`setSeasonSlotSeats`, #2053), or loaded with one press from a
 * provider that sends seeds (`loadProviderSeeds`, 10h.2c.4), then reviewed. Nothing seeds a seat on
 * its own, and seeds are never worked out. While the field is known and a seat is empty, a
 * BRACKET_SEATS_EMPTY finding stays open, and the SEATS_FILLED ready check holds the release inside
 * the league's automatic release window.
 *
 * A seated event's seeds live only on its seats (10h.2c.5): its field rows are read with their
 * seats' seeds, which seed tiers and prices, the upset bonus and the bracket read, so a team that
 * loses its seat loses that seed with no field write. The feed gives a seated event's field no seed.
 *
 * The bracket is built from the seats on the event's field sync, so a root admin's seats show in it
 * once that sync runs (Sync now runs it at once).
 *
 * A competition whose field comes from its seats (`fieldSource` SEATS, the CFP; 10h.2d) has a draft
 * field of its seated teams: a seat write adds a newly seated team's row and removes the row of a
 * team it unseated, and the field sync, before it builds the bracket, adds any seated team missing
 * and removes any row no seat holds, so an event the events sync makes after its seats were set
 * takes its seated teams then. A FEED competition's field is its feed's teams, and its seated
 * teams join it the same way (#1926), so a team on a bye, which plays no game the feed lists yet,
 * is on the field the bracket is built from; a FEED field loses no team here, since its feed's
 * teams are its own.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../core/clock';
import { ServerBusyError } from '../../core/unit-of-work';
import type { BracketSeatRepository, BracketSeatTeam, SeasonSeatGroup, SeasonSeedGroup, SeasonSeedGroupName, SeatPickVoidWriter, SlotPlayWriter, SportEventParticipantRepository, SportEventRepository, ScopeLocks, UnitOfWork } from '@poolmaster/shared/db';
import { AdminOverrideLockScope, BracketShapeProblemKind, CompetitionFieldSource, ProviderPlayoffSeeds, ProviderSyncFindingKind, ProviderSyncFindingSeverity, seatsHoldingRelease, seatsRefedBy, type PlayInLink, type SportEvent } from '@poolmaster/shared/domain';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import { SportEventError } from './errors';
import { DomainEventType, type DomainEvents } from '../domain-events';
import { NO_JOBS_FOR_WRITE } from '../background-jobs/background-job-queue';
import type { EventBracketSeats, EventBracketSeatsReads } from './event-bracket-seats-reader';
import type { EventDerivations } from './event-derivations';
import type { EventGamesReads } from './event-games-reader';
import { changedPlayInMatches, playInAdvancesOf, playInLinkOf, playInLinkProblem, playInLinkSlotIds, type PlayInLinkInput } from './play-in-links';
import { providerSeedChanges, seasonSeatChangeProblem, seatChoicesOf, seededBracketOf, withSeatGroups, withSeatTeams, type ProviderSeed, type SeasonSeatChange } from './seeded-bracket';
import type { ApiErrorCode } from '@poolmaster/contract';
import type { ProviderSeasonScheduleReader } from './provider-season-schedule-reader';
import type { BracketMatchHolder, SeasonSlotBracketSeats, SeasonSlotSeatsReads } from './season-slot-seats-reader';
import type { BracketMatchInput } from './sport-event-bracket-service';
import type { SportEventParticipantService } from './sport-event-participant-service';
import { requireYearOpen, type ChampionshipYearFrozenRead } from '../championship/year-open';

/** The teams a FEED competition's field may lose to its seats: none, since its feed's teams are its own. */
const FEED_KEEPS_ITS_TEAMS: ReadonlySet<string> = new Set();

export interface BracketSeatServiceDeps {
  /** Whether the row's championship year takes no change any more (#4017): each root admin write here is refused then (`requireYearOpen`). */
  years: ChampionshipYearFrozenRead;
  seats: Pick<BracketSeatRepository, 'isEventSeatsFed' | 'setTeams' | 'setSeasonSeedGroupNames' | 'setPlayInLinks'>;
  /** What an event's bracket is built from. */
  eventSeats: Pick<EventBracketSeatsReads, 'findForEvent'>;
  /** A Season slot's seats as a root admin sets them, and which teams hold its matches. */
  slotSeats: SeasonSlotSeatsReads;
  /** The stored play-in matches a link correction re-applies to (10h.2f.2). */
  slotPlayWriter: Pick<SlotPlayWriter, 'setPlayInAdvances'>;
  /** The picks a link correction voids (10h.2f.2). */
  seatPickVoids: SeatPickVoidWriter;
  field: Pick<SportEventParticipantRepository, 'findBySportEvent'>;
  /** The matches a play-in link comes from and goes to, as their shape: a link correction re-applies to them (10h.2f.2). */
  eventGames: Pick<EventGamesReads, 'slotShapes'>;
  /** The field's writer, which makes a seats-fed competition's draft field its seated teams (10h.2d). */
  fieldWriter: Pick<SportEventParticipantService, 'followSeats'>;
  findings: Pick<ProviderSyncFindingService, 'raise' | 'resolveOfEvent' | 'resolveCompetitionValuesExceptOfProvider'>;
  /** The league's provider, read for its seeds only when a root admin loads them. */
  providerSeeds: Pick<ProviderSeasonScheduleReader, 'listPlayoffSeeds'>;
  /** A seeds load's write, opened after the provider is read: nothing leaves the process inside one (#3005). */
  unitOfWork: UnitOfWork;
  /** A play-in correction's voided picks' new results version (#3113). */
  derivations: Pick<EventDerivations, 'afterResults'>;
  /** What follows the seats changing (#3896): an event page's offer reads them. */
  domainEvents: Pick<DomainEvents, 'collect'>;
  /** The event's row, taken before a correction voids its picks (#3113). */
  scopeLocks: Pick<ScopeLocks, 'lock' | 'lockEach'>;
  /** The events a Season seed group's new name shows on, each given a new schedule version (#3914). */
  sportEvents: Pick<SportEventRepository, 'findIdsPlayingIn' | 'markScheduleChanged'>;
  now: Clock;
  logger?: FastifyBaseLogger;
}

/** An event's bracket as its seats make it: none, seats the rule cannot read, or its matches. */
export type SeatedBracket = { kind: 'NONE' } | { kind: 'UNREADABLE' } | {
  kind: 'SEATED';
  bracket: BracketMatchInput[];
  /** A seats-fed competition's seated teams, which its field follows again once this bracket loads (10h.2d); null for a fed one. */
  fieldSeats: ReadonlySet<string> | null;
};

/** A Season slot's seats as a root admin sets them, before or after its event exists (#2053). */
export interface SeasonSlotSeats {
  seasonSlotId: string;
  /** Whether a root admin can set them now: until the event playing the slot is released. */
  editable: boolean;
  /** Whether a root admin can name its seed groups now: even after release, until the Season's championship year begins to close (#4017). */
  namesEditable: boolean;
  /** The event playing the slot, whose field a write changes; null while none does. */
  sportEventId: string | null;
  /**
   * Its seats' seed groups, each with the conference its seats take (null for a league-wide group),
   * and whether it takes a name each Season, with that name (10h.2f).
   */
  groups: SeasonSeedGroup[];
  /** Every team of the Season, by name: what a root admin seats (#2053). */
  teams: { participantId: string; name: string }[];
  /** Whether the league's provider sends its playoff seeds, which a root admin can load (10h.2c.4). */
  providerSeeds: ProviderPlayoffSeeds;
  /**
   * A PLAY_IN seat with no seed line (10h.2f.2) has a null group and seed; a seat whose group the
   * Season sets (`groupSetPerSeason`, 10h.3a) has a seed and its group once set.
   */
  seats: {
    id: string; seedGroupId: string | null; groupSetPerSeason: boolean; seed: number | null; matchNumber: number | null; startingSideNumber: number | null; participantId: string | null;
    /** The teams it can take now (#3295): its group's teams that hold no other seat, and its own; none for a seat a play-in link fills. */
    choices: { participantId: string; name: string }[];
    /** On a seat whose group the Season sets (#3363), each group's choices, which save with that group; empty on every other seat. */
    groupChoices: { seedGroupId: string; choices: { participantId: string; name: string }[] }[];
  }[];
  /** Where the slot's play-in matches send their winners and losers this Season (10h.2f.2); empty for any other slot. */
  playInLinks: PlayInLink[];
}

/** The one writer of a Season bracket seat's team. */
export class BracketSeatService {
  constructor(private readonly deps: BracketSeatServiceDeps) {}

  /**
   * Whether an event's competition's field comes from its seats (10h.2d): its feed lists the
   * league's other games too, so the slate reads only the games its seated teams play (#3175).
   */
  async isSeatsFed(sportEventId: string): Promise<boolean> {
    return this.deps.seats.isEventSeatsFed(sportEventId);
  }

  /**
   * A draft's bracket from its Season's seats, on its field sync: the generic rule lays the seats a
   * root admin set onto the event's rounds. The sync seats no team (10h.2c.4). NONE for an event
   * with no seats; UNREADABLE for seats whose shape the rule cannot read, with an ERROR finding. The
   * empty-seat finding follows what the seats hold now.
   */
  async seatedBracket(event: Pick<SportEvent, 'id' | 'sportLeagueId'>, neutralRounds: ReadonlySet<number>): Promise<SeatedBracket> {
    const data = await this.deps.eventSeats.findForEvent(event.id);
    if (data === null) return { kind: 'NONE' };
    const seated = seatedTeams(data.seats);
    const fieldSeats = data.fieldSource === CompetitionFieldSource.SEATS ? seated : null;
    if (fieldSeats !== null) await this.deps.fieldWriter.followSeats(event.id, fieldSeats);
    else if (seated.size > 0) await this.deps.fieldWriter.followSeats(event.id, seated, FEED_KEEPS_ITS_TEAMS);
    const field = await this.deps.field.findBySportEvent(event.id);
    const seats = data.seats;
    await this.followEmptySeats(event, field.length > 0 ? emptySeatCount(data) : 0);
    const built = seededBracketOf(data, seats, field, neutralRounds);
    const unreadable = { kind: ProviderSyncFindingKind.BRACKET_SEATS_UNREADABLE, sportLeagueId: event.sportLeagueId, sportEventId: event.id };
    const thirdPlace = { kind: ProviderSyncFindingKind.THIRD_PLACE_SOURCE_MISMATCH, sportLeagueId: event.sportLeagueId, sportEventId: event.id };
    if ('problems' in built) {
      this.deps.logger?.error({ sportEventId: event.id, problems: built.problems }, 'Left a seeded event\'s bracket unloaded: the rule cannot read its seats');
      // A third-place match the definition cannot link is its own finding: the seats are not at fault (#2353).
      const subject = built.problems.some((problem) => problem.kind === BracketShapeProblemKind.THIRD_PLACE_SHAPE) ? thirdPlace : unreadable;
      await this.deps.findings.raise([{ ...subject, severity: ProviderSyncFindingSeverity.ERROR, providerId: null, providerValue: null, providerValueName: null }]);
      return { kind: 'UNREADABLE' };
    }
    await this.deps.findings.resolveOfEvent(unreadable);
    await this.deps.findings.resolveOfEvent(thirdPlace);
    return { kind: 'SEATED', bracket: built.bracket, fieldSeats };
  }

  /**
   * After a seated bracket loads, a seats-fed field follows its seats once more (10h.2d): a row the
   * old bracket's match side held, and so kept, is unheld now and goes, so one sync settles the field.
   */
  async followLoadedBracket(sportEventId: string, seeded: Extract<SeatedBracket, { kind: 'SEATED' }>): Promise<void> {
    if (seeded.fieldSeats !== null) await this.deps.fieldWriter.followSeats(sportEventId, seeded.fieldSeats);
  }

  /**
   * Which two teams, by the provider's own ids, hold each known match of these Season slots: for
   * placing a feed's game that names no round.
   */
  async matchHolders(sportLeagueSeasonId: string, seasonSlotIds: readonly string[], sportLeagueProviderMappingId: string): Promise<BracketMatchHolder[]> {
    return this.deps.slotSeats.findMatchHolders(sportLeagueSeasonId, seasonSlotIds, sportLeagueProviderMappingId);
  }

  /**
   * A Season slot's seats with the Season's teams each seed group's seats can take (#2053): set
   * before the postseason's event exists, so a league whose feed sends no seeds can start, and a
   * bye seat can take a team before it plays. Neither its seats nor its groups' names are editable
   * once the Season's championship year is closing or settled (#4017). 404 SEASON_SLOT_NOT_FOUND.
   */
  async seasonSlotSeats(seasonSlotId: string): Promise<SeasonSlotSeats> {
    const [data, yearClosed] = await Promise.all([this.readSeasonSlot(seasonSlotId), this.deps.years.isFrozen({ seasonSlotId })]);
    const view = seasonViewOf(data);
    return yearClosed ? { ...view, editable: false, namesEditable: false } : view;
  }

  /**
   * A root admin sets a Season slot's seats from the published bracket, all or none (#2053). 404 as
   * `seasonSlotSeats`; 409 SPORT_EVENT_BRACKET_LOCKED once the event playing the slot is released;
   * 422 BRACKET_SEAT_NOT_IN_SLOT for a seat of another slot, BRACKET_SEAT_TEAM_NOT_IN_SEASON for a
   * team that is not one of the Season's, BRACKET_SEAT_TEAM_NOT_IN_GROUP for a team outside the
   * seat's conference, BRACKET_SEAT_TEAM_TAKEN for a team that would hold two of the competition's
   * seats, BRACKET_SEATS_SET_IN_FUTURE for a stated `teamsSetAt` after now; on a seat whose group the
   * Season sets (10h.3a), BRACKET_SEAT_GROUP_REQUIRED for a team without a group or a group without a
   * team, BRACKET_SEED_GROUP_UNKNOWN for a group of another competition, BRACKET_SEAT_GROUP_SEED_TAKEN
   * for a (group, seed) another of the slot's seats holds; BRACKET_SEAT_GROUP_FIXED for a group on
   * any other seat. Where an event plays the slot, its empty-seat finding follows.
   * 409 CHAMPIONSHIP_YEAR_CLOSED once its championship year is closing or settled (#4017).
   */
  async setSeasonSlotSeats(seasonSlotId: string, changes: readonly SeasonSeatChange[], userId: string, teamsSetAt?: Date): Promise<SeasonSlotSeats> {
    // A stated announcement is a past bracket's (10h.2d): one in the future would hold back every game until then.
    const now = this.deps.now();
    if (teamsSetAt !== undefined && teamsSetAt > now) {
      throw new SportEventError(`Season slot ${seasonSlotId}'s seats cannot have been set at ${teamsSetAt.toISOString()}, which is in the future.`, 'BRACKET_SEATS_SET_IN_FUTURE', 422);
    }
    const data = await this.readEditableSeasonSlot(seasonSlotId);
    const view = await this.writeSeasonSlotSeats(data, changes, teamsSetAt ?? now);
    this.deps.logger?.info({ action: 'events.seasonBracketSeats.set', seasonSlotId, sportEventId: data.event?.id ?? null, userId, seats: changes }, 'A root admin set Season bracket seats');
    return view;
  }

  /** Every seed group of a Season slot's competition, with its name this Season (10h.2f). 404 as `seasonSlotSeats`. */
  async seasonSeedGroups(seasonSlotId: string): Promise<SeasonSeedGroup[]> {
    return (await this.readSeasonSlot(seasonSlotId)).seedGroups;
  }

  /**
   * A root admin names seed groups this Season (10h.2f), all or none: a March Madness region's name
   * from the committee's bracket, or a women's regional's host city. A name can be corrected at any
   * time, even after release: nothing copies it, so every read shows the new one at once. A null
   * name clears it. Answers every seed group of the slot's competition. 404 as `seasonSlotSeats`;
   * 422 SEED_GROUP_LISTED_TWICE, SEED_GROUP_NOT_IN_COMPETITION for a group of another competition,
   * SEED_GROUP_NOT_NAMED_PER_SEASON for a group whose name holds every Season (the AFC).
   * 409 CHAMPIONSHIP_YEAR_CLOSED once the Season's championship year is closing or settled (#4017).
   */
  async setSeasonSeedGroupNames(seasonSlotId: string, names: readonly SeasonSeedGroupName[], userId: string): Promise<SeasonSeedGroup[]> {
    const data = await this.readSeasonSlot(seasonSlotId);
    await requireYearOpen(this.deps.years, { seasonSlotId });
    const problem = seedGroupNameProblem(data.seedGroups, names);
    if (problem !== null) {
      this.deps.logger?.warn({ seasonSlotId, problem }, 'Refused a root admin\'s Season seed group names');
      throw new SportEventError(problem.message, problem.code, 422);
    }
    // A name a board shows (a bracket's or pick'em's region): each event of the Season competition
    // gets a new schedule version with the write (#3914), its row locked first in id order, as
    // every writer of an event takes it. A name sent as it stands moves none.
    const held = new Map(data.seedGroups.map((group) => [group.id, group.seasonName]));
    const renames = names.some(({ seedGroupId, name: sent }) => held.get(seedGroupId) !== sent);
    await this.deps.unitOfWork.run(async () => {
      const sportEventIds = renames ? await this.deps.sportEvents.findIdsPlayingIn(data.sportLeagueSeasonCompetitionId) : [];
      await this.deps.scopeLocks.lockEach(AdminOverrideLockScope.SPORT_EVENT, sportEventIds);
      await this.deps.seats.setSeasonSeedGroupNames({ sportLeagueSeasonCompetitionId: data.sportLeagueSeasonCompetitionId, sportLeagueCompetitionId: data.sportLeagueCompetitionId }, names);
      await this.deps.sportEvents.markScheduleChanged(sportEventIds);
    });
    this.deps.logger?.info({ action: 'events.seasonSeedGroupNames.set', seasonSlotId, sportLeagueSeasonCompetitionId: data.sportLeagueSeasonCompetitionId, userId, names }, 'A root admin named Season seed groups');
    const nameOf = new Map(names.map((each) => [each.seedGroupId, each.name]));
    return data.seedGroups.map((group) => (nameOf.has(group.id) ? { ...group, seasonName: nameOf.get(group.id) ?? null } : group));
  }

  /**
   * A root admin loads a Season slot's seats from the seeds the league's provider sends (#2182,
   * 10h.2c.4), with one read of the provider, through the same write as `setSeasonSlotSeats`: each
   * seeded team takes the slot's seat with its seed in its group (`providerSeedChanges`), and a seat
   * the provider seeds nowhere keeps its team. The admin then reviews the seats and corrects any by
   * the same PUT. 404 and 409 as `setSeasonSlotSeats`; 422 PROVIDER_PLAYOFF_SEEDS_NOT_SENT for a
   * league whose provider sends no seeds, SPORT_LEAGUE_SEASON_NOT_MAPPED for a Season the provider
   * has no id for, and the provider's refusal as the sync reads it. A seed the feed sends in a group
   * (10h.3a, a World Cup group's winner) is seated by the group's provider mapping row; a group value
   * no competition of the league maps seats nothing and raises SEED_GROUP_UNMAPPED for the slot's
   * competition, one per value, until a migration adds it; that competition's next load resolves it
   * (#3398).
   */
  async loadProviderSeeds(seasonSlotId: string, userId: string): Promise<SeasonSlotSeats> {
    // The provider is read first, with no unit of work open (#3005); the slot is then read again,
    // held to the same refusals, and its seats written in one unit.
    const read = await this.readSeedableSeasonSlot(seasonSlotId);
    const fed = await this.deps.providerSeeds.listPlayoffSeeds(read.data.sportLeagueId, read.providerSeasonId);
    return this.deps.unitOfWork.run(async () => {
      const { data, providerSeasonId } = await this.readSeedableSeasonSlot(seasonSlotId);
      if (providerSeasonId !== read.providerSeasonId) {
        throw new ServerBusyError(new Error(`Season slot ${seasonSlotId}'s provider Season changed while its seeds were read.`));
      }
      // The provider's seeds read is league-wide (#3398): a value another competition of the league
      // maps is that competition's group, so only a value no competition maps is raised, under the
      // competition being loaded, as the feed names none.
      const mappedAnywhere = (value: string) => data.providerGroupValues.has(value) || data.providerGroupValuesOfOtherCompetitions.has(value);
      const unmapped = [...new Set(fed.flatMap((seed) => (seed.groupValue !== null && !mappedAnywhere(seed.groupValue) ? [seed.groupValue] : [])))];
      const sportLeagueCompetitionId = data.sportLeagueCompetitionId;
      if (unmapped.length > 0) {
        await this.deps.findings.raise(unmapped.map((value) => ({
          kind: ProviderSyncFindingKind.SEED_GROUP_UNMAPPED, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId: data.sportLeagueId, sportEventId: null, providerId: data.provider?.id ?? null, providerValue: value, providerValueName: null, sportLeagueCompetitionId,
        })));
      }
      // This competition's findings for a value some competition has since mapped resolve; another
      // competition's stay for its own load.
      if (data.provider !== null) {
        await this.deps.findings.resolveCompetitionValuesExceptOfProvider({ kind: ProviderSyncFindingKind.SEED_GROUP_UNMAPPED, sportLeagueId: data.sportLeagueId, provider: data.provider, sportLeagueCompetitionId, exceptProviderValues: unmapped });
      }
      const seeds = fed.flatMap((seed): ProviderSeed[] => {
        if (seed.groupValue === null) return [{ externalId: seed.externalId, seed: seed.seed, seedGroupId: null }];
        const seedGroupId = data.providerGroupValues.get(seed.groupValue);
        return seedGroupId === undefined ? [] : [{ externalId: seed.externalId, seed: seed.seed, seedGroupId }];
      });
      const changes = providerSeedChanges(data, seeds);
      const view = await this.writeSeasonSlotSeats(data, changes, this.deps.now());
      this.deps.logger?.info(
        { action: 'events.seasonBracketSeats.loaded', seasonSlotId, sportEventId: data.event?.id ?? null, userId, providerSeeds: fed.length, unmappedGroups: unmapped, seats: changes },
        'A root admin loaded Season bracket seats from the provider\'s seeds',
      );
      return view;
    });
  }

  /** A slot whose seats can load from the provider's seeds now, with its Season's id there; 409 and 422 as `loadProviderSeeds`. */
  private async readSeedableSeasonSlot(seasonSlotId: string): Promise<{ data: SeasonSlotBracketSeats; providerSeasonId: string }> {
    const data = await this.readEditableSeasonSlot(seasonSlotId);
    if (data.providerSeeds !== ProviderPlayoffSeeds.SENT) {
      throw new SportEventError(`Season slot ${seasonSlotId}'s league's provider sends no playoff seeds.`, 'PROVIDER_PLAYOFF_SEEDS_NOT_SENT', 422);
    }
    if (data.providerSeasonId === null) {
      throw new SportEventError(`Season slot ${seasonSlotId}'s Season has no id at the league's provider.`, 'SPORT_LEAGUE_SEASON_NOT_MAPPED', 422);
    }
    return { data, providerSeasonId: data.providerSeasonId };
  }

  /**
   * A root admin sets where a PLAY_IN Season slot's matches send their winners and losers this
   * Season (10h.2f.2), replacing the slot's links, all or none: the NCAA's First Four winners into
   * their round-of-64 seats, set with the seats on Selection Sunday. A link can be corrected until its
   * match has a result: where an event plays the slot and its bracket is stored, each changed play-in
   * match's advance columns are re-applied in the same transaction. Answers the slot's seats and
   * links. A seat the correction re-points (`seatsRefedBy`) has its standing picks voided with
   * PLAY_IN_LINK_CHANGED in the same transaction, and the event's results version moved (#3113), so its boards show it. 404 as `seasonSlotSeats`; 409 SPORT_EVENT_BRACKET_LOCKED for a released event whose stored
   * bracket lacks a target match; 422 PLAY_IN_DECIDED for a change to a decided match, and each
   * `playInLinkProblem` code. Where an event plays the slot, its empty-seat finding follows: a seat a
   * ready play-in fills no longer holds release. 409 CHAMPIONSHIP_YEAR_CLOSED once its championship year is closing or settled (#4017).
   */
  async setPlayInLinks(seasonSlotId: string, inputs: readonly PlayInLinkInput[], userId: string): Promise<SeasonSlotSeats> {
    const data = await this.readSeasonSlot(seasonSlotId);
    await requireYearOpen(this.deps.years, { seasonSlotId });
    const links: PlayInLink[] = [];
    for (const input of inputs) {
      const link = playInLinkOf(seasonSlotId, input);
      if ('code' in link) throw this.refuseLinks(seasonSlotId, link);
      links.push(link);
    }
    const problem = playInLinkProblem(data, links);
    if (problem !== null) throw this.refuseLinks(seasonSlotId, problem);
    const event = data.event;
    const eventSeats = event === null ? null : await this.deps.eventSeats.findForEvent(event.id);
    const advances = event === null || eventSeats === null ? [] : playInAdvancesOf(
      seasonSlotId,
      { isDraft: event.isDraft, seats: eventSeats },
      await this.deps.eventGames.slotShapes([event.id], playInLinkSlotIds(seasonSlotId, eventSeats, links)),
      changedPlayInMatches(seasonSlotId, data.playInLinks, links),
      links,
    );
    if (!Array.isArray(advances)) {
      if (advances.kind === 'DECIDED') {
        throw new SportEventError(`Play-in match ${String(advances.matchNumber)} has a result, so where its teams go cannot change.`, 'PLAY_IN_DECIDED', 422);
      }
      throw new SportEventError(`Sport event ${event?.id ?? ''} has been released and its bracket has no match for play-in match ${String(advances.matchNumber)}'s new link to fill.`, 'SPORT_EVENT_BRACKET_LOCKED', 409);
    }
    const playInLinks = [...data.playInLinks.filter((link) => link.slotId !== seasonSlotId), ...links];
    // A seat a correction re-points was picked for other teams: its picks are voided (10h.2f.2).
    const refed = seatsRefedBy(data.seats, data.playInLinks, playInLinks);
    // A void ends by moving the event's results version, and the event sits above its picks in the lock order (#3113).
    if (event !== null && refed.length > 0) await this.deps.scopeLocks.lock({ kind: AdminOverrideLockScope.SPORT_EVENT, sportEventId: event.id });
    // Links that send a match's teams elsewhere are seats an offer's bracket checks read (#3896).
    const changed = changedPlayInMatches(seasonSlotId, data.playInLinks, links).size > 0 ? await this.deps.domainEvents.collect({ type: DomainEventType.SEASON_SLOT_SEATS_CHANGED, seasonSlotId }) : NO_JOBS_FOR_WRITE;
    await this.deps.seats.setPlayInLinks({ seasonSlotId, sportLeagueSeasonCompetitionId: data.sportLeagueSeasonCompetitionId }, links, changed.jobs);
    await this.deps.slotPlayWriter.setPlayInAdvances(advances);
    const voided = event === null ? 0 : await this.deps.seatPickVoids.voidPicksOfSeats(refed, this.deps.now());
    changed.queued();
    // Voided picks score nothing, so the event's boards read a new version of its results; none voided, none.
    if (event !== null && voided > 0) await this.deps.derivations.afterResults([{ type: DomainEventType.SPORT_EVENT_RESULTS_CHANGED, sportEventId: event.id }]);
    this.deps.logger?.info({ action: 'events.playInLinks.set', seasonSlotId, sportEventId: event?.id ?? null, userId, links, reapplied: advances.length, repointedSeatIds: refed }, 'A root admin set Season play-in links');
    if (event !== null && eventSeats !== null) {
      const field = await this.deps.field.findBySportEvent(event.id);
      await this.followEmptySeats({ id: event.id, sportLeagueId: data.sportLeagueId }, field.length > 0 ? emptySeatCount({ ...eventSeats, playInLinks: eventSeats.playInLinks.filter((link) => link.slotId !== seasonSlotId).concat(links) }) : 0);
    }
    return seasonViewOf({ ...data, playInLinks });
  }

  private refuseLinks(seasonSlotId: string, problem: { code: ApiErrorCode; message: string }): SportEventError {
    this.deps.logger?.warn({ seasonSlotId, problem }, 'Refused a root admin\'s Season play-in links');
    return new SportEventError(problem.message, problem.code, 422);
  }

  /**
   * A Season slot's seats, refused once the event playing the slot is released: 404
   * SEASON_SLOT_NOT_FOUND, 409 SPORT_EVENT_BRACKET_LOCKED.
   */
  private async readEditableSeasonSlot(seasonSlotId: string): Promise<SeasonSlotBracketSeats> {
    const data = await this.readSeasonSlot(seasonSlotId);
    await requireYearOpen(this.deps.years, { seasonSlotId });
    if (data.event !== null && !data.event.isDraft) {
      throw new SportEventError(`Sport event ${data.event.id} has been released, so its bracket seats are locked.`, 'SPORT_EVENT_BRACKET_LOCKED', 409);
    }
    return data;
  }

  /**
   * The one write of a Season slot's seats, all or none, held to `seasonSeatChangeProblem` (422 with
   * its code). Where an event plays the slot, its empty-seat finding follows; its field reads the
   * seats' seeds, so no seed is written. A seats-fed competition's field then follows its seats.
   * Each seat whose team changes takes `teamsSetAt` (a past bracket's announcement), else the time
   * of the write; a seat given its own team again keeps its time (10h.2d).
   */
  private async writeSeasonSlotSeats(data: SeasonSlotBracketSeats, changes: readonly SeasonSeatChange[], teamsSetAt: Date): Promise<SeasonSlotSeats> {
    const problem = seasonSeatChangeProblem(data, changes);
    if (problem !== null) {
      this.deps.logger?.warn({ seasonSlotId: data.seasonSlotId, problem }, 'Refused a root admin\'s Season bracket seats');
      throw new SportEventError(problem.message, problem.code, 422);
    }
    const teams: BracketSeatTeam[] = changes
      .filter((change) => data.seats.find((seat) => seat.seatId === change.seatId)?.participantId !== change.participantId)
      .map((change) => ({ seatId: change.seatId, participantId: change.participantId, teamSetAt: change.participantId === null ? null : teamsSetAt }));
    // A Season-set group (10h.3a) is written where it changes, its team or not.
    const groups: SeasonSeatGroup[] = changes
      .filter((change) => data.seasonGroupSeatIds.has(change.seatId) && data.seats.find((seat) => seat.seatId === change.seatId)?.seedGroupId !== change.seedGroupId)
      .map((change) => ({ seatId: change.seatId, seedGroupId: change.seedGroupId }));
    const seats = withSeatGroups(withSeatTeams(data.seats, teams), data.seasonGroupSeatIds, groups);
    const event = data.event;
    // Changed seats are what an offer's bracket checks read (#3896), said with their write.
    const changed = teams.length > 0 || groups.length > 0 ? await this.deps.domainEvents.collect({ type: DomainEventType.SEASON_SLOT_SEATS_CHANGED, seasonSlotId: data.seasonSlotId }) : NO_JOBS_FOR_WRITE;
    await this.deps.seats.setTeams(teams, groups, changed.jobs);
    changed.queued();
    if (event !== null) {
      const eventSeats = await this.deps.eventSeats.findForEvent(event.id);
      if (eventSeats?.fieldSource === CompetitionFieldSource.SEATS) {
        // Only the teams this write unseated may leave: another slot's seats may still be to come.
        const unseated = new Set(data.seats.flatMap((seat) => (seat.participantId !== null && teams.some((team) => team.seatId === seat.seatId && team.participantId !== seat.participantId) ? [seat.participantId] : [])));
        await this.deps.fieldWriter.followSeats(event.id, seatedTeams(eventSeats.seats), unseated);
      } else if (eventSeats !== null) {
        await this.deps.fieldWriter.followSeats(event.id, seatedTeams(eventSeats.seats), FEED_KEEPS_ITS_TEAMS);
      }
      const field = await this.deps.field.findBySportEvent(event.id);
      const empty = eventSeats === null ? 0 : emptySeatCount(eventSeats);
      await this.followEmptySeats({ id: event.id, sportLeagueId: data.sportLeagueId }, field.length > 0 ? empty : 0);
    }
    return seasonViewOf({ ...data, seats });
  }

  private async readSeasonSlot(seasonSlotId: string): Promise<SeasonSlotBracketSeats> {
    const data = await this.deps.slotSeats.findForSeasonSlot(seasonSlotId);
    if (data === null) throw new SportEventError(`Season slot ${seasonSlotId} was not found.`, 'SEASON_SLOT_NOT_FOUND', 404);
    return data;
  }

  private async followEmptySeats(event: Pick<SportEvent, 'id' | 'sportLeagueId'>, emptyCount: number): Promise<void> {
    const subject = { kind: ProviderSyncFindingKind.BRACKET_SEATS_EMPTY, sportLeagueId: event.sportLeagueId, sportEventId: event.id };
    if (emptyCount === 0) {
      await this.deps.findings.resolveOfEvent(subject);
      return;
    }
    await this.deps.findings.raise([{ ...subject, severity: ProviderSyncFindingSeverity.WARNING, providerId: null, providerValue: null, providerValueName: null }]);
  }
}

/** The event's seats that hold release (`seatsHoldingRelease`). */
function emptySeatCount(data: Pick<EventBracketSeats, 'seats' | 'playInLinks'>): number {
  return seatsHoldingRelease(data.seats, data.playInLinks);
}

/** The teams the seats hold. */
function seatedTeams(seats: ReadonlyArray<{ participantId: string | null }>): ReadonlySet<string> {
  return new Set(seats.flatMap((seat) => (seat.participantId === null ? [] : [seat.participantId])));
}

/** The first reason a Season seed group name write is refused, or null (10h.2f). */
function seedGroupNameProblem(groups: readonly SeasonSeedGroup[], names: readonly SeasonSeedGroupName[]): { code: Extract<ApiErrorCode, 'SEED_GROUP_LISTED_TWICE' | 'SEED_GROUP_NOT_IN_COMPETITION' | 'SEED_GROUP_NOT_NAMED_PER_SEASON'>; message: string } | null {
  const byId = new Map(groups.map((group) => [group.id, group]));
  const seen = new Set<string>();
  for (const { seedGroupId } of names) {
    if (seen.has(seedGroupId)) return { code: 'SEED_GROUP_LISTED_TWICE', message: `Seed group ${seedGroupId} is listed twice.` };
    seen.add(seedGroupId);
    const group = byId.get(seedGroupId);
    if (group === undefined) return { code: 'SEED_GROUP_NOT_IN_COMPETITION', message: `Seed group ${seedGroupId} is not one of the Season slot's competition's.` };
    if (!group.namedPerSeason) return { code: 'SEED_GROUP_NOT_NAMED_PER_SEASON', message: `Seed group ${group.code} keeps its name every Season.` };
  }
  return null;
}

/** A team as a seat's choices name it. */
const seatTeamOf = (team: { participantId: string; name: string }) => ({ participantId: team.participantId, name: team.name });

/** The slot's seats while its championship year is open, as a write that was taken finds it; the read closes both once it is not. */
function seasonViewOf(data: SeasonSlotBracketSeats): SeasonSlotSeats {
  const groupOrder = new Map(data.seedGroups.map((group, index) => [group.id, index]));
  // A seat with no seed line (a First Four seat) sorts by its match and side.
  const seats = data.seats
    .filter((seat) => seat.slotId === data.seasonSlotId)
    .sort((left, right) => (groupOrder.get(left.seedGroupId ?? '') ?? 0) - (groupOrder.get(right.seedGroupId ?? '') ?? 0)
      || (left.seed ?? 0) - (right.seed ?? 0) || (left.matchNumber ?? 0) - (right.matchNumber ?? 0) || (left.startingSideNumber ?? 0) - (right.startingSideNumber ?? 0));
  const groupIds = new Set(seats.flatMap((seat) => (seat.seedGroupId === null ? [] : [seat.seedGroupId])));
  // A seat whose group the Season sets (10h.3a) can take any of the competition's groups.
  const anyGroup = seats.some((seat) => data.seasonGroupSeatIds.has(seat.seatId));
  const choicesOf = seatChoicesOf(data);
  return {
    seasonSlotId: data.seasonSlotId,
    editable: data.event === null || data.event.isDraft,
    namesEditable: true,
    sportEventId: data.event?.id ?? null,
    groups: anyGroup ? data.seedGroups : data.seedGroups.filter((group) => groupIds.has(group.id)),
    teams: data.teams.map((team) => ({ participantId: team.participantId, name: team.name })),
    providerSeeds: data.providerSeeds,
    seats: seats.map((seat) => ({ id: seat.seatId, seedGroupId: seat.seedGroupId, groupSetPerSeason: data.seasonGroupSeatIds.has(seat.seatId), seed: seat.seed, matchNumber: seat.matchNumber, startingSideNumber: seat.startingSideNumber, participantId: seat.participantId,
      choices: (choicesOf.get(seat.seatId)?.choices ?? []).map(seatTeamOf),
      groupChoices: (choicesOf.get(seat.seatId)?.groupChoices ?? []).map((group) => ({ seedGroupId: group.seedGroupId, choices: group.choices.map(seatTeamOf) })),
    })),
    playInLinks: data.playInLinks.filter((link) => link.slotId === data.seasonSlotId),
  };
}
