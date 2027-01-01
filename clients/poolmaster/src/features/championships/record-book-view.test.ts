import { enumLabel } from '@poolmaster/contract/display-strings';
import { RecordType } from '@poolmaster/contract';
import { describe, expect, it } from 'vitest';
import { describeHeldRecord, describeRecordStand } from './record-book-view';

/** A record's value as the record book counts it, with no holdings to name. */
function recordValue(type: RecordType, value: number): string {
  return describeHeldRecord({ type, value, holdings: [] }, 'en-US');
}

describe('record book wording', () => {
  it('counts a run as so many in a row, and a run of one as just one', () => {
    expect(recordValue(RecordType.LONGEST_PODIUM_RUN, 3)).toBe('3 podiums in a row');
    expect(recordValue(RecordType.LONGEST_PODIUM_RUN, 1)).toBe('1 podium');
    expect(recordValue(RecordType.BACK_TO_BACK_CHAMPIONS, 2)).toBe('2 years in a row');
  });

  it('names a repeat winner by its years in a row with the contest', () => {
    expect(enumLabel('RecordType', RecordType.REPEAT_WINNER)).toBe('Most repeat wins');
    expect(recordValue(RecordType.REPEAT_WINNER, 3)).toBe('3 years in a row');
    expect(describeRecordStand(RecordType.REPEAT_WINNER, {
      value: 3,
      holders: [{
        squad: { squadId: 'team-1', squadName: 'Eagles', squadIconKey: 'CAPTAIN_SMILE_FIELD' },
        year: 2026,
        contestId: '11111111-1111-4111-8111-111111111111',
        contestName: 'Masters Pick 6',
      }],
    }, 'en-US')).toBe('3 years in a row · Eagles, Masters Pick 6 (2026)');
  });

  it('counts wins, championships and entries in the singular for one', () => {
    expect(recordValue(RecordType.MOST_WINS_ALL_TIME, 1)).toBe('1 win');
    expect(recordValue(RecordType.MOST_CHAMPIONSHIPS, 2)).toBe('2 championships');
    expect(recordValue(RecordType.BIGGEST_FIELD_WON, 1)).toBe('1 entry');
  });
});
