/**
 * A root admin's standing override for tests that hand one to a writer or a screen read (#3281): a
 * fill of a Game's kickoff unless the test says otherwise.
 */
import { AdminOverrideFact, AdminOverrideKind, AdminOverrideStatus, AdminOverrideSubject, SlotKind, Sport, SportStat, type AdminOverrideFactAt, type AdminOverrideLocation, type AdminOverrideNamedLocation, type StandingAdminOverride } from '@poolmaster/shared/domain';
import type { AdminOverrideRepository } from '@poolmaster/shared/db';
import type { AdminOverridePlacesDeps } from '../../packages/core-api/src/modules/admin-overrides/admin-override-places';
import { buildParticipant } from '../factories';

/**
 * What a test changes on an override it builds: any of its own fields, and its fact only together
 * with that fact's location (#3492), so a fixture cannot pair a fact with another subject's place.
 */
export type OverrideFixture<Override> = Partial<Omit<Override, 'fact' | 'where'>> & (AdminOverrideFactAt | { fact?: never; where?: never });

/** The event the Games of these tests' overrides are on. */
export const OVERRIDE_EVENT_ID = 'event-1';

export function standingOverrideOn(gameId: string, overrides: OverrideFixture<StandingAdminOverride> = {}): StandingAdminOverride {
  return {
    id: `override-${gameId}`,
    fact: AdminOverrideFact.GAME_KICKOFF,
    kind: AdminOverrideKind.FILL,
    status: AdminOverrideStatus.OPEN,
    subjectId: gameId,
    where: { subject: AdminOverrideSubject.GAME, sportEventId: OVERRIDE_EVENT_ID, gameId },
    enteredByUserId: 'admin-1',
    enteredAt: new Date('2027-01-01T00:00:00.000Z'),
    note: 'The league published it.',
    keptAgainstFeedValue: null,
    heldFeedValue: null,
    heldFeedValueAt: null,
    ...overrides,
  };
}

/** Where a test's override stands, any part left out taken from the tests' event: Game game-1, side 1, field row field-row-1, Season season-1 of league-1, Season slot slot-1, participant participant-1, slot slot-1, valuation valuation-1, the event of league-1. */
export interface OverridePlace { sportEventId?: string; gameId?: string; sideNumber?: number; stat?: SportStat; sportEventParticipantId?: string; sportLeagueId?: string; sportLeagueSeasonId?: string; participantId?: string; seasonSlotId?: string; valuationId?: string }

/** A fact with the location of its own subject at the place given: a Game, one side of it, an Event Field row, a Season, a participant, a field row's valuation in one slot, or the event itself. */
export function factAt(fact: AdminOverrideFact, place: OverridePlace = {}): AdminOverrideFactAt {
  const sportEventId = place.sportEventId ?? OVERRIDE_EVENT_ID;
  const game = { sportEventId, gameId: place.gameId ?? 'game-1' };
  switch (fact) {
    case AdminOverrideFact.GAME_KICKOFF:
    case AdminOverrideFact.GAME_STATUS:
      return { fact, where: { subject: AdminOverrideSubject.GAME, ...game } };
    case AdminOverrideFact.GAME_PERIOD_SCORES:
    case AdminOverrideFact.GAME_SIDE_SCORE:
    case AdminOverrideFact.STROKE_PLAY_ROUND:
    case AdminOverrideFact.RACE_RESULT:
      return { fact, where: { subject: AdminOverrideSubject.GAME_SIDE, ...game, sideNumber: place.sideNumber ?? 1 } };
    case AdminOverrideFact.GAME_PLAYER_STAT:
      return { fact, where: { subject: AdminOverrideSubject.GAME_PLAYER_STAT, ...game, participantId: place.participantId ?? 'participant-1', stat: place.stat ?? SportStat.POINTS } };
    case AdminOverrideFact.FIELD_ROW_RANKING:
    case AdminOverrideFact.FIELD_ROW_SEED:
    case AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN:
    case AdminOverrideFact.FIELD_ROW_STATUS:
    case AdminOverrideFact.FIELD_ROW_PLACE:
      return { fact, where: { subject: AdminOverrideSubject.FIELD_ROW, sportEventId, sportEventParticipantId: place.sportEventParticipantId ?? 'field-row-1' } };
    case AdminOverrideFact.SEASON_SCHEDULE_STATE:
      return { fact, where: { subject: AdminOverrideSubject.SEASON, sportLeagueId: place.sportLeagueId ?? 'league-1', sportLeagueSeasonId: place.sportLeagueSeasonId ?? 'season-1' } };
    case AdminOverrideFact.SEASON_SLOT_START:
    case AdminOverrideFact.WEEK_POLL:
      return { fact, where: { subject: AdminOverrideSubject.SEASON_SLOT, sportLeagueId: place.sportLeagueId ?? 'league-1', sportLeagueSeasonId: place.sportLeagueSeasonId ?? 'season-1', seasonSlotId: place.seasonSlotId ?? 'slot-1' } };
    case AdminOverrideFact.PARTICIPANT_NAME:
    case AdminOverrideFact.PARTICIPANT_NATIONALITY:
    case AdminOverrideFact.PARTICIPANT_STATUS:
      return { fact, where: { subject: AdminOverrideSubject.PARTICIPANT, sportLeagueId: place.sportLeagueId ?? 'league-1', participantId: place.participantId ?? 'participant-1' } };
    case AdminOverrideFact.SLOT_VALUATION_TIER:
    case AdminOverrideFact.SLOT_VALUATION_PRICE:
      return {
        fact,
        where: {
          subject: AdminOverrideSubject.SLOT_VALUATION,
          sportEventId,
          sportEventParticipantId: place.sportEventParticipantId ?? 'field-row-1',
          seasonSlotId: place.seasonSlotId ?? 'slot-1',
          valuationId: place.valuationId ?? 'valuation-1',
        },
      };
    case AdminOverrideFact.EVENT_NAME:
    case AdminOverrideFact.EVENT_VENUE:
    case AdminOverrideFact.EVENT_LOCATION:
      return { fact, where: { subject: AdminOverrideSubject.EVENT, sportEventId, sportLeagueId: place.sportLeagueId ?? 'league-1' } };
  }
}

