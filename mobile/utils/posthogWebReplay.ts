/** Native platform stub; Metro selects the .web implementation for browsers. */
export function syncWebReplayIdentity(
  _distinctId: string,
  _isIdentified: boolean,
): void {}

export function setWebReplayActive(_active: boolean): void {}

export function aliasWebReplayUser(_previousUserId: string): void {}
