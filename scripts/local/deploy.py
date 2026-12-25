#!/usr/bin/env python3
"""Local CD: runs a tested build on this computer, with its own database, and goes back by itself when the new build does not work.

  deploy.py deploy [REF]     check the commit if needed, back up, start it, make sure it answers (default: origin/main)
  deploy.py watch            do that every time origin/main changes
  deploy.py status           what is running; exits 1 when something is wrong
  deploy.py rollback         return to the build before this one
  deploy.py stop | start     for example after restarting the computer

It never uses the shared database, a .env file or GitHub Actions. See docs/local-ci-cd.md.
"""
import argparse
import base64
import contextlib
import datetime
import os
from pathlib import Path
import re
import secrets
import shutil
import signal
import subprocess
import sys
import time

import ci
from common import (BUILDS, Busy, HOME, LocalError, ROOT, answer, clean_environment, client_tools, commit_of, git, only_one, port_in_use,
                    private_folder, quiet, read_json, say, server_running, server_tools, start_server, stop_server,
                    stop_when_asked, tree_hash, uninterrupted, wait_until, write_json)

HERE = Path(__file__).resolve().parent
BACKUP = ROOT / 'scripts/backup/ici_backup.py'
FOLDER = HOME / 'deploy'
STATE = FOLDER / 'state.json'
SETTINGS = FOLDER / 'settings.env'
DATA = FOLDER / 'postgres-data'
KEYS = FOLDER / 'gpg'
BACKUPS = FOLDER / 'backups'
LOGS = FOLDER / 'logs'
OWNER = 'ici_owner'
OURS = ('WEB_PORT', 'APP_PORT', 'DATABASE_PORT', 'DATABASE_PASSWORD', 'DATABASE_ADMIN_PASSWORD')  # not passed to the application
START_SECONDS = 180


# ---- state, settings and database ---------------------------------------------------------------------------------------------

def read_state():
    """What is deployed: commit, database, and how to go back. `unfinished` or `first` stay in it when a deployment was cut off."""
    state = read_json(STATE)
    if not state and STATE.exists():
        # Without this, the next deployment would quietly begin with an empty database.
        raise LocalError(f'{STATE} cannot be read, so it is not known which database is in use. Restore that file, for example from Time Machine. '
                         'To begin again with an empty database instead, delete it; the earlier databases are kept.')
    return state


def settings():
    values = {}
    for line in SETTINGS.read_text().splitlines():
        if line.strip() and not line.lstrip().startswith('#'):
            name, _, value = line.partition('=')
            values[name.strip()] = value.strip()
    return values


