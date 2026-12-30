import { displayString } from '@poolmaster/contract/display-strings';
import type { TeamIconKey } from '@poolmaster/contract';
import { useRef, useState } from 'react';
import { ExpandableRow, IconPalette, Text, Tile } from '@/features/shared/ui';
import { TeamAvatar } from './team-avatar';
import { getTeamIconOption, TEAM_ICON_OPTIONS } from './team-icon-catalog';

/**
 * The team icon a form holds, for Create team, Edit team and Join league: the chosen icon and
 * Change, which opens every icon beneath it. Choosing one closes them again and gives the focus
 * back to Change, since the button that had it is gone.
 */
export function TeamIconField({
  disabled = false,
  isViewerOwn,
  onChange,
  value,
}: {
  disabled?: boolean;
  /** Whether the viewer is choosing for their own team ("Your icon") or a commissioner for someone else's. */
  isViewerOwn: boolean;
  onChange: (iconKey: TeamIconKey) => void;
  value: TeamIconKey;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const changeRef = useRef<HTMLButtonElement>(null);
  const label = isViewerOwn ? displayString('page.teams.teamFormYourIcon') : displayString('page.teams.teamFormIcon');

  return (
    <fieldset className="space-y-2">
      <legend><Text variant="strong">{label}</Text></legend>
      <Tile padding="none">
        <ExpandableRow
          isOpen={isOpen}
          label={isViewerOwn ? displayString('page.teams.teamFormChangeYourIcon') : displayString('page.teams.teamFormChangeIcon')}
          onToggle={() => setIsOpen((open) => !open)}
          summary={(
            <div className="flex items-center gap-3">
              <TeamAvatar iconKey={value} />
              {/* On a phone too narrow for both, Change goes under the name rather than folding it. */}
              <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3">
                <Text data-testid="team-icon-chosen" variant="strong">{getTeamIconOption(value).label}</Text>
                <Text size="xs" tone="default" variant="label">{displayString('page.teams.teamFormChange')}</Text>
              </div>
            </div>
          )}
          testId="team-icon-field"
          toggleRef={changeRef}
        >
          <div className="p-4">
            <IconPalette
              aria-label={label}
              disabled={disabled}
              onSelect={(iconKey) => {
                onChange(iconKey);
                setIsOpen(false);
                changeRef.current?.focus();
              }}
              optionTestIdPrefix="team-icon"
              options={TEAM_ICON_OPTIONS}
              renderOptionIcon={(icon) => <TeamAvatar iconKey={icon.key} />}
              testId="team-icon-palette"
              value={value}
            />
          </div>
        </ExpandableRow>
      </Tile>
    </fieldset>
  );
}
