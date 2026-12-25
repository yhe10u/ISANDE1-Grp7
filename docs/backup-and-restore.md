# Backup and restore

`scripts/backup/ici_backup.py` makes encrypted backups of the PostgreSQL database and restores them. The database holds everything the school must not lose: student records, grades, the audit trail, uploaded documents and issued PDFs.

| Command | What it does |
|---|---|
| `backup` | Makes one encrypted backup, copies it to a second place, removes old ones |
| `status` | Exits with an error when the newest backup is missing, old, damaged or has no second copy |
| `check FILE` | Restores a backup into a throwaway database, compares it with the original, removes it again |
| `restore FILE --into NAME` | Restores into a **new or empty** database. It never overwrites one that holds data |

Staff can keep working during a backup. Each backup carries a count and a fingerprint of every table, plus the table rules and number sequences. `check` and `restore` succeed only if all of them match.

## Decisions for the school

- **Where the second copy goes.** It must survive the loss of the building or the hosting account that holds the first one.
- **How much work may be lost.** With one backup a day, up to a day of work has to be entered again. Run it more often during enrollment and grading.
- **How long to keep backups.** The default keeps every backup of the last 14 days, then one a week for 8 weeks and one a month for 12 months. A record deleted at someone's request stays in older backups until those expire.
- **Who holds the private key.** At least two people, in two places.

## Set up

Use a Linux or macOS machine that can reach the database. Install Python 3.9 or newer, GnuPG, and the PostgreSQL client tools (`psql`, `pg_dump`, `pg_restore`) in the same version as the server or newer. On Windows, use WSL.

### 1. Make the key, on a different computer

The server gets only the public key, so someone who breaks into it cannot read old backups.

```sh
gpg --quick-generate-key "ICI backups" default default never
gpg --armor --export "ICI backups" > ici-backup-public.asc
gpg --armor --export-secret-keys "ICI backups" > ici-backup-PRIVATE.asc
```

Choose a strong passphrase. Store the private file on two USB drives in two locked places, and the passphrase separately from them. Check that both drives can be read. Then remove the key from this computer, where it is in two places: the file and gpg's own key storage.

```sh
rm ici-backup-PRIVATE.asc
gpg --delete-secret-keys "ICI backups"
```

> **If the private key or its passphrase is lost, every backup is unreadable. Nobody can recover them.**

Copy only `ici-backup-public.asc` to the server.

### 2. Make a database account that can only read

As the database owner:

```sql
CREATE ROLE ici_backup LOGIN;
\password ici_backup
GRANT pg_read_all_data TO ici_backup;
```

If your provider does not allow that grant, use the owner account for backups.

The script never asks for a password. Put it in `~/.pgpass` of the computer account that runs the backup, then run `chmod 600 ~/.pgpass`:

```
db.example.internal:5432:ici_local:ici_backup:the-password
```

### 3. Make the folders and the settings file

Run the backup from an ordinary computer account, here `icibackup`:

```sh
sudo install -d -o icibackup -m 700 /var/backups/ici /var/backups/ici-log
```

Save this as `/etc/ici-backup.env`, readable only by that account:

```sh
PGHOST=db.example.internal
PGPORT=5432
PGDATABASE=ici_local
PGUSER=ici_backup
PGSSLMODE=require
ICI_BACKUP_DIR=/var/backups/ici
ICI_BACKUP_PUBLIC_KEY=/etc/ici-backup-public.asc
ICI_BACKUP_COPY_DIR=/mnt/backup-drive/ici
```

**Put quotes around a value that contains a space**, for example `ICI_BACKUP_COPY_COMMAND="/opt/ici/upload.sh offsite"`.