/** An override store with no standing override on anything: a write decides as with no admin entry. */
export const NO_STANDING_OVERRIDES: Pick<AdminOverrideRepository, 'standingOverridesToWrite'> = { standingOverridesToWrite: () => Promise.resolve([]) };
/** A location with its place's name, as a list of standing overrides reads it: the event's, the Season's, the Season slot's, or the participant's. */
export function namedAt(where: AdminOverrideLocation, names: { sportEventName?: string; sportLeagueSeasonName?: string; participantName?: string } = {}): AdminOverrideNamedLocation {
  switch (where.subject) {
    case AdminOverrideSubject.SEASON:
      return { ...where, sportLeagueSeasonName: names.sportLeagueSeasonName ?? '2026' };
    case AdminOverrideSubject.SEASON_SLOT:
      return { ...where, sportLeagueSeasonName: names.sportLeagueSeasonName ?? '2026', seasonSlot: { name: 'The Masters', slotKind: SlotKind.TOURNAMENT, weekNumber: null } };
    case AdminOverrideSubject.PARTICIPANT:
      return { ...where, participantName: names.participantName ?? 'Pat Doe' };
    case AdminOverrideSubject.GAME:
    case AdminOverrideSubject.GAME_SIDE:
    case AdminOverrideSubject.GAME_PLAYER_STAT:
    case AdminOverrideSubject.FIELD_ROW:
    case AdminOverrideSubject.SLOT_VALUATION:
    case AdminOverrideSubject.EVENT:
      return { ...where, sportEventName: { name: names.sportEventName ?? 'Divisional', weekName: null } };
  }
}

/** The sport league every standing override of these tests is in. */
export const STANDING_LEAGUE = { id: 'league-1', name: 'NFL', sport: Sport.FOOTBALL, sportUrlSegment: 'football' } as const;

/** The owners `AdminOverridePlaces` asks, each naming every row it is asked for as `namedAt` names it. */
export const NAMED_PLACE_OWNERS: AdminOverridePlacesDeps = {
  events: { findNamed: (ids) => Promise.resolve(new Map(ids.map((id) => [id, { name: { name: 'Divisional', weekName: null }, sportLeagueId: STANDING_LEAGUE.id }]))) },
  seasons: {
    findSeasonNames: (ids) => Promise.resolve(new Map(ids.map((id) => [id, '2026']))),
    findSlotNames: (ids) => Promise.resolve(new Map(ids.map((id) => [id, { name: 'The Masters', slotKind: SlotKind.TOURNAMENT, weekNumber: null }]))),
  },
  participants: { findByIds: (ids) => Promise.resolve(ids.map((id) => buildParticipant({ id, name: 'Pat Doe' }))) },
  sportLeagues: { findAddresses: (ids) => Promise.resolve(new Map(ids.map((id) => [id, { name: STANDING_LEAGUE.name, sport: STANDING_LEAGUE.sport, sportUrlSegment: STANDING_LEAGUE.sportUrlSegment, sportLeagueUrlSegment: 'nfl' }]))) },
};
