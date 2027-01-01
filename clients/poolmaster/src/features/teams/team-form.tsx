import { displayString } from '@poolmaster/contract/display-strings';
import type { TeamIconKey } from '@poolmaster/contract';
import type { FormFieldBuilder } from '@/features/shared/ui';
import { TeamAvatar } from './team-avatar';
import { TEAM_ICON_OPTIONS } from './team-icon-catalog';

/**
 * A team's name and icon as the shared form's fields, for Create team and Edit team. The words
 * speak to the viewer naming their own team ("Your team name") or a commissioner someone else's.
 */
export function teamFields(field: FormFieldBuilder<{ name: string; iconKey: TeamIconKey }>, { isViewerOwn, nameHelperText }: {
  isViewerOwn: boolean;
  /** A line under the name, such as what a blank name means. */
  nameHelperText?: string;
}) {
  return [
    field.text('name', {
      label: isViewerOwn ? displayString('page.teams.teamFormYourTeamName') : displayString('page.teams.teamFormTeamName'),
      helperText: nameHelperText,
    }),
    field.icon('iconKey', teamIconField({ isViewerOwn })),
  ];
}

/** The team icon as a form's icon field, whatever its request calls it. */
export function teamIconField({ isViewerOwn }: { isViewerOwn: boolean }) {
  return {
    label: isViewerOwn ? displayString('page.teams.teamFormYourIcon') : displayString('page.teams.teamFormIcon'),
    options: TEAM_ICON_OPTIONS,
    drawIcon: (iconKey: TeamIconKey) => <TeamAvatar iconKey={iconKey} />,
    opensWith: isViewerOwn ? displayString('page.teams.teamFormChangeYourIcon') : displayString('page.teams.teamFormChangeIcon'),
  };
}
