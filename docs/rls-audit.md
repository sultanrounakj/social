# Tejoc RLS and Storage Audit

## Scope and conventions

This audit describes the effective policy set after applying migrations through
[`20261130260000_audience.sql`](../supabase/migrations/20261130260000_audience.sql).
Global-search-specific policies and RPC behavior from
[`20261130130000_global_search.sql`](../supabase/migrations/20261130130000_global_search.sql)
are documented separately below.
The repository names differ from some product terms:

- Comments are stored in `public.post_comments`.
- Follows and follow requests are rows in `public.social_connections` with `accepted` and `pending` status.
- Post images are tracked in `public.post_images` and stored as objects in the
  private `post-images` Storage bucket.
- AI Mates' profile setting is `public.profiles.ai_mate_gender`, not a separate table.

`—` means that the operation has no direct table policy/grant and is denied
through the Data API. Some mutations are intentionally performed by
authenticated, `SECURITY DEFINER` RPCs. Those RPCs validate the caller and target.
Admin report resolutions also use admin-checked RPCs rather than direct table
updates.

## Public and social-content policies

| Table / resource | SELECT | INSERT | UPDATE | DELETE |
| --- | --- | --- | --- | --- |
| `profiles` | Authenticated user: own row; admin: non-deleted rows. Deleted accounts are excluded from public profile RPCs. | Own profile only, with role fixed to `genz`; normal signup also creates it via Auth trigger. | Active own row or admin, limited by column grants. `role` and `is_admin` are not user-writable; `ai_mate_gender` can only be updated on the caller's own row. | Auth user deletion cascades the profile row. |
| `profiles.ai_mate_gender` | Same profile row restriction: owner or admin only. | — separate column/table insert. | Owner or admin, through the profile UPDATE policy and column-level grant. | — |
| `posts` | Audience is enforced by both the authenticated restrictive SELECT policy and `can_view_social_post`: public posts follow existing profile/group/Page/Event visibility and block/mute rules; Followers requires an accepted incoming connection; Close Friends requires the author’s list; Private is author-only. Draft and scheduled rows remain author-only; admins may read hidden posts. `anon` reads are restricted to published public-audience rows and the existing public group/Page/Event policies. | Verified Gen Z user creates a published, draft, or scheduled post as themselves. `social-write` validates and stores the audience, and the `social-write` insert trigger limits creation to 10 per hour. | Verified author may update own post; scheduling/publishing status changes are also rate-limited. Admin may moderate any post. | Author or admin; account deletion hides and anonymizes posts, then nulls the author reference. |
| `close_friends` | Owner only through RLS; `list_close_friends` returns the owner’s names for the settings UI. | Direct client writes are revoked. `social-write` `add_close_friend` requires a verified community account and rejects self, unknown, and blocked users. | — | Direct client writes are revoked. Verified owner removes a member through `social-write` `remove_close_friend`. |
| `post_comments` | Authenticated Gen Z members/admins: approved comments on visible posts; the post author and comment author can also see pending restricted comments. Blocked users and posts that are not visible are excluded. Account deletion anonymizes comments and removes their author reference. | Verified Gen Z user comments on a visible published post as themselves; restricted-user comments are inserted unapproved by trigger. | — | Comment author or admin. |
| `reactions` | Authenticated users can directly read only their own reaction row. Counts and the viewer's selected reaction come from `get_social_post_interactions` for visible posts; blocked and muted actors are excluded. | Direct table writes are revoked. The `social-write` `react` action requires verification, a Gen Z community account or admin role, a visible non-blocked/non-muted post, and enforces a 200-per-hour user limit. | Direct table writes are revoked; RLS retains an own-row verified-user policy. | Direct table writes are revoked; RLS limits deletion to the owner. |
| `post_likes` | Legacy own rows only. New reaction summaries are returned by `get_social_post_interactions`. | Direct writes revoked; legacy rows were backfilled into `reactions`. | Direct writes revoked. | Direct writes revoked. |
| `social_connections` | Authenticated Gen Z participants only, and not across a block. `pending` represents a follow request; `accepted` represents a follow. | — direct table write; follow creation uses `follow_social_user`, which requires a verified Gen Z account. | — direct table write; request acceptance uses `respond_social_follow_request`, which requires a verified account. | — direct table write; unfollow/request decisions use RPCs. |
| `direct_conversations` | Verified Gen Z participants only, if neither side has blocked the other. Deleted participants are represented as “Deleted account”; surviving participants retain conversation history. | — direct table write; `create_direct_conversation` is the supported RPC and the insert trigger requires a verified participant. | — | — |
| `direct_messages` | Verified conversation participants only, unless either side has blocked the other. | Verified participant in an accepted connection; sender must be the caller. | Receiver may update only the `read_at` column on incoming messages in an accessible conversation. | — direct delete; moderator removal uses a tombstone through an admin RPC. |
| `notifications` | Recipient only, excluding blocked actors and notifications for posts the recipient can no longer view. | — direct insert; trusted database triggers create notifications. | Recipient may update only `read_at`, subject to the same visibility checks as SELECT. | — |
| `push_subscriptions` | Owner only. | Authenticated owner only, with `is_verified()` required by the INSERT policy; subscriptions are saved through `save-push-sub`. | Owner only. | Owner only. |
| `notification_preferences` | Owner only. | Owner only. | Owner only. | Owner only. |
| `saved_posts` | Owner only. | Owner may save a published post that `can_view_social_post` permits. | — | Owner only. |
| `post_images` | Authenticated users may read `post_id`, `image_path`, `order_index`, and `moderation_status` for visible posts. | Direct client writes are revoked. `social-write` `create_post` inserts up to 10 ordered image rows after the verified parent post is created; the 10-per-hour limit applies once to that post. The primary image is also synchronized from `posts.image_path`. | — direct update; admin resolution uses `resolve_reported_post_image`. | — direct delete; post deletion removes all associated image objects and rows. |
| `hashtags` | Authenticated Gen Z members/admins, only when a published post with that tag is visible and not muted. `anon` has no access. | — direct client writes; tags are maintained by the verified-post trigger. | Same. | Same. |
| `post_hashtags` | Authenticated Gen Z members/admins, only for published posts visible to them and not muted. | — direct client writes; the hashtag trigger maintains associations. | — | — |
| `stories` | Authenticated Gen Z members/admins: active stories from visible public profiles or accepted connections, excluding blocked and muted authors. Expired stories remain available only through a visible Highlight. | Direct table writes are revoked. The `social-write` `create_story` action requires verification, enforces a 10-per-day limit, and stores media through the service role. | — | Expired stories are removed by cleanup only when no Highlight references them. |
| `story_views` | Viewer-owned rows only, while the story remains visible. Owners get viewer details only through `get_social_story_viewers`, which filters blocks/mutes and anonymizes private profiles. | Direct table writes are revoked; `social-write` `view_story` verifies visibility before recording a unique view. | — | — |
| `highlights` | Authenticated viewers who can view the owner’s profile; blocked and muted owners are excluded. Private profiles require an accepted connection. | Direct client writes are revoked. `social-write` `create_highlight` requires verification and a community account and enforces 5 creations per day. | Direct client writes are revoked; `social-write` validates ownership and permits changing the title and cover to a story in the Highlight. | Direct client writes are revoked; the owner deletes through `social-write`. |
| `highlight_items` | Only viewers who can view the parent Highlight; story media is accessible through the private `stories` bucket only while active or while referenced by a visible Highlight. | Direct client writes are revoked. `social-write` validates ownership and permits adding only the caller’s active stories. | — | Direct client writes are revoked; the owner removes stories through `social-write`. |
| `post_videos` | Authenticated Gen Z members/admins may read video metadata only when the parent post is visible and the author is not muted or blocked. | Direct table writes are revoked. `social-write` `create_video_post` requires verification, verifies uploaded object paths, and enforces 5 video posts per hour. | — | — |
| `groups` | Public group details are readable by everyone; private group details are readable only by members or users with an approved join request. | Direct client writes are revoked. `social-write` `create_group` requires verification and a Gen Z community account and enforces 5 groups per day. | — | — |
| `group_members` | Visible group members only; members blocked in either direction by the viewer are excluded. | Direct client writes are revoked. `social-write` handles joins and request approvals after verification. | — | — direct client writes; `social-write` handles leaving/removal. |
| `group_posts` | Published posts in a visible group, with blocked/unavailable authors filtered. Private-group posts are hidden from non-members through both `group_posts` RLS and `can_view_social_post`. | Direct client writes are revoked. `social-write` `create_group_post` requires a verified group member; the existing 10-posts-per-hour insert trigger applies. | — | — |
| `group_join_requests` | Requester sees their own status; group moderators/admins see pending requests. | Direct client writes are revoked. `social-write` `join_group` enforces 20 join/request attempts per hour; moderator decisions use service-role writes after role checks. | — | — direct client writes; requests are managed through `social-write`. |
| `group_bans` | Group moderators/admins only. | Direct client writes are revoked; `social-write` validates moderator access. | — | — direct client writes; bans are managed through `social-write`. |
| `pages` | Public Page details are readable by everyone. | Direct client writes are revoked. `social-write` `create_page` requires a verified Gen Z community account and enforces 3 Pages per day. | Direct client writes are revoked. `social-write` `update_page` checks owner/editor role and verification. | — |
| `page_followers` | Own follow row only. Public counts come from `count_social_page_followers`, which excludes users blocked by the viewer. | Direct client writes are revoked. `social-write` `follow_page` requires verification and is limited to 50 follows per hour. | — | Direct client writes are revoked; `social-write` `unfollow_page` removes the caller's row. |
| `page_admins` | Admin names/roles are exposed by `list_social_page_admins`; blocked admins are excluded and private profile details are redacted. | Direct client writes are revoked. `social-write` creates the initial owner and restricts admin changes to the verified Page owner. | — | Direct client writes are revoked; the verified owner can remove non-owner admins through `social-write`. |
| Page posts (`posts.page_id`) | Published Page posts are public and keep the Page name/avatar as author identity. Blocked authors are excluded through `can_view_social_post`. `anon` receives only public Page-post fields. | Direct Page-post inserts are denied by a restrictive RLS policy. `social-write` `create_page_post` requires a verified owner/editor and uses that admin's shared 10-posts-per-hour bucket. | Direct Page-post updates are denied; Page profile changes synchronize the stored post identity. | Existing post-author/admin deletion rules apply. |
| `events` | Public event details are readable by everyone. Host identity is returned by a privacy-aware RPC; Page-hosted events use the Page identity. | Direct client writes are revoked. `social-write` `create_event` requires verification and a Gen Z community account, checks Page-host permissions, and enforces 5 events per day. | Direct client writes are revoked. `social-write` checks that the caller is the host or an owner/editor of the hosting Page. | Direct client writes are revoked; `social-write` applies the same host/Page-admin check. |
| `event_rsvps` | Own RSVP row only. Counts and attendee details use RPCs that filter users blocked or muted by the viewer and hide private profile details. | Direct client writes are revoked. `social-write` `rsvp_event` requires verification and is limited to 50 RSVP changes per hour. | Direct client writes are revoked; RSVP changes use the same verified Edge action. | — |
| Event discussion posts (`posts.event_id`) | Published event posts are public; authenticated post visibility excludes blocked and muted authors. Anonymous reads are limited to public event-post fields. | Direct writes are denied by column grants. `social-write` `create_event_post` requires verification and uses the user's shared 10-posts-per-hour limit. | Existing post-update rules apply; posts cannot be attached to a Page and an Event simultaneously. | Deleting an event cascades to its discussion posts. |
| `polls` | Authenticated users can read a poll only when `can_view_social_post` permits its parent post. | Direct client writes are revoked. Verified `social-write` `create_poll` creates the post, poll, and options atomically and consumes the author's shared 10-posts-per-hour limit. | — | — |
| `poll_options` | Same parent-post visibility as `polls`. Option totals are exposed only through `get_social_poll_results`. | Direct client writes are revoked; the verified poll-creation path inserts options with the poll. | — | — |
| `poll_votes` | A user can read only their own vote on a visible post. Aggregate results exclude voters blocked by either side or muted by the viewer. | Direct client writes are revoked. `social-write` `vote_poll` requires verification, rejects expired polls and repeat votes, and limits votes to 100 per hour. | — | — |

