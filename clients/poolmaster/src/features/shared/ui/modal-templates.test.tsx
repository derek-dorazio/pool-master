import { fireEvent, render, screen, within, waitFor } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/errors";
import {
  DetailEditModal,
  FormModal,
  PickerModal,
  ReadOnlyDetailModal,
} from "./modal-templates";

function StatefulDetailValue({
  testId,
  value,
}: {
  testId: string;
  value: string;
}) {
  const [initialValue] = useState(value);

  return <span data-testid={testId}>{initialValue}</span>;
}

describe("pool-master-3ew: shared modal templates", () => {
  it("pool-master-3ew.7: renders form modal actions and pending save state", () => {
    const handleCancel = vi.fn();
    const handleSave = vi.fn();

    render(
      <FormModal
        isPending
        onCancel={handleCancel}
        onOpenChange={vi.fn()}
        onSave={handleSave}
        open
        pendingLabel="Saving..."
        saveLabel="Save profile"
        testId="form-modal"
        title="Edit profile"
      >
        <input aria-label="Display name" />
      </FormModal>,
    );

    expect(screen.getByLabelText("Display name")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Saving..." })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
  });

  it("shows the backend's error message in an alert when the form modal is given an API error", () => {
    render(
      <FormModal
        error={new ApiError({ error: { code: "ACCOUNT_USERNAME_TAKEN", message: "Username is already taken." } })}
        onCancel={vi.fn()}
        onOpenChange={vi.fn()}
        onSave={vi.fn()}
        open
        saveLabel="Save username"
        title="Change username"
      >
        <input aria-label="Username" />
      </FormModal>,
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Username is already in use.",
    );
  });

  it("pool-master-3ew.10: renders picker items with selected state and apply", () => {
    const handleSelect = vi.fn();
    const handleApply = vi.fn();

    render(
      <PickerModal
        getItemLabel={(item) => item.label}
        items={[
          { id: "ocean", label: "Ocean" },
          { id: "forest", label: "Forest" },
        ]}
        onApply={handleApply}
        onCancel={vi.fn()}
        onOpenChange={vi.fn()}
        onSelect={handleSelect}
        open
        selectedId="ocean"
        title="Choose icon"
      />,
    );

    expect(screen.getByTestId("picker-modal-item-ocean")).toHaveTextContent(
      "Selected",
    );
    fireEvent.click(screen.getByTestId("picker-modal-item-forest"));
    expect(handleSelect).toHaveBeenCalledWith({ id: "forest", label: "Forest" });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(handleApply).toHaveBeenCalledTimes(1);
  });

  it("marks every item in selectedIds as picked and shows the multi-pick's apply label", () => {
    render(
      <PickerModal
        applyLabel="Add selected (2)"
        getItemLabel={(item) => item.label}
        items={[
          { id: "ocean", label: "Ocean" },
          { id: "forest", label: "Forest" },
          { id: "desert", label: "Desert" },
        ]}
        onApply={vi.fn()}
        onCancel={vi.fn()}
        onOpenChange={vi.fn()}
        onSelect={vi.fn()}
        open
        search={{ label: "Find", onChange: vi.fn(), testId: "picker-search", value: "" }}
        selectedIds={new Set(["ocean", "desert"])}
        title="Choose places"
      />,
    );

    expect(screen.getByTestId("picker-modal-item-ocean")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("picker-modal-item-desert")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("picker-modal-item-forest")).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "Add selected (2)" })).toBeEnabled();
    expect(screen.getByTestId("picker-search")).toBeInTheDocument();
  });

  it("shows read-only detail metadata and copies the text it was given", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });

    render(
      <ReadOnlyDetailModal
        detailContent={<pre>{"{ \"status\": \"COMPLETED\" }"}</pre>}
        details={[{ id: "status", label: "Status", value: "Completed" }]}
        onCancel={vi.fn()}
        copyText={"{ \"status\": \"COMPLETED\" }"}
        onOpenChange={vi.fn()}
        open
        title="Sync payload"
      />,
    );

    expect(screen.getByText("Status")).toBeInTheDocument();
    expect(screen.getByText("Completed")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Copy details" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("{ \"status\": \"COMPLETED\" }"));
  });

  it("offers a read-only modal's one action after Close, and no content box when it shows only details; holds the action with its pending words while it runs", () => {
    const onCheck = vi.fn();
    const { rerender } = render(
      <ReadOnlyDetailModal
        action={{ label: "Check now", onClick: onCheck, pendingLabel: "Checking...", testId: "detail-check" }}
        details={[{ id: "status", label: "Status", value: "Up" }]}
        onCancel={vi.fn()}
        onOpenChange={vi.fn()}
        open
        testId="detail"
        title="Provider"
      />,
    );
    expect(screen.queryByTestId("detail-content")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("detail-check"));
    expect(onCheck).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();

    rerender(
      <ReadOnlyDetailModal
        action={{ label: "Check now", onClick: onCheck, isPending: true, pendingLabel: "Checking...", testId: "detail-check" }}
        detailContent={<p>Note</p>}
        onCancel={vi.fn()}
        onOpenChange={vi.fn()}
        open
        title="Provider"
      />,
    );
    expect(screen.getByTestId("detail-check")).toBeDisabled();
    expect(screen.getByTestId("detail-check")).toHaveTextContent("Checking...");
  });

  it("shows a whole page unboxed in an xl read-only modal that fills a phone's screen, and boxes a payload otherwise", () => {
    const { rerender } = render(
      <ReadOnlyDetailModal
        detailContent={<p>Payload</p>}
        onCancel={vi.fn()}
        onOpenChange={vi.fn()}
        open
        testId="detail"
        title="Sync payload"
      />,
    );
    expect(screen.getByTestId("detail-content")).toHaveClass("max-h-96");
    expect(screen.getByTestId("detail")).not.toHaveClass("max-sm:h-dvh");

    rerender(
      <ReadOnlyDetailModal
        detailContent={<p>Pick screen</p>}
        isFullScreenOnPhone
        onCancel={vi.fn()}
        onOpenChange={vi.fn()}
        open
        size="xl"
        testId="detail"
        title="Preview"
      />,
    );
    expect(screen.getByTestId("detail-content")).not.toHaveClass("max-h-96");
    expect(screen.getByTestId("detail")).toHaveClass("max-sm:h-dvh", "max-w-5xl");
  });

  it("pool-master-rop.62: keeps read-only detail values keyed by item identity after reorder", () => {
    const buildDetails = (order: Array<"status" | "duration">) =>
      order.map((id) => ({
        id,
        label: id === "status" ? "Status" : "Duration",
        value: (
          <StatefulDetailValue
            testId={`${id}-detail-value`}
            value={id === "status" ? "Completed" : "42s"}
          />
        ),
      }));
    const { rerender } = render(
      <ReadOnlyDetailModal
        detailContent={<pre>{"{}"}</pre>}
        details={buildDetails(["status", "duration"])}
        onCancel={vi.fn()}
        onOpenChange={vi.fn()}
        open
        title="Sync payload"
      />,
    );

    rerender(
      <ReadOnlyDetailModal
        detailContent={<pre>{"{}"}</pre>}
        details={buildDetails(["duration", "status"])}
        onCancel={vi.fn()}
        onOpenChange={vi.fn()}
        open
        title="Sync payload"
      />,
    );

    expect(screen.getByTestId("duration-detail-value")).toHaveTextContent(
      "42s",
    );
    expect(screen.getByTestId("status-detail-value")).toHaveTextContent(
      "Completed",
    );
  });

  describe("DetailEditModal", () => {
    const facts = [{ id: "status", label: "Status", value: "On", testId: "status-fact" }];

    function showDetailEdit(mode: "view" | "edit", overrides: { canSave?: boolean; error?: Error } = {}) {
      const handlers = { onCancel: vi.fn(), onCancelEdit: vi.fn(), onEdit: vi.fn(), onSave: vi.fn() };
      render(
        <DetailEditModal
          editLabel="Change settings"
          canSave={overrides.canSave}
          error={overrides.error}
          errorFallback="We could not save these settings."
          facts={facts}
          mode={mode}
          onOpenChange={vi.fn()}
          open
          saveLabel="Save"
          testId="settings"
          title="MLB settings"
          {...handlers}
        >
          <input aria-label="Days" data-testid="days-input" />
        </DetailEditModal>,
      );
      return handlers;
    }

    it("opens in view mode showing the facts with Close and Edit, and no form", () => {
      const handlers = showDetailEdit("view");

      expect(screen.getByTestId("status-fact")).toHaveTextContent("On");
      expect(screen.queryByTestId("days-input")).not.toBeInTheDocument();
      fireEvent.click(screen.getByTestId("settings-edit"));
      expect(handlers.onEdit).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
      expect(handlers.onCancel).toHaveBeenCalled();
    });

    it("in edit mode shows the form with Cancel and Save instead of the facts", () => {
      const handlers = showDetailEdit("edit");

      expect(screen.getByTestId("days-input")).toBeInTheDocument();
      expect(screen.queryByTestId("status-fact")).not.toBeInTheDocument();
      fireEvent.click(screen.getByTestId("settings-save"));
      expect(handlers.onSave).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(handlers.onCancelEdit).toHaveBeenCalledTimes(1);
    });

    it("shows its extra view content under the facts in view mode only", () => {
      const { rerender } = render(
        <DetailEditModal editLabel="Change settings" facts={facts} mode="view" onCancel={vi.fn()} onCancelEdit={vi.fn()} onEdit={vi.fn()} onOpenChange={vi.fn()} onSave={vi.fn()} open saveLabel="Save" title="Standard" viewContent={<p>Used by PGA Tour</p>}>
          <input aria-label="Name" />
        </DetailEditModal>,
      );
      expect(screen.getByText("Used by PGA Tour")).toBeInTheDocument();

      rerender(
        <DetailEditModal editLabel="Change settings" facts={facts} mode="edit" onCancel={vi.fn()} onCancelEdit={vi.fn()} onEdit={vi.fn()} onOpenChange={vi.fn()} onSave={vi.fn()} open saveLabel="Save" title="Standard" viewContent={<p>Used by PGA Tour</p>}>
          <input aria-label="Name" />
        </DetailEditModal>,
      );
      expect(screen.queryByText("Used by PGA Tour")).not.toBeInTheDocument();
    });

    it("splits view mode into a Details section of facts and an Actions section, one row per action with its line and button, and drops both in edit mode", () => {
      const onReset = vi.fn();
      const actions = [{
        id: "reset",
        name: "Reset password",
        description: "Emails them a link to set a new password.",
        control: <button onClick={onReset} type="button">Reset</button>,
        testId: "action-reset",
      }];
      const { rerender } = render(
        <DetailEditModal actions={actions} editLabel="Change settings" facts={facts} mode="view" onCancel={vi.fn()} onCancelEdit={vi.fn()} onEdit={vi.fn()} onOpenChange={vi.fn()} onSave={vi.fn()} open saveLabel="Save" testId="user" title="Ana Ruiz" viewContent={<p>Office Hoops</p>}>
          <input aria-label="Name" />
        </DetailEditModal>,
      );

      expect(within(screen.getByTestId("user-details")).getByTestId("status-fact")).toHaveTextContent("On");
      expect(within(screen.getByTestId("user-details")).getByText("Office Hoops")).toBeInTheDocument();
      const action = within(screen.getByTestId("user-actions")).getByTestId("action-reset");
      expect(action).toHaveTextContent("Reset password");
      expect(action).toHaveTextContent("Emails them a link to set a new password.");
      fireEvent.click(within(action).getByRole("button", { name: "Reset" }));
      expect(onReset).toHaveBeenCalledTimes(1);

      rerender(
        <DetailEditModal actions={actions} editLabel="Change settings" facts={facts} mode="edit" onCancel={vi.fn()} onCancelEdit={vi.fn()} onEdit={vi.fn()} onOpenChange={vi.fn()} onSave={vi.fn()} open saveLabel="Save" testId="user" title="Ana Ruiz">
          <input aria-label="Name" />
        </DetailEditModal>,
      );
      expect(screen.queryByTestId("user-actions")).not.toBeInTheDocument();
      expect(screen.getByLabelText("Name")).toBeInTheDocument();
    });

    it("titles the facts as a section in view mode when given a facts title, and not in edit mode", () => {
      const { rerender } = render(
        <DetailEditModal editLabel="Change settings" facts={facts} factsTitle="Subscription" mode="view" onCancel={vi.fn()} onCancelEdit={vi.fn()} onEdit={vi.fn()} onOpenChange={vi.fn()} onSave={vi.fn()} open saveLabel="Save" title="Pro">
          <input aria-label="Yearly" />
        </DetailEditModal>,
      );
      expect(screen.getByText("Subscription")).toBeInTheDocument();

      rerender(
        <DetailEditModal editLabel="Change settings" facts={facts} factsTitle="Subscription" mode="edit" onCancel={vi.fn()} onCancelEdit={vi.fn()} onEdit={vi.fn()} onOpenChange={vi.fn()} onSave={vi.fn()} open saveLabel="Save" title="Pro">
          <input aria-label="Yearly" />
        </DetailEditModal>,
      );
      expect(screen.queryByText("Subscription")).not.toBeInTheDocument();
    });

    it("disables Save while the form cannot be saved", () => {
      showDetailEdit("edit", { canSave: false });

      expect(screen.getByTestId("settings-save")).toBeDisabled();
    });

    it("shows a failed save above the actions in edit mode", () => {
      showDetailEdit("edit", { error: new Error("boom") });

      expect(screen.getByText("Save failed")).toBeInTheDocument();
    });
  });
});
