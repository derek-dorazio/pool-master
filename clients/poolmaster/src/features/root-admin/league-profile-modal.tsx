import type { ComponentProps } from 'react';
import { ReadOnlyDetailModal } from '@/features/shared/ui';
import type { SportLeagueDto } from '@/lib/api';
import { ProfileLeagues } from './profile-leagues';

/** A profile a sport league names, look only: its values, then the leagues naming it. */
export function LeagueProfileModal({ details, names, onClose, testId, title }: {
  details: ComponentProps<typeof ReadOnlyDetailModal>['details'];
  /** Whether a sport league names this profile. */
  names: (league: SportLeagueDto) => boolean;
  onClose: () => void;
  testId: string;
  title: string;
}) {
  return (
    <ReadOnlyDetailModal
      detailContent={<ProfileLeagues names={names} testId={`${testId}-leagues`} />}
      details={details}
      onCancel={onClose}
      // Always open while shown, so the only change it can ask for is to close.
      onOpenChange={onClose}
      open
      testId={testId}
      title={title}
    />
  );
}
