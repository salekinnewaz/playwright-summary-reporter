import { useCallback, useEffect, useMemo, useState } from 'react';

/** The parsed hash: a path plus a query bag. */
export interface Route {
  path: string;
  query: Record<string, string>;
}

/** Parses `#/tests?status=failed` into a path and a query bag. */
export function parseHash(hash: string): Route {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  const [pathPart = '', queryPart = ''] = raw.split('?');
  const query: Record<string, string> = {};

  if (queryPart) {
    const params = new URLSearchParams(queryPart);

    for (const [key, value] of params.entries()) {
      query[key] = value;
    }
  }

  return { path: pathPart || '/overview', query };
}

/** Serialises a route back into a hash string. */
export function buildHash(route: Route): string {
  const params = new URLSearchParams();

  for (const [key, value] of Object.entries(route.query)) {
    if (value !== '') {
      params.set(key, value);
    }
  }

  const query = params.toString();

  return `#${route.path}${query ? `?${query}` : ''}`;
}

/**
 * Reads `window.location.hash` and re-renders on every change.
 *
 * The value is read synchronously during render rather than mirrored into
 * state, which is what keeps the sidebar's active highlight in lockstep with
 * the URL — a one-render lag is exactly what makes a nav feel broken.
 */
export function useRoute(): [Route, (next: Route | ((current: Route) => Route)) => void] {
  const [hash, setHash] = useState(() => window.location.hash);

  useEffect(() => {
    const onChange = (): void => setHash(window.location.hash);

    window.addEventListener('hashchange', onChange);
    window.addEventListener('popstate', onChange);

    return () => {
      window.removeEventListener('hashchange', onChange);
      window.removeEventListener('popstate', onChange);
    };
  }, []);

  const route = useMemo(() => parseHash(hash), [hash]);

  const update = useCallback((next: Route | ((current: Route) => Route)) => {
    const current = parseHash(window.location.hash);
    const resolved = typeof next === 'function' ? next(current) : next;

    window.location.hash = buildHash(resolved);
  }, []);

  return [route, update];
}

/**
 * Reads and writes a top-level `?key=value` on the document URL (not the hash).
 *
 * The hash is left untouched, so a view preference (`?theme=light`) survives
 * navigation between sections.
 */
export function useSearchParam(key: string, fallback: string): [string, (value: string) => void] {
  const read = useCallback(() => {
    const params = new URLSearchParams(window.location.search);

    return params.get(key) ?? fallback;
  }, [key, fallback]);

  const [value, setValue] = useState(read);

  useEffect(() => {
    setValue(read());
  }, [read]);

  const update = useCallback(
    (next: string) => {
      setValue(next);

      const url = new URL(window.location.href);

      url.searchParams.set(key, next);
      window.history.replaceState(null, '', url.toString());
    },
    [key],
  );

  return [value, update];
}

/** A `useState` backed by `localStorage`, degrading to memory when blocked. */
export function usePersistentState<T>(key: string, fallback: T): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = window.localStorage.getItem(key);

      return raw === null ? fallback : (JSON.parse(raw) as T);
    } catch {
      // `file://` in some browsers blocks localStorage — fall back to memory.
      return fallback;
    }
  });

  const update = useCallback(
    (next: T) => {
      setValue(next);

      try {
        window.localStorage.setItem(key, JSON.stringify(next));
      } catch {
        // Persisting a view is a convenience, never a requirement.
      }
    },
    [key],
  );

  return [value, update];
}

/** Tracks a media query. */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() =>
    typeof window.matchMedia === 'function' ? window.matchMedia(query).matches : false,
  );

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') {
      return;
    }

    const list = window.matchMedia(query);
    const onChange = (event: MediaQueryListEvent): void => setMatches(event.matches);

    setMatches(list.matches);
    list.addEventListener('change', onChange);

    return () => list.removeEventListener('change', onChange);
  }, [query]);

  return matches;
}

/** Everything Tab can reach inside a container, in document order. */
function focusableWithin(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, [tabindex]')].filter(
    (element) =>
      !element.hasAttribute('disabled') &&
      element.getAttribute('tabindex') !== '-1' &&
      element.getAttribute('aria-hidden') !== 'true' &&
      // `getClientRects` is empty for anything `display:none`, which is how a
      // closed panel hides — unlike `offsetParent`, it is also correct for
      // `position: fixed`.
      element.getClientRects().length > 0,
  );
}

/**
 * Makes a mounted dialog behave like one for a keyboard user.
 *
 * `aria-modal="true"` tells assistive tech the rest of the page is inert; it
 * does not make it inert. Without this the focus stays on the button that
 * opened the dialog, so Tab walks the page *behind* the overlay while the
 * announcement says "dialog". The hook does the three things `aria-modal` only
 * claims: move focus in, keep Tab inside, and hand focus back to the opener.
 *
 * Both callers mount only while open, so "on mount" is "on open".
 */
export function useDialogFocus(container: React.RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const element = container.current;

    if (!element) {
      return;
    }

    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    // Prefer a control the dialog marks; otherwise the first thing Tab would
    // have reached anyway.
    const explicit = element.querySelector<HTMLElement>('[data-autofocus]');
    const first = explicit ?? focusableWithin(element)[0] ?? element;

    first.focus();

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Tab') {
        return;
      }

      const focusable = focusableWithin(element);

      if (focusable.length === 0) {
        event.preventDefault();

        return;
      }

      const head = focusable[0] as HTMLElement;
      const tail = focusable[focusable.length - 1] as HTMLElement;
      const active = document.activeElement;

      if (event.shiftKey && (active === head || !element.contains(active))) {
        event.preventDefault();
        tail.focus();
      } else if (!event.shiftKey && active === tail) {
        event.preventDefault();
        head.focus();
      }
    };

    element.addEventListener('keydown', onKeyDown);

    return () => {
      element.removeEventListener('keydown', onKeyDown);
      // Restoring focus is what lets a keyboard user close a dialog and carry
      // on from where they were, instead of being dropped at the top of the
      // document.
      opener?.focus();
    };
  }, [container]);
}
