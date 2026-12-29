import type { EventSlotLockGames, SlotLockFacts } from '@poolmaster/shared/db';
import { LockSource, MatchStatus, SeasonSlotStatus, StartPrecision, type PlatformLockProfile } from '@poolmaster/shared/domain';
import { EventLocksReader } from '../../../packages/core-api/src/modules/events/event-locks-reader';

const FIVE_MINUTES: PlatformLockProfile = { id: 'profile-five', code: 'FIVE', description: 'Five minutes before.', leadMinutes: 5, fallbackDaysBefore: 0, fallbackMinuteOfDay: 720 };
const AN_HOUR: PlatformLockProfile = { ...FIVE_MINUTES, id: 'profile-hour', code: 'HOUR', leadMinutes: 60 };
const EASTERN = { timeZone: 'America/New_York', platformLockProfileId: 'profile-five' };
const WESTERN = { timeZone: 'America/Los_Angeles', platformLockProfileId: 'profile-hour' };

function ownFacts(seasonSlotId: string): Omit<SlotLockFacts, 'sportLeague'> {
  return { seasonSlotId, status: SeasonSlotStatus.SCHEDULED, startsAt: null, startsAtPrecision: null, windowStartsAt: null, lock: null };
}

/** A slot whose id ends in "west" is a western league's. */
function facts(seasonSlotId: string): SlotLockFacts {
  return { ...ownFacts(seasonSlotId), sportLeague: seasonSlotId.endsWith('west') ? WESTERN : EASTERN };
}

function played(sportEventId: string, seasonSlotId: string): EventSlotLockGames {
  return {
    sportEventId, seasonSlotId,
    games: [{
      gameId: `game-${seasonSlotId}`, status: MatchStatus.SCHEDULED, moved: false,
      kickoff: { at: new Date('2027-10-08T00:15:00Z'), precision: StartPrecision.DATE_TIME },
      lock: { locksAt: new Date('2027-10-08T00:10:00Z'), lockSource: LockSource.START_TIME },
    }],
  };
}

function build(slots: EventSlotLockGames[], known = slots.map((slot) => slot.seasonSlotId)) {
  const lockProfiles = { findByIds: jest.fn(async (ids: readonly string[]) => new Map([FIVE_MINUTES, AN_HOUR].filter((profile) => ids.includes(profile.id)).map((profile) => [profile.id, profile]))) };
  const seasons = { findSlotLockFacts: jest.fn(async (ids: readonly string[]) => new Map(known.filter((id) => ids.includes(id)).map((id) => [id, facts(id)]))) };
  const slotPlays = {
    findLockGames: jest.fn(async (_sportEventIds: readonly string[]) => slots),
    findUnfinishedLockGames: jest.fn(async (_sportLeagueId: string) => slots),
    findLockGamesOfSlot: jest.fn(async () => slots.at(0) ?? null),
    findLockGamesOfGame: jest.fn(async () => slots.at(0) ?? null),
  };
  return { reader: new EventLocksReader({ slotPlays, seasons, lockProfiles }), lockProfiles, seasons, slotPlays };
}

describe('EventLocksReader', () => {
  it('puts each event\'s slots together with their own facts, their Games and its league\'s rule, asking each owner once for all of them', async () => {
    const slots = [played('event-1', 'slot-a'), played('event-2', 'slot-b-west'), played('event-1', 'slot-c')];
    const { reader, lockProfiles, seasons } = build(slots);

    const locks = await reader.findEventLocks(['event-1', 'event-2']);

    expect(locks).toEqual([
      { sportEventId: 'event-1', timeZone: 'America/New_York', profile: FIVE_MINUTES, slots: [{ ...ownFacts('slot-a'), games: slots[0].games }, { ...ownFacts('slot-c'), games: slots[2].games }] },
      { sportEventId: 'event-2', timeZone: 'America/Los_Angeles', profile: AN_HOUR, slots: [{ ...ownFacts('slot-b-west'), games: slots[1].games }] },
    ]);
    expect(seasons.findSlotLockFacts.mock.calls).toEqual([[['slot-a', 'slot-b-west', 'slot-c']]]);
    expect(lockProfiles.findByIds.mock.calls).toEqual([[['profile-five', 'profile-hour', 'profile-five']]]);
  });

  it('answers one slot\'s event with that slot alone, by the slot or by a Game played in it, and null, asking nothing more, when the event plays neither', async () => {
    const slot = played('event-1', 'slot-a');
    const found = build([slot]);
    const locks = { sportEventId: 'event-1', timeZone: 'America/New_York', profile: FIVE_MINUTES, slots: [{ ...ownFacts('slot-a'), games: slot.games }] };

    await expect(found.reader.findSlotLocks({ sportEventId: 'event-1', seasonSlotId: 'slot-a' })).resolves.toEqual(locks);
    await expect(found.reader.findGameSlotLocks('event-1', 'game-slot-a')).resolves.toEqual(locks);

    const none = build([]);
    await expect(none.reader.findSlotLocks({ sportEventId: 'event-1', seasonSlotId: 'slot-z' })).resolves.toBeNull();
    await expect(none.reader.findGameSlotLocks('event-1', 'game-z')).resolves.toBeNull();
    expect(none.seasons.findSlotLockFacts).not.toHaveBeenCalled();
    expect(none.lockProfiles.findByIds).not.toHaveBeenCalled();
  });

  it('answers the unfinished events of the sport league asked for, and none when it has none', async () => {
    const { reader, slotPlays } = build([played('event-1', 'slot-a')]);

    expect((await reader.findUnfinishedEventLocks('league-east')).map((event) => event.sportEventId)).toEqual(['event-1']);
    expect(slotPlays.findUnfinishedLockGames).toHaveBeenCalledWith('league-east');
    await expect(build([]).reader.findUnfinishedEventLocks('league-east')).resolves.toEqual([]);
  });

  it('refuses to work a lock out from a slot whose own facts are missing, rather than leave the slot out', async () => {
    await expect(build([played('event-1', 'slot-a')], []).reader.findEventLocks(['event-1'])).rejects.toThrow('Season slot slot-a of sport event event-1 has no lock facts.');
  });
});
