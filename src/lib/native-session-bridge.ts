import { Capacitor } from "@capacitor/core";
import type { Session, SupabaseClient } from "@supabase/supabase-js";

const NATIVE_SESSION_KEY = "tejoc-native-session";

type NativeSessionSnapshot = {
  access_token: string;
  refresh_token: string;
  expires_at: number;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const isNativeSessionBridgeSupported = (): boolean =>
  Capacitor.isNativePlatform() && Capacitor.getPlatform() === "android";

const clearStoredSession = (authStorageKey: string): void => {
  window.localStorage.removeItem(NATIVE_SESSION_KEY);
  window.localStorage.removeItem(authStorageKey);
};

const persistSession = (session: Session, authStorageKey: string): void => {
  const expiresAt = session.expires_at
    ?? Math.floor(Date.now() / 1000) + (session.expires_in ?? 3600);
  const persistedSession = { ...session, expires_at: expiresAt };

  window.localStorage.setItem(authStorageKey, JSON.stringify(persistedSession));
  window.localStorage.setItem(NATIVE_SESSION_KEY, JSON.stringify({
    access_token: session.access_token,
    refresh_token: session.refresh_token,
    expires_at: expiresAt,
  } satisfies NativeSessionSnapshot));
};

const readSnapshot = (authStorageKey: string): NativeSessionSnapshot | null => {
  const rawSnapshot = window.localStorage.getItem(NATIVE_SESSION_KEY);
  if (!rawSnapshot) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawSnapshot);
  } catch (error) {
    console.error("The saved Android session snapshot is invalid:", error);
    clearStoredSession(authStorageKey);
    return null;
  }

  if (
    !isRecord(parsed)
    || typeof parsed.access_token !== "string"
    || typeof parsed.refresh_token !== "string"
    || typeof parsed.expires_at !== "number"
  ) {
    console.error("The saved Android session snapshot is missing required fields.");
    clearStoredSession(authStorageKey);
    return null;
  }

  if (parsed.expires_at <= Math.floor(Date.now() / 1000)) {
    clearStoredSession(authStorageKey);
    return null;
  }

  return {
    access_token: parsed.access_token,
    refresh_token: parsed.refresh_token,
    expires_at: parsed.expires_at,
  };
};

const storedSessionMatches = (serializedSession: string, snapshot: NativeSessionSnapshot): boolean => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(serializedSession);
  } catch {
    return false;
  }

  return isRecord(parsed)
    && isRecord(parsed.user)
    && typeof parsed.user.id === "string"
    && parsed.access_token === snapshot.access_token
    && parsed.refresh_token === snapshot.refresh_token
    && typeof parsed.expires_at === "number"
    && typeof parsed.expires_in === "number"
    && typeof parsed.token_type === "string";
};

export const initializeNativeSessionBridge = async (
  client: SupabaseClient,
  authStorageKey: string,
  getSession: () => ReturnType<SupabaseClient["auth"]["getSession"]>,
): Promise<void> => {
  if (!isNativeSessionBridgeSupported()) return;

  client.auth.onAuthStateChange((event, session) => {
    if (event === "SIGNED_OUT") {
      clearStoredSession(authStorageKey);
      return;
    }

    if ((event === "SIGNED_IN" || event === "TOKEN_REFRESHED" || event === "INITIAL_SESSION") && session) {
      persistSession(session, authStorageKey);
    }
  });

  const { data, error } = await getSession();
  if (error) {
    console.error("Could not read the initial Android Supabase session:", error);
  }
  if (data.session) {
    persistSession(data.session, authStorageKey);
    return;
  }

  const snapshot = readSnapshot(authStorageKey);
  if (!snapshot) return;

  const serializedSession = window.localStorage.getItem(authStorageKey);
  if (!serializedSession || !storedSessionMatches(serializedSession, snapshot)) {
    console.error("The saved Android session is missing its matching full Supabase session.");
    clearStoredSession(authStorageKey);
    return;
  }

  window.localStorage.setItem(authStorageKey, serializedSession);
  const { error: restoreError } = await client.auth.setSession({
    access_token: snapshot.access_token,
    refresh_token: snapshot.refresh_token,
  });
  if (restoreError) {
    clearStoredSession(authStorageKey);
    console.error("Could not restore the Android Supabase session:", restoreError);
  }
};
