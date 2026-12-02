import * as Sentry from "@sentry/astro";

export const reportFrontendError = (
  error: unknown,
  source: string,
): void => {
  if (!import.meta.env.PUBLIC_SENTRY_DSN?.trim()) return;

  Sentry.captureException(error, {
    tags: { source },
  });
};
