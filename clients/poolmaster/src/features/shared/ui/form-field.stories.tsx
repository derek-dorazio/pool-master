import type { StoryObj } from "@storybook/react-vite";
import { Checkbox, FormField, Input, PasswordInput, Select, Textarea } from "./form-field";
import { DateTimeField } from "./date-time";
import { FormDialog } from "./form-dialog";
import { Switch } from "./switch";
import { TimeZoneSelect } from "./time-zone-select";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Forms/FormField",
  component: FormField,
  args: { label: "Team name", children: <Input defaultValue="Weekend Warriors" /> },
  parameters: {
    inventory: [
      {
        piece: { FormField },
        kind: "primitive",
        job: "A label, its input and its error, with the inputs Input, Select, Textarea, Checkbox and PasswordInput. An input fills the place it is in; it takes no width or look of the page's own.",
        useWhen: "A field on a HandWiredFormPage (FormPage and FormDialog draw their own fields from data), or a search box in a page's header.",
        notWhen: [
          { when: "the form is in a dialog, where fields are given as data", use: { FormDialog } },
          { when: "the setting applies the moment it is flipped", use: { Switch } },
          { when: "it takes a date and time", use: { DateTimeField } },
          { when: "it takes a time zone", use: { TimeZoneSelect } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof FormField>;

export default meta;
type Story = StoryObj<typeof meta>;

export const TextInput: Story = {};
export const WithHelper: Story = { args: { helperText: "Members see this on every leaderboard." } };
export const WithError: Story = { args: { error: "That name is already taken." } };

export const Controls: StoryObj = {
  render: () => (
    <div className="grid max-w-md gap-4">
      <FormField label="Password"><PasswordInput defaultValue="hunter22" /></FormField>
      <FormField label="Sport">
        <Select defaultValue="golf">
          <option value="golf">Golf</option>
          <option value="football">Football</option>
        </Select>
      </FormField>
      <FormField label="Notes"><Textarea defaultValue="Bring snacks." /></FormField>
      <label className="flex items-center gap-2"><Checkbox defaultChecked /> Email me when picks open</label>
      <label className="flex items-center gap-2"><Checkbox indeterminate /> Some members</label>
    </div>
  ),
};

/** Text a person copies or types exactly: even-width letters. */
export const Code: Story = { args: { children: <Input as="code" defaultValue="WEEKEND-WARRIORS" />, label: "League web address" } };
