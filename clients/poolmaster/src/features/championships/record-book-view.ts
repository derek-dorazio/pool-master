import { displayString } from '@poolmaster/contract/display-strings';
import { RecordType } from '@poolmaster/contract';
import type { HeldRecordDto, RecordHolderDto, RecordStandDto } from '@/lib/api';
import { formatAndList } from '@/features/shared/ui';

/**
 * Each record as the record book names it and counts its value. A `Record` over the enum, so a
 * new record without wording fails the typecheck.
 */
const RECORD_WORDING: Record<RecordType, { value: (value: number) => string }> = {
  [RecordType.MOST_CHAMPIONSHIPS]: { value: (count) => displayString('page.championships.recordChampionships', { count }) },
  [RecordType.BACK_TO_BACK_CHAMPIONS]: { value: (count) => displayString('page.championships.recordYearsInARow', { count }) },
  [RecordType.MOST_WINS_IN_A_YEAR]: { value: (count) => displayString('page.championships.recordWins', { count }) },
  [RecordType.MOST_WINS_ALL_TIME]: { value: (count) => displayString('page.championships.recordWins', { count }) },
  [RecordType.LONGEST_PODIUM_RUN]: { value: (count) => displayString('page.championships.recordPodiumsInARow', { count }) },
  [RecordType.BIGGEST_FIELD_WON]: { value: (count) => displayString('page.championships.recordEntries', { count }) },
  [RecordType.REPEAT_WINNER]: { value: (count) => displayString('page.championships.recordYearsInARow', { count }) },
  [RecordType.MOST_RUNNER_UPS]: { value: (count) => displayString('page.championships.recordSeconds', { count }) },
  [RecordType.MOST_FOURTHS]: { value: (count) => displayString('page.championships.recordFourths', { count }) },
  [RecordType.MOST_LAST_PLACES]: { value: (count) => displayString('page.championships.recordLasts', { count }) },
  [RecordType.LONGEST_DROUGHT]: { value: (count) => displayString('page.championships.recordDrought', { count }) },
};

/** A holder as a record names it: "Eagles", "Eagles (2025)", "Eagles, Masters Pick 6 (2025)". */
export function describeRecordHolder(holder: RecordHolderDto): string {
  const name = holder.contestName === null ? holder.squad.squadName : `${holder.squad.squadName}, ${holder.contestName}`;
  return holder.year === null ? name : `${name} (${holder.year})`;
}

/** A record value and its holders: "7 wins · Eagles (2025) and Birdies (2024)". */
export function describeRecordStand(type: RecordType, stand: RecordStandDto, locale: string): string {
  return `${RECORD_WORDING[type].value(stand.value)} · ${formatAndList(stand.holders.map(describeRecordHolder), locale)}`;
}

/** A held record's value and when: "4 wins · 2025", "48 entries · Masters Pick 6 (2025)", "9 wins". */
export function describeHeldRecord(record: HeldRecordDto, locale: string): string {
  const value = RECORD_WORDING[record.type].value(record.value);
  const when = record.holdings.flatMap((holding) => {
    if (holding.contestName !== null) {
      return [holding.year === null ? holding.contestName : `${holding.contestName} (${holding.year})`];
    }
    return holding.year === null ? [] : [String(holding.year)];
  });
  return when.length ? `${value} · ${formatAndList(when, locale)}` : value;
}
