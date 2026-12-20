import axios, { AxiosError, InternalAxiosRequestConfig } from "axios";
import { apiCache } from "./apiCache";

export { apiCache };

export const ACCESS_TOKEN_KEY = "access_token";
export const REFRESH_TOKEN_KEY = "refresh_token";

export const ACCESS_TOKEN_KEYS = ["access_token", "token", "el_access_token", "accessToken", "el_admin_token", "auth_token"];
export const REFRESH_TOKEN_KEYS = ["refresh_token", "el_refresh_token", "refreshToken"];

export function getExplicitToken(): string | null {
  if (typeof window === "undefined" || !window.localStorage) return null;
  for (const key of ACCESS_TOKEN_KEYS) {
    const val = localStorage.getItem(key);
    if (val && typeof val === "string" && val.trim() && val !== "undefined" && val !== "null") {
      return val.trim();
    }
  }
  return null;
}

export const tokenStorage = {
  getAccess: (): string | null => getExplicitToken(),
  getRefresh: (): string | null => {
    if (typeof window === "undefined" || !window.localStorage) return null;
    for (const key of REFRESH_TOKEN_KEYS) {
      const val = localStorage.getItem(key);
      if (val && typeof val === "string" && val.trim() && val !== "undefined" && val !== "null") {
        return val.trim();
      }
    }
    return null;
  },
  getTokens: () => ({
    access_token: getExplicitToken(),
    token: getExplicitToken(),
    refresh_token: tokenStorage.getRefresh(),
    refreshToken: tokenStorage.getRefresh(),
  }),
  setTokens: (access: string, refresh?: string | null) => {
    if (access) {
      const clean = access.trim();
      for (const key of ACCESS_TOKEN_KEYS) {
        localStorage.setItem(key, clean);
      }
      api.defaults.headers.common["Authorization"] = `Bearer ${clean}`;
    }
    if (refresh) {
      const cleanRef = refresh.trim();
      for (const key of REFRESH_TOKEN_KEYS) {
        localStorage.setItem(key, cleanRef);
      }
    }
  },
  setAccess: (access: string) => {
    if (access) {
      const clean = access.trim();
      for (const key of ACCESS_TOKEN_KEYS) {
        localStorage.setItem(key, clean);
      }
      api.defaults.headers.common["Authorization"] = `Bearer ${clean}`;
    }
  },
  clear: () => {
    for (const key of [...ACCESS_TOKEN_KEYS, ...REFRESH_TOKEN_KEYS, "el_admin_auth", "el_admin_token"]) {
      localStorage.removeItem(key);
    }
    delete api.defaults.headers.common["Authorization"];
    apiCache.invalidate();
  },
};

