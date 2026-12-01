export type ConnectionDegree = 1 | 2 | 3;

export interface ConnectionDegreeResult {
  target_id: string;
  connection_degree: ConnectionDegree | null;
}

export const isConnectionDegree = (value: unknown): value is ConnectionDegree =>
  value === 1 || value === 2 || value === 3;

export const isConnectionDegreeResult = (value: unknown): value is ConnectionDegreeResult => {
  if (typeof value !== "object" || value === null) return false;
  const row = value as Record<string, unknown>;
  return typeof row.target_id === "string"
    && (row.connection_degree === null || isConnectionDegree(row.connection_degree));
};

export const createConnectionDegreeBadge = (degree: ConnectionDegree): HTMLSpanElement => {
  const badge = document.createElement("span");
  const ordinal = degree === 1 ? "1st" : degree === 2 ? "2nd" : "3rd";
  badge.className = "connection-degree";
  badge.dataset.degree = String(degree);
  badge.textContent = ordinal;
  badge.setAttribute("aria-label", `${ordinal}-degree connection`);
  return badge;
};
