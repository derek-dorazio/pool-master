import { displayString } from '@poolmaster/contract/display-strings';
import { Eyebrow, Heading, LinkButton, PanelCard } from '@/features/shared/ui';

/** What comes next on the calendar: its name and a link to its own page. */
export function NextUpCard({ actionLabel, name, testId, to }: {
  actionLabel: string;
  name: string;
  testId: string;
  to: string;
}) {
  return (
    <PanelCard data-testid={testId} padding="md">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <Eyebrow>{displayString('page.eventPages.nextUpNextUp')}</Eyebrow>
          <Heading level={2} variant="card" size="xl">{name}</Heading>
        </div>
        <LinkButton to={to} variant="secondary">{actionLabel}</LinkButton>
      </div>
    </PanelCard>
  );
}
