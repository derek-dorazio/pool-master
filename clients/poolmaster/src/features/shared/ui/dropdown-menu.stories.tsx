import type { StoryObj } from "@storybook/react-vite";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuItemText,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./dropdown-menu";
import { FilterPicker } from "./filter-picker";
import { LeagueChooser } from "./league-chooser";
import { PageTabs } from "./page-tabs";
import { RowActionsMenu } from "./row-actions-menu";
import type { GalleryMeta } from "../../../../.storybook/inventory";

function AccountActions() {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label="Account" shape="pill" testId="story-menu">SR</DropdownMenuTrigger>
      <DropdownMenuContent testId="story-menu-content" width="md">
        <DropdownMenuItem>
          <DropdownMenuItemText detail="Signed in" name="Sam Rivera" />
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem>
          <DropdownMenuItemText name="My account" />
        </DropdownMenuItem>
        <DropdownMenuItem>
          <DropdownMenuItemText name="Sign out" />
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const meta = {
  title: "Navigation/DropdownMenu",
  component: AccountActions,
  decorators: [(Story) => <div className="bg-surface-inverse p-4" data-surface="inverse"><Story /></div>],
  parameters: {
    inventory: [
      {
        piece: { DropdownMenu },
        kind: "primitive",
        job: "The one dropdown menu: a button that opens a short list of choices. It never opens on hover.",
        useWhen: "The account menu, or a short list of actions.",
        notWhen: [
          { when: "it is a row's quick actions", use: { RowActionsMenu } },
          { when: "it is a filter", use: { FilterPicker } },
          { when: "it chooses which league the screen is about", use: { LeagueChooser } },
          { when: "it moves between the pages of an area", use: { PageTabs } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof AccountActions>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Opens on click, tap or keys; never on hover. */
export const Default: Story = {};
