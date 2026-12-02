import type { RealtimeChannel, RealtimeChannelOptions } from "@supabase/supabase-js";
import { supabase } from "./supabase";

type SupabaseChannelStatus = Parameters<
  NonNullable<Parameters<RealtimeChannel["subscribe"]>[0]>
>[0];

export type RealtimeStatus = SupabaseChannelStatus | "OFFLINE" | "RETRYING";
export type RealtimeStatusHandler = (status: RealtimeStatus, error?: Error) => void;
export type RealtimeEventSetup = (channel: RealtimeChannel) => void;

export interface RealtimeSubscription {
  readonly channel: RealtimeChannel | null;
  unsubscribe: () => Promise<void>;
}

interface SubscribeOptions {
  channelOptions?: RealtimeChannelOptions;
  onStatus?: RealtimeStatusHandler;
}

const INITIAL_RETRY_DELAY_MS = 1_000;
const MAX_RETRY_DELAY_MS = 30_000;

export const subscribeWithRetry = (
  channelName: string,
  onEvent: RealtimeEventSetup,
  { channelOptions, onStatus }: SubscribeOptions = {},
): RealtimeSubscription | null => {
  const client = supabase;
  if (!client || typeof window === "undefined" || typeof document === "undefined") return null;

  let activeChannel: RealtimeChannel | null = null;
  let retryTimer: number | undefined;
  let retryAttempt = 0;
  let generation = 0;
  let connecting = false;
  let offline = !navigator.onLine;
  let suspended = false;
  let disposed = false;
  let pendingRemoval: Promise<void> = Promise.resolve();

  const reportStatus: RealtimeStatusHandler = (status, error) => {
    if (error) console.error(`Realtime channel "${channelName}" ${status}:`, error);
    onStatus?.(status, error);
  };

  const clearRetry = () => {
    if (retryTimer !== undefined) {
      window.clearTimeout(retryTimer);
      retryTimer = undefined;
    }
  };

  const removeChannel = (channel: RealtimeChannel) => {
    pendingRemoval = pendingRemoval.then(async () => {
      try {
        const status = await client.removeChannel(channel);
        if (status !== "ok") {
          console.warn(`Realtime channel "${channelName}" removal returned "${status}".`);
        }
      } catch (error) {
        console.error(`Could not remove Realtime channel "${channelName}":`, error);
      }
    });
    return pendingRemoval;
  };

  const retireChannel = (channel: RealtimeChannel) => {
    if (activeChannel === channel) activeChannel = null;
    generation += 1;
    connecting = false;
    return removeChannel(channel);
  };

  const scheduleRetry = () => {
    if (disposed || suspended || offline || retryTimer !== undefined) return;
    const delay = Math.min(INITIAL_RETRY_DELAY_MS * (2 ** retryAttempt), MAX_RETRY_DELAY_MS);
    retryAttempt += 1;
    reportStatus("RETRYING");
    retryTimer = window.setTimeout(() => {
      retryTimer = undefined;
      void connect();
    }, delay);
  };

  const connect = async () => {
    if (disposed || suspended || offline || connecting) return;

    let staleChannel: RealtimeChannel | null = null;
    if (activeChannel) {
      const state = activeChannel.state;
      if (state === "joined" || state === "joining") return;
      staleChannel = activeChannel;
      activeChannel = null;
    }

    connecting = true;
    const currentGeneration = ++generation;
    try {
      if (staleChannel) await removeChannel(staleChannel);
      await pendingRemoval;
      if (
        disposed
        || suspended
        || offline
        || currentGeneration !== generation
      ) {
        if (currentGeneration === generation) connecting = false;
        return;
      }

      const channel = client.channel(channelName, channelOptions);
      activeChannel = channel;
      onEvent(channel);
      channel.subscribe((status, error) => {
        if (
          disposed
          || currentGeneration !== generation
          || activeChannel !== channel
        ) {
          return;
        }
        if (status === "SUBSCRIBED") {
          connecting = false;
          retryAttempt = 0;
          clearRetry();
          reportStatus(status);
          return;
        }
        if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
          reportStatus(status, error);
          void retireChannel(channel).then(scheduleRetry);
        }
      });
    } catch (error) {
      if (currentGeneration !== generation) return;
      connecting = false;
      const normalizedError = error instanceof Error ? error : new Error(String(error));
      reportStatus("CHANNEL_ERROR", normalizedError);
      const channel = activeChannel;
      if (channel) {
        void retireChannel(channel).then(scheduleRetry);
      } else {
        scheduleRetry();
      }
    }
  };

  const handleOffline = () => {
    offline = true;
    clearRetry();
    reportStatus("OFFLINE");
    if (activeChannel) {
      void retireChannel(activeChannel);
    } else {
      generation += 1;
      connecting = false;
    }
  };

  const handleOnline = () => {
    offline = false;
    retryAttempt = 0;
    clearRetry();
    void connect();
  };

  const handleVisibilityChange = () => {
    if (document.visibilityState !== "visible" || offline || suspended) return;
    const state = activeChannel?.state;
    if (!activeChannel || (state !== "joined" && state !== "joining")) {
      retryAttempt = 0;
      clearRetry();
      void connect();
    }
  };

  const handlePageHide = () => {
    suspended = true;
    clearRetry();
    if (activeChannel) {
      void retireChannel(activeChannel);
    } else {
      generation += 1;
      connecting = false;
    }
  };

  const handlePageShow = (event: PageTransitionEvent) => {
    if (!event.persisted || disposed) return;
    suspended = false;
    if (!navigator.onLine) {
      offline = true;
      reportStatus("OFFLINE");
      return;
    }
    offline = false;
    retryAttempt = 0;
    void connect();
  };

  let subscription: RealtimeSubscription;
  const handleBeforeSwap = () => {
    void subscription.unsubscribe();
  };

  const unsubscribe = async () => {
    if (disposed) return pendingRemoval;
    disposed = true;
    clearRetry();
    generation += 1;
    connecting = false;
    window.removeEventListener("online", handleOnline);
    window.removeEventListener("offline", handleOffline);
    window.removeEventListener("pagehide", handlePageHide);
    window.removeEventListener("pageshow", handlePageShow);
    document.removeEventListener("visibilitychange", handleVisibilityChange);
    document.removeEventListener("astro:before-swap", handleBeforeSwap);
    const channel = activeChannel;
    activeChannel = null;
    return channel ? removeChannel(channel) : pendingRemoval;
  };

  subscription = {
    get channel() {
      return activeChannel;
    },
    unsubscribe,
  };

  window.addEventListener("online", handleOnline);
  window.addEventListener("offline", handleOffline);
  window.addEventListener("pagehide", handlePageHide);
  window.addEventListener("pageshow", handlePageShow);
  document.addEventListener("visibilitychange", handleVisibilityChange);
  document.addEventListener("astro:before-swap", handleBeforeSwap);
  if (offline) {
    reportStatus("OFFLINE");
  } else {
    void connect();
  }

  return subscription;
};
