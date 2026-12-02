import * as Sentry from "@sentry/astro";

const dsn = import.meta.env.PUBLIC_SENTRY_DSN?.trim();

if (dsn) {
  Sentry.init({
    dsn,
    sendDefaultPii: false,
    beforeSend(event) {
      delete event.user;
      delete event.request;
      delete event.extra;
      delete event.breadcrumbs;
      event.transaction = "frontend-server";
      if (event.exception?.values) {
        for (const exception of event.exception.values) {
          exception.value = "Frontend server error";
        }
      }
      return event;
    },
  });
}
