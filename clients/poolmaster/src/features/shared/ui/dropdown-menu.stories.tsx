import type { StoryObj } from "@storybook/react-vite";
import {
  DropdownMenu,
  DropdownMenuCheck,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuItemText,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./dropdown-menu";
import { FilterPicker } from "./filter-picker";
import { PageTabs } from "./page-tabs";
import { RowActionsMenu } from "./row-actions-menu";
import type { GalleryMeta } from "../../../../.storybook/inventory";

function LeagueSwitcher() {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label="Switch league" shape="box" testId="story-menu">Weekend Warriors</DropdownMenuTrigger>
      <DropdownMenuContent testId="story-menu-content" width="md">
        <DropdownMenuLabel>Your leagues</DropdownMenuLabel>
        <DropdownMenuItem isSelected>
          <DropdownMenuItemText detail="Golf · 24 members" name="Weekend Warriors" />
          <DropdownMenuCheck />
        </DropdownMenuItem>
        <DropdownMenuItem>
          <DropdownMenuItemText detail="Football · 12 members" name="Office Pool" />
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem>
          <DropdownMenuItemText isMuted name="Join a league" />
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const meta = {
  title: "Navigation/DropdownMenu",
  component: LeagueSwitcher,
  decorators: [(Story) => <div className="bg-surface-inverse p-4"><Story /></div>],
  parameters: {
    inventory: [
      {
        piece: { DropdownMenu },
        kind: "primitive",
        job: "The one dropdown menu: a button that opens a short list of choices. It never opens on hover. The trigger's `shape` is `pill`; `box` is the league chooser's alone and goes when the chooser becomes its own piece (#4309), so use it nowhere else.",
        useWhen: "The account menu, a league switch, or a short list of actions.",
        notWhen: [
          { when: "it is a row's quick actions", use: { RowActionsMenu } },
          { when: "it is a filter", use: { FilterPicker } },
          { when: "it moves between the pages of an area", use: { PageTabs } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof LeagueSwitcher>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Opens on click, tap or keys; never on hover. */
export const Default: Story = {};
