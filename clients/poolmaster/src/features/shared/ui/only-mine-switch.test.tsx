import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { OnlyMineSwitch } from "./only-mine-switch";

describe("OnlyMineSwitch", () => {
  it("is a switch named My entries that asks for the other value when pressed, and keeps none itself", () => {
    const onChange = vi.fn();
    const { rerender } = render(<OnlyMineSwitch isOn onChange={onChange} />);
    const theSwitch = () => screen.getByRole("switch", { name: "My entries" });

    fireEvent.click(theSwitch());
    expect(onChange).toHaveBeenLastCalledWith(false);
    expect(theSwitch()).toBeChecked();

    rerender(<OnlyMineSwitch isOn={false} onChange={onChange} />);
    expect(theSwitch()).not.toBeChecked();
    fireEvent.click(theSwitch());
    expect(onChange).toHaveBeenLastCalledWith(true);
  });
});