def set_up():
    """Makes the settings, the database server and the backup key once. Every secret is new and stays on this computer."""
    if len(f'{KEYS}/S.gpg-agent.browser') > 103:
        raise LocalError(f'{HOME} is too long a path for GnuPG. Choose a shorter ICI_LOCAL_HOME.')
    private_folder(FOLDER)
    for folder in (BACKUPS, LOGS, KEYS):
        private_folder(folder)
    if not SETTINGS.exists():
        def password():
            return 'Aa1-' + secrets.token_urlsafe(18)
        partial = SETTINGS.with_name('settings.partial')
        partial.touch(mode=0o600)
        partial.write_text(f'''# Settings of the local deployment. Private: do not share or commit this file.
# Other settings of the application, such as SMTP_HOST, can be added here. Run deploy.py stop and deploy.py start afterwards.
WEB_PORT=8090
APP_PORT=8091
DATABASE_PORT=55432

# These two belong to the database that was made with them. Do not change them here.
DATABASE_PASSWORD={password()}
DATABASE_ADMIN_PASSWORD={password()}
JWT_SECRET={base64.b64encode(secrets.token_bytes(32)).decode()}

# The first sign-in. Used only when the database is new.
BOOTSTRAP_ADMIN_USERNAME=local_admin
BOOTSTRAP_ADMIN_EMAIL=local_admin@example.invalid
BOOTSTRAP_ADMIN_PASSWORD={password()}
''')
        partial.rename(SETTINGS)
        say(f'Created the settings. The first user name and password are in {SETTINGS}')
    values = settings()
    if not (DATA / 'PG_VERSION').exists():
        (FOLDER / 'pgpass').unlink(missing_ok=True)
    check_passwords(values)
    if not (DATA / 'PG_VERSION').exists():
        first = FOLDER / 'first-password'
        first.touch(mode=0o600)
        first.write_text(values['DATABASE_ADMIN_PASSWORD'])
        partial = DATA.with_name('postgres-data.partial')
        shutil.rmtree(partial, ignore_errors=True)
        try:
            quiet([server_tools() / 'initdb', '-D', partial, '-U', 'postgres', '-A', 'scram-sha-256', '--pwfile', first, '-E', 'UTF8', '--data-checksums'],
                  'Creating the database server', env=clean_environment())
        finally:
            first.unlink()
        partial.rename(DATA)
    if not (FOLDER / 'backup-public.asc').exists():
        gpg = dict(env=clean_environment(GNUPGHOME=str(KEYS)))
        if not quiet(['gpg', '--batch', '--list-secret-keys', '--with-colons'], 'Reading the backup key', **gpg):
            quiet(['gpg', '--batch', '--passphrase', '', '--pinentry-mode', 'loopback', '--quick-generate-key', 'ICI local deployment', 'default', 'default', 'never'],
                  'Creating the backup key', **gpg)
        write_text(FOLDER / 'backup-public.asc', quiet(['gpg', '--batch', '--armor', '--export', 'ICI local deployment'], 'Exporting the backup key', **gpg) + '\n')


def check_passwords(values):
    """The passwords live in the database too, so a change in the settings alone only locks everyone out."""
    file = FOLDER / 'pgpass'
    text = f"127.0.0.1:*:*:{OWNER}:{values['DATABASE_PASSWORD']}\n127.0.0.1:*:*:postgres:{values['DATABASE_ADMIN_PASSWORD']}\n"
    if not file.exists():
        file.touch(mode=0o600)
        file.write_text(text)
    elif file.read_text() != text:
        raise LocalError(f'DATABASE_PASSWORD or DATABASE_ADMIN_PASSWORD was changed in {SETTINGS}, but the database still has the earlier ones. '
                         f'Put them back. They are at the end of the lines in {file}')


def write_text(path, text):
    partial = path.with_name(path.name + '.partial')
    partial.write_text(text)
    partial.rename(path)


def database_environment(user=OWNER, **extra):
    return clean_environment(PGHOST='127.0.0.1', PGPORT=settings()['DATABASE_PORT'], PGUSER=user, PGPASSFILE=str(FOLDER / 'pgpass'), PGCONNECT_TIMEOUT='10', **extra)


def psql(database, sql, user=OWNER):
    return quiet([Path(client_tools()) / 'psql', '-X', '-q', '-A', '-t', '-w', '-v', 'ON_ERROR_STOP=1', '-d', database], 'A database request', input=sql,
                 env=database_environment(user))


def start_database():
    values = settings()
    check_passwords(values)
    if not server_running(DATA):
        need_free(int(values['DATABASE_PORT']), 'DATABASE_PORT')
        start_server(DATA, values['DATABASE_PORT'], LOGS / 'postgres.log')
    if psql('postgres', f"SELECT count(*) FROM pg_roles WHERE rolname='{OWNER}'", 'postgres') == '0':
        # An ordinary account: the application and the restore never need an administrator.
        psql('postgres', f"CREATE ROLE {OWNER} LOGIN CREATEDB PASSWORD '{values['DATABASE_PASSWORD']}'", 'postgres')


def migrations(database):
    """Changes whenever a release altered the structure of the database."""
    if psql(database, "SELECT to_regclass('public.flyway_schema_history') IS NOT NULL") != 't':
        return 'none'
    return psql(database, "SELECT coalesce(max(installed_rank),0)||'/'||coalesce(string_agg(coalesce(checksum,0)::text,',' ORDER BY installed_rank),'') FROM flyway_schema_history")


