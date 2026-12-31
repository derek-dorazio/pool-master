import type { StoryObj } from "@storybook/react-vite";
import { FormField, Input } from "./form-field";
import { FormPage } from "./form-page";
import { HandWiredFormPage } from "./hand-wired-form-page";
import { FormSection } from "./form-section";
import { PageHeader } from "./page-header";
import { StatusPage } from "./status-page";
import { StickyActionBar } from "./sticky-action-bar";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Page templates/HandWiredFormPage",
  component: HandWiredFormPage,
  args: {
    cancelTo: "/",
    children: (
      <>
        <FormField label="League name"><Input defaultValue="Weekend Warriors" /></FormField>
        <FormField label="Short name"><Input defaultValue="WW" /></FormField>
        <FormField label="Time zone"><Input defaultValue="Eastern" /></FormField>
        <FormField label="Description"><Input defaultValue="Since 2019" /></FormField>
      </>
    ),
    isPending: false,
    onSubmit: (event) => event.preventDefault(),
    pendingLabel: "Saving",
    submitLabel: "Save",
    title: "Edit league",
  },
  parameters: {
    inventory: [
      {
        piece: { HandWiredFormPage },
        kind: "composite",
        job: "In transition: the page frame from before FormPage, where the screen holds the form state itself. It leaves as its callers move. A full-page edit: the page's header, the fields, and one Cancel and Save footer that a phone keeps in reach. A refused save is scrolled into view and focused; a refusal that is its own notice goes in FormPageRefusal.",
        useWhen: "Only where it is used today, until that page's field kinds exist in the form.",
        notWhen: [
          { when: "it is a new form", use: { FormPage } },
          { when: "the page is only a status", use: { StatusPage } },
        ],
        builtFrom: [{ PageHeader }, { FormSection }, { StickyActionBar }],
      },
    ],
  },
} satisfies GalleryMeta<typeof HandWiredFormPage>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A full-page edit, for more than three fields; three or fewer go in a `FormModal`. */
export const Default: Story = {};
/** On a phone, Save stays in a bar at the bottom until the footer scrolls into view. */
export const PhoneBar: Story = {
  args: {
    children: (
      <>
        {["League name", "Short name", "Time zone", "Description", "Welcome note", "Rules link", "Contact", "Season", "Location", "Motto"].map((label) => (
          <FormField key={label} label={label}><Input /></FormField>
        ))}
      </>
    ),
  },
  parameters: { viewport: { defaultViewport: "mobile1" } },
};
export const Saving: Story = { args: { isPending: true } };
export const Failed: Story = { args: { errorMessage: "We couldn't save the league. Try again." } };
