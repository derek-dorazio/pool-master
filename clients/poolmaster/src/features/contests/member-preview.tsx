import { displayString } from '@poolmaster/shared/display-strings';
import type { ContestType } from '@poolmaster/shared/domain';
import { FormatIllustration } from '@/features/contest-types/illustrations';
import { SectionCard, SectionRow, SectionRows } from '@/features/shared/ui';

/**
 * "Members will see": a contest drawn as its row reads to members, led by the contest type's
 * picture (the same drawing How to Play shows): its name, then its event, then its rules in a
 * sentence. The event has a line of its own, so a long name never hides it, unless the name
 * already says it (as the default name does), so the event never reads twice. A setup form
 * shows it above its buttons, outside the form's card, as the commissioner's last check, and it
 * follows every change to the form.
 */
export function MemberPreview({
  eventName,
  name,
  rules,
  contestType,
}: {
  eventName: string;
  /** The contest's name as typed; an empty one reads "Untitled contest". */
  name: string;
  /** The rules sentence members read. */
  rules: string;
  /** The contest's format, whose picture leads the row and follows a change of format. */
  contestType: ContestType;
}) {
  const shownName = name.trim() || displayString('page.contests.previewUntitled');
  const namesEvent = shownName.toLowerCase().includes(eventName.trim().toLowerCase());
  return (
    <SectionCard testId="contest-members-will-see" title={displayString('page.contests.previewMembersWillSee')}>
      <SectionRows>
        <SectionRow
          facts={namesEvent ? undefined : <span data-testid="contest-members-will-see-event">{eventName}</span>}
          name={<span data-testid="contest-members-will-see-name">{shownName}</span>}
          note={<span data-testid="contest-members-will-see-rules">{rules}</span>}
          picture={<FormatIllustration className="h-full w-full" contestType={contestType} testId="contest-members-will-see-picture" />}
        />
      </SectionRows>
    </SectionCard>
  );
}