# ---- running programs --------------------------------------------------------------------------------------------------

def running(name):
    """The number and commit of every program of ours that runs. Found by its command, so one from a run that was cut off is found too."""
    builds = re.escape(str(BUILDS))
    command = {'app': re.escape(' '.join(map(str, app_command(BUILDS / 'COMMIT')[1:]))).replace('COMMIT', '([0-9a-f]{40})'),
               'web': rf'\S.*/web\.py {builds}/([0-9a-f]{{40}})/web \d+ \d+'}[name]
    listed = subprocess.run(['ps', 'xww', '-o', 'pid=,command='], capture_output=True, text=True, check=True).stdout
    return [(int(pid), commit) for pid, commit in re.findall(rf'^ *(\d+) .* {command}$', listed, re.M)]


def need_free(port, setting):
    if port_in_use(port):
        raise LocalError(f'Port {port} is used by another program. Stop it, or choose another {setting} in {SETTINGS}')


def launch(command, folder, environment, log):
    with open(log, 'a') as output, uninterrupted():
        try:
            subprocess.Popen([str(part) for part in command], cwd=folder, env=environment, stdin=subprocess.DEVNULL, stdout=output, stderr=subprocess.STDOUT,
                             start_new_session=True)
        except OSError as error:
            raise LocalError(f'{command[0]} could not be started: {error.strerror}. See "What you need" in docs/local-ci-cd.md.') from None


def halt(name):
    for number, seconds in ((signal.SIGTERM, 40), (signal.SIGKILL, 10)):
        for pid, _ in running(name):
            with contextlib.suppress(ProcessLookupError):
                os.kill(pid, number)
        if wait_until(lambda: not running(name), seconds):
            return
    raise LocalError(f'The {name} program does not stop: {running(name)}')


def app_command(build):
    chosen = Path(os.environ.get('JAVA_HOME') or '/') / 'bin/java'  # the same choice as Maven, which built it
    return [chosen if chosen.exists() else 'java', '-jar', build / 'app.jar']


def start_programs(commit, database, first=False):
    values, build = settings(), BUILDS / commit
    need_free(int(values['APP_PORT']), 'APP_PORT')
    need_free(int(values['WEB_PORT']), 'WEB_PORT')
    environment = clean_environment(**{name: value for name, value in values.items() if name not in OURS})
    environment.update(DB_URL=f"jdbc:postgresql://127.0.0.1:{values['DATABASE_PORT']}/{database}", DB_USER=OWNER, DB_PASSWORD=values['DATABASE_PASSWORD'],
                       SERVER_PORT=values['APP_PORT'], SERVER_ADDRESS='127.0.0.1', BOOTSTRAP_ADMIN_ENABLED='true' if first else 'false')
    launch(app_command(build), build, environment, LOGS / f'{commit[:12]}.log')
    launch([sys.executable, '-B', HERE / 'web.py', build / 'web', values['WEB_PORT'], values['APP_PORT']], build, clean_environment(), LOGS / 'web.log')


def stop_programs():
    halt('web')
    halt('app')


def unhealthy(commit):
    """The first thing that does not work, or None. Everything is asked through the web address, as a browser would."""
    for name in ('app', 'web'):
        found = [item for _, item in running(name)]
        if not found:
            return f"the {'application' if name == 'app' else 'web server'} is not running"
        if found != [commit]:
            return f"another release is running: {', '.join(item[:9] for item in found)}"
    site = f"http://127.0.0.1:{settings()['WEB_PORT']}"
    page = answer(site + '/')
    if not page or page[0] != 200 or b'<div id="root"' not in page[1]:
        return 'the web page does not open'
    public = answer(site + '/api/public/enrollment/reference-data')  # reads the database
    if not public or public[0] != 200:
        return f"the application cannot read its database ({public[0] if public else 'no answer'})"
    private = answer(site + '/api/auth/me')
    if not private or private[0] != 401:
        return f"a request without signing in is not refused ({private[0] if private else 'no answer'})"
    return None


