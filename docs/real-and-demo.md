# Real and demo databases

ICI Local works in one of two environments. Each needs its own database, so demo data and school records never mix.

| `ICI_ENVIRONMENT` | For |
|---|---|
| `demo` (also when it is not set) | Presentations, training, development and tests |
| `real` | The school's own records |

Any other value stops the start.

The first start marks the database with its environment. After that, an application set to the other environment refuses to start with it, before it changes anything. The mark is one row in the table `database_purpose`. It is part of every backup, so a restored copy of real records is still marked `real`.

The demo tools (`prepare-demo.py`, `seed-academic-demo.py`, `seed-sprint-demo.py`, `provision-review-accounts.py` and the live browser tests) ask the running application first and stop if it answers `real`. The question is `GET /api/public/environment`.

## Set up a real database next to a demo one

1. Create an ordinary account and a new, empty database. As the database administrator, in `psql`:

   ```sql
   CREATE ROLE ici_real LOGIN;
   \password ici_real
   CREATE DATABASE ici_real OWNER ici_real TEMPLATE template0 ENCODING 'UTF8';
   REVOKE CONNECT ON DATABASE ici_real FROM PUBLIC;
   ```

   The last line keeps other ordinary accounts out, such as one used for a demo. The account in `compose.yaml` is an administrator, so do not use it for the application here.
2. Make a separate settings file that only the account running the application can read (`chmod 600`):

   ```sh
   ICI_ENVIRONMENT=real
   DB_URL=jdbc:postgresql://localhost:5432/ici_real
   DB_USER=ici_real
   DB_PASSWORD=...
   JWT_SECRET=...
   SERVER_PORT=8082
   ```

   Make a new `JWT_SECRET` with `openssl rand -base64 32`. **Never use the same key for demo and real:** a sign-in from one would then count in the other. `SERVER_PORT` matters only if both run on one computer.
3. Add the settings for the [first administrator](authentication.md), e-mail ([notifications](notifications.md)), the upload scan ([public form](public-apply-security.md)) and the [reverse proxy](tls-and-reverse-proxy.md).
4. Load the file in a new terminal or service that has no demo settings, and start the application. The log says `This database is now marked: real`.
5. Connect the web app to this backend. **It uses port 8081 unless you change it, and that may be the demo system.**
   - Behind Nginx: write `8082` instead of `8081` in every `proxy_pass` line of the [template](tls-and-reverse-proxy.md).
   - With Vite, from `ICILocal2.0/frontend`: `ICI_API_URL=http://127.0.0.1:8082 npm run dev`.

   Then open `/api/public/environment` at the address where staff open the web app, for example `https://ici.example.edu.ph/api/public/environment`. Go on only if it answers `{"environment":"real"}`.
6. Sign in at that address, set `BOOTSTRAP_ADMIN_ENABLED=false` and remove the bootstrap password. The next start insists on this.
7. Set up [backups](backup-and-restore.md) for `ici_real`.

## What stops a real start

The application lists every problem at once. It names the settings and never shows their values.

| Stops when | Correct it |
|---|---|
| The database is marked for demo data | Check `DB_URL`, or [fix a wrong mark](#fix-a-wrong-mark) |
| The database is not marked but holds records | [Mark an existing real database](#mark-an-existing-real-database) |
| `JWT_SECRET` is shorter than 32 bytes, readable text, only small letters, contains a word such as `secret` or `change`, or repeats itself too much. This finds common mistakes, not every weak key, so always generate it | `openssl rand -base64 32` |
| `DB_PASSWORD` is the example value | Choose a password for the database account |
| `DB_USER` is a superuser or may act as one | Use an ordinary account |
| The database is on another computer and encryption is not required | Add `sslmode=verify-full` to `DB_URL`. If the server has no certificate that can be checked, use at least `sslmode=require` |
| `BOOTSTRAP_ADMIN_ENABLED` is `true` and staff accounts exist | Set it to `false` |
| E-mail goes to another computer without encryption | `SMTP_STARTTLS=true` |
| `UPLOAD_MALWARE_SCAN_MODE` is `disabled` | `clamav` |
| `PUBLIC_APPLY_RATE_LIMIT_ENABLED` is `false` | `true` |
| `PUBLIC_UPLOAD_STORAGE_DIR` is missing, a relative path, in a temporary folder, not writable or open to other accounts | Create the folder, `chmod 700` it and give its full path, or leave the setting empty |

These are only warnings in the log: no e-mail server, no ClamAV, an incomplete Turnstile setup, no forwarded visitor addresses, and a `SERVER_ADDRESS` that other computers can reach. Read the log after the first start.

In `demo` none of these rules apply.

## Fix a wrong mark

A normal start never changes a mark. If a start is refused, first check `DB_URL` and `ICI_ENVIRONMENT`. Usually one of them is wrong and the mark is right.

**The real database is marked `demo`.** This happens if its first start had no `ICI_ENVIRONMENT=real`.

1. Stop every application that uses the database, and make a [backup](backup-and-restore.md).
2. Look through the staff accounts, school years, applications and students. **If a demo tool or a demonstration ever used this database, do not mark it as real.** Create a new database and enter or import the real records there.
3. Otherwise connect to it as its owner and run:

   ```sql
   INSERT INTO database_purpose(purpose) VALUES ('real') ON CONFLICT (only_row) DO UPDATE SET purpose = 'real';
   ```

4. Set `ICI_ENVIRONMENT=real` and start. The audit log keeps the change.

**A demo database is marked `real`.** Leave it, and create a new demo database. Do not turn `real` into `demo`: that would let demo tools write into it, and a copy of real records stays confidential.

## Mark an existing real database

A database from an earlier release, or restored from its backup, has no mark. With `ICI_ENVIRONMENT=real` the start stops if such a database already holds staff accounts, applications or students, because only a person can tell whether they are real. Follow steps 1 to 4 above.

**Set `ICI_ENVIRONMENT=real` before you upgrade a real database.** Without it, the upgrade marks the database `demo` and the log warns that it already held records.

## Limits

- A release from before the mark does not check it. Do not start one with a real database for a demo.
- The mark protects against mistakes. It does not replace database passwords and access rights.
