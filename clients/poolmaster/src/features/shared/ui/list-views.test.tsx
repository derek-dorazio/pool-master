import { fireEvent, render, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { describe, expect, it } from "vitest";
import { useListView, type ListViews } from "./list-views";
import { useAddressChoice } from "./use-address-choice";

const INVITES = {
  choices: [{ label: "Pending", value: "pending" }, { label: "Expired", value: "expired" }],
  label: "Invites to show",
  param: "show",
} satisfies ListViews;

function Page() {
  const view = useListView(INVITES);
  const [, choose] = useAddressChoice(INVITES.param, INVITES.choices.map((choice) => choice.value));
  return (
    <>
      <p data-testid="view">{view}</p>
      <button onClick={() => choose("pending")} type="button">Pending</button>
      <button onClick={() => choose("expired")} type="button">Expired</button>
    </>
  );
}

function EmptyChoice() {
  const [choice] = useAddressChoice("year", []);
  return <p data-testid="view">{String(choice)}</p>;
}

function open(address: string) {
  const router = createMemoryRouter([{ element: <Page />, path: "/invites" }, { element: <p>Home</p>, path: "/" }], {
    initialEntries: ["/", address],
    initialIndex: 1,
  });
  render(<RouterProvider router={router} />);
  return router;
}

describe("useListView, the chosen view of a list kept in the page's address", () => {
  it("opens on the first view when the address names none, or one the list does not have", () => {
    open("/invites?show=missing");

    expect(screen.getByTestId("view")).toHaveTextContent("pending");
  });

  it("opens on the view a link names, and leaves the rest of the address alone when another is chosen", () => {
    const router = open("/invites?show=expired&q=sam");
    expect(screen.getByTestId("view")).toHaveTextContent("expired");

    fireEvent.click(screen.getByRole("button", { name: "Pending" }));

    expect(router.state.location.search).toBe("?q=sam");
  });

  it("goes back to the page before the list, not through each view that was looked at", async () => {
    const router = open("/invites");
    fireEvent.click(screen.getByRole("button", { name: "Expired" }));
    fireEvent.click(screen.getByRole("button", { name: "Pending" }));
    fireEvent.click(screen.getByRole("button", { name: "Expired" }));
    expect(router.state.location.search).toBe("?show=expired");

    await router.navigate(-1);

    expect(await screen.findByText("Home")).toBeInTheDocument();
  });

  it("has no choice when there is nothing to choose from", () => {
    render(<RouterProvider router={createMemoryRouter([{ element: <EmptyChoice />, path: "/" }])} />);

    expect(screen.getByTestId("view")).toHaveTextContent("null");
  });
});
