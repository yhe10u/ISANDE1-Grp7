# Monitoring

`scripts/monitor/ici_monitor.py` runs every 5 minutes on the server and sends an email when the system or the backups stop working.

| Command | What it does |
|---|---|
| `run` | Does every check that is set up and sends an email if something changed |
| `status` | Shows the result of the last run. Exits with an error when something needs attention |
| `test-email` | Sends a test message |

## What it checks

Each check runs only when its setting is there. `run` lists the others as `NOT SET UP`, so read its output once after the setup.

| Check | Setting | It reports a problem when |
|---|---|---|
| Application | `ICI_MONITOR_URL` | The health address does not answer, or the application cannot read its database |
| Certificate | `ICI_MONITOR_CERT_DAYS` | The HTTPS certificate is not accepted, or ends in fewer days than this |
| Backups | `ICI_MONITOR_BACKUP_HOURS` | `ici_backup.py status` finds a problem, or the newest backup is older than this |
| Restore check | `ICI_MONITOR_RESTORE_DAYS` | The last successful `ici_backup.py check` is longer ago than this |
| Free space | `ICI_MONITOR_FOLDERS` | A disk that holds one of these folders has less than `ICI_MONITOR_FREE_GB` free |

The health address is `/api/public/health`. It answers `200` when the application can read its database and `503` when it cannot, within a few seconds. Anyone can open it; it shows nothing else.

## When it sends an email

- When a check fails **twice in a row**, so about 5 to 10 minutes after the problem began. A check that cannot run counts as failed.
- Once a day while the problem lasts.
- Once when it works again.

If an email cannot be sent, the run ends with an error and the next run tries again. If the mail server refuses only some of the receivers, the next runs try again for those alone, and `status` names them. The messages name the check, computer, folders and backup files. They contain no student data and no error text from the database.

## Set up

Do this on the server, with the account that makes the [backups](backup-and-restore.md), here `icibackup`. Other accounts cannot read the backup folder.

### 1. Make the folder and the password file

```sh
sudo install -d -o icibackup -m 700 /var/lib/ici-monitor
sudo install -o icibackup -m 600 /dev/null /etc/ici-monitor-mail-password
sudo nano /etc/ici-monitor-mail-password
```

Put only the password of the mail account in the second file. Use a mail account made for this purpose. The script refuses a password file that other accounts can open.

### 2. Make the settings file

Save this as `/etc/ici-monitor.env`, readable only by that account:

```sh
ICI_MONITOR_DIR=/var/lib/ici-monitor
ICI_MONITOR_URL=https://ici.example.edu.ph/api/public/health
ICI_MONITOR_CERT_DAYS=14
ICI_MONITOR_BACKUP_HOURS=26
ICI_MONITOR_RESTORE_DAYS=35
ICI_MONITOR_FOLDERS=/:/var/backups/ici
ICI_MONITOR_FREE_GB=5
ICI_MONITOR_SMTP_HOST=smtp.example.edu
ICI_MONITOR_SMTP_USER=ici-monitor@example.edu
ICI_MONITOR_SMTP_PASSWORD_FILE=/etc/ici-monitor-mail-password
ICI_MONITOR_MAIL_FROM=ici-monitor@example.edu
ICI_MONITOR_MAIL_TO="it@example.edu, principal@example.edu"
ICI_MONITOR_PING_URL="https://..."
```

**Put quotes around a value that contains a space, `&` or another special sign.** Without them the shell loses a part of the value, or all of it, without an error.

| Setting | Meaning |
|---|---|
| `ICI_MONITOR_DIR` | Private folder for what the monitor remembers. Required; create it first |
| `ICI_MONITOR_BACKUP_MINUTES` | How long the backup check may take. Default `4` |
| `ICI_MONITOR_FOLDERS` | Folders, separated by `:`. Name one on each disk that matters, also the disk of the database |
| `ICI_MONITOR_FREE_GB` | Default `5`. A backup needs about twice its own size while it runs |
| `ICI_MONITOR_SMTP_HOST`, `ICI_MONITOR_SMTP_PORT` | The mail server. The default port is `587` |
| `ICI_MONITOR_SMTP_SECURITY` | `starttls` (default), or `tls`, usually with port `465`. `none` is accepted only when the mail server is this computer |
| `ICI_MONITOR_SMTP_USER`, `ICI_MONITOR_SMTP_PASSWORD_FILE` | Leave both out if the mail server needs no password |
| `ICI_MONITOR_MAIL_FROM`, `ICI_MONITOR_MAIL_TO` | Sender and receivers. Name at least two people |
| `ICI_MONITOR_PING_URL` | The outside address. See the next step |

The backup and restore checks also need the settings in `/etc/ici-backup.env`.

### 3. Let somebody outside watch the monitor

When the whole server is off, nothing on it can send an email. Use an outside service that expects a call every few minutes and sends an email when the calls stop, often called a heartbeat or cron monitor. Put the address it gives you in `ICI_MONITOR_PING_URL` and let it wait 15 minutes. The address is a secret; the monitor does not print it. The service learns only that the monitor ran.

The monitor calls it after each run in which every check could run and any email that was due reached the mail server for every receiver. A problem that was found and reported does not stop the calls.

### 4. Schedule it

In the crontab of that account (`crontab -e`):

```
3-58/5 * * * * set -ae; . /etc/ici-backup.env; . /etc/ici-monitor.env; python3 /opt/ici/scripts/monitor/ici_monitor.py run > /var/lib/ici-monitor/run.log 2>&1
```

It starts 3 minutes after the full hour so that it does not start in the same second as the nightly backup.

Each run reads the newest backup and its second copy completely. If they are several gigabytes or on a slow drive, set `ICI_MONITOR_BACKUP_MINUTES=12`, use `3-58/15`, let the outside service wait 45 minutes, and use `status --max-age-minutes 40`.

## Test it before you rely on it

Open a shell as that account and load the settings:

```sh
set -a; . /etc/ici-backup.env; . /etc/ici-monitor.env; set +a
```

1. Run `python3 /opt/ici/scripts/monitor/ici_monitor.py test-email`. Every receiver must get it, and not among the spam.
2. Run `python3 /opt/ici/scripts/monitor/ici_monitor.py run`. Each check you want must say `OK`.
3. Outside school hours, stop the application for 15 minutes. An email with `PROBLEM: Application` must arrive, and one with `WORKING AGAIN` after you start it.
4. Remove the line from the crontab for an hour. The outside service must send its own email. Put the line back.

Repeat steps 1 and 4 twice a year, and whenever a receiver leaves the school.

## What it cannot notice

- **That the server is off, has no internet, or that cron stopped.** Only the outside service notices that.
- **That the disk with `ICI_MONITOR_DIR` is full.** The monitor then cannot remember what it saw, so it stops with an error and does not call the outside address. The free space check warns earlier.
- **That emails are not read,** or that the mail server accepts them and does not deliver them.
- **That people elsewhere cannot reach the system.** It asks from the server itself. The school's internet connection or the public name can fail without it noticing.
- **That a backup can be restored.** It only knows when somebody last proved it.
- **That a single page or function is broken.** It asks whether the application can read its database, not whether every screen works.
- **A second problem in the same check.** While `Backups` is failing, another problem with the backups appears in the next daily email, not at once.

## Tests

They use small web and mail servers on your own computer and need `openssl`. Nothing is sent.

```sh
python3 scripts/monitor/test_ici_monitor.py
```
