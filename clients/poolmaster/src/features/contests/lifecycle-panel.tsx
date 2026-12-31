import { displayString } from '@poolmaster/contract/display-strings';
import type { ContestStatus } from '@poolmaster/contract';
import { useId, type ReactNode } from 'react';
import { Heading, HelpTip, PanelCard, StageTrack, Text, TimeUntil } from '@/features/shared/ui';
import type { AsOf } from '@/lib/timed-read';
import { CONTEST_LIFECYCLE_STAGES, contestLifecycleStage } from './contest-lifecycle';

/** One of the panel's numbers: the figure over its small-caps label. */
export type LifecycleStat = { label: string; testId: string } & (
  | { value: ReactNode }
  /** A moment the figure counts to: "2d 14h". The figure and its label go once it has passed. */
  | { until: { at: string; asOf: AsOf | null } }
);

function StatFigure({ children, stat }: { children: ReactNode; stat: LifecycleStat }) {
  return (
    <div className="flex flex-col-reverse" data-testid={stat.testId}>
      <dt><Text tone="onInverseLabel" variant="label">{stat.label}</Text></dt>
      <dd><Text size="xl" tone="onInverse" variant="value" weight="bold">{children}</Text></dd>
    </div>
  );
}

/**
 * Manage contest's navy panel, the same for every stage: the lifecycle track with the contest's
 * stage current, one line on where things stand with the rule behind its (?), up to three numbers
 * (or, while it is set up, its checks as `children`), then the stage's actions: gold for the one
 * that moves the contest on, plain inverse for the rest.
 */
export function LifecyclePanel({
  actions,
  children,
  help,
  stats,
  status,
  title,
}: {
  actions?: ReactNode;
  /** What a stage shows in place of numbers, such as its readiness checks. */
  children?: ReactNode;
  /** The stage's rule, behind the title's (?). */
  help?: ReactNode;
  stats?: readonly LifecycleStat[];
  status: ContestStatus;
  title: ReactNode;
}) {
  const titleId = useId();
  return (
    <PanelCard as="section" aria-labelledby={titleId} data-testid="contest-status-card" padding="md" variant="inverse">
      <div className="grid gap-4">
        <StageTrack
          currentIndex={contestLifecycleStage(status).index}
          stages={CONTEST_LIFECYCLE_STAGES}
          surface="inverse"
          testId="contest-stage-track"
        />
        <div className="flex items-center gap-2">
          <Heading data-testid="contest-status-card-title" id={titleId} level={2} size="xl" tone="inherit" variant="card">
            {title}
          </Heading>
          {help ? (
            <HelpTip label={displayString('page.contests.lifecycleHelp')} surface="inverse" testId="contest-status-card-help">
              {help}
            </HelpTip>
          ) : null}
        </div>
        {stats?.length ? (
          <dl className="flex flex-wrap gap-x-8 gap-y-3">
            {stats.map((stat) => ('until' in stat ? (
              <TimeUntil
                around={(time) => <StatFigure stat={stat}>{time}</StatFigure>}
                asOf={stat.until.asOf}
                form="short"
                key={stat.testId}
                until={stat.until.at}
              />
            ) : <StatFigure key={stat.testId} stat={stat}>{stat.value}</StatFigure>))}
          </dl>
        ) : null}
        {children}
        {actions ? <div className="flex flex-wrap gap-3">{actions}</div> : null}
      </div>
    </PanelCard>
  );
}
