/** Read-only destination that home-screen widgets open through the `t3app` scheme. */
export type AppLink = { name: 'Stats' };

/** Any app can send a link, so anything unknown is ignored instead of guessed. */
export function parseAppLink(url: string | null | undefined): AppLink | null {
  return url === 't3app://stats' ? { name: 'Stats' } : null;
}
