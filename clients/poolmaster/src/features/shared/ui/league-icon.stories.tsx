import type { StoryObj } from "@storybook/react-vite";
import { Icon } from "./icon";
import { IconAvatar } from "./icon-avatar";
import { IconPalette } from "./icon-palette";
import { LeagueIcon } from "./league-icon";
import { leagueIconOptions } from "./league-icon-catalog";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Content/LeagueIcon",
  component: LeagueIcon,
  parameters: {
    inventory: [
      {
        piece: { LeagueIcon },
        kind: "primitive",
        job: "A league's own picture, looked up by the icon key the API sends.",
        useWhen: "A league is shown beside its name: in the league chooser, a header, a settings row.",
        notWhen: [
          { when: "it is an icon that is not a league's", use: { Icon } },
          { when: "the picture needs its rounded square", use: { IconAvatar } },
          { when: "an icon is being chosen", use: { IconPalette } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof LeagueIcon>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Every icon a league can have, at the middle size. */
export const Every: Story = {
  render: () => (
    <div className="flex flex-wrap gap-3">
      {leagueIconOptions.map((option) => <LeagueIcon iconKey={option.key} key={option.key} />)}
    </div>
  ),
};

export const Sizes: Story = {
  render: () => (
    <div className="flex items-center gap-3">
      <LeagueIcon size="sm" />
      <LeagueIcon size="md" />
      <LeagueIcon size="lg" />
    </div>
  ),
};