def wait_until_healthy(commit):
    end = time.monotonic() + START_SECONDS
    problem = 'no answer'
    while time.monotonic() < end:
        problem = unhealthy(commit)
        if not problem:
            return
        if problem.endswith('is not running'):
            break  # it stopped by itself, so waiting does not help
        time.sleep(0.5)
    raise LocalError(f"{commit[:9]} does not work: {problem}. See {LOGS / (commit[:12] + '.log')}.")


# ---- backups -----------------------------------------------------------------------------------------------------------

def backup_tool(*arguments, **extra):
    environment = database_environment(GNUPGHOME=str(KEYS), ICI_BACKUP_DIR=str(BACKUPS), ICI_BACKUP_PUBLIC_KEY=str(FOLDER / 'backup-public.asc'),
                                       ICI_BACKUP_PG_BIN=client_tools(), ICI_BACKUP_KEEP='365,8,12',  # going back may need any of them
                                       **extra)
    return quiet([sys.executable, '-B', BACKUP, *arguments], f'The {arguments[0]}', env=environment)


def back_up(database):
    backup_tool('backup', PGDATABASE=database)
    return read_json(BACKUPS / 'last-run.json')['file']


def restore(file):
    name = 'ici_local_' + datetime.datetime.now().strftime('%Y%m%d_%H%M%S')
    backup_tool('restore', str(BACKUPS / file), '--into', name)
    return name


# ---- deployment --------------------------------------------------------------------------------------------------------

def tested_build(commit):
    build = BUILDS / commit
    record = read_json(build / 'build.json')
    if not record:
        raise LocalError(f'{commit[:9]} has no tested build.')
    check = tree_hash(build, skip='build.json')
    if check != record['hash']:
        raise LocalError(f'The build of {commit[:9]} was changed after it was tested, so it is not used. Run ci.py --ref {commit[:9]} again.')
    return record


def go_back(state, database_before, saved, reason):
    """Starts the earlier release again. Its database comes back from the backup if the new release changed the structure."""
    stop_programs()
    say(f'{reason} Going back to {state["commit"][:9]}.')
    database = state['database']
    if database_before and migrations(database) != database_before:
        database = restore(saved)
        say(f'The new release had changed the database, so the backup was restored into {database}. '
            f"{state['database']} was left as it is, for inspection.")
        state = {**state, 'database': database}
    write_json(STATE, {name: value for name, value in state.items() if name != 'unfinished'})
    start_programs(state['commit'], database)
    wait_until_healthy(state['commit'])
    say(f'{state["commit"][:9]} works again.')


def undo(state, database_before, saved, error, message):
    """Returns to the earlier release. After Ctrl-C or `kill` the command then still ends, also when it is `watch`."""
    asked = not isinstance(error, Exception)
    try:
        go_back(state, database_before, saved, 'Stopped.' if asked else str(error))
    except LocalError as problem:
        if not asked:
            raise
        say(str(problem))
    if asked:
        raise error
    raise LocalError(message) from None


def save(state):
    write_json(STATE, {**state, 'migrations': migrations(state['database']), 'deployed': datetime.datetime.now().astimezone().isoformat(timespec='seconds')})


def finish_interrupted(state):
    """A power cut during a deployment or a rollback can leave the wrong release running, or a database that the new one changed."""
    left = state.get('unfinished')
    if left:
        go_back(state, left['migrations'], left['backup'], 'The last deployment or rollback was cut off.')
        return read_state()
    return state


