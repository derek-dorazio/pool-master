import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PartPicker } from "./part-picker";

const parts = (count: number) => Array.from({ length: count }, (_, index) => ({ label: `Part ${index + 1}`, value: `part-${index + 1}` }));

describe("PartPicker", () => {
  it.each([2, 4])("draws %i parts as a switch and hands back the one pressed", (count) => {
    const onChange = vi.fn();
    render(<PartPicker label="Region" onChange={onChange} options={parts(count)} value="part-1" />);

    fireEvent.click(screen.getByRole("radio", { name: "Part 2" }));

    expect(screen.getByRole("radiogroup", { name: "Region" })).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(onChange).toHaveBeenCalledWith("part-2");
  });

  it("draws five parts as a picker and hands back the one chosen", () => {
    const onChange = vi.fn();
    render(<PartPicker label="Region" onChange={onChange} options={parts(5)} value="part-1" />);

    fireEvent.change(screen.getByRole("combobox", { name: "Region" }), { target: { value: "part-5" } });

    expect(screen.queryByRole("radiogroup")).not.toBeInTheDocument();
    expect(onChange).toHaveBeenCalledWith("part-5");
  });

  it("draws nothing where there is only one part to show", () => {
    const { container } = render(<PartPicker label="Region" onChange={() => undefined} options={parts(1)} value="part-1" />);

    expect(container).toBeEmptyDOMElement();
  });
});