| Setting | Meaning |
|---|---|
| `ICI_BACKUP_DIR` | Folder for the backups. Required; create it first |
| `ICI_BACKUP_PUBLIC_KEY` | The public key file. Required; there is no unencrypted mode |
| `ICI_BACKUP_COPY_DIR` | Second folder on another disk or a network drive. The backup fails if the drive is not connected |
| `ICI_BACKUP_COPY_SAME_DISK` | Set to `yes` only if that folder is synchronised to another machine |
| `ICI_BACKUP_COPY_COMMAND` | A command that uploads one file; the file's path is added at the end. It runs for the backup and for its `.json` details file, and is stopped after 6 hours |
| `ICI_BACKUP_KEEP` | Days, weeks and months to keep. Default `14,8,12`. Files sent by the upload command are not removed; set a rule at the storage provider |
| `ICI_BACKUP_PG_BIN` | Folder of the PostgreSQL tools, if they are not on the path. Scheduled jobs on macOS need this |
| `ICI_BACKUP_MAINTENANCE_DB` | For `check` and `restore`: the database to connect to while creating a new one. Default `postgres` |
| `ICI_BACKUP_ALLOW_SUPERUSER` | For `check` and `restore`: set to `yes` to use an administrator account anyway. See [Recovery](#recovery) |

### 4. Schedule it

In the crontab of that account (`crontab -e`), a backup every night at 01:30 and a check every morning that tells somebody about problems:

```
MAILTO=it@example.edu
30 1 * * * set -ae; . /etc/ici-backup.env; python3 /opt/ici/scripts/backup/ici_backup.py backup > /var/backups/ici-log/backup.log 2>&1
0  7 * * * set -ae; . /etc/ici-backup.env; python3 /opt/ici/scripts/backup/ici_backup.py status > /var/backups/ici-log/status.log 2>&1 || cat /var/backups/ici-log/status.log
```

Then test it before you rely on it:

1. Paste the backup line, from `set -ae`, into `sh -c '...'` as that account. The log must say `Copied it to` or `The copy command finished`.
2. Disconnect the second drive and run the status line. It must print a `PROBLEM`.
3. Check that a cron mail really arrives. Cron sends mail only if the computer can send mail.

[Monitoring](monitoring.md) also watches the backups and sends its own email through the school's mail server. When it is set up, the morning line is not needed.

A backup needs free space of about twice its own size while it runs. An unencrypted working file exists in `ICI_BACKUP_DIR` during that time. It is private to the account and removed at the end, also when the run fails or is stopped. After a power cut it stays until the next backup removes it, and `status` reports it.

## Every month: prove that it works

Use a computer with the private key and its own PostgreSQL server, not the live one. Once, as its administrator, create an ordinary account that may create databases:

```sql
CREATE ROLE ici_check LOGIN CREATEDB;
\password ici_check
```

Add it to `~/.pgpass` with `*` for the database, because a check uses a new one each time:

```
localhost:5432:*:ici_check:the-password
```

Then, with the second copy, so that copy is tested too:

```sh
export PGHOST=localhost PGUSER=ici_check
python3 scripts/backup/ici_backup.py check /path/to/ici-20260601T013000Z.tar.gpg
```

`check` and `restore` unpack the backup in the temporary folder, so that needs as much free space as the database. Set `TMPDIR` to use another folder.

To let [Monitoring](monitoring.md) remind you when a check is overdue, set `ICI_BACKUP_DIR` to a folder on that computer before the check. The check then writes `last-check.json` there. Copy that file into the backup folder on the server.

A good result ends with `can be restored`. Warnings above it name anything that still needs attention, such as a database left by an interrupted check.

## Recovery

1. **Stop the application**, so nobody adds records to a database you are about to leave.
2. **Do not delete the damaged database.** Rename it or leave it. It may hold work that is newer than the backup.
3. Bring the newest good backup, the private key and its passphrase to the recovery computer. Import the key with `gpg --import ici-backup-PRIVATE.asc`.

   If somebody broke into the server, use a copy from before that, taken from a place they could not reach. Anyone with the public key can make a file that looks like a backup.
4. Choose the database account that will **own** the tables, which is the one migrations use. Add it to `~/.pgpass` with `*` for the database, as above. Then restore into a new name:

   ```sh
   export PGHOST=... PGUSER=<owner account>
   python3 scripts/backup/ici_backup.py restore /path/to/ici-....tar.gpg --into ici_restored
   ```

   Continue only if it says `Verified`. If it reports a difference or a damaged file, use the other copy.

   - If the account may not create databases, let the administrator run `CREATE DATABASE ici_restored OWNER <owner account> TEMPLATE template0 ENCODING 'UTF8';` first.
   - An administrator (superuser) account is refused, because a forged backup could then run programs on the server. The account in `compose.yaml` is one. If it is the only account you have and you trust the file, set `ICI_BACKUP_ALLOW_SUPERUSER=yes`.
5. If the application connects with an account other than the owner, give that account its rights again. Backups leave them out on purpose. As the owner, in the restored database:

   ```sql
   GRANT USAGE ON SCHEMA public TO <application account>;
   GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO <application account>;
   GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO <application account>;
   REVOKE UPDATE, DELETE ON audit_logs, official_document_generations FROM <application account>;
   ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO <application account>;
   ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO <application account>;
   ```

   The last two cover tables that a later release adds.
6. Point `DB_URL` at the new database and start the same release of the application, or a newer one.
7. Sign in and check a few students, their grades and the audit log. Compare the newest records with what staff remember, and enter lost work again.
8. Remove the private key from the recovery computer: the file, and `gpg --delete-secret-keys "ICI backups"`.

### If the provider gives you one database with a fixed name

Create a new empty project and restore `--into` its database name. An empty database is accepted. If a restore was interrupted, start again with another empty project.

**With Supabase, switch off the Data API of the new project before you restore.** Otherwise anyone with the project's public key may be able to read student records. The script refuses a database that would give other accounts access to new tables, and prints the commands that close it.

### What is not in the backup

The application's settings. Keep `JWT_SECRET`, the database passwords and the mail settings in the school's password manager. With a new `JWT_SECRET` everyone has to sign in again; nothing else is lost.

## Before each upgrade

Run `backup`, then `status`, before you start a release with new migrations. That backup is kept for at least 14 days with the default settings. A migration cannot be undone; going back means restoring this backup with the old release.

## Limits

- A backup that meets an upgrade in progress lets it go first and tries again for about a minute. If it still cannot start, it stops with a message. Run it again afterwards.
- An upgrade that starts while a backup is running waits for the backup, and staff who need the same records wait too. Do not schedule both at the same time.
- Work saved after the last backup is lost. Recovering to an exact minute needs PostgreSQL's continuous archiving, which some hosting providers offer.
- Only the `public` schema is included. The application uses no other.
- `PUBLIC_UPLOAD_STORAGE_DIR` is not included. The application stores uploads in the database; that folder is an optional extra copy.
- The scheduled job checks the file, not the restore, because the server cannot decrypt it. Only the monthly `check` proves the restore.
- Not tested yet with the school's hosting provider. Run one `backup` and one `check` there before go-live.

## Tests

The tests need a **disposable** PostgreSQL server. They build the schema from the migrations and restore it, so a migration that cannot be restored fails here first.

```sh
ICI_BACKUP_TEST=1 PGHOST=localhost PGUSER=postgres python3 scripts/backup/test_ici_backup.py
```
