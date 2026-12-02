import type { ReactNode } from 'react';
import type { SportLeagueDto } from '@/lib/api';
import type { Fact } from '@/features/shared/ui';
import { ProfileLeagues } from './profile-leagues';

/** Which profile's dialog is open: a profile's view, or a new profile's form. */
export type ProfileDialogState<TProfile> =
  | { mode: 'view'; profile: TProfile }
  | { mode: 'new' }
  | null;

/**
 * What a profile's dialog needs (`ProfileFormModal`): the mode (`view` for a profile, `edit` for a
 * new one's form), the profile (null for a new one), what its view shows, and where Close, Cancel
 * and Save go. A profile once made is never edited (#2364), so the view has no Edit.
 */
export type ProfileEditorProps<TProfile> = {
  mode: 'view' | 'edit';
  profile: TProfile | null;
  /** The profile's values, as the view lists them; none for a new profile. */
  facts: Fact[];
  /** The sport leagues naming the profile, under its values in the view. */
  viewContent: ReactNode;
  onClose: () => void;
  onSaved: (saved: TProfile) => void;
};

/**
 * A tier or pricing profile's dialog (#1849), one `DetailEditModal` (rules/ux-rules.md §12 item
 * 14): the view lists its values and the sport leagues naming it, with Close only, since a profile
 * is selected, never edited (#2364). New opens straight on an empty form, and its Save shows the
 * new profile.
 */
export function ProfileDialog<TProfile extends { id: string; name: string }>({
  facts,
  liveProfile,
  names,
  onStateChange,
  renderEditor,
  state,
  testId,
}: {
  /** The profile's values, as the view lists them. */
  facts: (profile: TProfile) => Fact[];
  /** The profile as the list now holds it. */
  liveProfile: (id: string) => TProfile | undefined;
  /** Whether a sport league names the profile. */
  names: (league: SportLeagueDto, profile: TProfile) => boolean;
  onStateChange: (state: ProfileDialogState<TProfile>) => void;
  renderEditor: (props: ProfileEditorProps<TProfile>) => ReactNode;
  state: ProfileDialogState<TProfile>;
  testId: string;
}) {
  if (state === null) return null;
  const close = () => onStateChange(null);
  const showSaved = (saved: TProfile) => onStateChange({ mode: 'view', profile: saved });

  if (state.mode === 'new') {
    return renderEditor({
      facts: [],
      mode: 'edit',
      onClose: close,
      onSaved: showSaved,
      profile: null,
      viewContent: null,
    });
  }
  const profile = liveProfile(state.profile.id) ?? state.profile;
  return renderEditor({
    facts: facts(profile),
    mode: 'view',
    onClose: close,
    onSaved: showSaved,
    profile,
    viewContent: <ProfileLeagues names={(league) => names(league, profile)} testId={`${testId}-leagues`} />,
  });
}
