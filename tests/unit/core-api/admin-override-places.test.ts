import { expect } from '@jest/globals';
import { ADMIN_OVERRIDE_FACT_SUBJECTS, AdminOverrideFact, AdminOverrideSubject, SportStat, type AdminOverrideFactAt, type StandingAdminOverride } from '@poolmaster/shared/domain';
import { AdminOverridePlaces, type AdminOverridePlacesDeps } from '../../../packages/core-api/src/modules/admin-overrides/admin-override-places';
import { namedAt, NAMED_PLACE_OWNERS, STANDING_LEAGUE, standingOverrideOn } from '../../support/standing-overrides';

const EVENT = 'event-1';
const ROW = 'row-1';
const LEAGUE = STANDING_LEAGUE.id;
const SEASON = { sportLeagueId: LEAGUE, sportLeagueSeasonId: 'season-1' } as const;

/** One standing override on each kind of subject. */
const ONE_PER_SUBJECT: readonly AdminOverrideFactAt[] = [
  { fact: AdminOverrideFact.GAME_KICKOFF, where: { subject: AdminOverrideSubject.GAME, sportEventId: EVENT, gameId: 'game-1' } },
  { fact: AdminOverrideFact.GAME_PERIOD_SCORES, where: { subject: AdminOverrideSubject.GAME_SIDE, sportEventId: EVENT, gameId: 'game-1', sideNumber: 1 } },
  { fact: AdminOverrideFact.GAME_PLAYER_STAT, where: { subject: AdminOverrideSubject.GAME_PLAYER_STAT, sportEventId: EVENT, gameId: 'game-1', participantId: 'participant-1', stat: SportStat.POINTS } },
  { fact: AdminOverrideFact.FIELD_ROW_RANKING, where: { subject: AdminOverrideSubject.FIELD_ROW, sportEventId: EVENT, sportEventParticipantId: ROW } },
  { fact: AdminOverrideFact.SEASON_SCHEDULE_STATE, where: { subject: AdminOverrideSubject.SEASON, ...SEASON } },
  { fact: AdminOverrideFact.SEASON_SLOT_START, where: { subject: AdminOverrideSubject.SEASON_SLOT, ...SEASON, seasonSlotId: 'slot-1' } },
  { fact: AdminOverrideFact.PARTICIPANT_NAME, where: { subject: AdminOverrideSubject.PARTICIPANT, sportLeagueId: LEAGUE, participantId: 'participant-1' } },
  { fact: AdminOverrideFact.SLOT_VALUATION_TIER, where: { subject: AdminOverrideSubject.SLOT_VALUATION, sportEventId: EVENT, sportEventParticipantId: ROW, seasonSlotId: 'slot-1', valuationId: 'valuation-1' } },
  { fact: AdminOverrideFact.EVENT_VENUE, where: { subject: AdminOverrideSubject.EVENT, sportEventId: EVENT, sportLeagueId: LEAGUE } },
];
const standing = ONE_PER_SUBJECT.map((at) => standingOverrideOn(`${at.fact}-row`, at));
const overrideOf = (fact: AdminOverrideFact): StandingAdminOverride => {
  const override = standing.find((each) => each.fact === fact);
  if (override === undefined) throw new Error(`fixture: no override of ${fact}`);
  return override;
};

/** The places over owners that answer no row for `without`, the rest naming every row asked. */
const placesOver = (without: Partial<AdminOverridePlacesDeps>) => new AdminOverridePlaces({ ...NAMED_PLACE_OWNERS, ...without });

describe('AdminOverridePlaces', () => {
  it('names the place of an override on every kind of subject from the owner of its row, in the order given, changing nothing else of it', async () => {
    expect(new Set(standing.map(({ fact }) => ADMIN_OVERRIDE_FACT_SUBJECTS[fact]))).toEqual(new Set(Object.values(AdminOverrideSubject)));

    await expect(new AdminOverridePlaces(NAMED_PLACE_OWNERS).named(standing)).resolves.toEqual(standing.map((override) => ({ ...override, named: namedAt(override.where) })));
  });

  it('adds the sport league of each place: an event\'s own, or the one its Season, slot or participant row is in', async () => {
    const placed = await new AdminOverridePlaces(NAMED_PLACE_OWNERS).placed(standing);

    expect(placed).toEqual(standing.map((override) => ({ ...override, named: namedAt(override.where), sportLeague: STANDING_LEAGUE })));
  });

  it('refuses an override whose event, Season, Season slot, participant or sport league its owner does not answer, never leaving it out of the list', async () => {
    const noRows = () => Promise.resolve(new Map<string, never>());
    const { seasons } = NAMED_PLACE_OWNERS;

    await expect(placesOver({ events: { findNamed: noRows } }).named([overrideOf(AdminOverrideFact.GAME_KICKOFF)])).rejects.toThrow(`event ${EVENT} was not read`);
    await expect(placesOver({ seasons: { ...seasons, findSeasonNames: noRows } }).named([overrideOf(AdminOverrideFact.SEASON_SCHEDULE_STATE)])).rejects.toThrow('Season season-1 was not read');
    await expect(placesOver({ seasons: { ...seasons, findSlotNames: noRows } }).named([overrideOf(AdminOverrideFact.SEASON_SLOT_START)])).rejects.toThrow('Season slot slot-1 was not read');
    await expect(placesOver({ participants: { findByIds: () => Promise.resolve([]) } }).named([overrideOf(AdminOverrideFact.PARTICIPANT_NAME)])).rejects.toThrow('participant participant-1 was not read');
    await expect(placesOver({ sportLeagues: { findAddresses: noRows } }).placed([overrideOf(AdminOverrideFact.EVENT_VENUE)])).rejects.toThrow(`sport league ${LEAGUE} was not read`);
  });

  it('lists nothing for no overrides', async () => {
    const places = new AdminOverridePlaces(NAMED_PLACE_OWNERS);

    await expect(places.named([])).resolves.toEqual([]);
    await expect(places.placed([])).resolves.toEqual([]);
  });
});
