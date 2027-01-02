import type { StoryObj } from "@storybook/react-vite";
import { FormSection } from "./form-section";
import { Input } from "./form-field";
import { SectionCard } from "./section-card";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Forms/FormSection",
  component: FormSection,
  args: {
    children: <Input aria-label="Contest name" defaultValue="Masters Pool" />,
    help: "Filled from the event and format until you change it.",
    step: 4,
    title: "Name",
  },
  parameters: {
    inventory: [
      {
        piece: { FormSection },
        kind: "primitive",
        job: "One part of a setup form inside its card, numbered when the form is a sequence.",
        useWhen: "A form has parts. A FormPage draws them itself from `field.section({ title, help, step }, [fields])`; a HandWiredFormPage places them.",
        notWhen: [
          { when: "it is a part of a page that is not a form", use: { SectionCard } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof FormSection>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A numbered step of a setup form. */
export const Numbered: Story = {};

/** A section of a form that is not a sequence. */
export const Unnumbered: Story = { args: { step: undefined, title: "Championship name" } };
