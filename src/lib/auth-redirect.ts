const blockedPaths = new Set([
  "/auth",
  "/auth/callback",
  "/login",
  "/signup",
  "/forgot-password",
  "/reset-password",
]);

export function getSafeNextPath(value: string | null, origin: string, fallback = "/social"): string {
  if (!value || !value.startsWith("/") || value.startsWith("//")) return fallback;

  try {
    const destination = new URL(value, origin);
    const pathname = destination.pathname.replace(/\/+$/, "") || "/";
    if (destination.origin !== origin || blockedPaths.has(pathname)) return fallback;
    return `${destination.pathname}${destination.search}${destination.hash}`;
  } catch {
    return fallback;
  }
}
