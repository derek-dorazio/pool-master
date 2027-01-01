import { MatchStatus, SlotKind, SlotPollStatus } from '@poolmaster/shared/domain';
import type { SeasonSlotLockKind, SlotTiebreakerRuleGame, SlotTiebreakerRuleRow } from '@poolmaster/shared/db';
import { SlotTiebreakerReader } from '../../../packages/core-api/src/modules/events/slot-tiebreaker-reader';
import { kindDefinitionOf } from '../../support/slot-kind-definitions';

// What a slot's tiebreaker game is decided on (#2048), joined by id from its owners' answers
// (#3975). Each owner's own read is proved in its repository test.

const LOCK = new Date('2026-10-03T16:00:00.000Z');

function game(id: string, participantIds: string[]): SlotTiebreakerRuleGame {
  return { id, sportEventRoundMatchId: `match-${id}`, gameNumber: 1, scheduledDate: LOCK, roundNumber: 1, status: MatchStatus.SCHEDULED, moved: false, participantIds };
}

function row(seasonSlotId: string, games: SlotTiebreakerRuleGame[] = []): SlotTiebreakerRuleRow {
  return { sportEventId: 'event-1', sportEventSlotId: `row-${seasonSlotId}`, seasonSlotId, tiebreakerGameId: null, chosen: null, games };
}

/** College football's feed sends a poll of 25; the NFL's sends none. */
const FACTS: Readonly<Record<string, SeasonSlotLockKind>> = {
  'cfb-week-5': { lockTime: LOCK, kindDefinition: kindDefinitionOf(SlotKind.WEEK), sportLeagueId: 'cfb' },
  'cfb-week-6': { lockTime: null, kindDefinition: kindDefinitionOf(SlotKind.WEEK), sportLeagueId: 'cfb' },
  'cfb-bowls': { lockTime: null, kindDefinition: kindDefinitionOf(SlotKind.PLAY_IN), sportLeagueId: 'cfb' },
  'nfl-week-5': { lockTime: LOCK, kindDefinition: kindDefinitionOf(SlotKind.WEEK), sportLeagueId: 'nfl' },
};

function setup(rows: SlotTiebreakerRuleRow[]) {
  const findSlotLockTimes = jest.fn(async (ids: readonly string[]) => new Map(ids.flatMap((id) => (id in FACTS ? [[id, FACTS[id].lockTime] as const] : []))));
  const findSlotLockKinds = jest.fn(async (ids: readonly string[]) => new Map(ids.flatMap((id) => (id in FACTS ? [[id, FACTS[id]] as const] : []))));
  const ofLeagues = jest.fn(async (ids: readonly string[]) => new Map(ids.filter((id) => id === 'cfb').map((id) => [id, 25] as const)));
  const findWeekPolls = jest.fn(async (ids: readonly string[]) => new Map(ids.filter((id) => id === 'cfb-week-5').map((id) => [id, [{ participantId: 'ohio-state', rank: 1 }]] as const)));
  const one = async (_event: string, seasonSlotId: string) => rows.find((each) => each.seasonSlotId === seasonSlotId) ?? null;
  const reader = new SlotTiebreakerReader({
    slots: { findChoice: one, findChoicesByEvent: async () => rows },
    seasons: { findSlotLockKinds, findSlotLockTimes },
    leaguePollSizes: { ofLeagues },
    weekPolls: { findWeekPolls },
  });
  return { reader, findSlotLockTimes, findSlotLockKinds, ofLeagues, findWeekPolls };
}

describe('SlotTiebreakerReader', () => {
  it('answers a polled week\'s ranked games once its poll is stored, awaits a poll not in yet, and holds no other slot to a poll, in one call to each owner', async () => {
    const rows = [
      row('cfb-week-5', [game('ranked', ['ohio-state', 'iowa']), game('unranked', ['army', 'navy'])]),
      row('cfb-week-6', [game('next', ['ohio-state'])]),
      row('cfb-bowls'),
      row('nfl-week-5', [game('nfl', ['chiefs'])]),
    ];
    const { reader, findSlotLockKinds, ofLeagues, findWeekPolls } = setup(rows);

    const slots = await reader.withPolls(await reader.withLocks(rows));

    expect(slots.map((slot) => [slot.seasonSlotId, slot.sportLeagueId, slot.locksAt, slot.pollStatus])).toEqual([
      ['cfb-week-5', 'cfb', LOCK, SlotPollStatus.SET],
      ['cfb-week-6', 'cfb', null, SlotPollStatus.AWAITED],
      ['cfb-bowls', 'cfb', null, SlotPollStatus.NOT_POLLED],
      ['nfl-week-5', 'nfl', LOCK, SlotPollStatus.NOT_POLLED],
    ]);
    expect(slots.flatMap((slot) => slot.games.map((each) => [each.id, each.ranked]))).toEqual([['ranked', true], ['unranked', false], ['next', false], ['nfl', false]]);
    expect(findSlotLockKinds).toHaveBeenCalledTimes(1);
    expect(ofLeagues.mock.calls).toEqual([[['cfb', 'nfl']]]);
    expect(findWeekPolls.mock.calls).toEqual([[['cfb-week-5', 'cfb-week-6']]]);
  });

  it('answers null, asking no other owner, for the choice in a slot the event does not cover', async () => {
    const { reader, findSlotLockTimes } = setup([row('cfb-week-5')]);

    expect(await reader.findChoice('event-1', 'other')).toBeNull();
    expect(findSlotLockTimes).not.toHaveBeenCalled();
  });

  it('asks no league\'s poll size, and no poll, for slots of a kind that takes none', async () => {
    const { reader, ofLeagues, findWeekPolls } = setup([]);

    expect(await reader.withPolls(await reader.withLocks([row('cfb-bowls', [game('bowl', ['ohio-state'])])]))).toMatchObject([{ pollStatus: SlotPollStatus.NOT_POLLED, games: [{ id: 'bowl', ranked: false }] }]);
    expect(ofLeagues).not.toHaveBeenCalled();
    expect(findWeekPolls.mock.calls).toEqual([[[]]]);
  });

  it('answers a root admin\'s choice with each slot\'s lock alone, asking for no poll', async () => {
    const { reader, findSlotLockKinds, ofLeagues, findWeekPolls } = setup([row('cfb-week-5'), row('cfb-week-6')]);

    expect(await reader.findChoice('event-1', 'cfb-week-5')).toMatchObject({ seasonSlotId: 'cfb-week-5', locksAt: LOCK });
    expect((await reader.findChoices('event-1')).map((slot) => slot.locksAt)).toEqual([LOCK, null]);
    expect(findSlotLockKinds).not.toHaveBeenCalled();
    expect(ofLeagues).not.toHaveBeenCalled();
    expect(findWeekPolls).not.toHaveBeenCalled();
  });

  it('refuses an event slot whose Season slot is not there, rather than leaving its lock out', async () => {
    const { reader } = setup([row('gone')]);

    await expect(reader.findChoices('event-1')).rejects.toThrow('Season slot gone of an event slot was not found.');
  });
});
