# Google Play Data safety worksheet

Prepared for `com.tejoc.app`. This is a draft for the Play Console, not a substitute for checking the production providers and current Console questions.

## Data collected

| Category | Examples | Purpose / handling |
|---|---|---|
| Personal information | Name, email, username, user ID, profile fields, interests, and the 18+ confirmation boolean | Account, sign-in, social features, safety, and support. No date of birth is collected. |
| Photos and videos | Avatar, posts, stories, reels, article covers | Uploaded to Supabase Storage/Cloudflare for member-selected social features. |
| Audio | Voice notes | Recorded only when a member chooses to send one. |
| Messages and other user content | DMs, Tea Room confessions, comments, posts, reports, support requests, resumes, and AI prompts | Stored/processed for the selected social features, moderation, support, or the AI response. AI Mates prompts are sent to Groq and/or Google Gemini; they are not saved as Tejoc chat history. |
| App activity | Posts, likes, follows, XP events, broad route names, referral source, and timestamps | Product operations, moderation, analytics, and service reliability. Activity records are removed after 90 days. |
| App info and performance | Sanitized errors and crash diagnostics when Sentry is configured | Reliability and abuse prevention. The intended retention is 90 days; confirm the actual Sentry project retention setting before submission. |
| Device identifiers | Browser push subscription data and Android FCM registration token when notifications are enabled | Push notification delivery through browser push providers or Firebase Cloud Messaging. |

Third-party processors in the codebase include Supabase (authentication, database, storage), Cloudflare (hosting/delivery), Resend (email), Google Tag Manager (website tag configuration), Google Analytics (normalized page views), Sentry (sanitized diagnostics), and Groq/Google Gemini for AI Mates. Google Firebase processes Android push tokens and notifications when that feature is enabled. Review the live Tag Manager container to ensure its tags match these disclosures. No OpenAI API integration or consumer payment processor was found in the current source.

The existing Google Analytics 4 measurement ID remains directly configured for normalized page views. Keep the GTM container from sending duplicate page views to that same property unless the direct integration is intentionally removed.

## Not collected / not used

- No precise device location, contacts, calendar, health/fitness, or call-log permission.
- No consumer financial information, purchase history, subscriptions, or payment flow was found.
- No advertising or sale of personal data was found.

Network-derived approximate region may be processed by service infrastructure; verify provider configuration before choosing Play Console location answers.

## Play Console answers to verify

- Encrypted in transit: **Yes** for production HTTPS. Do not claim end-to-end encryption.
- Data sold: **No** based on the current code audit.
- Data shared: **Yes** with service providers that operate the service and with intended recipients of content a member chooses to share.
- Account deletion: **Yes**; in-app Settings → Account and `https://tejoc.com/delete-account`. Verified email requests are targeted within seven days.
- Retention: account data while active and until deletion, subject to security/legal records and backup rotation; service activity 90 days; confirm Sentry's actual diagnostic retention is 90 days before submission.
- No advertisements or consumer purchases were found in the current codebase.

The owner must verify the live provider configuration, AI provider terms, Firebase activation, analytics/Sentry retention, and every Play Console response before submission.