`is_public_profile`, `can_view_social_profile`, and `can_view_social_post` are
restricted `SECURITY DEFINER` helpers used to keep profile/post visibility
checks consistent. `is_verified()` gates verified-only actions, and
`is_admin()` is used for administrator access. Authenticated users cannot read
other profile rows or the `is_admin` column directly.

The audience-aware `can_view_social_post` helper is used by post-backed
interactions, media, feeds, search, and trend RPCs. An additional restrictive
posts SELECT policy ensures no other permissive post policy can widen the
audience; anonymous reads are separately restricted to public-audience posts.

`can_view_social_highlight` applies profile visibility, block, and mute checks
to both Highlight metadata and saved story media. Expired story rows and media
are retained while referenced by a Highlight; the service-only
`list_expired_unhighlighted_stories_for_cleanup` RPC excludes those rows so
normal story cleanup cannot remove saved content.

## Global search

The global-search migration maintains `tsvector` columns for profile names,
usernames and bios, published post titles and excerpts, and hashtag tags. The
posts GIN index is partial and covers only published posts; hidden posts receive
no search vector. `search_all(query, viewer_id)` is the unified result source
and rejects a viewer ID that differs from `auth.uid()`. It requires an
authenticated Gen Z member or admin and applies `can_view_social_profile` /
`can_view_social_post`, block checks, and the viewer's mute list before
returning results. Hashtags are returned only when at least one associated
published post is visible to the viewer. Direct hashtag-table reads are
authenticated and visibility-filtered; post/hashtag associations are never
available to anonymous clients.

