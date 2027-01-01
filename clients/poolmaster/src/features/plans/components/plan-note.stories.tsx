import type { StoryObj } from '@storybook/react-vite';
import { LinkButton, LockedSection, Row } from '@/features/shared/ui';
import type { GalleryMeta } from '../../../../.storybook/inventory';
import { PlanLockedNotice } from './plan-locked-notice';
import { IncludedWithPlan, PlanNote } from './plan-note';

const meta = {
  title: 'Plans/PlanNote',
  component: PlanNote,
  args: { leagueCode: 'BIGDAWGS', plan: 'PRO', testId: 'story-plan-note' },
  parameters: {
    inventory: [
      {
        piece: { PlanNote },
        kind: 'composite',
        job: "The line beside one setting the league's plan leaves out: the plan that unlocks it, as the API names it, and a link to the plans.",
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
        job: 'The words alone: "Included with Pro.", naming the plan that unlocks what is locked.',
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

/** The sentence inside a locked section, which draws the link. */
export const InALockedSection: Story = {
  render: ({ plan }) => (
    <LockedSection plansTo="/" testId="story-locked" title="Event emails"><IncludedWithPlan plan={plan} /></LockedSection>
  ),
};