function resolveApiBaseUrl(): { rawUrl: string; baseUrl: string } {
  const isLocalHost =
    typeof window !== "undefined" &&
    (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1");
  const defaultFallback = isLocalHost
    ? "http://127.0.0.1:8000"
    : "https://englishlifesupport-4ojx.onrender.com";

  const envUrl = (
    import.meta.env?.VITE_API_BASE_URL ||
    import.meta.env?.VITE_API_URL ||
    defaultFallback
  ).trim().replace(/\/+$/, "");

  let baseUrl: string;
  let rawUrl: string;

  if (envUrl.endsWith("/api/v1")) {
    baseUrl = envUrl;
    rawUrl = envUrl.replace(/\/api\/v1$/, "");
  } else if (envUrl.endsWith("/api")) {
    baseUrl = `${envUrl}/v1`;
    rawUrl = envUrl.replace(/\/api$/, "");
  } else {
    baseUrl = `${envUrl}/api/v1`;
    rawUrl = envUrl;
  }

  return { rawUrl, baseUrl };
}

const { rawUrl: RESOLVED_RAW_URL, baseUrl: RESOLVED_API_BASE_URL } = resolveApiBaseUrl();

export const API_URL = RESOLVED_RAW_URL;
export const RAW_API_URL = RESOLVED_RAW_URL;
export const API_BASE_URL = RESOLVED_API_BASE_URL;

export const api = axios.create({
  baseURL: API_BASE_URL,
  headers: { "Content-Type": "application/json", ...(tokenStorage.getAccess() ? { Authorization: `Bearer ${tokenStorage.getAccess()}` } : {}) },
  timeout: 25000,
});

api.interceptors.request.use((config) => {
  // Guarantee that baseURL is always set to API_BASE_URL for relative requests
  if (!config.baseURL || config.baseURL === "/") {
    config.baseURL = API_BASE_URL;
  }

  // Normalize absolute URLs that point to /login on the server root
  if (config.url && (config.url.startsWith("http://") || config.url.startsWith("https://"))) {
    try {
      const parsed = new URL(config.url);
      if (parsed.pathname === "/login") {
        parsed.pathname = "/api/v1/auth/login";
        config.url = parsed.toString();
      } else if (parsed.pathname === "/api/login") {
        parsed.pathname = "/api/v1/auth/login";
        config.url = parsed.toString();
      }
    } catch {
      // ignore URL parsing errors for non-standard schemes
    }
  }

  // Normalize login/register endpoints so they correctly target /auth/login rather than root /login
  if (config.url) {
    if (
      config.url === "/login" ||
      config.url === "login" ||
      config.url === "/api/v1/login" ||
      config.url === "/api/login"
    ) {
      config.url = "/auth/login";
    } else if (
      config.url.endsWith("/login") &&
      !config.url.endsWith("/auth/login") &&
      !config.url.includes("/admin/login")
    ) {
      config.url = config.url.replace(/\/login$/, "/auth/login");
    }

    if (
      config.url === "/register" ||
      config.url === "register" ||
      config.url === "/api/v1/register" ||
      config.url === "/api/register"
    ) {
      config.url = "/auth/register";
    }
  }

  // Ensure token is attached for all non-public routes (or explicitly for /auth/me)
  const rawUrl = config.url ? config.url.split("?")[0].replace(/\/+$/, "") : "";
  const isPublicAuthRoute = (
    rawUrl.endsWith("/auth/login") ||
    rawUrl.endsWith("/login") ||
    rawUrl.endsWith("/auth/register") ||
    rawUrl.endsWith("/register") ||
    rawUrl.endsWith("/auth/groups/public") ||
    rawUrl.endsWith("/groups/public")
  );
  const isMeEndpoint = rawUrl.endsWith("/auth/me") || rawUrl.endsWith("/me");
  const token = (!isPublicAuthRoute || isMeEndpoint) ? getExplicitToken() : null;
  if (token) {
    if (!config.headers) config.headers = {} as any;
    const bearer = `Bearer ${token}`;
    if (typeof (config.headers as any).set === "function") {
      (config.headers as any).set("Authorization", bearer);
    }
    config.headers.Authorization = bearer;
    config.headers["Authorization"] = bearer;
    (config.headers as any)["authorization"] = bearer;
  }
  // Normalize URL to prevent duplicate /api/v1 or /api prefixes with baseURL
  if (config.url) {
    if (config.url.startsWith("/api/v1/")) {
      config.url = config.url.slice(7);
    } else if (config.url === "/api/v1") {
      config.url = "";
    } else if (config.url.startsWith("/api/")) {
      config.url = config.url.slice(4);
    } else if (config.url === "/api") {
      config.url = "";
    }
  }
  // Existing Content-Type handling unchanged
  if (typeof FormData !== "undefined" && config.data instanceof FormData && config.headers) {
    if (typeof config.headers.delete === "function") {
      config.headers.delete("Content-Type");
    } else {
      delete (config.headers as Record<string, unknown>)["Content-Type"];
    }
  }
  return config;
});

export function getFileUrl(path: string | null | undefined): string {
  if (!path) return "";
  if (path.startsWith("http://") || path.startsWith("https://")) return path;
  if (path.startsWith("blob:") || path.startsWith("data:")) return path;

  let cleanPath = path;
  if (cleanPath.startsWith("/api/v1/")) {
    // Already prefixed with /api/v1
  } else if (cleanPath.startsWith("/api/")) {
    cleanPath = `/api/v1${cleanPath.slice(4)}`;
  } else if (cleanPath.startsWith("/submissions/") || cleanPath.startsWith("/assignments/") || cleanPath.startsWith("/users/")) {
    cleanPath = `/api/v1${cleanPath}`;
  } else if (
    !cleanPath.startsWith("/media/") &&
    !cleanPath.startsWith("/static/") &&
    !cleanPath.startsWith("/uploads/")
  ) {
    cleanPath = cleanPath.startsWith("/") ? `/api/v1${cleanPath}` : `/api/v1/${cleanPath}`;
  }

  if (RAW_API_URL && RAW_API_URL.startsWith("http")) {
    const origin = new URL(RAW_API_URL).origin;
    return `${origin}${cleanPath.startsWith("/") ? "" : "/"}${cleanPath}`;
  }
  return cleanPath;
}

export function getAuthenticatedImageUrl(url: string | null | undefined): string {
  if (!url) return "";
  if (url.startsWith("blob:") || url.startsWith("data:")) return url;

  if (url.startsWith("http://") || url.startsWith("https://")) {
    if (RAW_API_URL && RAW_API_URL.startsWith("http")) {
      try {
        const backendOrigin = new URL(RAW_API_URL).origin;
        if (!url.startsWith(backendOrigin)) {
          return url;
        }
      } catch {}
    } else {
      try {
        const parsed = new URL(url);
        if (parsed.origin !== window.location.origin) {
          return url;
        }
      } catch {}
    }
  }

  const token = tokenStorage.getAccess();
  let fullUrl = getFileUrl(url);
  const needsNoRedirect =
    (fullUrl.includes("/images/") || fullUrl.includes("/files/") || fullUrl.includes("/file")) &&
    !fullUrl.includes("redirect=");
  if (needsNoRedirect) {
    const sep = fullUrl.includes("?") ? "&" : "?";
    fullUrl = `${fullUrl}${sep}redirect=false`;
  }
  if (!token) return fullUrl;
  if (fullUrl.includes("token=")) return fullUrl;
  const separator = fullUrl.includes("?") ? "&" : "?";
  return `${fullUrl}${separator}token=${encodeURIComponent(token)}`;
}

function toApiPath(fileUrl: string): string {
  if (!fileUrl) return "";
  try {
    if (fileUrl.startsWith("http://") || fileUrl.startsWith("https://")) {
      const parsed = new URL(fileUrl);
      fileUrl = parsed.pathname;
    }
  } catch {}
  if (fileUrl.startsWith("/api/v1/")) return fileUrl.slice(7);
  if (fileUrl.startsWith("/api/")) return fileUrl.slice(4);
  if (fileUrl.startsWith("/")) return fileUrl;
  return `/${fileUrl}`;
}

export async function downloadAuthenticatedFile(fileUrl: string, filename?: string) {
  const path = toApiPath(fileUrl);
  const response = await api.get<Blob>(path, { responseType: "blob" });

  if (response.data.type?.includes("application/json")) {
    const text = await response.data.text();
    try {
      const err = JSON.parse(text);
      throw new Error(err?.detail || err?.message || "Failed to download file");
    } catch (e: any) {
      throw new Error(e?.message || "Failed to download file");
    }
  }

  let downloadFilename = filename;
  const disposition = response.headers?.["content-disposition"] || response.headers?.["Content-Disposition"];
  if (!downloadFilename && disposition) {
    const match = String(disposition).match(/filename[^;=\n]*=((['"]).*?\2|[^;\n]*)/);
    if (match && match[1]) {
      downloadFilename = match[1].replace(/['"]/g, "");
    }
  }

  const objectUrl = URL.createObjectURL(response.data);
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = downloadFilename || "download";
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
}

// Concurrency queue (max 4 simultaneous media blob fetches) to prevent DB/connection-pool exhaustion
const MAX_CONCURRENT_BLOB_FETCHES = 4;
let activeBlobFetches = 0;
const blobFetchQueue: Array<() => void> = [];

function acquireBlobSlot(): Promise<void> {
  if (activeBlobFetches < MAX_CONCURRENT_BLOB_FETCHES) {
    activeBlobFetches++;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    blobFetchQueue.push(() => {
      activeBlobFetches++;
      resolve();
    });
  });
}

function releaseBlobSlot(): void {
  activeBlobFetches = Math.max(0, activeBlobFetches - 1);
  const next = blobFetchQueue.shift();
  if (next) next();
}

export async function fetchAuthenticatedBlobUrl(fileUrl: string): Promise<string> {
  if (!fileUrl) throw new Error("Empty file URL");
  if (fileUrl.startsWith("blob:") || fileUrl.startsWith("data:")) return fileUrl;

  await acquireBlobSlot();
  try {
    // If it's an external URL (e.g. presigned S3 / B2 URL), fetch directly without adding /api or bearer token
    if (fileUrl.startsWith("http://") || fileUrl.startsWith("https://")) {
      let isOurBackend = false;
      if (RAW_API_URL && RAW_API_URL.startsWith("http")) {
        try {
          isOurBackend = fileUrl.startsWith(new URL(RAW_API_URL).origin);
        } catch {}
      }
      if (!isOurBackend) {
        try {
          const resp = await axios.get<Blob>(fileUrl, { responseType: "blob" });
          return URL.createObjectURL(resp.data);
        } catch {
          // Direct browser can render external presigned media tag without CORS fetch
          return fileUrl;
        }
      }
    }

    const path = toApiPath(fileUrl);
    // For submission / assignment image & file endpoints, pass redirect=false to stream bytes directly from backend
    const sep = path.includes("?") ? "&" : "?";
    const needsNoRedirect = (path.includes("/images/") || path.includes("/files/") || path.includes("/file")) && !path.includes("redirect=");
    const finalPath = needsNoRedirect ? `${path}${sep}redirect=false` : path;

    const { data, headers } = await api.get<Blob>(finalPath, { responseType: "blob", timeout: 45000 });
    if (data instanceof Blob && data.type?.includes("application/json")) {
      const text = await data.text();
      try {
        const err = JSON.parse(text);
        throw new Error(err?.detail || err?.message || "Failed to load media file");
      } catch (e: any) {
        throw new Error(e?.message || "Failed to load media file");
      }
    }
    let blob = data;
    const rawContentType = headers?.["content-type"] || headers?.["Content-Type"] || blob.type;
    const contentType = typeof rawContentType === "string" ? rawContentType : "";
    if (!blob.type || blob.type === "application/octet-stream" || !blob.type.includes("/")) {
      let deducedType = contentType && contentType !== "application/octet-stream" ? contentType : "";
      const disp = typeof headers?.["content-disposition"] === "string" ? headers["content-disposition"] : "";
      const lower = (fileUrl + " " + disp).toLowerCase();
      if (!deducedType) {
        if (lower.includes(".pdf")) deducedType = "application/pdf";
        else if (lower.includes(".jpg") || lower.includes(".jpeg") || lower.includes(".jfif")) deducedType = "image/jpeg";
        else if (lower.includes(".png")) deducedType = "image/png";
        else if (lower.includes(".webp")) deducedType = "image/webp";
        else if (lower.includes(".gif")) deducedType = "image/gif";
        else if (lower.includes(".svg")) deducedType = "image/svg+xml";
        else if (lower.includes(".bmp")) deducedType = "image/bmp";
        else if (lower.includes(".avif")) deducedType = "image/avif";
        else if (lower.includes(".m4a") || lower.includes(".mp4")) deducedType = "audio/mp4";
        else if (lower.includes(".webm")) deducedType = "audio/webm";
        else if (lower.includes(".mp3")) deducedType = "audio/mpeg";
        else if (lower.includes(".wav")) deducedType = "audio/wav";
        else if (lower.includes(".ogg") || lower.includes(".oga")) deducedType = "audio/ogg";
        else if (lower.includes("audio") || lower.includes("voice")) deducedType = "audio/webm";
      }
      if (deducedType) {
        blob = new Blob([data], { type: deducedType });
      }
    }
    return URL.createObjectURL(blob);
  } finally {
    releaseBlobSlot();
  }
}

let isRefreshing = false;
let refreshQueue: ((token: string | null) => void)[] = [];

function onRefreshed(token: string | null) {
  refreshQueue.forEach((callback) => callback(token));
  refreshQueue = [];
}

api.interceptors.response.use(
  (response) => {
    const method = response.config.method?.toUpperCase();
    if (method && ["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
      const url = response.config.url || "";
      if (url.includes("/assignments") || url.includes("/submissions")) {
        apiCache.invalidate("/assignments");
        apiCache.invalidate("/submissions");
        apiCache.invalidate("/groups");
        apiCache.invalidate("/dashboard");
      } else if (url.includes("/wordlists")) {
        apiCache.invalidate("/wordlists");
        apiCache.invalidate("/dashboard");
        apiCache.invalidate("/gamification");
      } else if (url.includes("/groups")) {
        apiCache.invalidate("/groups");
        apiCache.invalidate("/dashboard");
      } else if (url.includes("/students")) {
        apiCache.invalidate("/students");
        apiCache.invalidate("/groups");
        apiCache.invalidate("/dashboard");
      } else if (url.includes("/profile")) {
        apiCache.invalidate("/profile");
      } else if (url.includes("/feedback")) {
        apiCache.invalidate("/feedback");
      } else if (url.includes("/gamification")) {
        apiCache.invalidate("/gamification");
      } else {
        apiCache.invalidate(url);
      }
    }
    return response;
  },
  async (error: AxiosError) => {
    const originalRequest = error.config as (InternalAxiosRequestConfig & { _retry?: boolean }) | undefined;
    if (!originalRequest) {
      return Promise.reject(error);
    }

    // Skip retry for: non-401 errors, already-retried requests, or the
    // token-issuing endpoints themselves (login / logout / refresh).
    // NOTE: /auth/me IS a protected endpoint and must be retried with the
    // refresh token, so we do NOT skip it here.
    const skipUrl = originalRequest.url ?? "";
    const isTokenEndpoint = (
      skipUrl.endsWith("/auth/login") ||
      skipUrl.endsWith("/login") ||
      skipUrl.endsWith("/auth/logout") ||
      skipUrl.endsWith("/logout") ||
      skipUrl.endsWith("/auth/refresh") ||
      skipUrl.endsWith("/auth/register") ||
      skipUrl.endsWith("/register")
    );
    // Silent 1-time auto-retry for idempotent GET requests on transient cold-start timeouts / 502-504 (never on 429 or auth endpoints)
    const isGetReq = (originalRequest.method || "get").toLowerCase() === "get";
    const statusCode = error.response?.status;
    const isTransientErr =
      statusCode !== 429 &&
      (error.code === "ECONNABORTED" ||
        statusCode === 502 ||
        statusCode === 503 ||
        statusCode === 504);
    if (isGetReq && !isTokenEndpoint && isTransientErr && !(originalRequest as any)._getRetried) {
      (originalRequest as any)._getRetried = true;
      await new Promise((r) => setTimeout(r, 1500));
      return api(originalRequest);
    }

    if (error.response?.status !== 401 || originalRequest._retry || isTokenEndpoint) {
      return Promise.reject(error);
    }

    const refreshToken = tokenStorage.getRefresh();
    if (!refreshToken) {
      tokenStorage.clear();
      window.location.href = "/login";
      return Promise.reject(error);
    }

    originalRequest._retry = true;

    if (isRefreshing) {
      return new Promise((resolve, reject) => {
        refreshQueue.push((newToken) => {
          if (newToken && originalRequest.headers) {
            originalRequest.headers.Authorization = `Bearer ${newToken}`;
            resolve(api(originalRequest));
          } else {
            reject(error);
          }
        });
      });
    }

    isRefreshing = true;
    try {
      const { data } = await axios.post(`${API_BASE_URL}/auth/refresh`, { refresh_token: refreshToken });
      const newAccess = data.access_token || data.token;
      tokenStorage.setAccess(newAccess);
      onRefreshed(newAccess);
      isRefreshing = false;
      if (originalRequest.headers) {
        if (typeof (originalRequest.headers as any).set === "function") {
          (originalRequest.headers as any).set("Authorization", `Bearer ${newAccess}`);
        }
        originalRequest.headers.Authorization = `Bearer ${newAccess}`;
        originalRequest.headers["Authorization"] = `Bearer ${newAccess}`;
      }
      return api(originalRequest);
    } catch (refreshError) {
      isRefreshing = false;
      onRefreshed(null);
      tokenStorage.clear();
      window.location.href = "/login";
      return Promise.reject(refreshError);
    }
  }
);