## Trending and Explore

[`20261130140000_trending_views.sql`](../supabase/migrations/20261130140000_trending_views.sql)
uses live, viewer-scoped RPCs instead of directly exposed materialized views.
`get_trending_hashtags` counts recent tag associations; `get_trending_posts`
and `get_new_voices` count reactions, approved non-removed comments, and reposts
from the last 48 hours. Each RPC requires `p_viewer_id = auth.uid()`, and its
shared engagement helper is not executable by API roles. Engagements are
aggregated only for posts permitted by `can_view_social_post`; blocked and
muted post authors and interaction actors are excluded. New Voices are
accounts created within the last 30 days with visible recent engagement.

[`20261130150000_reactions.sql`](../supabase/migrations/20261130150000_reactions.sql)
defines Like, Love, Celebrate, Support, and Insightful reactions, backfills
legacy likes, and removes direct client DML from both reaction tables. The
supported write path is the authenticated `social-write` `react` action.

## Reports and moderation

| Table | SELECT | INSERT | UPDATE | DELETE |
| --- | --- | --- | --- | --- |
| `post_reports` | Admins only. | Reporter must be the caller and the target must be another user's visible published post. | — direct update; admin resolution uses `resolve_post_report`. | — |
| `comment_reports` | Admins only. | Reporter must be the caller and `can_report_social_comment` must confirm the comment is eligible and visible to them. | Admin-only RLS policy; no direct UPDATE grant. Resolution uses `resolve_comment_report`. | — |
| `dm_reports` | Admins only. | Reporter must be the caller and `can_report_social_message` must confirm the received message is in an accessible conversation. | Admin-only RLS policy; no direct UPDATE grant. Resolution uses `resolve_dm_report`. | — |
| `admin_audit_log` | Admins only. | Admin may insert an event for themselves; moderation triggers record supported changes. | — | — |

