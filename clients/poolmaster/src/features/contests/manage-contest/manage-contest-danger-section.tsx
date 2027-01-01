import { displayString } from '@poolmaster/contract/display-strings';
import { useNavigate } from 'react-router';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { actionOf, SectionCard, SectionRow, SectionRows, type StatedRefusal } from '@/features/shared/ui';
import type { ContestDetailDto } from '@/lib/api';
import { deleteContestWrite } from '../contest-lifecycle-writes';

/** Delete contest, until the contest is open to the league. */
export function ManageContestDangerSection({ changeRefusal, contest, leagueCode }: { changeRefusal: StatedRefusal | null; contest: ContestDetailDto; leagueCode: string }) {
  const navigate = useNavigate();
  const label = displayString('page.contests.manageDeleteContest');
  return (
    <SectionCard testId="manage-contest-danger-zone" tone="danger">
      <SectionRows>
        <SectionRow
          layout="action"
          aside={[
            actionOf.delete({
              action: {
                write: deleteContestWrite,
                request: { path: { contestId: contest.id } },
                shown: { contestName: contest.name },
                then: () => void navigate(pathTo('manageContests', { leagueCode })),
              },
              label,
              refusal: changeRefusal,
              testId: 'contest-delete',
            }),
          ]}
          facts={displayString('page.contests.manageDeleteFacts')}
          name={label}
        />
      </SectionRows>
    </SectionCard>
  );
}
