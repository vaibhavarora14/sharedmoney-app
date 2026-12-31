/**
 * Local clean-up after the server confirms an account deletion: wipe local
 * budget alert state synchronously first, then clear cached data and sign out.
 */
export async function finishDeletedAccountSession(dependencies: {
  wipeLocalAlerts: () => void;
  clearQueries: () => void;
  signOut: () => Promise<unknown>;
}): Promise<void> {
  try {
    dependencies.wipeLocalAlerts();
  } catch {
    // The wipe never blocks sign-out.
  }
  dependencies.clearQueries();
  await dependencies.signOut().catch(() => undefined);
}