`list_reported_images` exposes flagged/hidden post images and pending reported
comments containing links to admins only. Admins can approve, blur, or hide
post images with `resolve_reported_post_image`; each decision creates an audit
record. Hidden images remain readable by admins for review, but are denied to
community members by the Storage policy. Existing reported posts are backfilled
as flagged when the moderation migration is applied.

Report duplicate constraints remain enforced by unique indexes. Moderation
actions and audit-log access use `is_admin()` checks. No report or audit table is
readable by `anon`.

## Privacy and operational tables

| Table | SELECT | INSERT | UPDATE | DELETE |
| --- | --- | --- | --- | --- |
| `user_blocks` | Block owner only. | — direct write; `block_social_user` writes and removes both follow directions atomically. | — | — direct write; `unblock_social_user` removes the caller's block. |
| `user_mutes` | Mute owner only. | — direct write; `mute_social_user` writes the caller's setting. | — | — direct write; `unmute_social_user` removes the caller's setting. |
| `user_restricts` | Restriction owner only. | — direct write; `restrict_social_user` writes the caller's setting. | — | — direct write; `unrestrict_social_user` removes the caller's setting. |
| `rate_limits` | No client access; service role / trusted rate-limit functions only. | Same. | Same. | Same. |
| `username_login_attempts` | No client access; service role only. | Same. | Same. | Same. |
| `ai_mate_rate_limits` | No client access; updated by `consume_ai_mate_rate_limit()`. | No direct client insert. | No direct client update. | No client delete. |
| `password_verification_attempts` | No client access; Auth-hook RPC only. | No client insert. | No client update. | No client delete. |
| `password_verification_alerts` | No client access; Auth-hook RPC only. | No client insert. | No client update. | No client delete. |
| `user-data-exports` Storage bucket | Private bucket; clients (including authenticated users) are denied direct access. A signed URL generated by `export-my-data` grants temporary download access. | Service-role Edge Function only. | Service-role Edge Function only. | Service-role Edge Function only. |