def begin(commit, title, state):
    """The first deployment. It is written down before it starts, so that one that was cut off goes on with the same database."""
    stop_programs()
    database, fresh = state.get('database'), not state
    if fresh:
        database = 'ici_local'
        earlier = psql('postgres', "SELECT string_agg(datname, ', ' ORDER BY datname) FROM pg_database WHERE datname LIKE 'ici\\_local%'")
        if earlier:
            database = 'ici_local_' + datetime.datetime.now().strftime('%Y%m%d_%H%M%S')
            say(f'Beginning with a new, empty database, because {STATE} does not exist. Still there, and not used: {earlier}')
        psql('postgres', f"CREATE DATABASE {database} TEMPLATE template0 ENCODING 'UTF8'")
    state = {'commit': commit, 'title': title, 'database': database, 'first': True}
    try:
        if not fresh and migrations(database) != 'none':
            back_up(database)
        write_json(STATE, state)
        start_programs(commit, database, first=True)
        wait_until_healthy(commit)
    except BaseException as error:
        stop_programs()
        if fresh:  # made a moment ago by this run, and never used
            STATE.unlink(missing_ok=True)
            psql('postgres', f'DROP DATABASE {database}')
            raise
        if not isinstance(error, Exception):
            raise
        raise LocalError(f'{error} The first deployment was cut off earlier, so its database {database} was kept. '
                         f'To begin with an empty one instead, delete {STATE}') from None
    del state['first']
    return state


def deploy(commit):
    """Replaces the running release. The commit must have passed every check."""
    record = tested_build(commit)
    with only_one('deploy'):
        set_up()
        start_database()
        state = finish_interrupted(read_state())
        if state.get('commit') == commit and 'first' not in state:
            # Not a new deployment: the release to go back to stays the one before it.
            if unhealthy(commit):
                stop_programs()
                start_programs(commit, state['database'])
                wait_until_healthy(commit)
            say(f"Running {commit[:9]} at http://127.0.0.1:{settings()['WEB_PORT']}")
            return
        began = time.monotonic()
        say(f"Deploying {commit[:9]} {record['title']}")
        if not state or 'first' in state:
            save(begin(commit, record['title'], state))
        else:
            before = saved = None
            try:
                stop_programs()  # nothing can be saved between the backup and the new release
                before = migrations(state['database'])
                saved = back_up(state['database'])
                write_json(STATE, {**state, 'unfinished': {'commit': commit, 'migrations': before, 'backup': saved}})
                start_programs(commit, state['database'])
                wait_until_healthy(commit)
                save({'commit': commit, 'title': record['title'], 'database': state['database'],
                      'previous': {'commit': state['commit'], 'migrations': before, 'backup': saved}})
            except BaseException as error:
                undo(state, before, saved, error, f'{commit[:9]} was NOT deployed.')
        say(f"Running {commit[:9]} at http://127.0.0.1:{settings()['WEB_PORT']} after {round(time.monotonic() - began)} s.")


def rollback(discard):
    with only_one('deploy'):
        state = need_state()
        start_database()
        if state.get('unfinished'):
            finish_interrupted(state)
            return  # that was a step back already
        previous = state.get('previous')
        if not previous:
            raise LocalError('There is no earlier release to go back to.')
        record = tested_build(previous['commit'])
        changed = migrations(state['database']) != previous['migrations']
        if changed and not discard:
            raise LocalError(f"{state['commit'][:9]} changed the structure of the database. Going back means restoring the backup from before it, "
                             f"which loses everything saved since {state['deployed']}. If that is what you want: deploy.py rollback --discard-new-work")
        now_running = saved = None
        try:
            stop_programs()
            now_running = migrations(state['database'])
            saved = back_up(state['database'])  # also of what is discarded
            database = restore(previous['backup']) if changed else state['database']
            write_json(STATE, {**state, 'unfinished': {'commit': previous['commit'], 'migrations': now_running, 'backup': saved}})
            start_programs(previous['commit'], database)
            wait_until_healthy(previous['commit'])
            save({'commit': previous['commit'], 'title': record['title'], 'database': database, 'rejected': state['commit']})
        except BaseException as error:
            undo(state, now_running, saved, error, 'The rollback did not work, so nothing changed.')
        say(f"Running {previous['commit'][:9]} again." + (f' The newer data is in {BACKUPS / saved} and in the database {state["database"]}.' if changed else ''))


