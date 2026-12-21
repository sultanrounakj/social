import {
  createBrowserClient,
  createServerClient as createSupabaseServerClient,
} from "@supabase/ssr";
import type { AstroCookies } from "astro";
import { reportFrontendError } from "./monitoring";
import {
  initializeNativeSessionBridge,
  isNativeSessionBridgeSupported,
} from "./native-session-bridge";

const SUPABASE_REQUEST_TIMEOUT_MS = 15_000;
const AUTH_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;
const supabaseUrl = import.meta.env.PUBLIC_SUPABASE_URL?.trim();
const supabaseAnonKey = import.meta.env.PUBLIC_SUPABASE_ANON_KEY?.trim();
const authCookieOptions = {
  maxAge: AUTH_COOKIE_MAX_AGE_SECONDS,
  sameSite: "lax" as const,
  secure: true,
  path: "/",
};

const fetchWithTimeout: typeof fetch = async (input, init) => {
  const controller = new AbortController();
  const requestSignal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
  const abortFromRequest = () => controller.abort();

  if (requestSignal?.aborted) {
    abortFromRequest();
  } else {
    requestSignal?.addEventListener("abort", abortFromRequest, { once: true });
  }

  const timeoutId = setTimeout(abortFromRequest, SUPABASE_REQUEST_TIMEOUT_MS);
  const cleanup = () => {
    clearTimeout(timeoutId);
    requestSignal?.removeEventListener("abort", abortFromRequest);
  };

  let response: Response;
  try {
    response = await fetch(input, { ...init, signal: controller.signal });
  } catch (error) {
    cleanup();
    if (!requestSignal?.aborted) {
      reportFrontendError(error, "supabase-network");
    }
    throw error;
  }

  if (
    !response.body ||
    response.status === 204 ||
    response.status === 205 ||
    response.status === 304
  ) {
    cleanup();
    return response;
  }

  const reader = response.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(streamController) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          cleanup();
          streamController.close();
        } else {
          streamController.enqueue(value);
        }
      } catch (error) {
        cleanup();
        reportFrontendError(error, "supabase-network");
        streamController.error(error);
      }
    },
    async cancel(reason) {
      cleanup();
      await reader.cancel(reason);
    },
  });

  return new Response(body, response);
};

const browserClient =
  supabaseUrl && supabaseAnonKey && typeof window !== "undefined"
    ? createBrowserClient(supabaseUrl, supabaseAnonKey, {
        auth: {
          autoRefreshToken: true,
          detectSessionInUrl: true,
          persistSession: true,
          flowType: "pkce",
        },
        cookieOptions: authCookieOptions,
        global: { fetch: fetchWithTimeout },
      })
    : null;

export const supabase = browserClient;

if (browserClient && supabaseUrl && isNativeSessionBridgeSupported()) {
  const projectRef = new URL(supabaseUrl).hostname.split(".")[0];
  const authStorageKey = `sb-${projectRef}-auth-token`;
  const rawGetSession = browserClient.auth.getSession.bind(browserClient.auth);
  const rawGetUser = browserClient.auth.getUser.bind(browserClient.auth);
  const sessionBridgeReady = initializeNativeSessionBridge(
    browserClient,
    authStorageKey,
    rawGetSession,
  );

  browserClient.auth.getSession = async () => {
    await sessionBridgeReady;
    return rawGetSession();
  };
  browserClient.auth.getUser = async (jwt?: string) => {
    await sessionBridgeReady;
    return rawGetUser(jwt);
  };
}

export function createServerClient(
  request: Request,
  cookies: AstroCookies,
  setResponseHeaders?: (headers: Record<string, string>) => void,
) {
  if (!supabaseUrl || !supabaseAnonKey) return null;

  return createSupabaseServerClient(supabaseUrl, supabaseAnonKey, {
    auth: {
      autoRefreshToken: false,
      detectSessionInUrl: false,
      persistSession: true,
      flowType: "pkce",
    },
    cookieOptions: authCookieOptions,
    global: { fetch: fetchWithTimeout },
    cookies: {
      getAll() {
        const cookieHeader = request.headers.get("cookie") ?? "";
        return cookieHeader.split(";").flatMap((part) => {
          const separator = part.indexOf("=");
          if (separator <= 0) return [];

          const name = part.slice(0, separator).trim();
          const cookie = cookies.get(name);
          return cookie ? [{ name, value: cookie.value }] : [];
        });
      },
      setAll(cookiesToSet, headers) {
        for (const { name, value, options } of cookiesToSet) {
          cookies.set(name, value, { ...options, ...authCookieOptions });
        }
        setResponseHeaders?.(headers);
      },
    },
  });
}
