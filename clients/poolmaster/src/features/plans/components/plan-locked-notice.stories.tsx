import type { StoryObj } from '@storybook/react-vite';
import { PlanFeature } from '@poolmaster/contract';
import { LinkButton, LockedSection, Notice } from '@/features/shared/ui';
import type { GalleryMeta } from '../../../../.storybook/inventory';
import { buildPlanEntitlements } from '../test/fixtures';
import { PlanLockedNotice } from './plan-locked-notice';
import { PlanNote } from './plan-note';

const meta = {
  title: 'Plans/PlanLockedNotice',
  component: PlanLockedNotice,
  args: {
    feature: PlanFeature.RECORD_BOOK,
    league: { planEntitlements: buildPlanEntitlements({ plan: 'FREE', features: [] }) },
    leagueCode: 'BIGDAWGS',
    managesLeague: true,
  },
  parameters: {
    inventory: [
      {
        piece: { PlanLockedNotice },
        kind: 'composite',
        job: "What stands in place of a page or section the league does not have: its name, why, and for a commissioner where to change it. A member never sees a plan named.",
        useWhen: "A whole view is missing because the league's plan leaves its feature out, or its commissioners switched it off.",
        notWhen: [
          { when: 'it is one setting that stays on screen, disabled', use: { PlanNote } },
          { when: 'it is a section of settings that the plan leaves out', use: { LockedSection } },
          { when: 'nothing is locked and the page only has something to say', use: { Notice } },
        ],
        builtFrom: [{ LinkButton }],
      },
    ],
  },
} satisfies GalleryMeta<typeof PlanLockedNotice>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The plan leaves it out, as a commissioner sees it. */
export const ForACommissioner: Story = {};

/** The same for a member: no plan is named and nothing is offered. */
export const ForAMember: Story = { args: { managesLeague: false } };

/** The plan has it and the league's commissioners switched it off. */
export const SwitchedOff: Story = {
  args: { feature: PlanFeature.CHAMPIONSHIP, league: { planEntitlements: buildPlanEntitlements({ switchedOff: [PlanFeature.CHAMPIONSHIP] }) } },
};
