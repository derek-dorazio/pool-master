import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { FilterPicker } from "./filter-picker";
import { yearPickerProps, type YearPickerProps } from "./year-picker-props";

/** A page's season picker, as its header draws it. */
const YearPicker = (props: YearPickerProps) => <FilterPicker {...yearPickerProps(props)} />;

describe("yearPickerProps", () => {
  it("shows a visible Season label naming the select, with the years offered in the order given and the current one chosen", () => {
    render(<YearPicker onChange={() => undefined} testId="picker" value={2025} years={[{ year: 2026 }, { year: 2025 }, { year: 2024 }]} />);

    const picker = screen.getByRole("combobox", { name: "Season" });
    expect(screen.getByText("Season")).toBeVisible();
    expect(picker).toBe(screen.getByTestId("picker"));
    expect(within(picker).getAllByRole("option").map((option) => option.textContent)).toEqual(["2026", "2025", "2024"]);
    expect(picker).toHaveValue("2025");
  });

  it("marks each year the API says is still open as Open, and leaves the closed years plain", () => {
    render(<YearPicker onChange={() => undefined} value={2025} years={[{ year: 2026, isClosed: false }, { year: 2025, isClosed: false }, { year: 2024, isClosed: true }]} />);

    const picker = screen.getByRole("combobox", { name: "Season" });
    expect(within(picker).getAllByRole("option").map((option) => option.textContent)).toEqual(["2026 · Open", "2025 · Open", "2024"]);
    expect(picker).toHaveValue("2025");
  });

  it("marks no year whose row does not say whether it is closed, rather than reading it as open", () => {
    render(<YearPicker onChange={() => undefined} value={2026} years={[{ year: 2026 }, { year: 2025, isClosed: false }]} />);

    expect(within(screen.getByRole("combobox", { name: "Season" })).getAllByRole("option").map((option) => option.textContent)).toEqual(["2026", "2025 · Open"]);
  });

  it("shows a year being read that the years offered leave out as its value, without offering it in the list", () => {
    render(<YearPicker onChange={() => undefined} value={2023} years={[{ year: 2026 }, { year: 2025 }]} />);

    const picker = screen.getByRole("combobox", { name: "Season" });
    expect(picker).toHaveValue("2023");
    expect(within(picker).getAllByRole("option", { hidden: false }).filter((option) => !(option as HTMLOptionElement).hidden).map((option) => option.textContent)).toEqual(["2026", "2025"]);
  });

  it("hands the chosen year back as a number", () => {
    const onChange = vi.fn();
    render(<YearPicker onChange={onChange} value={2026} years={[{ year: 2026 }, { year: 2025 }]} />);

    fireEvent.change(screen.getByRole("combobox", { name: "Season" }), { target: { value: "2025" } });

    expect(onChange).toHaveBeenCalledWith(2025);
  });

  it("keeps the year in the address itself when given a parameter, opening on the newest", () => {
    render(<MemoryRouter initialEntries={["/history"]}><YearPicker param="year" years={[{ year: 2026, isClosed: false }, { year: 2025, isClosed: true }]} /></MemoryRouter>);
    const picker = screen.getByRole("combobox", { name: "Season" });
    expect(picker).toHaveDisplayValue("2026 · Open");

    fireEvent.change(picker, { target: { value: "2025" } });

    expect(picker).toHaveDisplayValue("2025");
  });

  it("gives two pickers on one page their own label links, so each label names only its own select", () => {
    render(
      <>
        <YearPicker onChange={() => undefined} testId="first" value={2026} years={[{ year: 2026 }]} />
        <YearPicker onChange={() => undefined} testId="second" value={2025} years={[{ year: 2025 }]} />
      </>,
    );

    expect(screen.getAllByRole("combobox", { name: "Season" })).toEqual([screen.getByTestId("first"), screen.getByTestId("second")]);
  });
});
