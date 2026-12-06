import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from "react";

type ApiResource<T> = {
  data: T;
  error: string;
  loading: boolean;
  refetch: () => Promise<void>;
  setData: (value: T) => void;
};

export class ApiHttpError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export async function apiJson<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const response = await fetch(path, {
    ...init,
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      ...init.headers,
    },
  });

  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { error?: unknown } | null;
    const message =
      typeof payload?.error === "string"
        ? payload.error
        : "Requête impossible.";
    throw new ApiHttpError(message, response.status);
  }

  return response.json().catch(() => {
    throw new Error("Réponse du serveur invalide.");
  }) as Promise<T>;
}

type CacheEntry = {
  data: unknown;
  error: string;
  loading: boolean;
};

// Une instance par compte garde les réponses en mémoire pendant la navigation.
// Une requête inachevée garde une référence à son cache d'origine.
function createApiCache() {
  const entries = new Map<string, CacheEntry>();
  const inflight = new Map<string, Promise<void>>();
  const listeners = new Map<string, Set<() => void>>();

  function write(path: string, entry: CacheEntry): void {
    const current = entries.get(path);
    if (
      current?.data === entry.data &&
      current?.error === entry.error &&
      current?.loading === entry.loading
    ) {
      return;
    }

    entries.set(path, entry);
    listeners.get(path)?.forEach((listener) => listener());
  }

  function subscribe(path: string, listener: () => void): () => void {
    const subscribers = listeners.get(path) ?? new Set<() => void>();
    subscribers.add(listener);
    listeners.set(path, subscribers);

    return () => {
      subscribers.delete(listener);
      if (subscribers.size === 0) {
        listeners.delete(path);
      }
    };
  }

  function revalidate(path: string): Promise<void> {
    const pending = inflight.get(path);
    if (pending) {
      return pending;
    }

    const data = entries.get(path)?.data;
    write(path, { data, error: "", loading: data === undefined });

    const request = apiJson<unknown>(path)
      .then((response) => {
        if (inflight.get(path) !== request) {
          return;
        }
        const previous = entries.get(path)?.data;
        const unchanged = JSON.stringify(previous) === JSON.stringify(response);
        write(path, { data: unchanged ? previous : response, error: "", loading: false });
      })
      .catch((reason) => {
        if (inflight.get(path) !== request) {
          return;
        }
        write(path, {
          data: entries.get(path)?.data,
          error: reason instanceof Error ? reason.message : "Requête impossible.",
          loading: false,
        });
      })
      .finally(() => {
        if (inflight.get(path) === request) {
          inflight.delete(path);
        }
      });

    inflight.set(path, request);
    return request;
  }

  function setData(path: string, data: unknown): void {
    // Une lecture lancée avant la mutation ne doit pas écraser sa réponse.
    inflight.delete(path);
    write(path, { data, error: "", loading: false });
  }

  return { read: (path: string) => entries.get(path), revalidate, subscribe, setData };
}

const ApiCacheContext = createContext<ReturnType<typeof createApiCache> | null>(null);

export function ApiCacheProvider({ children, userId }: { children: ReactNode; userId?: string }) {
  const cache = useMemo(() => createApiCache(), [userId]);

  useEffect(() => {
    try {
      window.localStorage.removeItem("smotu:cache:/api/profile");
    } catch {
      // Le stockage peut être indisponible.
    }
  }, []);

  return createElement(ApiCacheContext.Provider, { value: cache }, children);
}

function useApiCache() {
  const cache = useContext(ApiCacheContext);
  if (!cache) {
    throw new Error("ApiCacheProvider is required");
  }

  return cache;
}

export function usePrefetchResource() {
  return useApiCache().revalidate;
}

export function useApiResource<T>(
  path: string,
  enabled: boolean,
  fallback: T,
): ApiResource<T> {
  const cache = useApiCache();
  const subscribe = useCallback(
    (listener: () => void) => enabled ? cache.subscribe(path, listener) : () => {},
    [cache, enabled, path],
  );
  const read = useCallback(() => enabled ? cache.read(path) : undefined, [cache, enabled, path]);
  const snapshot = useSyncExternalStore(subscribe, read);

  useEffect(() => {
    if (enabled) {
      void cache.revalidate(path);
    }
  }, [cache, enabled, path]);

  const refetch = useCallback(async () => {
    if (enabled) {
      await cache.revalidate(path);
    }
  }, [cache, enabled, path]);

  const setData = useCallback(
    (value: T) => cache.setData(path, value),
    [cache, path],
  );

  return {
    data: snapshot?.data === undefined ? fallback : snapshot.data as T,
    error: snapshot?.error ?? "",
    loading: snapshot?.loading ?? enabled,
    refetch,
    setData,
  };
}
