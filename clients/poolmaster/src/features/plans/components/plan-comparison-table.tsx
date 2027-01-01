import { useState } from 'react';
import type { LeaguePlan, PlanFeatureGroup } from '@poolmaster/contract';
import { enumLabel, displayString } from '@poolmaster/contract/display-strings';
import {
  HelpTip,
  InlinePair,
  SimpleTable,
  TableBody,
  TableCell,
  TableCheckCell,
  TableGroupRow,
  TableHead,
  TableHeaderCell,
  TableRow,
  Text,
  formatNumber,
  useDisplayPreferences,
} from '@/features/shared/ui';
import type { LeaguePlanUsageResponse, PlanFeatureGroupDto } from '@/lib/api';
import { buildPlanComparison, type ComparedPlan } from './plan-comparison';

interface PlanComparisonTableProps {
  plans: readonly ComparedPlan[];
  /** Which group each feature is in, from the plans API: one section per group. */
  featureGroups: readonly PlanFeatureGroupDto[];
  /** Feature groups that start folded to one row of counts ("4 of 11"); a reader can open them. */
  initiallyFolded?: readonly PlanFeatureGroup[];
  /**
   * The one plan whose column is tinted: the league's own plan on its Plan page (#972), the plan
   * new leagues are gifted on the public Plans page (#1614). None when left out or null.
   */
  highlightedPlan?: LeaguePlan | null;
  /** What the league uses of each cap now, and the plans the API says that is over: each says "You use N" there. */
  usage?: Pick<LeaguePlanUsageResponse, 'capUsage' | 'plansBelowUse'>;
}

/**
 * Every plan side by side (#945, #971): its limits, what every plan includes, then which
 * features it has, each row lined up across the plans. Each row's description sits behind a (?)
 * on its name (#1614), so all four plans fit a phone; the first column stays if the table still
 * has to scroll. One plan's column can be tinted, and on a league's Plan page (#972) a cap
 * below what the league uses says so. It sits inside a section card, so it draws no frame.
 * Which features a plan has, how many, and which plans a league is over are all the API's answers.
 */
export function PlanComparisonTable({ plans, featureGroups, initiallyFolded = [], highlightedPlan = null, usage }: PlanComparisonTableProps) {
  const { locale } = useDisplayPreferences();
  const sections = buildPlanComparison(plans, featureGroups, locale);
  const [folded, setFolded] = useState<ReadonlySet<PlanFeatureGroup>>(() => new Set(initiallyFolded));
  const toggle = (group: PlanFeatureGroup) => setFolded((current) => {
    const next = new Set(current);
    if (next.has(group)) {
      next.delete(group);
    } else {
      next.add(group);
    }
    return next;
  });

  return (
    <SimpleTable aria-label={displayString('page.plans.planComparisonTableWhatThePlan')} data-testid="plan-comparison-table" firstColumn="stays">
      <TableHead tone="plain">
        <tr>
          <TableHeaderCell>
            <span className="sr-only">{displayString('page.plans.planComparisonTableWhatThePlan')}</span>
          </TableHeaderCell>
          {plans.map(({ plan }) => (
            <TableHeaderCell align="center" data-testid={`plan-comparison-column-${plan}`} isHighlighted={plan === highlightedPlan} key={plan}>
              <Text size="inherit" variant="display">{enumLabel('LeaguePlan', plan)}</Text>
            </TableHeaderCell>
          ))}
        </tr>
      </TableHead>
      {sections.map((section) => {
        const { group, summary } = section;
        const isFolded = group !== null && folded.has(group);
        return (
          <TableBody data-testid={`plan-comparison-section-${section.key}`} key={section.key}>
            <TableGroupRow
              colSpan={plans.length + 1}
              isOpen={!isFolded}
              label={section.title}
              onToggle={group === null ? undefined : () => toggle(group)}
              summary={isFolded && summary ? summary : undefined}
              toggleTestId={`plan-comparison-toggle-${section.key}`}
            />
            {isFolded ? null : section.rows.map((row) => (
              <TableRow data-testid={`plan-comparison-row-${row.key}`} key={row.key}>
                <TableHeaderCell scope="row">
                  <InlinePair>
                    <Text size="inherit" weight="normal">{row.label}</Text>
                    <HelpTip label={displayString('page.shared.aboutLabel', { label: row.label })} testId={`plan-comparison-help-${row.key}`}>{row.description}</HelpTip>
                  </InlinePair>
                </TableHeaderCell>
                {plans.map(({ plan }, index) => {
                  const cell = row.cells[index];
                  const isHighlighted = plan === highlightedPlan;
                  if (typeof cell === 'boolean') {
                    return <TableCheckCell included={cell} isHighlighted={isHighlighted} key={plan} />;
                  }
                  // Whether the league is over this plan's limit is the API's answer (#4293).
                  const used = row.cap !== null && usage?.plansBelowUse[row.cap].includes(plan) ? usage.capUsage[row.cap] : null;
                  return (
                    <TableCell
                      align="center"
                      isHighlighted={isHighlighted}
                      key={plan}
                      note={used === null ? null : { text: displayString('page.plans.comparisonYouUse', { n: formatNumber(used, locale) }), tone: 'danger', testId: `plan-comparison-over-${row.key}-${plan}` }}
                      numeric
                    >
                      {cell}
                    </TableCell>
                  );
                })}
              </TableRow>
            ))}
          </TableBody>
        );
      })}
    </SimpleTable>
  );
}
