/**
 * The vendor's own id for one of its events (a PGA TOUR tournament, a Formula 1 weekend), as our
 * event holds it (#2338): a positive whole number. Nothing is built around it (10h.3b, #2182): the
 * event's league is its feed scope's, so an id is read only by its own league's reader.
 */

const VENDOR_EVENT_ID_PATTERN = /^[1-9]\d{0,9}$/;

/** The vendor event an id names, or null when the id is not one of the vendor's. */
export function vendorEventIdOf(eventId: string): number | null {
  return VENDOR_EVENT_ID_PATTERN.test(eventId) ? Number(eventId) : null;
}
