/** Messages from the popup to the service worker. */
export type Message = { type: 'sync' } | { type: 'dismissGap' };
