import { createContext, useContext } from "react";

/** True inside a grid's cell, where a date pads every part so the column lines up (#1838). Only `DataGrid` provides it, so a page cannot ask for that writing. */
export const LinedUpDates = createContext(false);

export function useLinedUpDates(): boolean {
  return useContext(LinedUpDates);
}
