import { fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, useLocation } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { FilterPicker } from "./filter-picker";

const OPTIONS = [
  { label: "All sports", value: "" },
  { label: "Golf", options: [{ label: "All golf", value: "golf" }, { label: "PGA TOUR", value: "golf/pga-tour" }] },
];

describe("FilterPicker", () => {
  it("names the select with its visible label and offers flat choices and named groups in the order given", () => {
    render(<FilterPicker label="Sport" onChange={() => undefined} options={OPTIONS} testId="picker" value="golf" />);

    const picker = screen.getByRole("combobox", { name: "Sport" });
    expect(screen.getByText("Sport")).toBeVisible();
    expect(picker).toBe(screen.getByTestId("picker"));
    expect(within(picker).getAllByRole("option").map((option) => option.textContent)).toEqual(["All sports", "All golf", "PGA TOUR"]);
    expect(within(picker).getByRole("group", { name: "Golf" })).toContainElement(within(picker).getByRole("option", { name: "PGA TOUR" }));
    expect(picker).toHaveValue("golf");
  });

  it("hands the chosen value back as given", () => {
    const onChange = vi.fn();
    render(<FilterPicker label="Sport" onChange={onChange} options={OPTIONS} value="" />);

    fireEvent.change(screen.getByRole("combobox", { name: "Sport" }), { target: { value: "golf/pga-tour" } });

    expect(onChange).toHaveBeenCalledWith("golf/pga-tour");
  });

  it("writes a choice's mark as words after its name", () => {
    render(<FilterPicker label="Sport" onChange={() => undefined} options={[{ label: "NHL", mark: "used this year", value: "nhl" }]} value="nhl" />);

    expect(screen.getByRole("option", { name: "NHL, used this year" })).toBeInTheDocument();
  });
});

function Address() {
  const { pathname, search } = useLocation();
  return <p data-testid="address">{`${pathname}${search}`}</p>;
}

const at = (address: string, pickers: ReactNode) => render(<MemoryRouter initialEntries={[address]}>{pickers}<Address /></MemoryRouter>);
const choose = (name: string, value: string) => fireEvent.change(screen.getByRole("combobox", { name }), { target: { value } });

describe("FilterPicker that keeps its choice in the address", () => {
  const seasons = <FilterPicker label="Season" options={[{ label: "2026", value: "2026" }, { label: "2025", value: "2025" }]} param="year" />;

  it.each([
    ["the choice the address names", "/history?year=2025", "2025"],
    ["the first choice when the address names none", "/history", "2026"],
    ["the first choice when the address names one that is not offered", "/history?year=1999", "2026"],
  ])("shows %s", (_name, address, year) => {
    at(address, seasons);

    expect(screen.getByRole("combobox", { name: "Season" })).toHaveValue(year);
  });

  it("writes a choice to its own parameter, leaves the others alone, and drops the parameter for the first choice", () => {
    at("/history?show=history", <>{seasons}<FilterPicker label="Week" options={[{ label: "Week 1", value: "1" }, { label: "Week 2", value: "2" }]} param="week" /></>);

    choose("Season", "2025");
    choose("Week", "2");
    expect(screen.getByTestId("address")).toHaveTextContent("/history?show=history&year=2025&week=2");

    choose("Season", "2026");
    expect(screen.getByTestId("address")).toHaveTextContent("/history?show=history&week=2");
  });

  it("offers nothing and still draws when there is nothing to choose from", () => {
    at("/history", <FilterPicker label="Season" options={[]} param="year" />);

    expect(within(screen.getByRole("combobox", { name: "Season" })).queryAllByRole("option")).toEqual([]);
  });
});

describe("FilterPicker whose choices are links", () => {
  const leagues = (onPick?: () => void) => (
    <FilterPicker
      label="Sport"
      onPick={onPick}
      options={[
        { isChosen: false, label: "All sports", to: "?" },
        { label: "Your leagues", options: [{ isChosen: true, label: "NHL", to: "?sport=hockey&league=nhl" }] },
        { label: "Hockey", options: [{ isChosen: true, label: "NHL", to: "?sport=hockey&league=nhl" }, { isChosen: false, label: "PWHL", to: "?sport=hockey&league=pwhl" }] },
      ]}
    />
  );

  it("shows the choice the page marks chosen, once though it stands in two groups", () => {
    at("/how-to-play", leagues());

    expect(screen.getByRole("combobox", { name: "Sport" })).toHaveDisplayValue("NHL");
    expect(screen.getAllByRole<HTMLOptionElement>("option").filter((option) => option.selected)).toHaveLength(1);
    expect(within(screen.getByRole("group", { name: "Your leagues" })).getByRole<HTMLOptionElement>("option", { name: "NHL" }).selected).toBe(true);
  });

  it("goes to the choice's link and tells the page a choice was made", () => {
    const onPick = vi.fn();
    at("/how-to-play?sport=golf", leagues(onPick));

    choose("Sport", "?sport=hockey&league=pwhl");
    expect(screen.getByTestId("address")).toHaveTextContent("/how-to-play?sport=hockey&league=pwhl");
    expect(onPick).toHaveBeenCalledTimes(1);
  });

  it("clears the choice from the address for the line that shows everything", () => {
    at("/how-to-play?sport=golf", leagues());

    choose("Sport", "?");
    expect(screen.getByTestId("address")).toHaveTextContent(/^\/how-to-play$/);
  });
});
