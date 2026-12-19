export interface ReferralReportEntry {
  referrer_id: string;
  referrer_name: string | null;
  referrer_email: string | null;
  referrer_code: string;
  referee_id: string;
  referee_name: string | null;
  referee_email: string | null;
  source: "web" | "apk";
  created_at: string;
  last_active_at: string | null;
}

export interface ReferralSummary {
  referrer_id: string;
  referrer_name: string | null;
  referrer_email: string | null;
  referrer_code: string;
  total: number;
  web: number;
  apk: number;
  latest_invite_at: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isNullableString = (value: unknown): value is string | null =>
  typeof value === "string" || value === null;

export function parseReferralReport(value: unknown): ReferralReportEntry[] {
  if (!Array.isArray(value)) {
    throw new Error("The referral report returned an unexpected format.");
  }

  return value.map((entry) => {
    if (
      !isRecord(entry)
      || typeof entry.referrer_id !== "string"
      || !isNullableString(entry.referrer_name)
      || !isNullableString(entry.referrer_email)
      || typeof entry.referrer_code !== "string"
      || typeof entry.referee_id !== "string"
      || !isNullableString(entry.referee_name)
      || !isNullableString(entry.referee_email)
      || (entry.source !== "web" && entry.source !== "apk")
      || typeof entry.created_at !== "string"
      || !Number.isFinite(Date.parse(entry.created_at))
      || (entry.last_active_at !== null
        && (typeof entry.last_active_at !== "string"
          || !Number.isFinite(Date.parse(entry.last_active_at))))
    ) {
      throw new Error("The referral report contains an invalid entry.");
    }

    return {
      referrer_id: entry.referrer_id,
      referrer_name: entry.referrer_name,
      referrer_email: entry.referrer_email,
      referrer_code: entry.referrer_code,
      referee_id: entry.referee_id,
      referee_name: entry.referee_name,
      referee_email: entry.referee_email,
      source: entry.source,
      created_at: entry.created_at,
      last_active_at: entry.last_active_at,
    };
  });
}

export function summarizeReferrals(entries: ReferralReportEntry[]): ReferralSummary[] {
  const summaries = new Map<string, ReferralSummary>();

  for (const entry of entries) {
    let summary = summaries.get(entry.referrer_id);
    if (!summary) {
      summary = {
        referrer_id: entry.referrer_id,
        referrer_name: entry.referrer_name,
        referrer_email: entry.referrer_email,
        referrer_code: entry.referrer_code,
        total: 0,
        web: 0,
        apk: 0,
        latest_invite_at: entry.created_at,
      };
      summaries.set(entry.referrer_id, summary);
    }

    summary.total += 1;
    summary[entry.source] += 1;
    if (Date.parse(entry.created_at) > Date.parse(summary.latest_invite_at)) {
      summary.latest_invite_at = entry.created_at;
    }
  }

  return [...summaries.values()].sort(
    (left, right) => right.total - left.total
      || Date.parse(right.latest_invite_at) - Date.parse(left.latest_invite_at),
  );
}

const csvCell = (value: string | null) => {
  const safeValue = value ?? "";
  const spreadsheetSafeValue = /^\s*[=+\-@]/.test(safeValue)
    ? `'${safeValue}`
    : safeValue;
  return `"${spreadsheetSafeValue.replaceAll('"', '""')}"`;
};

export function referralReportCsv(entries: ReferralReportEntry[]): string {
  const header = [
    "Referrer Name",
    "Referrer Email",
    "Referrer Code",
    "Referee Name",
    "Referee Email",
    "Source",
    "Signup Date",
    "Last Active At",
  ];
  const rows = entries.map((entry) => [
    entry.referrer_name,
    entry.referrer_email,
    entry.referrer_code,
    entry.referee_name,
    entry.referee_email,
    entry.source,
    entry.created_at,
    entry.last_active_at,
  ].map(csvCell).join(","));

  return `\uFEFF${header.join(",")}\r\n${rows.join("\r\n")}\r\n`;
}
