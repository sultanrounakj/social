const allowedHosts = new Set([
  "fcm.googleapis.com",
  "push.services.mozilla.com",
  "updates.push.services.mozilla.com",
  "web.push.apple.com",
]);

export const isValidPushEndpoint = (value: string): boolean => {
  try {
    const endpoint = new URL(value);
    return endpoint.protocol === "https:"
      && !endpoint.username
      && !endpoint.password
      && (!endpoint.port || endpoint.port === "443")
      && (allowedHosts.has(endpoint.hostname) || endpoint.hostname.endsWith(".notify.windows.com"));
  } catch {
    return false;
  }
};
