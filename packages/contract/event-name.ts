/**
 * A week event's name as its parts (#2314): its league's name and its slot's week number, which
 * screens and emails word through the display strings (`eventNameLabel`, "NFL Week 5"). The API
 * never words it.
 */
export interface EventWeekName {
  readonly league: string;
  readonly weekNumber: number;
}

/**
 * An event's shown name as data (#2314): exactly one of its stored name, or a week event's parts.
 * Worked out once, by `eventNameOf`, from what the model holds.
 */
export type EventName =
  | { readonly name: string; readonly weekName: null }
  | { readonly name: null; readonly weekName: EventWeekName };

/**
 * An event's shown name as a read carries it (#2314), from `eventNameOf`: exactly one of the two
 * is set. Ports, DTOs and screens carry these two fields wherever they carry an event's name.
 */
export interface EventNameFields {
  readonly name: string | null;
  readonly weekName: EventWeekName | null;
}
