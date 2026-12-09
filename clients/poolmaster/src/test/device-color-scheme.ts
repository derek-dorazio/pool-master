/**
 * jsdom has no `matchMedia`. This stands in for the device's light or dark setting in tests:
 * `setDeviceDark` flips it and tells every listener, as a phone switching modes does. It also
 * answers `min-width` queries from the window's width, a phone's 390px unless `setDeviceWidth`
 * widens it, as a window resized does.
 */
/** A change listener as `addEventListener` or the older `addListener` takes it. */
type Listener = EventListenerOrEventListenerObject | ((this: MediaQueryList, event: MediaQueryListEvent) => unknown);

const PHONE_WIDTH = 390;

let deviceIsDark = false;
let deviceWidth = PHONE_WIDTH;
/** Each listener, with the query list it listens on, so it hears that list's own change. */
const listeners = new Map<Listener, MediaQueryList>();

function listen(list: MediaQueryList, listener: Listener | null) {
  if (listener !== null) listeners.set(listener, list);
}

function unlisten(listener: Listener | null) {
  if (listener !== null) listeners.delete(listener);
}

/** Tells every listener its list changed, with the change event a browser sends. */
function notifyListeners() {
  for (const [listener, list] of [...listeners]) {
    const event: MediaQueryListEvent = Object.assign(new Event('change'), { matches: list.matches, media: list.media });
    if (typeof listener === 'function') listener.call(list, event);
    else listener.handleEvent(event);
  }
}

function mediaQueryList(query: string): MediaQueryList {
  const isDarkQuery = query.includes('prefers-color-scheme: dark');
  const minWidth = /min-width:\s*(\d+)px/.exec(query)?.[1];
  const list: MediaQueryList = {
    get matches() {
      if (minWidth !== undefined) return deviceWidth >= Number(minWidth);
      return isDarkQuery && deviceIsDark;
    },
    media: query,
    onchange: null,
    addEventListener: (_type: string, listener: Listener | null) => listen(list, listener),
    removeEventListener: (_type: string, listener: Listener | null) => unlisten(listener),
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- MediaQueryList still declares it, and older Safari only has it.
    addListener: (listener: Listener | null) => listen(list, listener),
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- the pair of addListener above.
    removeListener: (listener: Listener | null) => unlisten(listener),
    dispatchEvent: () => true,
  };
  return list;
}

export function installDeviceColorScheme() {
  window.matchMedia = mediaQueryList;
}

export function setDeviceDark(dark: boolean) {
  deviceIsDark = dark;
  notifyListeners();
}

export function setDeviceWidth(width: number) {
  deviceWidth = width;
  notifyListeners();
}

export function deviceListenerCount() {
  return listeners.size;
}

export function resetDeviceColorScheme() {
  deviceIsDark = false;
  deviceWidth = PHONE_WIDTH;
  listeners.clear();
  delete document.documentElement.dataset['colorScheme'];
  window.localStorage.clear();
}
