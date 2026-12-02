import * as Sentry from "npm:@sentry/deno@11.21.0";

const dsn = Deno.env.get("SENTRY_DSN")?.trim();
const enabled = Boolean(dsn);

if (dsn) {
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

  Sentry.withScope((scope) => {
    scope.setTag("function", context.functionName);
    scope.setTag("action", context.action);
    scope.setTag("status", String(status));
    Sentry.captureException(error);
  });

  try {
    await Sentry.flush(1_500);
  } catch (flushError) {
    console.error("Could not flush the Sentry Edge Function event:", {
      errorName: flushError instanceof Error ? flushError.name : "UnknownError",
    });
  }
};
