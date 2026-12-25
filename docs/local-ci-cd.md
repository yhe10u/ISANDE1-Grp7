# Local CI and CD

The checks and the deployment run on your own computer. GitHub Actions is not needed.

| Command | What it does |
|---|---|
| `python3 scripts/local/ci.py` | Runs every check on a clean copy of the current commit |
| `python3 scripts/local/deploy.py deploy` | Checks the newest `main` if needed, then runs it on this computer |
| `python3 scripts/local/deploy.py watch` | Does that every time `main` changes, until you stop it |
| `python3 scripts/local/deploy.py status` | Shows what is running and whether it works |
| `python3 scripts/local/deploy.py rollback` | Goes back to the release before this one |
| `python3 scripts/local/deploy.py stop` and `start` | For example after restarting the computer |

## What you need

macOS or Linux (on Windows, WSL), Python 3.9+, Java 21+, Node 22.12+, Git, GnuPG, OpenSSL and the PostgreSQL client tools, version 17 or newer. On a Mac:

```sh
brew install libpq gnupg
```

The first run downloads the project's packages, so it needs the internet and takes longer.

## CI: the checks

`ci.py` takes only what is in the commit, as a teammate would get it, and runs:

- all backend tests against a real PostgreSQL, and the packaging
- the frontend unit tests, schema tests and build
- the backup and restore tests
- the tests of the monitoring script
- the tests of these scripts and of the check that keeps demo tools away from real records

This takes about 5 minutes. The build that passed is kept, and that exact build is what `deploy.py` runs. A failed check names its log file.

| Option | Use |
|---|---|
| `--ref origin/main` | Check another commit, branch or tag |
| `--working-tree` | Check your files before you commit them. The result cannot be deployed |
| `--install-hook` | Run the checks before every `git push` from this clone, in all its worktrees. A branch without these scripts is pushed unchecked, with a message. `git push --no-verify` skips them once |

Passwords and addresses in your terminal, such as `DB_URL`, are not passed to the checks, so they cannot reach the shared database.

The browser journeys (Playwright) are not part of it. They need their own test accounts; see the README.

## CD: the deployment

The first `deploy` creates a private database server, a new secret for every password, and a first user. Open the address it prints. The user name and password are in `~/.ici-local/deploy/settings.env`.

Every later `deploy`:

1. runs the checks, unless this commit already passed
2. stops the running release and makes an encrypted backup
3. starts the new release and lets it update the database
4. opens the page, reads from the database through the application, and makes sure that a request without signing in is refused
5. **if anything fails, starts the earlier release again.** If the new one had changed the structure of the database, the backup is restored first

The application is away for a few seconds during a deployment, and longer when the database is large.

`rollback` returns to the release before. If the newer release changed the structure of the database, going back would lose what was saved since. It then stops and explains, and does it only with `--discard-new-work`. What is discarded stays in a backup and in its own database. `watch` does not bring back a release that you rolled back.

When a deployment or rollback is cut off, for example by a power cut, `status` says so. `start` then returns to the release that worked last.

## Where things are

Everything is in `~/.ici-local`, outside the repository. Set `ICI_LOCAL_HOME` to use another folder, with a path of at most about 70 characters.

| Folder | Contents |
|---|---|
| `builds/` | The last ten builds that passed |
| `ci-logs/` | The output of each check |
| `deploy/settings.env` | Ports, the first sign-in and application settings such as `SMTP_HOST`. Leave the two database passwords as they are |
| `deploy/logs/` | The output of the application |
| `deploy/backups/` | The encrypted backups made before each deployment. They are kept for a year |

To remove it all, including the database, run `deploy.py stop` and delete that folder.

## Limits

- **This is not a production server.** It is reachable from this computer only, without HTTPS. The backups and the key that opens them are on the same disk. For the school's server, follow [Backup and restore](backup-and-restore.md).
- It does not start by itself after a restart. Run `deploy.py start`.
- A check on one computer does not prove that the project builds on another.
- `.github/workflows/verify.yml` is still in the repository. A commit with `[skip ci]` in its message does not start it.