The three privacy tables retain owner-only RLS policies, but authenticated table
write privileges are revoked so callers cannot bypass the associated RPC
behavior. All operational tables have RLS enabled; rate-limit and Auth-hook
state is not exposed through the public Data API.

The `prepare_social_account_deletion` RPC is executable only by `service_role`.
It marks the profile unavailable, scrubs authored posts, anonymizes comments,
removes sent DMs, and preserves surviving participants' conversation history.
The authenticated `delete-my-account` Edge Function removes owned post-image and
Story objects and authored video/thumbnail objects before invoking this RPC and
then deletes the Supabase Auth user; related profile and ownership rows are
removed by foreign-key cascades.

## Stories and expiration cleanup

[`20261130160000_stories.sql`](../supabase/migrations/20261130160000_stories.sql)
creates a private `stories` bucket limited to 5 MiB JPEG/PNG/WebP images.
Storage reads require an active, visible Story and exclude blocked or muted
authors; the client obtains a short-lived signed URL only when opening a Story.
Stories expire after 24 hours. The migration schedules
`cleanup-stories` daily at 03:00 UTC through `pg_cron` and `pg_net`. Before
relying on that schedule, add the project URL and service-role key to Supabase
Vault using the SQL Editor (do not commit these values):

```sql
select vault.create_secret('https://<project-ref>.supabase.co', 'supabase_url');
select vault.create_secret('<service-role-key>', 'service_role_key');
```

The cleanup function removes expired objects before deleting their rows. If
storage removal fails, it leaves the rows in place so the next scheduled run can
retry.

