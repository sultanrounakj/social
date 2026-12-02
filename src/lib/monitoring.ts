import * as Sentry from "@sentry/astro";

export const reportFrontendError = (
  error: unknown,
  source: string,
): void => {
  Sentry.captureException(error, {
    tags: { source },
  });
};
