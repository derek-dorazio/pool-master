import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { actionOf } from "./action-of";
import { DataGrid } from "./data-grid";
import { ConfirmDialog } from "./modal-templates";
import { RowActionsMenu } from "./row-actions-menu";
import { SectionRow, SectionRows } from "./section-card";

const OWNERS = ["Ann", "Bo", "Cy"];
const menuOf = (name: string) => screen.getByRole("button", { name: `Actions for ${name}` });

/** Lets a closing dialog give the keyboard back, which it does a frame later. */
const settle = () => act(() => new Promise((resolve) => { setTimeout(resolve, 50); }));

type Shape = "section rows" | "grid rows";

/** Rows whose "⋯" opens a dialog the page draws, which takes the row away; the dialog closes before or after the row leaves. */
function Owners({ closes = "after", names = OWNERS, shape }: { closes?: "after" | "before"; names?: readonly string[]; shape: Shape }) {
  const [owners, setOwners] = useState(names);
  const [removing, setRemoving] = useState<string | null>(null);
  const menu = (name: string) => <RowActionsMenu actions={[actionOf.opens({ label: "Remove", opens: () => setRemoving(name) })]} label={`Actions for ${name}`} />;
  const takeAway = () => setOwners((all) => all.filter((name) => name !== removing));
  const close = () => setRemoving(null);
  return (
    <MemoryRouter>
      {shape === "section rows" ? (
        <SectionRows>{owners.map((name) => <SectionRow aside={menu(name)} key={name} name={name} />)}</SectionRows>
      ) : (
        <DataGrid
          columns={[{ accessorKey: "name", header: "Name", meta: { type: { kind: "text" } } }]}
          data={owners.map((name) => ({ name }))}
          emptyMessage="No owners."
          getRowId={({ name }) => name}
          rowActions={({ name }) => menu(name)}
          rowNoun="page.shared.gridRowContest"
        />
      )}
      <button onClick={() => setOwners((all) => [...all].reverse())} type="button">Reverse</button>
      <ConfirmDialog
        confirmLabel="Remove owner"
        onCancel={close}
        onConfirm={() => {
          if (closes === "after") {
            takeAway();
            setTimeout(close, 10);
          } else {
            close();
            setTimeout(takeAway, 60);
          }
        }}
        onOpenChange={close}
        open={removing !== null}
        title="Remove this owner?"
      />
    </MemoryRouter>
  );
}

async function removeOwner(name: string) {
  const user = userEvent.setup();
  menuOf(name).focus();
  await user.keyboard("{Enter}");
  await user.keyboard("{Enter}");
  (await screen.findByRole("button", { name: "Remove owner" })).focus();
  await user.keyboard("{Enter}");
  await waitFor(() => expect(screen.queryByRole("button", { name: `Actions for ${name}`, hidden: true })).not.toBeInTheDocument());
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  await settle();
}

describe.each<Shape>(["section rows", "grid rows"])("the keyboard's place when a dialog the page draws takes a row away, in %s", (shape) => {
  it.each([
    ["Ann", "Bo"],
    ["Cy", "Bo"],
  ])("once %s has gone it is the menu of %s, the nearest row left", async (gone, nearest) => {
    render(<Owners shape={shape} />);

    await removeOwner(gone);

    expect(menuOf(nearest)).toHaveFocus();
  });

  it("is the nearest row's menu when the dialog closed before the row left", async () => {
    render(<Owners closes="before" shape={shape} />);

    await removeOwner("Ann");

    expect(menuOf("Bo")).toHaveFocus();
  });

  it("stays with the same row when the rows change order", () => {
    render(<Owners shape={shape} />);
    menuOf("Ann").focus();

    fireEvent.click(screen.getByRole("button", { name: "Reverse" }));

    expect(screen.getAllByRole("button", { name: /^Actions for/ }).map((button) => button.getAttribute("aria-label"))).toEqual(["Actions for Cy", "Actions for Bo", "Actions for Ann"]);
    expect(menuOf("Ann")).toHaveFocus();
  });
});

describe("the keyboard's place when section rows lose a row", () => {
  const rows = (names: readonly string[]) => (
    <MemoryRouter>
      <input aria-label="Elsewhere" />
      <SectionRows>{names.map((name) => <SectionRow aside={<button type="button">{`Remove ${name}`}</button>} key={name} name={name} />)}</SectionRows>
    </MemoryRouter>
  );

  it("is the next row's own button when the rows have no menu", () => {
    const { rerender } = render(rows(OWNERS));
    screen.getByRole("button", { name: "Remove Bo" }).focus();

    rerender(rows(["Ann", "Cy"]));

    expect(screen.getByRole("button", { name: "Remove Cy" })).toHaveFocus();
  });

  it("is left alone when the person had moved on before the row left", () => {
    const { rerender } = render(rows(OWNERS));
    screen.getByRole("button", { name: "Remove Bo" }).focus();
    screen.getByRole("textbox", { name: "Elsewhere" }).focus();

    rerender(rows(["Ann", "Cy"]));
    expect(screen.getByRole("textbox", { name: "Elsewhere" })).toHaveFocus();

    screen.getByRole("textbox", { name: "Elsewhere" }).blur();
    rerender(rows(["Ann"]));
    expect(document.body).toHaveFocus();
  });

  it("goes past a neighbour that left at the same moment", () => {
    const { rerender } = render(rows(OWNERS));
    screen.getByRole("button", { name: "Remove Ann" }).focus();

    rerender(rows(["Cy"]));

    expect(screen.getByRole("button", { name: "Remove Cy" })).toHaveFocus();
  });

  it("goes past a button that is off to one that can be used", () => {
    const withEdit = (names: readonly string[]) => (
      <MemoryRouter>
        <SectionRows>
          {names.map((name) => (
            <SectionRow aside={<><button disabled type="button">{`Edit ${name}`}</button><button type="button">{`Remove ${name}`}</button></>} key={name} name={name} />
          ))}
        </SectionRows>
      </MemoryRouter>
    );
    const { rerender } = render(withEdit(OWNERS));
    screen.getByRole("button", { name: "Remove Ann" }).focus();

    rerender(withEdit(["Bo", "Cy"]));

    expect(screen.getByRole("button", { name: "Remove Bo" })).toHaveFocus();
  });

  it("stays on a row's link, not its menu, when the rows are read again or another row leaves", () => {
    const withLink = (names: readonly string[]) => (
      <MemoryRouter>
        <SectionRows>
          {names.map((name) => (
            <SectionRow aside={<><a href={`/${name}`}>{`Open ${name}`}</a><RowActionsMenu actions={[actionOf.opens({ label: "Remove", opens: () => undefined })]} label={`Actions for ${name}`} /></>} key={name} name={name} />
          ))}
        </SectionRows>
      </MemoryRouter>
    );
    const { rerender } = render(withLink(OWNERS));
    screen.getByRole("link", { name: "Open Bo" }).focus();

    rerender(withLink(OWNERS));
    expect(screen.getByRole("link", { name: "Open Bo" })).toHaveFocus();

    rerender(withLink(["Bo", "Cy"]));
    expect(screen.getByRole("link", { name: "Open Bo" })).toHaveFocus();
  });
});