[`20261130170000_post_videos.sql`](../supabase/migrations/20261130170000_post_videos.sql)
creates private `post-videos` and `post-video-thumbnails` buckets. Authenticated
uploads are restricted to verified users' own UUID paths; video objects are
limited to 50 MiB and MP4/WebM, and JPEG thumbnails to 1 MiB. Video metadata and
both storage reads are filtered through parent-post visibility and mute/block
rules. The UI signs URLs only after the visibility-filtered metadata is read;
the buckets are private so direct public URLs cannot bypass private-post rules.
The `social-write` `create_video_post` action creates the post and its video row
after checking the 90-second limit, object metadata, verification, and the
5-per-hour rate limit.

## Web push and email digests

[`20261130180000_notifications_push_email.sql`](../supabase/migrations/20261130180000_notifications_push_email.sql)
adds owner-scoped notification preferences and push subscriptions. A notification
is not created when its actor is blocked by either participant or muted by the
recipient. Push delivery rechecks those rules and the recipient's category
preferences; email digests apply the same checks. Likes are grouped with
comments/post activity. In-app notifications continue to be recorded regardless
of email or push preference.

The migration queues push delivery through `pg_net` and schedules a daily
`email-digest` run at 09:00 UTC. Users may choose weekly digests instead, sent on
Monday. Existing Vault entries `supabase_url` and `service_role_key` are used
for cron and push delivery; create them as described in the Stories section
above. Configure the Edge Function secrets (never commit these values):

- `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT` for Web Push.
- `RESEND_API_KEY` and `NOTIFICATION_FROM_EMAIL` (or the existing
  `SECURITY_ALERT_FROM`) for email delivery.
- Build the site with `PUBLIC_VAPID_PUBLIC_KEY` set to the matching public
  VAPID key so the browser can create subscriptions.

The notification page uses `/sw.js`; browser push requires HTTPS (except local
development), a supported browser, and user-granted notification permission.
Email digest rows are marked sent only after Resend accepts the message.

## Installable PWA

The site publishes `/manifest.webmanifest` with 192px, 512px, and maskable
icons. `/sw.js` is registered from every page, precaches the home/feed shell and
its local assets, and uses an offline fallback at `/offline/` for uncached
navigation. Push and notification-click handlers remain in the same worker.
Production installation requires HTTPS; iOS users can install from Safari's
Share menu using “Add to Home Screen”.

## `post-images` Storage bucket

- The bucket is private and enforces a 5 MiB maximum object size and MIME types
  `image/jpeg`, `image/png`, and `image/webp`.
- Insert requires a verified Gen Z account and an object path whose first
  segment equals `auth.uid()`; each filename must be a UUID with an allowed
  image extension. Carousel uploads use an independent UUID per object.
- Authenticated members/admins can read an image only when its associated post
  is published and visible under `can_view_social_post_image`. Hidden posts,
  and blocked profiles are excluded. For ordinary members, private profiles
  require an accepted connection; admins can read published posts regardless of
  profile privacy. Images marked `hidden` are excluded for members; admins may
  still inspect them in the moderation queue.
- Updates are denied. A user may delete only their own image when it is not
  attached to any `post_images` row or the legacy primary image path.
- `post_images` uses `(post_id, order_index)` as its key, with indexes from 0
  through 9. Reads inherit the parent post's RLS visibility; only the primary
  image's moderation status is mirrored onto `posts`.
- The restrictive anonymous-access policy denies `anon` access to this bucket.

## Audit findings and verification

- No `USING (true)` or `WITH CHECK (true)` policy exists in the repository
  migrations.
- Fixed private-post leaks by using `can_view_social_post` in post/comment
  visibility, interaction RPCs, saved-post/report insertion, and image reads.
- Fixed post-report SELECT so reporters cannot read their own report rows;
  SELECT is admin-only.
- Fixed comment/message report insertion to validate target visibility and
  ownership through restricted helper functions.
- Revoked direct write access to block/mute/restrict tables so block cleanup
  cannot be bypassed; revoked the implicit/default `social_connections` table
  grants and retained authenticated SELECT only.
