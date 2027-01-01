import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { SegmentedControl } from "./tabs";
import { refusalOf } from "./refusal";

describe("pool-master-3lo.13: shared Tabs and SegmentedControl primitives", () => {
  it("marks the chosen segment in the selected-tab blue with white text", () => {
    render(
      <SegmentedControl
        aria-label="Contest view"
        onChange={vi.fn()}
        options={[
          { label: "Active", value: "active" },
          { label: "History", value: "history" },
        ]}
        value="active"
      />,
    );

    expect(screen.getByRole("radio", { name: "Active" })).toHaveClass("bg-selected", "text-on-inverse");
    expect(screen.getByRole("radio", { name: "History" })).not.toHaveClass("bg-selected");
  });

  it("rule: renders segmented controls with radio semantics", () => {
    const handleChange = vi.fn();

    render(
      <SegmentedControl
        aria-label="Contest view"
        onChange={handleChange}
        options={[
          { label: "Active", value: "active" },
          { label: "History", value: "history" },
        ]}
        value="active"
      />,
    );

    fireEvent.click(screen.getByRole("radio", { name: "History" }));

    expect(handleChange).toHaveBeenCalledWith("history");
  });

  it("is one Tab stop, on the chosen segment, so Tab moves past the group in one step", async () => {
    render(
      <>
        <button type="button">Before</button>
        <SegmentedControl
          aria-label="Contest view"
          onChange={() => undefined}
          options={[
            { label: "Active", value: "active" },
            { label: "History", value: "history" },
          ]}
          value="history"
        />
        <button type="button">After</button>
      </>,
    );

    await userEvent.tab();
    await userEvent.tab();
    expect(screen.getByRole("radio", { name: "History" })).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByRole("button", { name: "After" })).toHaveFocus();
  });

  it("moves to and picks the next or previous segment with the arrow keys, wrapping and passing over a disabled one", async () => {
    function Control() {
      const [value, setValue] = useState("all");
      return (
        <SegmentedControl
          aria-label="Members to show"
          onChange={setValue}
          options={[
            { label: "All", value: "all" },
            { disabled: true, label: "Owners", value: "owners" },
            { label: "Inactive", value: "inactive" },
          ]}
          value={value}
        />
      );
    }
    render(<Control />);
    await userEvent.tab();
    expect(screen.getByRole("radio", { name: "All" })).toHaveFocus();

    await userEvent.keyboard("{ArrowRight}");
    expect(screen.getByRole("radio", { name: "Inactive" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Inactive" })).toHaveFocus();

    await userEvent.keyboard("{ArrowRight}");
    expect(screen.getByRole("radio", { name: "All" })).toBeChecked();

    await userEvent.keyboard("{ArrowLeft}");
    expect(screen.getByRole("radio", { name: "Inactive" })).toBeChecked();

    await userEvent.keyboard("{Home}");
    expect(screen.getByRole("radio", { name: "All" })).toHaveFocus();
    await userEvent.keyboard("{End}");
    expect(screen.getByRole("radio", { name: "Inactive" })).toHaveFocus();
  });

  it("lets Tab reach the first segment when none is chosen, and the arrow keys start from the ends", async () => {
    const onChange = vi.fn();
    render(
      <SegmentedControl
        aria-label="Contest view"
        onChange={onChange}
        options={[
          { label: "Active", value: "active" },
          { label: "History", value: "history" },
        ]}
        value=""
      />,
    );

    await userEvent.tab();
    expect(screen.getByRole("radio", { name: "Active" })).toHaveFocus();
    await userEvent.keyboard("{ArrowUp}");
    expect(onChange).toHaveBeenLastCalledWith("history");
    await userEvent.keyboard("{ArrowDown}");
    expect(onChange).toHaveBeenLastCalledWith("active");
  });

  it("lands Shift+Tab on the last segment when none is chosen, as a native radio group does", async () => {
    render(
      <>
        <SegmentedControl
          aria-label="Contest view"
          onChange={() => undefined}
          options={[
            { label: "Active", value: "active" },
            { label: "History", value: "history" },
          ]}
          value=""
        />
        <button type="button">After</button>
      </>,
    );
    screen.getByRole("button", { name: "After" }).focus();

    await userEvent.tab({ shift: true });

    expect(screen.getByRole("radio", { name: "History" })).toHaveFocus();
  });
});

describe("SegmentedControl with a segment the API refuses", () => {
  const draw = (onChange: (value: string) => void) => render(
    <SegmentedControl
      aria-label="Range"
      onChange={onChange}
      options={[
        { label: "Week", value: "week" },
        { label: "Season", refusal: refusalOf("ContestEntryRefusal", "ENTRIES_CLOSED"), testId: "range-season", value: "season" },
        { label: "All", refusal: refusalOf("ContestEntryRefusal", null), value: "all" },
      ]}
      value="week"
    />,
  );

  it("holds the segment, says the API's reason under the segments with its name, and reports no press on it", async () => {
    const onChange = vi.fn();
    draw(onChange);

    const season = screen.getByRole("radio", { name: "Season" });
    expect(season).toHaveAttribute("aria-disabled", "true");
    expect(season).toHaveAccessibleDescription("Season Entries are closed.");
    expect(screen.getByTestId("range-season-refused")).toBeVisible();
    await userEvent.click(season);
    expect(onChange).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("radio", { name: "All" }));
    expect(onChange).toHaveBeenCalledWith("all");
  });

  it("lets Tab reach the refused segment, so its reason can be heard, and the arrow keys pass over it", async () => {
    const onChange = vi.fn();
    draw(onChange);

    await userEvent.tab();
    await userEvent.keyboard("{ArrowRight}");
    expect(onChange).toHaveBeenLastCalledWith("all");
    screen.getByRole("radio", { name: "Week" }).focus();
    await userEvent.tab();
    expect(screen.getByRole("radio", { name: "Season" })).toHaveFocus();
  });
});
