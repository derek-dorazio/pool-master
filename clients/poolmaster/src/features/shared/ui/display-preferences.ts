/**
 * The member's date display preferences (#1041), provided once by `AuthProvider` from the
 * signed-in account. A visitor who isn't signed in sees the browser's own zone and locale.
 */
import { createContext, useContext } from "react";
import { browserDisplayPreferences, type DisplayPreferences } from "./date-time-format";

export const DisplayPreferencesContext = createContext<DisplayPreferences>(browserDisplayPreferences());

export function useDisplayPreferences(): DisplayPreferences {
  return useContext(DisplayPreferencesContext);
}