- Anonymous roles receive no direct SELECT policy/grant on the social tables.
  Public-profile content is available only through authenticated, visibility-
  checked RPCs.

This is a migration-based audit, not a live database catalog dump. The local
Postgres instance was unavailable during validation, so apply the migrations
and re-run `supabase db lint --local` against the target project's schema to
confirm there is no out-of-band policy or grant drift.

## Drafts and scheduled posts

[`20261130190000_drafts_scheduling.sql`](../supabase/migrations/20261130190000_drafts_scheduling.sql)
adds `posts.scheduled_at`, private author-only draft/scheduled reads, verified
insert/update rules, and a one-minute `pg_cron` publisher. Scheduled posts are
published and their feed timestamp refreshed once `scheduled_at` is due. The
composer routes creation through `social-write`; inserts use the existing
10-posts-per-hour database trigger, while status/schedule updates use the same
rate-limit bucket. Post mentions in drafts do not notify recipients until the
post is published. The `/drafts` view reads only the signed-in author's private
draft and scheduled rows and uses the Edge Function for updates and deletion.

## Groups

[`20261130200000_groups.sql`](../supabase/migrations/20261130200000_groups.sql)
adds public/private groups, membership, join requests, group-post links, and
persistent bans. `can_view_social_group` gates private group rows, and
`can_view_social_post` also rejects a private group's post for every viewer who
is not a member or approved requester. This shared post helper protects the
main feed and other post-backed views as well as the group feed. Member-list
and group-post reads filter users blocked in either direction. A narrow
`get_social_group_access` RPC exposes only the caller's membership/request
state so a private group can display a join-request state without disclosing
its content.

All group mutations are routed through the authenticated `social-write`
function; direct client table writes are revoked. Creation requires a verified
Gen Z community account and is limited to 5 groups per day. Joining/requesting
access requires the same gate and is limited to 20 attempts per hour. Group
posts require a verified member and are counted by the existing
`user:<id>:posts` 10-per-hour database trigger. Group moderation checks the
caller’s admin/moderator membership before using service-role operations.

## Pages

[`20261130210000_pages.sql`](../supabase/migrations/20261130210000_pages.sql)
adds public Pages, follows, owner/editor/viewer admins, and a `posts.page_id`
identity link. Page creation, following, profile updates, admin management, and
Page-post creation use authenticated `social-write` actions; direct client
table writes are revoked. Creation requires a verified Gen Z community account
and is limited to 3 Pages per day. Following requires the same gate and is
limited to 50 attempts per hour. Page posts are attributed to the acting admin
for block checks and share that admin's existing 10-posts-per-hour limit.

Public Page details and published Page posts are readable without membership.
`can_view_social_post` retains private-group and group-ban checks while adding
public Page-post visibility. Page follower counts and admin lists omit users
blocked by the viewer. The Page identity trigger snapshots the Page name and
avatar onto posts so existing feed and post-backed views render the Page
identity.

## Events

[`20261130220000_events.sql`](../supabase/migrations/20261130220000_events.sql)
adds public events, one RSVP per user/event, and `posts.event_id` for event
discussion. Event creation and RSVP changes go through authenticated
`social-write` actions, require a verified Gen Z community account, and are
limited to 5 events per day and 50 RSVP changes per hour. Event discussion uses
the existing 10-posts-per-hour limit. Direct event and RSVP mutations are
revoked; public details, filtered RSVP summaries, privacy-aware host details,
and filtered attendee lists use narrowly scoped grants/RPCs.

Only the event host or an owner/editor of its hosting Page can edit or delete
it. The shared `can_view_social_post` helper retains the Page and private-group
checks while making event discussion public and excluding authors blocked or
muted by the current viewer. Attendee lists and counts also omit blocked or
muted users. RSVP live updates broadcast only a refresh signal; clients reload
the filtered counts and attendee list from the database.
