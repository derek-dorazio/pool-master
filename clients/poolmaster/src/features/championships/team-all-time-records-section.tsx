import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import type { SquadAllTimeHistoryDto } from '@/lib/api';
import { useDisplayPreferences, SectionCard, SectionEmpty, SectionRow, SectionRows } from '@/features/shared/ui';
import { describeHeldRecord } from './record-book-view';

/** The records a team holds, on its All time page (#4122), as the API sends them. */
export function TeamAllTimeRecordsSection({ held }: { held: SquadAllTimeHistoryDto['records']['held'] }) {
  const { locale } = useDisplayPreferences();
  return (
    <SectionCard headingLevel={3} testId="team-history-records" title={displayString('page.championships.recordBookRecords')}>
      {held.length ? (
        <SectionRows>
          {held.map((record) => (
            <SectionRow
              key={record.type}
              layout="stacked"
              name={enumLabel('RecordType', record.type)}
              testId={`team-history-record-${record.type}`}
              value={describeHeldRecord(record, locale)}
            />
          ))}
        </SectionRows>
      ) : (
        <SectionEmpty testId="team-history-records-none">{displayString('page.championships.recordsNoneHeld')}</SectionEmpty>
      )}
    </SectionCard>
  );
}
