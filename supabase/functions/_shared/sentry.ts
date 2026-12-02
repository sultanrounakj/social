import * as Sentry from "npm:@sentry/deno@11.21.0";

const dsn = Deno.env.get("SENTRY_DSN")?.trim();
let enabled = false;

if (dsn) {
  try {
    Sentry.init({
      dsn,
      defaultIntegrations: false,
      beforeSend(event) {
        delete event.user;
        delete event.request;
        delete event.extra;
        delete event.breadcrumbs;
        event.transaction = "supabase-edge-function";
        if (event.exception?.values) {
          for (const exception of event.exception.values) {
            exception.value = "Edge Function error";
          }
        }
        return event;
      },
    });
    enabled = true;
  } catch (error) {
    console.error("Could not initialize Sentry for Edge Function:", {
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
  }
} else {
  console.warn("Sentry disabled for Edge Function");
}

export interface EdgeErrorContext {
  functionName: string;
  action: string;
  userId: string | null;
}

export const reportEdgeError = async (
  error: unknown,
  context: EdgeErrorContext,
  status: number,
): Promise<void> => {
  const errorName = error instanceof Error ? error.name : "UnknownError";
  console.error(`${context.functionName} request failed`, {
    userId: context.userId,
    action: context.action,
    status,
    errorName,
  });
  if (!enabled) return;

  try {
    Sentry.withScope((scope) => {
      scope.setTag("function", context.functionName);
      scope.setTag("action", context.action);
      scope.setTag("status", String(status));
      Sentry.captureException(error);
    });
    await Sentry.flush(1_500);
  } catch (sentryError) {
    console.error("Could not report the Edge Function error to Sentry:", {
      errorName: sentryError instanceof Error ? sentryError.name : "UnknownError",
    });
  }
};
