// Paths identify screens only. Local file names, notes and identities never go in a URL.
export const routes = {
  workspace: { path: '/workspace/', title: 'Workspace' },
  start: { path: '/new-session/', title: 'New session' },
  camera: { path: '/live-camera/', title: 'Live camera' },
  reports: { path: '/session-review/', title: 'Session review' },
  details: { path: '/session-review/details/', title: 'Review details' },
  comparison: { path: '/comparison/', title: 'Comparison' },
  validation: { path: '/validation/', title: 'Validation' },
  gates: { path: '/settings/', title: 'Settings' },
} as const;

export type Page = keyof typeof routes;
export const pages = Object.keys(routes) as Page[];

export function matchPage(pathname: string) {
  const path = pathname.replace(/\/index\.html$/, '/').replace(/\/?$/, '/');
  return pages.find((page) => routes[page].path === path);
}
