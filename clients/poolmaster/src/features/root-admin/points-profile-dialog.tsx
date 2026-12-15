import { enumLabel } from '@poolmaster/contract/display-strings';
import { DetailEditModal, Text, type Fact } from '@/features/shared/ui';
import type { PlatformPointsProfileDto } from '@/lib/api';
import { previewRows } from '@/features/championships/cup-settings-view';
import { platformPointsProfileWords } from './points-profile-format';

/**
 * One points profile (#2483): its kind, each place's points and what every place after them earns. A migration
 * seeds points profiles and nothing edits one (#2364): a league picks one in its championship
 * settings, so the view has only Close.
 */
export function PointsProfileDialog({ profile, onClose }: {
  profile: PlatformPointsProfileDto;
  onClose: () => void;
}) {
  const testId = 'root-admin-points-profile-dialog';
  const words = platformPointsProfileWords(profile);
  const facts: Fact[] = [
    { id: 'code', label: 'Code', value: profile.code },
    { id: 'shown-line', label: 'Shown line', value: words.description ?? 'Not written yet.' },
    { id: 'kind', label: 'Kind', value: enumLabel('PointsProfileKind', profile.kind) },
    // A FIELD_BEATEN profile has no table: its points come from the field.
    ...(profile.places.length === 0 ? [] : [{ id: 'after', label: 'Every place after', value: profile.pointsAfterTable, testId: `${testId}-after` }]),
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
      viewContent={profile.places.length === 0 ? null : (
        <ol className="grid grid-cols-4 gap-x-6 gap-y-1" data-testid={`${testId}-places`}>
          {previewRows(profile.places).map((row) => (
            <li className="flex justify-between gap-2" data-testid={`${testId}-place-${row.place}`} key={row.place}>
              <Text as="span" tone="muted">{row.place}</Text>
              <Text as="span">{row.points}</Text>
            </li>
          ))}
        </ol>
      )}
    />
  );
}
