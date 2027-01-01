import type { StoryObj } from '@storybook/react-vite';
import { PlanFeature } from '@poolmaster/contract';
import { LinkButton, LockedSection, Row } from '@/features/shared/ui';
import { listLeaguePlansQueryKey } from '@/lib/api';
import { withAnswers } from '@/test/gallery-answers';
import type { GalleryMeta } from '../../../../.storybook/inventory';
import { buildPlanEntitlements, buildPlanListResponse } from '../test/fixtures';
import { PlanLockedNotice } from './plan-locked-notice';
import { IncludedWithPlan, PlanNote } from './plan-note';

const plans = buildPlanListResponse([
  buildPlanEntitlements({ plan: 'FREE', features: [] }),
  buildPlanEntitlements({ plan: 'PRO', features: [PlanFeature.EMAIL_EVENT_COMING_UP] }),
]);

const meta = {
  title: 'Plans/PlanNote',
  component: PlanNote,
  decorators: [withAnswers([listLeaguePlansQueryKey(), plans])],
  args: { features: [PlanFeature.EMAIL_EVENT_COMING_UP], leagueCode: 'BIGDAWGS', testId: 'story-plan-note' },
  parameters: {
    inventory: [
      {
        piece: { PlanNote },
        kind: 'composite',
        job: "The line beside one setting the league's plan leaves out: the lowest plan that has it, and a link to the plans. It reads the plans itself.",
        useWhen: 'A setting stays on screen, disabled, because the plan leaves it out.',
        notWhen: [
          { when: 'the whole page or section is missing', use: { PlanLockedNotice } },
          { when: 'the section around it already links to the plans', use: { IncludedWithPlan } },
        ],
        builtFrom: [{ Row }, { IncludedWithPlan }, { LinkButton }],
      },
      {
        piece: { IncludedWithPlan },
        kind: 'primitive',
        job: 'The words alone: "Included with Pro.", naming the lowest plan that has what is locked. It reads the plans itself.',
        useWhen: 'A locked section needs the sentence and draws its own link to the plans, as `LockedSection` does.',
        notWhen: [
          { when: 'it stands beside one setting, with the link', use: { PlanNote } },
          { when: 'the section itself is being chosen', use: { LockedSection } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof PlanNote>;

export default meta;
type Story = StoryObj<typeof meta>;

export const BesideASetting: Story = {};

/** No plan has it, so the line says only that this plan leaves it out. */
export const OnNoPlan: Story = { args: { features: [PlanFeature.RECORD_BOOK] } };

/** The sentence inside a locked section, which draws the link. */
export const InALockedSection: Story = {
  render: ({ features }) => (
    <LockedSection plansTo="/" testId="story-locked" title="Event emails"><IncludedWithPlan features={features} /></LockedSection>
  ),
};
