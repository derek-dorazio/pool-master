/** Addresses out of typed or pasted text: split on commas, semicolons, spaces and line ends. */
export function addressesIn(text: string): string[] {
  return text.split(/[\s,;]+/).filter((address) => address !== "");
}
