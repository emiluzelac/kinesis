import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentProps } from 'react';
import { matchPage, routes, type Page } from '../routes';

export function PageLink({
  page,
  navigate,
  ...props
}: Omit<ComponentProps<'a'>, 'href' | 'onClick'> & {
  page: Page;
  navigate: (page: Page) => void;
}) {
  return (
    <a
      {...props}
      href={routes[page].path}
      onClick={(event) => {
        if (
          event.button !== 0 ||
          event.defaultPrevented ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey
        )
          return;
        event.preventDefault();
        navigate(page);
      }}
    />
  );
}

export interface Selection {
  assetId?: string | null;
  observationId?: string | null;
  runId?: string | null;
  revisionId?: string;
  timeUs?: number;
}

export function usePage(
  selection: Selection,
  ready: boolean,
  onHistory: (entry: Selection) => void,
  beforeLeave: () => boolean | Promise<boolean>,
) {
  const [page, setPage] = useState<Page>(() => matchPage(location.pathname) ?? 'workspace');
  const current = useRef(page);
  const callbacks = useRef({ onHistory, beforeLeave, selection });
  const { assetId, observationId, runId, revisionId, timeUs } = selection;
  useLayoutEffect(() => {
    callbacks.current = { onHistory, beforeLeave, selection };
  });

  // Store record keys on the entry, never in the address. A slider drag can
  // produce hundreds of updates, so commit the playhead separately when it settles.
  useLayoutEffect(() => {
    if (!ready) return;
    history.replaceState(callbacks.current.selection, '');
  }, [ready, page, assetId, observationId, runId, revisionId]);
  useEffect(() => {
    if (!ready || timeUs === undefined || history.state?.timeUs === timeUs) return;
    const timer = window.setTimeout(() => {
      if (page === current.current) history.replaceState(callbacks.current.selection, '');
    }, 200);
    return () => clearTimeout(timer);
  }, [ready, page, timeUs]);

  useLayoutEffect(() => {
    document.title = routes[page].title + ' | Kinesis';
    window.scrollTo(0, 0);
    document.getElementById('main-content')?.focus({ preventScroll: true });
  }, [page]);

  const visit = useCallback((next: Page, replace = false) => {
    if (current.current === next) {
      window.scrollTo(0, 0);
      return;
    }
    if (replace) history.replaceState({}, '', routes[next].path);
    else {
      history.replaceState(callbacks.current.selection, '');
      history.pushState({}, '', routes[next].path);
    }
    current.current = next;
    setPage(next);
  }, []);

  useEffect(() => {
    const previous = history.scrollRestoration;
    history.scrollRestoration = 'manual';
    const onPop = (event: PopStateEvent) => {
      const next = matchPage(location.pathname);
      if (!next) return;
      const restore = () => {
        current.current = next;
        setPage(next);
        callbacks.current.onHistory(event.state ?? {});
      };
      const allowed = callbacks.current.beforeLeave();
      if (allowed === true) return restore();
      // A browser Back press already changed the address. Keep an unfinished
      // capture mounted at its own URL while the user decides whether to leave.
      history.pushState(callbacks.current.selection, '', routes[current.current].path);
      if (allowed !== false)
        void allowed.then((discard) => {
          if (discard) history.back();
        });
    };
    window.addEventListener('popstate', onPop);
    return () => {
      history.scrollRestoration = previous;
      window.removeEventListener('popstate', onPop);
    };
  }, []);
  return { page, visit };
}
