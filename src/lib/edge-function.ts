export const edgeFunctionResponse = (error: unknown): Response | null => {
  if (typeof error !== "object" || error === null || !("context" in error)) return null;
  return error.context instanceof Response ? error.context : null;
};

export const edgeFunctionMessage = async (error: unknown): Promise<string | null> => {
  const response = edgeFunctionResponse(error);
  if (!response) return null;
  try {
    const body: unknown = await response.clone().json();
    if (
      typeof body === "object"
      && body !== null
      && "message" in body
      && typeof body.message === "string"
    ) {
      return body.message;
    }
  } catch {
    return null;
  }
  return null;
};

export const rateLimitMessage = (error: unknown, action: string): string | null => {
  const response = edgeFunctionResponse(error);
  if (response?.status !== 429) return null;
  const retryAfter = Number(response.headers.get("Retry-After"));
  if (!Number.isFinite(retryAfter) || retryAfter <= 0) {
    return `You’ve reached the limit for ${action}. Please try again later.`;
  }
  const minutes = Math.ceil(retryAfter / 60);
  const wait = minutes >= 60
    ? `${Math.ceil(minutes / 60)} ${Math.ceil(minutes / 60) === 1 ? "hour" : "hours"}`
    : `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  return `You’ve reached the limit for ${action}. Please try again in ${wait}.`;
};
