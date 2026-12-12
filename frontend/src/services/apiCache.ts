/**
 * Fast Client-Side API Cache with In-Flight Deduplication,
 * SessionStorage Persistence, and Stale-While-Revalidate (SWR).
 * Makes tab switching and returning to Dashboard/Assignments/Wordlists feel instant (0ms).
 */

interface CacheEntry<T> {
  data: T;
  timestamp: number;
  expiresAt: number;
}

const SESSION_PREFIX = "lms_swr_v2:";
const MAX_STALE_MS = 5 * 60_000; // 5 minutes stale window for instant SWR

class ApiMemoryCache {
  private cache = new Map<string, CacheEntry<any>>();
  private inflight = new Map<string, Promise<any>>();

  public makeKey(url: string, params?: Record<string, any>): string {
    if (!params || Object.keys(params).length === 0) {
      return url;
    }
    const cleanParams: Record<string, any> = {};
    for (const key of Object.keys(params).sort()) {
      const val = params[key];
      if (val !== undefined && val !== null) {
        cleanParams[key] = val;
      }
    }
    return `${url}?${JSON.stringify(cleanParams)}`;
  }

  private readSession<T>(key: string): CacheEntry<T> | null {
    if (typeof window === "undefined" || !window.sessionStorage) return null;
    try {
      const raw = sessionStorage.getItem(SESSION_PREFIX + key);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as CacheEntry<T>;
      if (!parsed || typeof parsed.timestamp !== "number") return null;
      if (Date.now() - parsed.timestamp > MAX_STALE_MS) {
        sessionStorage.removeItem(SESSION_PREFIX + key);
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  private writeSession<T>(key: string, entry: CacheEntry<T>): void {
    if (typeof window === "undefined" || !window.sessionStorage) return;
    try {
      const serialized = JSON.stringify(entry);
      if (serialized.length < 180_000) {
        sessionStorage.setItem(SESSION_PREFIX + key, serialized);
      }
    } catch {
      // ignore storage quota errors
    }
  }

  public get<T>(key: string): T | null {
    let entry = this.cache.get(key) as CacheEntry<T> | undefined;
    if (!entry) {
      const fromSession = this.readSession<T>(key);
      if (fromSession) {
        this.cache.set(key, fromSession);
        entry = fromSession;
      }
    }
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      return null;
    }
    return entry.data as T;
  }

  public getStale<T>(key: string): T | null {
    let entry = this.cache.get(key) as CacheEntry<T> | undefined;
    if (!entry) {
      const fromSession = this.readSession<T>(key);
      if (fromSession) {
        this.cache.set(key, fromSession);
        entry = fromSession;
      }
    }
    if (!entry) return null;
    if (Date.now() - entry.timestamp > MAX_STALE_MS) {
      this.cache.delete(key);
      return null;
    }
    return entry.data as T;
  }

  public set<T>(key: string, data: T, ttlMs: number = 120_000): void {
    const entry: CacheEntry<T> = {
      data,
      timestamp: Date.now(),
      expiresAt: Date.now() + ttlMs,
    };
    this.cache.set(key, entry);
    this.writeSession(key, entry);
  }

  public invalidate(pattern?: string | RegExp): void {
    if (!pattern) {
      this.cache.clear();
      if (typeof window !== "undefined" && window.sessionStorage) {
        try {
          for (let i = sessionStorage.length - 1; i >= 0; i--) {
            const k = sessionStorage.key(i);
            if (k && k.startsWith(SESSION_PREFIX)) {
              sessionStorage.removeItem(k);
            }
          }
        } catch {
          // ignore
        }
      }
      return;
    }
    for (const key of Array.from(this.cache.keys())) {
      if (typeof pattern === "string" ? key.includes(pattern) : pattern.test(key)) {
        this.cache.delete(key);
      }
    }
    if (typeof window !== "undefined" && window.sessionStorage) {
      try {
        for (let i = sessionStorage.length - 1; i >= 0; i--) {
          const fullKey = sessionStorage.key(i);
          if (!fullKey || !fullKey.startsWith(SESSION_PREFIX)) continue;
          const k = fullKey.slice(SESSION_PREFIX.length);
          if (typeof pattern === "string" ? k.includes(pattern) : pattern.test(k)) {
            sessionStorage.removeItem(fullKey);
          }
        }
      } catch {
        // ignore
      }
    }
  }

  public async fetch<T>(
    key: string,
    fetcher: () => Promise<T>,
    options?: { ttlMs?: number; forceRefresh?: boolean; cachePredicate?: (data: T) => boolean }
  ): Promise<T> {
    const ttl = options?.ttlMs ?? 120_000;

    if (!options?.forceRefresh) {
      const fresh = this.get<T>(key);
      if (fresh !== null) {
        return fresh;
      }

      // Stale-while-revalidate: return recent cached data immediately and refresh silently in background
      const stale = this.getStale<T>(key);
      if (stale !== null) {
        if (!this.inflight.has(key)) {
          const bg = fetcher()
            .then((data) => {
              if (!options?.cachePredicate || options.cachePredicate(data)) {
                this.set(key, data, ttl);
              }
              this.inflight.delete(key);
              return data;
            })
            .catch(() => {
              this.inflight.delete(key);
            });
          this.inflight.set(key, bg);
        }
        return stale;
      }
    }

    if (this.inflight.has(key)) {
      return this.inflight.get(key)! as Promise<T>;
    }

    const promise = fetcher()
      .then((data) => {
        if (!options?.cachePredicate || options.cachePredicate(data)) {
          this.set(key, data, ttl);
        }
        this.inflight.delete(key);
        return data;
      })
      .catch((err) => {
        this.inflight.delete(key);
        throw err;
      });

    this.inflight.set(key, promise);
    return promise;
  }
}

export const apiCache = new ApiMemoryCache();
