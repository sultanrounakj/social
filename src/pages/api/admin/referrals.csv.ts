import type { APIRoute } from "astro";
import { parseReferralReport, referralReportCsv } from "../../../lib/referral-report";

export const GET: APIRoute = async ({ locals }) => {
  const client = locals.supabase;
  if (!client) {
    return new Response("Referral reporting is not configured.", { status: 503 });
  }

  const { data: sessionData, error: sessionError } = await client.auth.getSession();
  if (sessionError) {
    console.error("Could not read the session for CSV export:", sessionError);
    return new Response("Could not verify administrator access.", { status: 503 });
  }
  if (!sessionData.session) {
    return new Response("Authentication is required.", {
      status: 401,
      headers: { "Cache-Control": "no-store" },
    });
  }

  const { data: userData, error: userError } = await client.auth.getUser();
  if (userError) {
    console.error("Could not verify CSV export access:", userError);
    return new Response("Could not verify administrator access.", { status: 503 });
  }
  if (!userData.user) {
    return new Response("Authentication is required.", {
      status: 401,
      headers: { "Cache-Control": "no-store" },
    });
  }

  const { data: isAdmin, error: adminError } = await client.rpc("is_admin");
  if (adminError) {
    console.error("Could not check admin access for CSV export:", adminError);
    return new Response("Could not verify administrator access.", { status: 503 });
  }
  if (isAdmin !== true) {
    return new Response("Administrator access is required.", {
      status: 403,
      headers: { "Cache-Control": "no-store" },
    });
  }

  const { data, error: reportError } = await client.rpc("get_admin_referral_report");
  if (reportError) {
    console.error("Could not load referral data for CSV export:", reportError);
    return new Response("Could not load the referral report.", { status: 503 });
  }

  try {
    const report = parseReferralReport(data);
    return new Response(referralReportCsv(report), {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
        "Content-Disposition": 'attachment; filename="tejoc-referrals.csv"',
        "Content-Type": "text/csv; charset=utf-8",
      },
    });
  } catch (error) {
    console.error("The referral CSV export returned invalid data:", error);
    return new Response("The referral report returned an unexpected format.", { status: 500 });
  }
};
