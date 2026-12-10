import { describe, expect, it } from 'vitest';
import { upcomingGame, upcomingSlot } from './test/upcoming-starts-fixtures';
import { startsInText, startWatchCounts, upcomingStartName, upcomingStartRowsOf } from './upcoming-starts-rows';

describe('upcomingStartRowsOf', () => {
  it('draws each slot then its Games under it, in the order the API gave', () => {
    const rows = upcomingStartRowsOf([
      upcomingSlot({ seasonSlotId: 'slot-a', games: [upcomingGame({ id: 'game-a1' }), upcomingGame({ id: 'game-a2' })] }),
      upcomingSlot({ seasonSlotId: 'slot-b' }),
    ]);

    expect(rows.map((row) => row.id)).toEqual(['slot-a', 'game-a1', 'game-a2', 'slot-b']);
    expect(rows[1]?.game?.id).toBe('game-a1');
  });

  it('moves a slot whose Game is not live after its start to the top with its Games, keeping the rest in order', () => {
    const rows = upcomingStartRowsOf([
      upcomingSlot({ seasonSlotId: 'slot-a' }),
      upcomingSlot({ seasonSlotId: 'slot-b', games: [upcomingGame({ id: 'game-b1', watchState: 'NOT_LIVE_AFTER_START' })] }),
      upcomingSlot({ seasonSlotId: 'slot-c', watchState: 'START_MISSING', startsAt: null }),
      upcomingSlot({ seasonSlotId: 'slot-d' }),
    ]);

    expect(rows.map((row) => row.id)).toEqual(['slot-b', 'game-b1', 'slot-c', 'slot-a', 'slot-d']);
  });
});

describe('startWatchCounts', () => {
  it('counts slot and Game lines alike by their own state', () => {
    const rows = upcomingStartRowsOf([
      upcomingSlot({ watchState: 'LIVE', games: [upcomingGame({ id: 'g1', watchState: 'LIVE' }), upcomingGame({ id: 'g2', watchState: 'NOT_LIVE_AFTER_START' })] }),
    ]);

    expect(startWatchCounts(rows).get('LIVE')).toBe(2);
    expect(startWatchCounts(rows).get('NOT_LIVE_AFTER_START')).toBe(1);
    expect(startWatchCounts(rows).get('START_MISSING')).toBeUndefined();
  });
});

describe('upcomingStartName', () => {
  it('names a slot by its event and slot, and a Game by its sides, a later series Game also by its number, an empty seat as to be decided', () => {
    const slot = upcomingSlot();
    const names = upcomingStartRowsOf([{
      ...slot,
      games: [upcomingGame(), upcomingGame({ id: 'g5', gameNumber: 5, sides: [{ sideNumber: 1, participantName: 'Falcons' }, { sideNumber: 2, participantName: null }] })],
    }]).map(upcomingStartName);

    expect(names).toEqual(['Regular season · Week 15', 'Falcons v Buccaneers', 'Falcons v To be decided · Game 5']);
  });
});

describe('startsInText', () => {
  it('words minutes until or since a start in minutes, hours or days, and a dash with no start', () => {
    expect(startsInText(39)).toBe('in 39 min');
    expect(startsInText(-52)).toBe('started 52 min ago');
    expect(startsInText(25 * 60)).toBe('in 25 h');
    expect(startsInText(3 * 24 * 60)).toBe('in 3 d');
    expect(startsInText(null)).toBe('—');
  });
});
