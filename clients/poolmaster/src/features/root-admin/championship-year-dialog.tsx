import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { useQuery } from '@tanstack/react-query';
import {
  EnumBadge,
  formatDateTimeDisplay,
  ReadOnlyDetailModal,
  SimpleTable,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  useDisplayPreferences,
} from '@/features/shared/ui';
import { listPlatformChampionshipYearsOptions, type ChampionshipYearAdminDto } from '@/lib/api';

const TEST_ID = 'root-admin-championship-year-dialog';

/**
 * One championship year, to read only: its status, when it settles and settled, and each contest
 * not final yet. The list's own read answers every year with all this shows, so the dialog takes
 * its year from there; a link to a year that is not there opens nothing.
 */
export function ChampionshipYearDialog({ year, onClose }: { year: string; onClose: () => void }) {
  const preferences = useDisplayPreferences();
  const { data } = useQuery({
    ...listPlatformChampionshipYearsOptions(),
    select: ({ championshipYears }) => championshipYears.find((each) => String(each.year) === year),
  });
  if (data === undefined) return null;
  return (
    <ReadOnlyDetailModal
      detailContent={data.waitingOn.length === 0 ? undefined : <WaitingContests contests={data.waitingOn} />}
      details={[
        { id: 'status', label: displayString('page.rootAdmin.championshipYearsStatus'), value: enumLabel('ChampionshipYearStatus', data.status) },
        {
          id: 'settles',
          label: displayString('page.rootAdmin.championshipYearsSettles'),
          value: formatDateTimeDisplay(data.settlesAt, preferences, displayString('page.rootAdmin.championshipYearSettlesUnknown')),
        },
        {
          id: 'settled',
          label: displayString('page.rootAdmin.championshipYearsSettled'),
          value: formatDateTimeDisplay(data.settledAt, preferences, displayString('page.rootAdmin.championshipYearNotSettled')),
        },
      ]}
      onCancel={onClose}
      // Always open while shown, so the only change it can ask for is to close.
      onOpenChange={onClose}
      open
      testId={TEST_ID}
      title={displayString('page.rootAdmin.championshipYearTitle', { year })}
    />
  );
}

/** The contests holding a year open, each with its league and status. */
function WaitingContests({ contests }: { contests: ChampionshipYearAdminDto['waitingOn'] }) {
  return (
    <SimpleTable data-testid={`${TEST_ID}-waiting`} density="compact">
      <TableHead>
        <TableRow>
          <TableHeaderCell>{displayString('page.rootAdmin.championshipYearContest')}</TableHeaderCell>
          <TableHeaderCell>{displayString('page.rootAdmin.championshipYearLeague')}</TableHeaderCell>
          <TableHeaderCell>{displayString('page.rootAdmin.championshipYearsStatus')}</TableHeaderCell>
        </TableRow>
      </TableHead>
      <TableBody>
        {contests.map((contest) => (
          <TableRow data-testid={`${TEST_ID}-waiting-${contest.contestId}`} key={contest.contestId}>
            <TableCell>{contest.name}</TableCell>
            <TableCell>{contest.leagueName}</TableCell>
            <TableCell><EnumBadge enum="ContestStatus" value={contest.status} /></TableCell>
          </TableRow>
        ))}
      </TableBody>
    </SimpleTable>
  );
}
