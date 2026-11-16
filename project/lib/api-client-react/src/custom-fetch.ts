export type CustomFetchOptions = RequestInit & {
  responseType?: "json" | "text" | "blob" | "auto";
};

export type ErrorType<T = unknown> = ApiError<T>;

export type BodyType<T> = T;

export type AuthTokenGetter = () => Promise<string | null> | string | null;

const NO_BODY_STATUS = new Set([204, 205, 304]);

const DEFAULT_JSON_ACCEPT = "application/json, application/problem+json";

// ---------------------------------------------------------------------------
// Module-level configuration
// ---------------------------------------------------------------------------

let _baseUrl: string | null = null;

let _authTokenGetter: AuthTokenGetter | null = null;

const ACCESS_TOKEN_KEY = "novamail-access";

const REFRESH_TOKEN_KEY = "novamail-refresh";

const USER_KEY = "novamail-user";

type RefreshResponse = {
  accessToken?: unknown;
  refreshToken?: unknown;
  user?: unknown;
};

let _refreshPromise: Promise<string | null> | null = null;
let sessionRequests = new AbortController();

/** Invalidate both ordinary requests and token refreshes from the previous session. */
export function resetAuthRequests(): void {
  sessionRequests.abort();
  sessionRequests = new AbortController();
  _refreshPromise = null;
}

function canUseLocalStorage(): boolean {
  try {
    return typeof localStorage !== "undefined";
  } catch {
    return false;
  }
}

function readStoredValue(key: string): string | null {
  if (!canUseLocalStorage()) {
    return null;
  }

  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStoredValue(key: string, value: string): void {
  if (!canUseLocalStorage()) {
    return;
  }

  try {
    localStorage.setItem(key, value);
  } catch {
    // تجاهل فشل التخزين.
    // يمكن للطلب الحالي استخدام الرمز الجديد.
  }
}

function removeStoredValue(key: string): void {
  if (!canUseLocalStorage()) {
    return;
  }

  try {
    localStorage.removeItem(key);
  } catch {
    // تجاهل فشل التخزين.
  }
}

function clearStoredAuth(): void {
  removeStoredValue(ACCESS_TOKEN_KEY);
  removeStoredValue(REFRESH_TOKEN_KEY);
  removeStoredValue(USER_KEY);
}

function notifyAuthExpired(): void {
  if (typeof window === "undefined") {
    return;
  }

  window.dispatchEvent(new Event("novamail-auth-expired"));

  // AuthProvider awaits query/cache cleanup before redirecting.
}

async function getAccessToken(): Promise<string | null> {
  const storedToken = readStoredValue(ACCESS_TOKEN_KEY);

  if (storedToken) {
    return storedToken;
  }

  if (!_authTokenGetter) {
    return null;
  }

  return await _authTokenGetter();
}

function getRefreshUrl(): string {
  return _baseUrl ? `${_baseUrl}/api/auth/refresh` : "/api/auth/refresh";
}

function isRefreshExcludedUrl(url: string): boolean {
  return (
    url.includes("/api/auth/login") ||
    url.includes("/api/auth/register") ||
    url.includes("/api/auth/refresh")
  );
}

async function requestNewAccessToken(): Promise<string | null> {
  if (_refreshPromise) {
    return _refreshPromise;
  }

  const sessionSignal = sessionRequests.signal;
  const promise = (async () => {
    const refreshToken = readStoredValue(REFRESH_TOKEN_KEY);

    if (!refreshToken) {
      clearStoredAuth();
      notifyAuthExpired();

      return null;
    }

    let response: Response;

    try {
      response = await fetch(getRefreshUrl(), {
        signal: sessionSignal,
        method: "POST",

        headers: {
          "content-type": "application/json",

          accept: DEFAULT_JSON_ACCEPT,
        },

        body: JSON.stringify({
          refreshToken,
        }),
      });
    } catch {
      // لا نمسح الجلسة إذا كانت المشكلة
      // مؤقتة في الشبكة.
      return null;
    }

    sessionSignal.throwIfAborted();
    if (!response.ok) {
      if (response.status === 400 || response.status === 401 || response.status === 403) {
        clearStoredAuth();
        notifyAuthExpired();
      }

      return null;
    }

    let data: RefreshResponse;

    try {
      data = (await response.json()) as RefreshResponse;
    } catch {
      return null;
    }

    if (typeof data.accessToken !== "string" || typeof data.refreshToken !== "string") {
      return null;
    }

    sessionSignal.throwIfAborted();
    writeStoredValue(ACCESS_TOKEN_KEY, data.accessToken);

    writeStoredValue(REFRESH_TOKEN_KEY, data.refreshToken);

    if (data.user !== undefined) {
      writeStoredValue(USER_KEY, JSON.stringify(data.user));
    }

    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("novamail-auth-refreshed", {
          detail: data,
        }),
      );
    }

    return data.accessToken;
  })().finally(() => {
    if (_refreshPromise === promise) _refreshPromise = null;
  });

  _refreshPromise = promise;
  return promise;
}

