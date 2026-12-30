import { useCallback, useSyncExternalStore } from "react";
import { foldStore } from "../collapse.ts";

function subscribe(listener: () => void): () => void {
  return foldStore().subscribe(listener);
}

function getSnapshot(): number {
  return foldStore().version;
}

/** Re-render the caller whenever any stored fold value changes. */
export function useFoldVersion(): number {
  return useSyncExternalStore(subscribe, getSnapshot);
}

/**
 * `[open, setOpen]` for one `(sessionId, foldKey)` pair. `fallback` is the
 * default while the key is unset; the first change is persisted by the store.
 */
export function useFoldValue(
  sessionId: string,
  key: string,
  fallback: boolean,
): [boolean, (open: boolean) => void] {
  useFoldVersion();
  const stored = foldStore().get(sessionId, key);
  const open = stored === undefined ? fallback : stored;
  const setOpen = useCallback(
    (next: boolean) => {
      foldStore().set(sessionId, key, next);
    },
    [sessionId, key],
  );
  return [open, setOpen];
}
