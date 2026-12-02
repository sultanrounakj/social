import * as Sentry from "@sentry/astro";

const dsn = import.meta.env.PUBLIC_SENTRY_DSN?.trim();

Sentry.init({
  dsn,
  enabled: Boolean(dsn),
  sendDefaultPii: false,
  beforeSend(event) {
    delete event.user;
    delete event.request;
    delete event.extra;
    delete event.breadcrumbs;
    event.transaction = "frontend";
    if (event.exception?.values) {
      for (const exception of event.exception.values) {
        exception.value = "Frontend error";
      }
    }
    return event;
  },
});
