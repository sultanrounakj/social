import { Capacitor } from "@capacitor/core";
import { PushNotifications } from "@capacitor/push-notifications";
import type { SupabaseClient } from "@supabase/supabase-js";
import { SITE_URL } from "../config/site";
import { supabase } from "./supabase";

const TOKEN_STORAGE_KEY = "tejoc-native-push-token";
const TOKEN_SYNCED_AT_KEY = "tejoc-native-push-token-synced-at";
type PushStatus = (message: string, success?: boolean) => void;

let listenerSetup: Promise<void> | null = null;
let statusHandler: PushStatus | null = null;

const saveToken = async (token: string): Promise<void> => {
  if (!supabase) throw new Error("Supabase is not configured for native notifications.");
  const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
  if (sessionError) throw sessionError;
  if (!sessionData.session) return;

  const { error } = await supabase.functions.invoke("save-native-push-token", {
    body: { action: "save", token },
  });
  if (error) throw error;
  window.localStorage.setItem(TOKEN_SYNCED_AT_KEY, String(Date.now()));
};

const showStatus = (message: string, success = false): void => {
  statusHandler?.(message, success);
};

export const isNativeAndroid = (): boolean =>
  Capacitor.isNativePlatform() && Capacitor.getPlatform() === "android";

export const initializeNativePushListeners = async (): Promise<void> => {
  if (!isNativeAndroid()) return;
  if (!listenerSetup) {
    listenerSetup = (async () => {
      await PushNotifications.addListener("registration", async ({ value }) => {
        console.info("[CapacitorPushNotifications] registration token received.");
        try {
          const previousToken = window.localStorage.getItem(TOKEN_STORAGE_KEY);
          if (previousToken && previousToken !== value && supabase) {
            const { error } = await supabase.functions.invoke("save-native-push-token", {
              body: { action: "remove", token: previousToken },
            });
            if (error) throw error;
          }
          window.localStorage.setItem(TOKEN_STORAGE_KEY, value);
          await saveToken(value);
          showStatus("Android notifications are enabled on this device.", true);
        } catch (error) {
          console.error("Could not save the Android notification token:", error);
          showStatus("The device registered, but Tejoc could not save its notification token.");
        }
      });
      await PushNotifications.addListener("registrationError", (error) => {
        console.error("[CapacitorPushNotifications] registrationError:", error);
        showStatus("Android notifications could not be registered. Check Firebase setup and try again.");
      });
      await PushNotifications.addListener("pushNotificationReceived", (notification) => {
        console.info("[CapacitorPushNotifications] pushNotificationReceived.", {
          notificationId: notification.id,
        });
      });
      await PushNotifications.addListener("pushNotificationActionPerformed", ({ notification }) => {
        console.info("[CapacitorPushNotifications] pushNotificationActionPerformed.", {
          notificationId: notification.id,
        });
        const data = notification.data;
        if (typeof data !== "object" || data === null || !("url" in data) || typeof data.url !== "string") {
          return;
        }
        try {
          const target = new URL(data.url, SITE_URL);
          if (target.origin !== new URL(SITE_URL).origin) return;
          window.location.assign(`${target.pathname}${target.search}${target.hash}`);
        } catch (error) {
          console.error("The Android notification contained an invalid destination:", error);
        }
      });
    })().catch((error: unknown) => {
      listenerSetup = null;
      throw error;
    });
  }
  await listenerSetup;

  const token = window.localStorage.getItem(TOKEN_STORAGE_KEY);
  const syncedAt = Number(window.localStorage.getItem(TOKEN_SYNCED_AT_KEY) ?? 0);
  if (token && Date.now() - syncedAt > 24 * 60 * 60 * 1000) {
    try {
      await saveToken(token);
    } catch (error) {
      console.error("Could not restore the Android notification subscription:", error);
    }
  }
};

export const registerNativePush = async (onStatus: PushStatus): Promise<void> => {
  if (!isNativeAndroid()) throw new Error("Native Android notifications are only available in the Tejoc app.");
  statusHandler = onStatus;
  await initializeNativePushListeners();
  const permission = await PushNotifications.requestPermissions();
  console.info("[CapacitorPushNotifications] permission result:", permission.receive);
  if (permission.receive !== "granted") {
    throw new Error("Notification permission was not granted. Change it in Android Settings to enable alerts.");
  }
  console.info("[CapacitorPushNotifications] register() called.");
  await PushNotifications.register();
};

export const unregisterNativePush = async (): Promise<void> => {
  if (!isNativeAndroid()) return;
  const token = window.localStorage.getItem(TOKEN_STORAGE_KEY);
  if (!token) return;
  if (!supabase) throw new Error("Supabase is not configured for native notifications.");
  const { error } = await supabase.functions.invoke("save-native-push-token", {
    body: { action: "remove", token },
  });
  if (error) throw error;
  await PushNotifications.unregister();
  window.localStorage.removeItem(TOKEN_STORAGE_KEY);
  window.localStorage.removeItem(TOKEN_SYNCED_AT_KEY);
};

export const signOutWithNativePush = async (
  client: SupabaseClient,
  options?: { scope?: "global" | "local" | "others" },
) => {
  await unregisterNativePush();
  return client.auth.signOut(options);
};
