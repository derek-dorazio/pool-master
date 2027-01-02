import { DetailEditModal, type Fact } from '@/features/shared/ui';
import type { PlatformRatingProfileDto } from '@/lib/api';
import { ProfileLeagues } from './profile-leagues';
import { describeRatingWindow, ratingProfileWords } from './rating-profile-format';

/**
 * One rating profile (#2028): its numbers and the leagues naming it. A migration seeds rating
 * profiles and nothing edits one (#2364): a league selects a profile, so the view has only Close.
 */
export function RatingProfileDialog({ profile, onClose }: {
  profile: PlatformRatingProfileDto;
  onClose: () => void;
}) {
  const testId = 'root-admin-rating-profile-dialog';
  const words = ratingProfileWords(profile);
  const facts: Fact[] = [
    { id: 'code', label: 'Code', value: profile.code },
    { id: 'description', label: 'Description', value: profile.description },
    { id: 'shown-as', label: 'Shown as', value: words.name },
    { id: 'window', label: 'Window', value: describeRatingWindow(profile), testId: `${testId}-window` },
    { id: 'fill', label: 'Short history', value: `${String(profile.baselineFillPercent)}% of the position baseline`, testId: `${testId}-fill` },
    { id: 'used-by', label: 'Used by', value: profile.sportLeagueCount },
  ];

  return (
    <DetailEditModal
      facts={facts}
      mode="view"
      onCancel={onClose}
      // Always open while shown, so the only change it can ask for is to close.
      onOpenChange={onClose}
      open
      testId={testId}
      title={words.name}
      viewContent={<ProfileLeagues names={(league) => league.platformRatingProfileId === profile.id} testId={`${testId}-leagues`} />}
    />
  );
}