/**
 * Refreshes the access token through the same single-flight request customFetch() uses. Code that calls fetch()
 * directly (attachment upload/download) must use this instead of POSTing /api/auth/refresh itself: the refresh
 * token rotates on every use, so two concurrent refreshes make the loser receive 401 and sign the user out.
 * Resolves to the new access token, or null if the refresh did not succeed.
 */
export function refreshAccessToken(): Promise<string | null> {
  return requestNewAccessToken();
}

/**
 * Set a base URL that is prepended to every relative request URL
 * (i.e. paths that start with `/`).
 *
 * Useful for Expo bundles that need to call a remote API server.
 * Pass `null` to clear the base URL.
 */
export function setBaseUrl(url: string | null): void {
  _baseUrl = url ? url.replace(/\/+$/, "") : null;
}

/**
 * Register a getter that supplies a bearer auth token.
 * Before every fetch the getter is invoked.
 */
export function setAuthTokenGetter(getter: AuthTokenGetter | null): void {
  _authTokenGetter = getter;
}

function isRequest(input: RequestInfo | URL): input is Request {
  return typeof Request !== "undefined" && input instanceof Request;
}

function resolveMethod(input: RequestInfo | URL, explicitMethod?: string): string {
  if (explicitMethod) {
    return explicitMethod.toUpperCase();
  }

  if (isRequest(input)) {
    return input.method.toUpperCase();
  }

  return "GET";
}

function isUrl(input: RequestInfo | URL): input is URL {
  return typeof URL !== "undefined" && input instanceof URL;
}

function applyBaseUrl(input: RequestInfo | URL): RequestInfo | URL {
  if (!_baseUrl) {
    return input;
  }

  const url = resolveUrl(input);

  if (!url.startsWith("/")) {
    return input;
  }

  const absolute = `${_baseUrl}${url}`;

  if (typeof input === "string") {
    return absolute;
  }

  if (isUrl(input)) {
    return new URL(absolute);
  }

  return new Request(absolute, input as Request);
}

function resolveUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") {
    return input;
  }

  if (isUrl(input)) {
    return input.toString();
  }

  return input.url;
}

function mergeHeaders(...sources: Array<HeadersInit | undefined>): Headers {
  const headers = new Headers();

  for (const source of sources) {
    if (!source) {
      continue;
    }

    new Headers(source).forEach((value, key) => {
      headers.set(key, value);
    });
  }

  return headers;
}

function getMediaType(headers: Headers): string | null {
  const value = headers.get("content-type");

  return value ? value.split(";", 1)[0].trim().toLowerCase() : null;
}

function isJsonMediaType(mediaType: string | null): boolean {
  return mediaType === "application/json" || Boolean(mediaType?.endsWith("+json"));
}

function isTextMediaType(mediaType: string | null): boolean {
  return Boolean(
    mediaType &&
      (mediaType.startsWith("text/") ||
        mediaType === "application/xml" ||
        mediaType === "text/xml" ||
        mediaType.endsWith("+xml") ||
        mediaType === "application/x-www-form-urlencoded"),
  );
}

