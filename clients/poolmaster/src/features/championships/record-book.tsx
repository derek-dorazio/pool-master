import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import type { RecordDto } from '@/lib/api';
import { ErrorState, SectionCard, SectionRow, SectionRows } from '@/features/shared/ui';
import { describeHeldRecord, describeRecordStand, recordsHeldBy } from './record-book-view';
import { useRecordsQuery } from './use-championship-query';

/**
 * The record book on All years (#873): each record somebody holds, with its holders (every one
 * on a tie) on their own line under the record's name, so a long tie never squeezes it, and the
 * next best; then the Hall of Lame, unless the league hides it (the server
 * leaves its rows out). Nothing shows until a record is held.
 */
export function RecordBook({ leagueId }: { leagueId: string }) {
  const recordsQuery = useRecordsQuery(leagueId);

  if (recordsQuery.isError) {
    return <ErrorState body={displayString('page.championships.recordBookWeCouldnT')} onRetry={() => void recordsQuery.refetch()} testId="record-book-error" />;
  }
  const records = recordsQuery.data ?? [];
  const book = records.filter((record) => !record.isHallOfLame);
  const hallOfLame = records.filter((record) => record.isHallOfLame);

  return (
    <>
      {book.length ? <RecordList records={book} testId="record-book" title={displayString('page.championships.championshipSettingsRecordBook')} /> : null}
      {hallOfLame.length ? <RecordList records={hallOfLame} testId="hall-of-lame" title={displayString('page.championships.recordBookHallOfLame')} /> : null}
    </>
  );
}

function RecordList({ records, testId, title }: { records: RecordDto[]; testId: string; title: string }) {
  return (
    <SectionCard testId={testId} title={title}>
      <SectionRows>
        {records.map((record) => (
          <SectionRow
            facts={record.nextBest ? displayString('page.championships.recordNextBest', { stand: describeRecordStand(record.type, record.nextBest) }) : undefined}
            key={record.type}
            layout="stacked"
            name={enumLabel('RecordType', record.type)}
            testId={`record-${record.type}`}
            value={describeRecordStand(record.type, record.best)}
          />
        ))}
      </SectionRows>
    </SectionCard>
  );
}

/**
 * The records a squad holds, on its squad page (#872): the record book's rows where it has the
 * best value, read from the same record book so the two always agree. Nothing shows until it
 * holds one.
 */
export function SquadRecords({ leagueId, squadId }: { leagueId: string; squadId: string }) {
  const recordsQuery = useRecordsQuery(leagueId);

  if (recordsQuery.isError) {
    return <ErrorState body={displayString('page.championships.recordBookWeCouldnT2')} onRetry={() => void recordsQuery.refetch()} testId="squad-records-error" />;
  }
  const held = recordsHeldBy(recordsQuery.data ?? [], squadId);
  if (!held.length) {
    return null;
  }

  return (
    <SectionCard testId="squad-records" title={displayString('page.championships.recordBookRecords')}>
      <SectionRows>
        {held.map((record) => (
          <SectionRow
            key={record.type}
            name={enumLabel('RecordType', record.type)}
            testId={`squad-record-${record.type}`}
            value={describeHeldRecord(record)}
          />
        ))}
      </SectionRows>
    </SectionCard>
  );
}
