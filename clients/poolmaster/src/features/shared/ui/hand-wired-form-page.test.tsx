import { fireEvent, render, screen, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stubIntersectionObserver } from "@/test/intersection-observer";
import { HandWiredFormPage } from "./hand-wired-form-page";

type FormPageProps = ComponentProps<typeof HandWiredFormPage>;

function renderFormPage(overrides: Partial<FormPageProps> = {}) {
  const onSubmit = overrides.onSubmit ?? vi.fn((event: { preventDefault: () => void }) => {
    event.preventDefault();
  });
  const formPage = (changes: Partial<FormPageProps> = {}) => (
    <MemoryRouter>
      <HandWiredFormPage
        cancelTo="/leagues/l1/admin/settings"
        isPending={false}
        onSubmit={onSubmit}
        pendingLabel="Saving…"
        submitLabel="Save"
        title="Edit league"
        {...overrides}
        {...changes}
      >
        <label>
          League name
          <input defaultValue="Saturday Golf League" />
        </label>
      </HandWiredFormPage>
    </MemoryRouter>
  );
  const { rerender } = render(formPage());
  return { onSubmit, update: (changes: Partial<FormPageProps>) => rerender(formPage(changes)) };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("HandWiredFormPage", () => {
  it("draws the preview outside the form's card, after the fields and before the buttons", () => {
    renderFormPage({ preview: <p data-testid="form-preview">Members will see</p>, testId: "edit-league" });

    const preview = screen.getByTestId("form-preview");
    const field = screen.getByLabelText("League name");
    const save = screen.getByRole("button", { name: "Save" });
    expect(field.compareDocumentPosition(preview) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(preview.compareDocumentPosition(save) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByTestId("edit-league-fields")).toContainElement(field);
    expect(screen.getByTestId("edit-league-fields")).not.toContainElement(preview);
  });

  it("puts an extra action first in the button row, before Cancel and Save", () => {
    renderFormPage({ extraAction: <button type="button">Preview contest entry</button> });

    const extra = screen.getByRole("button", { name: "Preview contest entry" });
    const cancel = screen.getByRole("link", { name: "Cancel" });
    expect(extra.compareDocumentPosition(cancel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("opens with the page header, its title the page heading, and renders its fields", () => {
    renderFormPage();

    expect(screen.getByRole("heading", { level: 1, name: "Edit league" })).toBeInTheDocument();
    expect(screen.getByLabelText("League name")).toHaveValue("Saturday Golf League");
  });

  it("shows the facts the form acts on as a line under the title", () => {
    renderFormPage({ meta: "ESPN reports Tiger Woods (1234) · GOLF" });

    expect(screen.getByText("ESPN reports Tiger Woods (1234) · GOLF")).toBeInTheDocument();
  });

  it("keeps how the form works behind a (?) after the title, not on the page", () => {
    renderFormPage({ help: "Change how the league appears." });

    expect(screen.queryByText("Change how the league appears.")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "How this form works" }));
    expect(screen.getByText("Change how the league appears.")).toBeInTheDocument();
  });

  it("submits the form through onSubmit when Save is clicked", () => {
    const { onSubmit } = renderFormPage();

    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("shows the pending label and disables submit while the save is pending", () => {
    renderFormPage({ isPending: true });

    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Saving…" })).toHaveAttribute("aria-disabled", "true");
  });

  it("renders Cancel as a link back to cancelTo", () => {
    renderFormPage();

    expect(screen.getByRole("link", { name: "Cancel" })).toHaveAttribute(
      "href",
      "/leagues/l1/admin/settings",
    );
  });

  it("marks Cancel as disabled while the save is pending", () => {
    renderFormPage({ isPending: true });

    expect(screen.getByRole("link", { name: "Cancel" })).toHaveAttribute("aria-disabled", "true");
  });

  it("shows the error message as an alert when the save fails", () => {
    renderFormPage({ errorMessage: "That name is already taken." });

    expect(screen.getByRole("alert")).toHaveTextContent("That name is already taken.");
  });

  it("shows no alert when there is no error message", () => {
    renderFormPage({ errorMessage: null });

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("disables submit and does not submit when isSubmitDisabled is set", () => {
    const { onSubmit } = renderFormPage({ isSubmitDisabled: true });

    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();
    fireEvent.click(save);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("keeps Save alone in a bar at the bottom of a phone while the footer is out of view, and drops the bar once the footer scrolls in", () => {
    const { scroll } = stubIntersectionObserver();
    const { onSubmit } = renderFormPage({ extraAction: <button type="button">Preview contest entry</button>, submitTestId: "save", testId: "edit-league" });

    scroll(false);
    const bar = screen.getByTestId("edit-league-sticky");
    expect(bar).toHaveTextContent(/^Save$/);
    fireEvent.click(within(bar).getByTestId("save-sticky"));
    expect(onSubmit).toHaveBeenCalledTimes(1);

    scroll(true);
    expect(screen.queryByTestId("edit-league-sticky")).not.toBeInTheDocument();
  });

  it("closes the phone bar's Save while the footer's is disabled", () => {
    const { scroll } = stubIntersectionObserver();
    renderFormPage({ isSubmitDisabled: true, submitTestId: "save" });
    scroll(false);
    expect(screen.getByTestId("save-sticky")).toBeDisabled();
    expect(screen.getByTestId("save-sticky")).toHaveTextContent("Save");
  });

  it("shows the pending label in the footer and in the phone bar, both closed, while the save runs", () => {
    const { scroll } = stubIntersectionObserver();
    renderFormPage({ isPending: true, submitTestId: "save" });
    scroll(false);
    for (const button of [screen.getByTestId("save"), screen.getByTestId("save-sticky")]) {
      expect(button).toHaveAttribute("aria-disabled", "true");
      expect(button).toHaveTextContent("Saving…");
    }
  });

  it("scrolls the reason a save was refused into view and focuses it each time a save is refused, and not again while that message stays", () => {
    const scroll = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => undefined);
    const { update } = renderFormPage();

    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(scroll).not.toHaveBeenCalled();
    update({ errorMessage: "That name is already taken." });
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(scroll.mock.contexts[0]).toContainElement(screen.getByRole("alert"));
    expect(scroll.mock.contexts[0]).toHaveFocus();

    update({ errorMessage: "That name is already taken.", title: "Edit your league" });
    expect(scroll).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    update({ errorMessage: null });
    update({ errorMessage: "That name is already taken." });
    expect(scroll).toHaveBeenCalledTimes(2);
  });

  it("leaves the page and the field alone when a message appears while the person is typing, even after a save that showed no message", () => {
    const scroll = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => undefined);
    const { update } = renderFormPage();
    const field = screen.getByLabelText("League name");

    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    field.focus();
    fireEvent.change(field, { target: { value: "" } });
    update({ errorMessage: "Enter a contest name." });

    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(field).toHaveFocus();
    expect(scroll).not.toHaveBeenCalled();
  });
});