function hasNoBody(response: Response, method: string): boolean {
  if (method === "HEAD") {
    return true;
  }

  if (NO_BODY_STATUS.has(response.status)) {
    return true;
  }

  if (response.headers.get("content-length") === "0") {
    return true;
  }

  if (response.body === null) {
    return true;
  }

  return false;
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function looksLikeJson(text: string): boolean {
  const trimmed = text.trimStart();

  return trimmed.startsWith("{") || trimmed.startsWith("[");
}

function getStringField(value: unknown, key: string): string | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }

  const candidate = (value as Record<string, unknown>)[key];

  if (typeof candidate !== "string") {
    return undefined;
  }

  const trimmed = candidate.trim();

  return trimmed === "" ? undefined : trimmed;
}

function truncate(text: string, maxLength = 300): string {
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}

function buildErrorMessage(response: Response, data: unknown): string {
  const prefix = `HTTP ${response.status} ${response.statusText}`;

  if (typeof data === "string") {
    const text = data.trim();

    return text ? `${prefix}: ${truncate(text)}` : prefix;
  }

  const title = getStringField(data, "title");

  const detail = getStringField(data, "detail");

  const message =
    getStringField(data, "message") ??
    getStringField(data, "error_description") ??
    getStringField(data, "error");

  if (title && detail) {
    return `${prefix}: ${title} — ${detail}`;
  }

  if (detail) {
    return `${prefix}: ${detail}`;
  }

  if (message) {
    return `${prefix}: ${message}`;
  }

  if (title) {
    return `${prefix}: ${title}`;
  }

  return prefix;
}

export class ApiError<T = unknown> extends Error {
  readonly name = "ApiError";

  readonly status: number;

  readonly statusText: string;

  readonly data: T | null;

  readonly headers: Headers;

  readonly response: Response;

  readonly method: string;

  readonly url: string;

  constructor(
    response: Response,

    data: T | null,

    requestInfo: {
      method: string;
      url: string;
    },
  ) {
    super(buildErrorMessage(response, data));

    Object.setPrototypeOf(this, new.target.prototype);

    this.status = response.status;

    this.statusText = response.statusText;

    this.data = data;

    this.headers = response.headers;

    this.response = response;

    this.method = requestInfo.method;

    this.url = response.url || requestInfo.url;
  }
}

export class ResponseParseError extends Error {
  readonly name = "ResponseParseError";

  readonly status: number;

  readonly statusText: string;

  readonly headers: Headers;

  readonly response: Response;

  readonly method: string;

  readonly url: string;

  readonly rawBody: string;

  readonly cause: unknown;

  constructor(
    response: Response,

    rawBody: string,

    cause: unknown,

    requestInfo: {
      method: string;
      url: string;
    },
  ) {
    super(
      `Failed to parse response from ${requestInfo.method} ${
        response.url || requestInfo.url
      } (${response.status} ${response.statusText}) as JSON`,
    );

    Object.setPrototypeOf(this, new.target.prototype);

    this.status = response.status;

    this.statusText = response.statusText;

    this.headers = response.headers;

    this.response = response;

    this.method = requestInfo.method;

    this.url = response.url || requestInfo.url;

    this.rawBody = rawBody;

    this.cause = cause;
  }
}

async function parseJsonBody(
  response: Response,

  requestInfo: {
    method: string;
    url: string;
  },
): Promise<unknown> {
  const raw = await response.text();

  const normalized = stripBom(raw);

  if (normalized.trim() === "") {
    return null;
  }

  try {
    return JSON.parse(normalized);
  } catch (cause) {
    throw new ResponseParseError(response, raw, cause, requestInfo);
  }
}

async function parseErrorBody(response: Response, method: string): Promise<unknown> {
  if (hasNoBody(response, method)) {
    return null;
  }

  const mediaType = getMediaType(response.headers);

  if (mediaType && !isJsonMediaType(mediaType) && !isTextMediaType(mediaType)) {
    return typeof response.blob === "function" ? response.blob() : response.text();
  }

  const raw = await response.text();

  const normalized = stripBom(raw);

  const trimmed = normalized.trim();

  if (trimmed === "") {
    return null;
  }

  if (isJsonMediaType(mediaType) || looksLikeJson(normalized)) {
    try {
      return JSON.parse(normalized);
    } catch {
      return raw;
    }
  }

  return raw;
}

function inferResponseType(response: Response): "json" | "text" | "blob" {
  const mediaType = getMediaType(response.headers);

  if (isJsonMediaType(mediaType)) {
    return "json";
  }

  if (isTextMediaType(mediaType) || mediaType == null) {
    return "text";
  }

  return "blob";
}

