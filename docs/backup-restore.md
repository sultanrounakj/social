# Backup and restore

This project uses Supabase for its PostgreSQL database and Storage. Supabase
platform backups cover the database, not the bytes stored in Storage buckets.
Keep both backup types and periodically verify that you can restore them.

## Check Supabase database backups

1. Open the Tejoc project in the [Supabase Dashboard](https://supabase.com/dashboard).
2. Select **Database → Backups**.
3. Check the latest backup time and confirm that the backup is available before
   relying on it for recovery.

Supabase automatically takes daily database backups for Pro, Team, and
Enterprise projects. Pro projects retain the last 7 days of daily backups.
Retention and plan details can change; see the current
[Supabase Database Backups guide](https://supabase.com/docs/guides/platform/backups).

## Point-in-Time Recovery (PITR)

PITR is available as an add-on for Pro, Team, and Enterprise projects. Confirm
that it is enabled under **Database → Backups → Point in Time** before relying
on it. When PITR is enabled, Supabase no longer takes daily backups for the
project; PITR provides the recovery points instead.

To restore:

1. Open **Database → Backups → Point in Time** in the project Dashboard.
2. Choose **Start a restore**, select a recovery time within the displayed
   recovery window, and review the confirmation details.
3. Confirm only after coordinating the expected outage and data-loss window.

Restoring replaces the current database state with the selected point and makes
the project inaccessible during restoration. Changes after that point are not
included. If the current database must be preserved, restore to a new project
first. See Supabase's
[backup and PITR documentation](https://supabase.com/docs/guides/platform/backups)
for current pricing, retention, and restore guidance.

## Create manual backups

Install the [Supabase CLI](https://supabase.com/docs/guides/cli), authenticate,
and link this checkout to the intended project:

```sh
supabase login
supabase link --project-ref <project-ref>
```

The scripts use the linked **remote** project. Confirm the project reference
before running them. The database dump may prompt for the database password;
for a non-interactive run, provide `SUPABASE_DB_PASSWORD` through a secure
secret manager or shell environment, not a committed file.

```sh
npm run backup:db       # SQL roles, schema, and data
npm run backup:storage  # Storage object files
npm run backup          # Both, with the same UTC timestamp
```

By default, backups are written under the ignored `backups/` directory:

```text
backups/
  database/iconi-db-<UTC timestamp>.sql
  storage/<UTC timestamp>/
    post-images/
    stories/
    post-videos/
```

The SQL snapshot is created by three `supabase db dump` passes (roles, schema,
and data) and assembled in restore order. Files and directories are created
with owner-only permissions. Storage snapshots are copied into a new
timestamped directory; they do not delete or overwrite prior snapshots.

Set `BACKUP_ROOT` to store backups elsewhere, such as an encrypted mounted
volume:

```sh
BACKUP_ROOT=/mnt/secure-backups npm run backup
```

To also copy backups to an S3 bucket, set `BACKUP_S3_URI` to the bucket/prefix
and configure AWS credentials using the standard AWS CLI profile or
environment. The scripts use server-side AES-256 encryption for S3 uploads:

```sh
BACKUP_S3_URI=s3://company-backups/iconi AWS_PROFILE=production npm run backup
```

The database snapshot is uploaded under `database/`; Storage objects are
uploaded under `storage/<UTC timestamp>/`. The S3 destination must be
private, access-controlled, and covered by your organization's retention
policy. Do not use a public bucket for these backups.

## Restore from manual snapshots

### Database

Test a restore in a separate, compatible Supabase project or PostgreSQL
environment before using it for recovery. A manual SQL snapshot can be applied
with `psql`:

```sh
psql "$RESTORE_DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f backups/database/iconi-db-<UTC timestamp>.sql
```

Use the target's database connection string from its Dashboard and protect it
as a secret. Review the dump and target before executing it: restoring SQL into
an existing database can conflict with existing schemas or data. A logical SQL
dump is not a substitute for Supabase's managed daily backup/PITR recovery
process, and it does not contain Storage object bytes or platform settings.

### Storage

Recreate the same bucket names and privacy/access configuration in the target
project before uploading objects. After linking the Supabase CLI to the target,
copy each saved bucket directory back to its matching bucket, preserving object
paths. For example:

```sh
supabase storage cp --remote --recursive \
  "backups/storage/<UTC timestamp>/post-images" "ss:///post-images"
```

Repeat for `stories` and `post-videos`. Check `supabase storage cp --help` for
the installed CLI's path behavior, then verify restored object paths and access
policies in the Dashboard. Storage backups contain object files only; recreate
bucket settings and policies separately.

## Operational reminders

- Database backups do not restore deleted Storage objects. Keep the Storage
  snapshots independent of database daily backups and PITR.
- Keep at least one backup copy outside the Supabase project and outside the
  machine running these scripts.
- Restrict access to local backup directories and S3 credentials, and encrypt
  any removable or mounted backup media.
- Periodically run a restore drill in a non-production project and confirm that
  the application can read restored data and media.