def need_state():
    state = read_state()
    if not state:
        raise LocalError('Nothing is deployed yet. Run: deploy.py deploy')
    return state


def start():
    with only_one('deploy'):
        state = need_state()
        tested_build(state['commit'])
        start_database()
        state = finish_interrupted(state)
        if unhealthy(state['commit']):
            stop_programs()
            start_programs(state['commit'], state['database'], first='first' in state)
            wait_until_healthy(state['commit'])
        if state.pop('first', None):
            save(state)
        say(f"Running {state['commit'][:9]} at http://127.0.0.1:{settings()['WEB_PORT']}")


def stop():
    with only_one('deploy'):
        stop_programs()
        if (DATA / 'PG_VERSION').exists():
            stop_server(DATA)
        say('Stopped. The database and the backups are kept.')


def status():
    state = need_state()
    problem = 'the last deployment or rollback was cut off' if state.get('unfinished') or state.get('first') else unhealthy(state['commit'])
    say(f"Release   {state['commit'][:9]} {state.get('title', '')}\nDeployed  {state.get('deployed')}\nAddress   http://127.0.0.1:{settings()['WEB_PORT']}\n"
        f"Database  {state['database']}\nSign-in   see {SETTINGS}\nBackups   {BACKUPS}")
    if problem:
        with only_one('deploy'):
            pass  # a deployment that is still busy is not a problem; this says so and stops here
        raise LocalError(f'PROBLEM   {problem}. Try: deploy.py start')
    say('Working   yes')


def check_and_deploy(ref):
    if ref.startswith('origin/'):
        git('fetch', '--quiet', 'origin', ref.split('/', 1)[1])
    commit = commit_of(ref)
    state = read_state()
    if state.get('commit') == commit and not {'first', 'unfinished'} & set(state) and not unhealthy(commit):
        say(f'{commit[:9]} is already running.')
        return
    if not ci.passed(commit) and not ci.check(commit):
        raise LocalError(f'{commit[:9]} did not pass the checks, so it was not deployed.')
    deploy(commit)


def watch(ref, minutes):
    """Tries each new commit once. One that fails, or that was rolled back by hand, is left alone until there is a newer one."""
    if not ref.startswith('origin/'):
        raise LocalError('watch follows a branch on the server, such as origin/main.')
    say(f'Following {ref}, every {minutes:g} minutes. Stop with Ctrl-C.')
    tried = None
    while True:
        try:
            git('fetch', '--quiet', 'origin', ref.split('/', 1)[1])
            commit = commit_of(ref)
            state = read_state()
            if commit not in (tried, state.get('commit'), state.get('rejected')):
                tried = commit
                check_and_deploy(commit)
        except Busy as error:
            tried = None  # it was not tried
            say(f"{datetime.datetime.now().strftime('%H:%M')} {error}")
        except LocalError as error:  # for example no network, or a commit that fails
            say(f"{datetime.datetime.now().strftime('%H:%M')} {error}")
        time.sleep(minutes * 60)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest='command', required=True)
    item = commands.add_parser('deploy')
    item.add_argument('ref', nargs='?', default='origin/main')
    item = commands.add_parser('watch')
    item.add_argument('ref', nargs='?', default='origin/main')
    item.add_argument('--minutes', type=float, default=5)
    commands.add_parser('status')
    commands.add_parser('start')
    commands.add_parser('stop')
    commands.add_parser('rollback').add_argument('--discard-new-work', action='store_true')
    arguments = parser.parse_args()
    os.umask(0o077)
    stop_when_asked()
    try:
        {'deploy': lambda: check_and_deploy(arguments.ref), 'watch': lambda: watch(arguments.ref, arguments.minutes), 'status': status, 'start': start,
         'stop': stop, 'rollback': lambda: rollback(arguments.discard_new_work)}[arguments.command]()
    except LocalError as error:
        raise SystemExit(str(error)) from None
    except KeyboardInterrupt:
        raise SystemExit('Stopped.') from None


if __name__ == '__main__':
    main()