async function parseSuccessBody(
  response: Response,

  responseType: "json" | "text" | "blob" | "auto",

  requestInfo: {
    method: string;
    url: string;
  },
): Promise<unknown> {
  if (hasNoBody(response, requestInfo.method)) {
    return null;
  }

  const effectiveType = responseType === "auto" ? inferResponseType(response) : responseType;

  switch (effectiveType) {
    case "json":
      return parseJsonBody(response, requestInfo);

    case "text": {
      const text = await response.text();

      return text === "" ? null : text;
    }

    case "blob":
      if (typeof response.blob !== "function") {
        throw new TypeError(
          "Blob responses are not supported in this runtime. " +
            'Use responseType "json" or "text" instead.',
        );
      }

      return response.blob();
  }
}

function combineRequestSignals(signals: AbortSignal[]): { signal: AbortSignal; cleanup: () => void } {
  if (typeof AbortSignal.any === "function") {
    return { signal: AbortSignal.any(signals), cleanup: () => undefined };
  }
  const controller = new AbortController();
  const cleanup = () => signals.forEach((signal) => signal.removeEventListener("abort", abort));
  const abort = () => {
    const source = signals.find((signal) => signal.aborted);
    controller.abort(source?.reason);
    cleanup();
  };
  for (const signal of signals) signal.addEventListener("abort", abort, { once: true });
  if (signals.some((signal) => signal.aborted)) abort();
  return { signal: controller.signal, cleanup };
}

export async function customFetch<T = unknown>(
  input: RequestInfo | URL,

  options: CustomFetchOptions = {},
): Promise<T> {
  const sessionSignal = sessionRequests.signal;
  input = applyBaseUrl(input);

  const { responseType = "auto", headers: headersInit, ...init } = options;

  const callerSignal = init.signal ?? (isRequest(input) ? input.signal : undefined);
  const combined = combineRequestSignals(callerSignal ? [callerSignal, sessionSignal] : [sessionSignal]);
  init.signal = combined.signal;
  try {
  init.signal.throwIfAborted();
  const method = resolveMethod(input, init.method);

  if (init.body != null && (method === "GET" || method === "HEAD")) {
    throw new TypeError(`customFetch: ${method} requests cannot have a body.`);
  }

  const headers = mergeHeaders(
    isRequest(input) ? input.headers : undefined,

    headersInit,
  );

  if (typeof init.body === "string" && !headers.has("content-type") && looksLikeJson(init.body)) {
    headers.set("content-type", "application/json");
  }

  if (responseType === "json" && !headers.has("accept")) {
    headers.set("accept", DEFAULT_JSON_ACCEPT);
  }

  const authorizationWasProvided = headers.has("authorization");

  if (!authorizationWasProvided) {
    const token = await getAccessToken();

    if (token) {
      headers.set("authorization", `Bearer ${token}`);
    }
  }

  init.signal.throwIfAborted();
  const requestInfo = {
    method,
    url: resolveUrl(input),
  };

  const makeFetchInput = (): RequestInfo | URL => (isRequest(input) ? input.clone() : input);

  let response = await fetch(makeFetchInput(), {
    ...init,
    method,
    headers,
  });

  init.signal.throwIfAborted();
  const shouldTryRefresh =
    response.status === 401 && !authorizationWasProvided && !isRefreshExcludedUrl(requestInfo.url);

  if (shouldTryRefresh) {
    const newAccessToken = await requestNewAccessToken();
    init.signal.throwIfAborted();

    if (newAccessToken) {
      const retryHeaders = new Headers(headers);

      retryHeaders.set("authorization", `Bearer ${newAccessToken}`);

      response = await fetch(makeFetchInput(), {
        ...init,
        method,
        headers: retryHeaders,
      });
    }
  }

  if (!response.ok) {
    const errorData = await parseErrorBody(response, method);

    throw new ApiError(response, errorData, requestInfo);
  }

  const data = await parseSuccessBody(response, responseType, requestInfo);
  init.signal.throwIfAborted();
  return data as T;
  } finally {
    combined.cleanup();
  }
}
