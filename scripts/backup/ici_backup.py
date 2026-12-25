#!/usr/bin/env python3
"""Back up, check and restore the ICI Local 2.0 database.

  ici_backup.py backup              make one encrypted backup, copy it to a second place, remove old ones
  ici_backup.py status              exit 1 when the newest backup is missing, old, damaged or has no second copy
  ici_backup.py check FILE          restore into a throwaway database, compare every table, drop it again
  ici_backup.py restore FILE --into NAME   restore into a NEW or EMPTY database; an existing one is never overwritten

Runs on Linux and macOS and needs Python 3.9+, gpg, and PostgreSQL's psql, pg_dump and pg_restore (no older than the server).
The connection comes from the standard PGHOST, PGPORT, PGUSER, PGDATABASE and PGPASSFILE settings.
See docs/backup-and-restore.md for the settings, the schedule and the recovery steps.
"""
import argparse
import contextlib
from datetime import datetime, timedelta, timezone
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shlex
import shutil
import signal
import subprocess
import sys
import tarfile
import tempfile
import time

NAME = re.compile(r'^ici-(\d{8}T\d{6}Z)\.tar\.gpg$')
FORMAT = 1
MB = 1024 * 1024


class BackupError(Exception):
    """A problem the operator can act on. Its message is shown without a stack trace."""


def say(message):
    print(message, flush=True)


# ---- settings and tools ------------------------------------------------------------------------------------------------

def setting(name, default=None):
    return os.environ.get(name, '').strip() or default


def backup_dir():
    value = setting('ICI_BACKUP_DIR')
    if not value:
        raise BackupError('Set ICI_BACKUP_DIR to the folder that holds the backups.')
    path = Path(value)
    if not path.is_dir():
        raise BackupError(f'The backup folder {path} does not exist.')
    return path


def copy_dir(primary):
    value = setting('ICI_BACKUP_COPY_DIR')
    if not value:
        return None
    path = Path(value)
    # Never create it: a missing folder usually means the drive is not connected.
    if not path.is_dir():
        raise BackupError(f'The second backup folder {path} does not exist. Is the drive connected?')
    if path.stat().st_dev == primary.stat().st_dev and setting('ICI_BACKUP_COPY_SAME_DISK') != 'yes':
        raise BackupError(f'{path} is on the same disk as {primary}, so one failure would lose both copies. Is the drive connected? '
                          'If that folder is synchronised to another machine, set ICI_BACKUP_COPY_SAME_DISK=yes.')
    return path


def keep_rules():
    value = setting('ICI_BACKUP_KEEP', '14,8,12')
    try:
        days, weeks, months = (int(part) for part in value.split(','))
        if days < 1 or weeks < 0 or months < 0:
            raise ValueError
    except ValueError:
        raise BackupError('ICI_BACKUP_KEEP must be three numbers: days,weeks,months to keep, for example 14,8,12.') from None
    return days, weeks, months


def tool(name):
    folder = setting('ICI_BACKUP_PG_BIN')
    if name == 'gpg':
        # Scheduled jobs on macOS do not have Homebrew's folders on their path.
        found = shutil.which(name) or shutil.which(name, path='/opt/homebrew/bin:/usr/local/bin')
        hint = 'Install GnuPG, or add its folder to PATH in the settings file.'
    else:
        found = shutil.which(name, path=folder) if folder else shutil.which(name)
        hint = 'Install the PostgreSQL client tools, or set ICI_BACKUP_PG_BIN to their folder.'
    if not found:
        raise BackupError(f'{name} was not found. {hint}')
    return found


def run(command, what, **options):
    done = subprocess.run(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, errors='replace', **options)
    if done.returncode:
        raise BackupError(f'{what} failed: {last_lines(done.stderr)}')
    return done.stdout


def last_lines(text, count=6):
    return '\n'.join(text.strip().splitlines()[-count:]) or 'no details were given'


def sha256(path):
    digest = hashlib.sha256()
    with open(path, 'rb') as handle:
        for block in iter(lambda: handle.read(MB), b''):
            digest.update(block)
    return digest.hexdigest()


def write_json(path, value):
    partial = path.with_name(path.name + '.partial')
    with open(partial, 'w') as handle:
        json.dump(value, handle, indent=2)
        handle.write('\n')
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(partial, path)


def read_json(path):
    try:
        value = json.loads(path.read_text())
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError):
        return {}


def now():
    return datetime.now(timezone.utc)


def stamp(moment):
    return moment.strftime('%Y%m%dT%H%M%SZ')


def made_at(name):
    match = NAME.match(name)
    return datetime.strptime(match[1], '%Y%m%dT%H%M%SZ').replace(tzinfo=timezone.utc) if match else None


def sync_folder(folder):
    """Makes a rename survive a power cut. Some network drives do not support it."""
    with contextlib.suppress(OSError):
        handle = os.open(folder, os.O_RDONLY)
        try:
            os.fsync(handle)
        finally:
            os.close(handle)


COPY_LIMIT = 6 * 3600  # seconds
RUN_LIMIT = timedelta(hours=4)
STOP_SIGNALS = (signal.SIGINT, signal.SIGTERM, signal.SIGHUP)


def ignore_stops():
    listen(lambda *_: None)


def listen(handler):
    for number in STOP_SIGNALS:
        if signal.getsignal(number) is not signal.SIG_IGN:  # nohup asks to go on when the terminal closes
            signal.signal(number, handler)


def stop(number, _):
    ignore_stops()  # a second Ctrl-C must not interrupt the clean-up that the first one starts
    raise Stopped(number)


class Stopped(BaseException):
    def __str__(self):
        return f'stopped by signal {self.args[0]}'


@contextlib.contextmanager
def finishing():
    """Clean-up inside this block runs to its end."""
    before = [signal.getsignal(number) for number in STOP_SIGNALS]
    ignore_stops()
    try:
        yield
    finally:
        for number, handler in zip(STOP_SIGNALS, before):
            signal.signal(number, handler)


def try_lock(path):
    """Returns the open lock file, or None when another run holds it. A crash releases the lock."""
    handle = open(path, 'a')
    try:
        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return handle
    except OSError:
        handle.close()
        return None


@contextlib.contextmanager
def workspace(parent):
    """A private folder for the unencrypted dump. It is removed however the run ends, and a leftover from a crash first."""
    for leftover in parent.glob('.work-*'):
        shutil.rmtree(leftover)
    folder = Path(tempfile.mkdtemp(prefix='.work-', dir=parent))
    try:
        yield folder
    finally:
        with finishing():
            shutil.rmtree(folder, ignore_errors=True)


# ---- reading the database ----------------------------------------------------------------------------------------------

class Busy(BackupError):
    """An upgrade is changing the structure at this moment. Trying again a little later is enough."""


CHANGED = 'The structure of the database changed while it was being read.'


class Session:
    """One psql connection that stays open, so the dump and the fingerprint can share a snapshot."""

    def __init__(self, database=None, detached=False):
        self.errors = tempfile.TemporaryFile('w+')
        command = [tool('psql'), '-X', '-q', '-A', '-t', '-w', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose']
        self.process = subprocess.Popen(command + (['-d', database] if database else []), stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                        stderr=self.errors, text=True, encoding='utf-8', env={**os.environ, 'PGCLIENTENCODING': 'UTF8'}, start_new_session=detached)
        # Fixed settings make a row read the same on every server. row_security=off reports a hidden row instead of skipping it.
        self.rows("""SET statement_timeout=0; SET lock_timeout='60s'; SET idle_in_transaction_session_timeout=0; SET row_security=off;
            SET timezone='UTC'; SET datestyle='ISO, MDY'; SET intervalstyle='postgres'; SET bytea_output='hex'; SET extra_float_digits=1;
            SET search_path=pg_catalog""")
        self.rows("SELECT to_json(set_config(name,'0',false)) FROM pg_settings WHERE name='transaction_timeout'")  # new in PostgreSQL 17

    def rows(self, sql):
        """Runs SQL whose every result row is one JSON value."""
        end = 'end-' + secrets.token_hex(8)
        lines = []
        try:
            self.process.stdin.write(f'{sql};\n\\echo {end}\n')
            self.process.stdin.flush()
            for line in self.process.stdout:
                if line.rstrip('\n') == end:
                    return [json.loads(item) for item in lines]
                lines.append(line)
        except BrokenPipeError:
            pass
        except json.JSONDecodeError:
            raise Busy(CHANGED) from None
        self.process.wait()
        self.errors.seek(0)
        details = last_lines('\n'.join(line for line in self.errors if not line.startswith('LOCATION:')))
        # Another session holds a lock or just removed something: deadlock, lock not available, no such table, no such object, internal lookup.
        kind = Busy if re.search(r'^ERROR:  (40P01|55P03|42P01|42704|XX000):', details, re.M) else BackupError
        raise kind(f'The database refused a request: {details}')

    def one(self, sql):
        return self.rows(sql)[0]

    def close(self):
        with contextlib.suppress(OSError):
            self.process.stdin.close()
        self.process.stdout.close()
        try:
            self.process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait()
        self.errors.close()

    def __enter__(self):
        return self

    def __exit__(self, kind, *_):
        if kind:
            self.process.send_signal(signal.SIGINT)  # psql then cancels a statement that is still running
        self.close()


def own(identity, catalog='pg_class'):
    """Leaves out what belongs to an extension, because pg_dump leaves it out too."""
    return f"NOT EXISTS(SELECT 1 FROM pg_depend own WHERE own.classid='{catalog}'::regclass AND own.objid={identity} AND own.deptype='e')"


STRUCTURE = {
    'columns': f"""SELECT to_json(c.relname||'.'||a.attname||' '||format_type(a.atttypid,a.atttypmod)||' '||a.attnotnull||' '||a.attidentity::text||' '
        ||coalesce(pg_get_expr(d.adbin,d.adrelid),'')) FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid
        LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
        WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p') AND a.attnum>0 AND NOT a.attisdropped AND {own('c.oid')}""",
    'constraints': f"""SELECT to_json(conrelid::regclass::text||' '||conname||' '||pg_get_constraintdef(oid)||' '||convalidated) FROM pg_constraint
        WHERE connamespace='public'::regnamespace AND contype IN ('p','u','f','c','x') AND {own('conrelid')}""",
    # pg_dump leaves out an index that a failed CREATE INDEX CONCURRENTLY left behind.
    'indexes': f"""SELECT to_json(pg_get_indexdef(i.indexrelid)) FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid
        WHERE c.relnamespace='public'::regnamespace AND i.indisvalid AND {own('i.indrelid')}""",
    'triggers': f"""SELECT to_json(pg_get_triggerdef(t.oid)||' '||t.tgenabled::text) FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
        WHERE c.relnamespace='public'::regnamespace AND NOT t.tgisinternal AND {own('c.oid')}""",
    'functions': f"""SELECT to_json(pg_get_functiondef(p.oid)) FROM pg_proc p WHERE pronamespace='public'::regnamespace AND prokind IN ('f','p')
        AND {own('p.oid', 'pg_proc')}""",
    'views': f"""SELECT to_json(relname||' '||pg_get_viewdef(c.oid)) FROM pg_class c WHERE relnamespace='public'::regnamespace AND relkind IN ('v','m')
        AND {own('c.oid')}""",
}
TABLES = f"SELECT to_json(relname) FROM pg_class c WHERE relnamespace='public'::regnamespace AND relkind='r' AND {own('c.oid')} ORDER BY relname"
SEQUENCES = f"""SELECT json_build_array(s.sequencename,coalesce(s.last_value,0)) FROM pg_sequences s
    JOIN pg_class c ON c.relname=s.sequencename AND c.relnamespace='public'::regnamespace WHERE s.schemaname='public' AND {own('c.oid')}"""


def quoted(name):
    return '"' + name.replace('"', '""') + '"'


def structure_of(session):
    return {kind: sorted(session.rows(sql)) for kind, sql in STRUCTURE.items()}


def fingerprint(session):
    """What a restore must reproduce: every row of every table, and the rules around them."""
    tables = {}
    for name in session.rows(TABLES):
        # The sum does not depend on the order in which the server returns the rows.
        count, total = session.one(f"""SELECT json_build_array(count(*), coalesce(sum(
            ('x'||encode(substr(sha256(convert_to(ici_row::text,'UTF8')),1,8),'hex'))::bit(64)::bigint::numeric),0)::text) FROM public.{quoted(name)} ici_row""")
        tables[name] = {'rows': count, 'sum': total}
    return {'tables': tables, 'structure': structure_of(session), 'sequences': dict(session.rows(SEQUENCES))}


def same_meaning(definition):
    """PostgreSQL moves the text casts and brackets of a rule around when it reads it back in, without changing the rule."""
    return re.sub(r'::(character varying|text)\b(\[\])?|[()\s]', '', definition)


def differences(expected, actual):
    """Plain sentences for everything in the restored database that is not what was backed up."""
    found = []
    for name in sorted(set(expected['tables']) | set(actual['tables'])):
        before, after = expected['tables'].get(name), actual['tables'].get(name)
        if not after:
            found.append(f'Table {name} is missing.')
        elif not before:
            found.append(f'Table {name} was not in the backup.')
        elif before['rows'] != after['rows']:
            found.append(f"Table {name} has {after['rows']} rows instead of {before['rows']}.")
        elif before['sum'] != after['sum']:
            found.append(f'Table {name} has rows with different contents.')
    for kind in STRUCTURE:
        before, after = ({same_meaning(item): ' '.join(item.split())[:160] for item in side['structure'][kind]} for side in (expected, actual))
        found += [f'Missing from {kind}: {before[key]}' for key in sorted(set(before) - set(after))]
        found += [f'Not in the backup, {kind}: {after[key]}' for key in sorted(set(after) - set(before))]
    # Numbers handed out while the backup ran may be higher, never lower: a lower one would be handed out twice.
    for name, before in sorted(expected['sequences'].items()):
        if actual['sequences'].get(name, -1) < before:
            found.append(f'Number sequence {name} is behind the backup.')
    return found


def server_version(session):
    return session.one("SELECT current_setting('server_version_num')::int/10000")


def migration(session):
    if not session.one("SELECT to_json(to_regclass('public.flyway_schema_history') IS NOT NULL)"):
        return None
    return session.one("""SELECT to_json((SELECT version FROM public.flyway_schema_history WHERE success AND version IS NOT NULL
        ORDER BY installed_rank DESC LIMIT 1))""")


def language(session):
    """How the database sorts and folds letters. Searching for a name with an Ñ depends on it."""
    row = session.one('SELECT to_json(d) FROM pg_database d WHERE datname=current_database()')
    return {'provider': row.get('datlocprovider') or 'c', 'collate': row['datcollate'], 'ctype': row['datctype'],
            'locale': row.get('datlocale') or row.get('daticulocale'),
            'lower': session.one("SELECT to_json(lower(U&'\\00D1\\00C9\\00DC' COLLATE \"default\"))")}


# ---- encryption --------------------------------------------------------------------------------------------------------

def public_key():
    value = setting('ICI_BACKUP_PUBLIC_KEY')
    if not value or not Path(value).is_file():
        raise BackupError('Set ICI_BACKUP_PUBLIC_KEY to the exported public key file. Backups are never written unencrypted.')
    if b'PRIVATE KEY' in Path(value).read_bytes():
        raise BackupError('ICI_BACKUP_PUBLIC_KEY points at a PRIVATE key. Keep that one off this computer and export the public key instead.')
    return value


def encrypt(files, target, key, work):
    home = work / 'gpg'
    home.mkdir(mode=0o700)
    command = [tool('gpg'), '--homedir', str(home), '--batch', '--no-tty', '--quiet', '--yes', '--no-autostart', '--trust-model', 'always',
               '--compress-algo', 'none', '--recipient-file', key, '--output', str(target), '--encrypt']
    with tempfile.TemporaryFile('w+') as errors:
        process = subprocess.Popen(command, stdin=subprocess.PIPE, stderr=errors)
        broken = False
        try:
            with tarfile.open(fileobj=process.stdin, mode='w|') as bundle:
                for path in files:
                    bundle.add(path, arcname=path.name, filter=anonymous)
            process.stdin.close()
        except BrokenPipeError:
            broken = True
        finally:
            with contextlib.suppress(OSError):
                process.stdin.close()
            process.wait()
        if process.returncode or broken:
            errors.seek(0)
            raise BackupError(f'Encryption failed: {last_lines(errors.read())}')
    with open(target, 'rb') as handle:
        os.fsync(handle.fileno())


def anonymous(member):
    member.uid = member.gid = 0
    member.uname = member.gname = ''
    member.mode = 0o600
    return member


def decrypt(source, work):
    """Unpacks a backup with the private key in the operator's own gpg keyring. Returns the dump and its manifest."""
    with tempfile.TemporaryFile('w+') as errors:
        no_room = None
        process = subprocess.Popen([tool('gpg'), '--quiet', '--status-fd', '2', '--decrypt', str(source)], stdout=subprocess.PIPE, stderr=errors)
        problem = None
        try:
            with tarfile.open(fileobj=process.stdout, mode='r|') as bundle:
                for member in bundle:
                    if member.name not in ('database.dump', 'manifest.json') or not member.isfile():
                        problem = 'it contains an unexpected file'
                        break
                    with bundle.extractfile(member) as content, open(work / member.name, 'xb') as target:
                        shutil.copyfileobj(content, target, MB)
            while process.stdout.read(MB):
                pass
        except (tarfile.TarError, EOFError) as error:
            problem = str(error)
        except OSError as error:
            no_room = error
        finally:
            process.stdout.close()
            process.wait()
        if no_room:
            raise BackupError(f'The backup could not be unpacked in {work.parent}: {no_room.strerror or no_room}. The file itself may be fine. '
                              'Set TMPDIR to a folder with more free space and try again.')
        errors.seek(0)
        lines = errors.read().splitlines()
        details = '\n'.join(line for line in lines if not line.startswith('[GNUPG:]'))
        if not process.returncode and not problem and '[GNUPG:] DECRYPTION_OKAY' not in lines:
            problem = 'it is not encrypted, so this script did not make it'
        # gpg reports a changed or shortened file only at the end, so nothing is used before this point.
        if process.returncode or problem:
            raise BackupError(f'{source.name} could not be opened: {last_lines(details) if process.returncode else problem}')
    dump, manifest = work / 'database.dump', read_json(work / 'manifest.json')
    if manifest.get('format') != FORMAT or not dump.is_file() or sha256(dump) != manifest.get('dumpSha256'):
        raise BackupError(f'{source.name} is incomplete, or was made by a different version of this script.')
    return dump, manifest


# ---- backup ------------------------------------------------------------------------------------------------------------

def dump_database(work):
    """Dumps the public schema and fingerprints the same moment, while staff keep working."""
    for attempt in range(30):
        if attempt:
            time.sleep(2)
        try:
            return try_dump(work)
        except Busy as error:
            reason = str(error)
    raise BackupError('The structure of the database kept changing, or something kept a table locked, so no backup was made. '
                      f'Run it again when the upgrade has finished. The last reason was: {reason}')


def client_version(text):
    """Packages add their own text: `pg_dump (PostgreSQL) 17.6 (Debian 17.6-1.pgdg13+1)`."""
    found = re.search(r'\(PostgreSQL\) (\d+)', text)
    if not found:
        raise BackupError(f'The version of pg_dump could not be read from: {text.strip()}')
    return int(found[1])


def try_dump(work):
    dump = work / 'database.dump'
    client = client_version(run([tool('pg_dump'), '--version'], 'pg_dump'))
    with Session() as session:
        server = server_version(session)
        if client < server:
            raise BackupError(f'pg_dump is version {client} but the server is version {server}. Install version {server} or newer.')
        names, structure, sequences = session.rows(TABLES), structure_of(session), dict(session.rows(SEQUENCES))
        if not names:
            raise BackupError('The database has no tables. Check PGDATABASE before trusting this schedule.')
        session.rows('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
        # Lock first, look second. A table that is being rebuilt looks EMPTY to a snapshot taken before the rebuild was saved.
        # Staff can still read and write. Never wait for a lock: an upgrade that waits for this session would then be stopped.
        session.rows('LOCK TABLE ' + ','.join(f'public.{quoted(name)}' for name in names) + ' IN ACCESS SHARE MODE NOWAIT')
        # Views and functions cannot be locked. Give way before PostgreSQL looks for a deadlock, or it may stop the upgrade instead.
        session.rows("SET LOCAL lock_timeout='300ms'")
        snapshot = session.one('SELECT to_json(pg_export_snapshot())')
        if session.rows(TABLES) != names or structure_of(session) != structure:
            raise Busy(CHANGED)
        try:
            run([tool('pg_dump'), '--no-password', '--format=custom', '--schema=public', f'--snapshot={snapshot}', '--lock-wait-timeout=3s',
                 f'--file={dump}'], 'pg_dump')
        except BackupError as error:
            if 'LOCK TABLE' in str(error):  # an upgrade waits for this session, and pg_dump behind it: let the upgrade go first
                raise Busy(str(error)) from None
            raise
        contents = fingerprint(session)
        if list(contents['tables']) != names or contents['structure'] != structure:
            raise Busy(CHANGED)
        contents['sequences'] = sequences  # these ignore the snapshot, so use the values from before the dump
        manifest = {'format': FORMAT, 'serverVersion': server, 'migration': migration(session), 'dumpSha256': sha256(dump), 'language': language(session),
                    'extensions': session.rows("SELECT to_json(extname) FROM pg_extension WHERE extname<>'plpgsql' ORDER BY extname"), **contents}
        broken = session.rows("""SELECT to_json(c.relname) FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid
            WHERE c.relnamespace='public'::regnamespace AND NOT i.indisvalid""")
        session.rows('COMMIT')
    if broken:
        say(f"WARNING: these indexes were never completed and are not in the backup: {', '.join(broken)}. Drop them or create them again.")
    listing = run([tool('pg_restore'), '--list', str(dump)], 'Reading the new dump')
    absent = [name for name in names if not re.search(rf'^\d+; \d+ \d+ TABLE DATA public {re.escape(name)} ', listing, re.M)]
    if absent:
        raise BackupError(f"The dump does not hold every table. Missing: {', '.join(absent[:10])}.")
    return dump, manifest


def wanted_entries(listing, manifest):
    """The entries to restore: not the public schema itself, which always exists, and no data that belongs to an extension."""
    for line in listing.splitlines():
        if re.match(r'^\d+; \d+ \d+ (SCHEMA - public|COMMENT - SCHEMA public|ACL - SCHEMA public) ', line):
            continue
        data = re.match(r'^\d+; \d+ \d+ (TABLE DATA|SEQUENCE SET) public (.*)', line)
        known = data and manifest['tables' if data[1] == 'TABLE DATA' else 'sequences']
        if data and not any(data[2].startswith(name + ' ') for name in known):
            continue
        yield line


def place(source, details, folder):
    """Copies a finished backup and reads it back before giving it its real name."""
    partial = folder / (source.name + '.partial')
    try:
        shutil.copyfile(source, partial)
        with open(partial, 'rb') as handle:
            os.fsync(handle.fileno())
        if sha256(partial) != details['sha256']:
            raise BackupError(f'The copy in {folder} does not match the original.')
        os.replace(partial, folder / source.name)
        write_json(folder / (source.name + '.json'), details)
        sync_folder(folder)
    except OSError as error:
        raise BackupError(f'The copy to {folder} failed: {error.strerror or error}') from error
    finally:
        partial.unlink(missing_ok=True)


def expired(names, rules):
    """Backups that no rule keeps. Everything from the latest days stays, then the newest one of each week and month."""
    days, weeks, months = rules
    newest_first = sorted((name for name in names if NAME.match(name)), reverse=True)
    if not newest_first:
        return []
    # Several backups on one day all stay for now: one of them may have been made just before an upgrade.
    recent = made_at(newest_first[0]) - timedelta(days=days)
    keep = {name for name in newest_first if made_at(name) > recent}
    for limit, period in ((days, '%Y-%m-%d'), (weeks, '%G-%V'), (months, '%Y-%m')):
        seen = {}
        for name in newest_first:
            seen.setdefault(made_at(name).strftime(period), name)
        keep |= set(list(seen.values())[:limit])
    return [name for name in newest_first if name not in keep]


def prune(folder, rules, just_made):
    names = [item.name for item in folder.iterdir() if NAME.match(item.name)]
    if max(names, default=just_made) > just_made:
        raise BackupError(f'{folder} holds a backup with a later date than the one just made. Check the clock. No old backups were removed.')
    names = expired(names, rules)
    for name in names:
        (folder / name).unlink()
        (folder / (name + '.json')).unlink(missing_ok=True)
    return len(names)


def make_backup(primary, started, record):
    key, rules = public_key(), keep_rules()
    with workspace(primary) as work:
        dump, manifest = dump_database(work)
        write_json(work / 'manifest.json', manifest)
        target = primary / f'ici-{stamp(started)}.tar.gpg'
        if target.exists():
            raise BackupError(f'{target.name} already exists.')
        encrypted = work / target.name
        encrypt([dump, work / 'manifest.json'], encrypted, key, work)
        rows = sum(table['rows'] for table in manifest['tables'].values())
        details = {'file': target.name, 'bytes': encrypted.stat().st_size, 'sha256': sha256(encrypted), 'tables': len(manifest['tables']),
                   'rows': rows, 'migration': manifest['migration'], 'serverVersion': manifest['serverVersion']}
        write_json(primary / (target.name + '.json'), details)
        os.replace(encrypted, target)
        sync_folder(primary)
    record.update(file=target.name, error='it was cut off before the second copy was finished')
    write_json(primary / 'last-run.json', record)
    say(f"Backed up {details['tables']} tables and {rows} rows to {target}.")
    # From here the backup exists. A problem below is still a failure, so that somebody looks at it.
    second = copy_dir(primary)
    if second:
        place(target, details, second)
        record['copies'].append('folder')
        say(f'Copied it to {second}.')
    command = setting('ICI_BACKUP_COPY_COMMAND')
    if command:
        try:
            command = shlex.split(command)
        except ValueError as error:
            raise BackupError(f'ICI_BACKUP_COPY_COMMAND cannot be read: {error}.') from None
        for path in (target, primary / (target.name + '.json')):
            try:
                run([*command, str(path)], 'The copy command', timeout=COPY_LIMIT)
            except subprocess.TimeoutExpired:
                raise BackupError(f'The copy command did not finish within {COPY_LIMIT // 3600} hours.') from None
        record['copies'].append('command')
        say('The copy command finished.')
    if not record['copies']:
        say('WARNING: there is no second copy. Losing this computer would lose the data and the backup together. '
            'Set ICI_BACKUP_COPY_DIR or ICI_BACKUP_COPY_COMMAND.')
    removed = prune(primary, rules, target.name) + (prune(second, rules, target.name) if second else 0)
    if removed:
        say(f'Removed {removed} old backup file(s).')


def backup(_):
    primary, started = backup_dir(), now()
    lock = try_lock(primary / '.lock')
    if not lock:
        raise BackupError('Another backup is using this folder.')
    with lock:
        record = {'started': started.isoformat(timespec='seconds'), 'ok': False, 'copies': [], 'error': 'it was cut off, for example by a power cut'}
        write_json(primary / 'last-run.json', record)
        try:
            make_backup(primary, started, record)
            record['ok'] = True
            del record['error']
        except BaseException as error:
            record['error'] = str(error) if isinstance(error, (BackupError, Stopped, OSError)) else f'stopped ({type(error).__name__} {error})'
            raise
        finally:
            with finishing():
                record['finished'] = now().isoformat(timespec='seconds')
                write_json(primary / 'last-run.json', record)


# ---- status ------------------------------------------------------------------------------------------------------------

def newest(folder):
    names = sorted((item.name for item in folder.iterdir() if NAME.match(item.name)), reverse=True)
    return names[0] if names else None


def folder_problems(folder, label, limit):
    name = newest(folder)
    if not name:
        return [f'{label} holds no backup.']
    found, age = [], now() - made_at(name)
    if age > limit:
        found.append(f'The newest backup in {label} is {int(age.total_seconds() // 3600)} hours old.')
    if age < timedelta(hours=-1):
        found.append(f'The newest backup in {label} has a date in the future. Check the clock.')
    if read_json(folder / (name + '.json')).get('sha256') != sha256(folder / name):
        found.append(f'The newest backup in {label} is damaged or its details file is missing.')
    return found


def status(arguments):
    primary, limit = backup_dir(), timedelta(hours=arguments.max_age_hours)
    problems = folder_problems(primary, str(primary), limit)
    last, lock = read_json(primary / 'last-run.json'), try_lock(primary / '.lock')
    if not lock:
        started = last.get('started')
        if started and now() - datetime.fromisoformat(started) > RUN_LIMIT:
            problems.append(f'A backup has been running since {started}. Something may be stuck, such as the upload.')
    else:
        lock.close()
        if not last.get('ok'):
            problems.append(f"The last run did not finish: {last.get('error', 'no run is recorded')}")
        elif last.get('file') != newest(primary):
            problems.append(f"The last run made {last.get('file')}, which is not the newest file in the folder.")
        elif setting('ICI_BACKUP_COPY_COMMAND') and 'command' not in last.get('copies', []):
            problems.append('The newest backup was not sent by the copy command.')
        if list(primary.glob('.work-*')):
            problems.append('A run that was cut off left unencrypted working files. The next backup removes them.')
    if not setting('ICI_BACKUP_COPY_DIR') and not setting('ICI_BACKUP_COPY_COMMAND'):
        problems.append('No second copy is set up.')
    try:
        second = copy_dir(primary)
        if second:
            problems += folder_problems(second, str(second), limit)
    except BackupError as error:
        problems.append(str(error))
    checked = read_json(primary / 'last-check.json').get('finished')
    say(f'Last restore check: {checked}.' if checked else 'No restore check is recorded in this folder. Run one every month.')
    if problems:
        raise BackupError('PROBLEM: ' + '\nPROBLEM: '.join(problems))
    if not lock:
        say('NOT FINISHED: a backup is running now. Ask again when it is done.')
        return
    say(f'OK: {newest(primary)}')


# ---- check and restore -------------------------------------------------------------------------------------------------

EXTRA_RIGHTS = """SELECT json_build_array(CASE a.defaclobjtype WHEN 'r' THEN 'TABLES' ELSE 'SEQUENCES' END,
    CASE WHEN x.grantee=0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(x.grantee)) END, a.defaclnamespace<>0)
    FROM pg_default_acl a, aclexplode(a.defaclacl) x WHERE a.defaclrole=current_user::regrole AND a.defaclobjtype IN ('r','S')
    AND a.defaclnamespace IN (0,'public'::regnamespace) AND x.grantee<>a.defaclrole"""
PRESENT = f"""SELECT to_json(name) FROM (SELECT relname::text AS name FROM pg_class c WHERE relnamespace='public'::regnamespace AND {own('c.oid')}
    UNION ALL SELECT proname||'()' FROM pg_proc p WHERE pronamespace='public'::regnamespace AND {own('p.oid', 'pg_proc')}
    UNION ALL SELECT typname::text FROM pg_type t WHERE typnamespace='public'::regnamespace AND typrelid=0 AND typelem=0 AND {own('t.oid', 'pg_type')}) item ORDER BY name"""


def refuse_superuser(session):
    """A backup file can carry SQL. An ordinary account keeps a forged one from running programs on this computer."""
    if setting('ICI_BACKUP_ALLOW_SUPERUSER') == 'yes':
        return
    if session.one("""SELECT to_json(coalesce(bool_or(pg_has_role(current_user,oid,'MEMBER')),false)) FROM pg_roles
            WHERE rolsuper OR rolname IN ('pg_execute_server_program','pg_write_server_files','pg_read_server_files')"""):
        raise BackupError('This database account is an administrator, or may act as one, so nothing was restored. Use an ordinary account that may create databases. '
                          'If you have only this one and trust where the file came from, set ICI_BACKUP_ALLOW_SUPERUSER=yes.')


def restore_into(dump, manifest, database, work, throwaway=False):
    with Session(database) as session:
        refuse_superuser(session)
        server = server_version(session)
        if server < manifest['serverVersion']:
            raise BackupError(f"This backup needs PostgreSQL {manifest['serverVersion']} or newer; the server is version {server}.")
        encoding = session.one("SELECT to_json(current_setting('server_encoding'))")
        if encoding != 'UTF8':
            raise BackupError(f"The database {database} uses the encoding {encoding}, which cannot hold every name. Nothing was restored. "
                              "Create it again with ENCODING 'UTF8'.")
        present = session.rows(PRESENT)
        if present:
            raise BackupError(f"The database {database} is not empty, so nothing was restored. It holds {', '.join(present[:5])}"
                              f"{' and more' if len(present) > 5 else ''}. Restore into a new name.")
        rights = session.rows(EXTRA_RIGHTS)
        if rights:
            fixes = dict.fromkeys(f"ALTER DEFAULT PRIVILEGES {'IN SCHEMA public ' if in_schema else ''}REVOKE ALL ON {kind} FROM {role};" for kind, role, in_schema in rights)
            raise BackupError('This database gives other accounts access to every new table, so the student records would be open to them. '
                              "Nothing was restored. Switch off the provider's data API, run this, and try again:\n" + '\n'.join(fixes))
        absent = set(manifest['extensions']) - set(session.rows('SELECT to_json(extname) FROM pg_extension'))
        folds = language(session)['lower'] == manifest['language']['lower']
    listing = run([tool('pg_restore'), '--list', str(dump)], 'Reading the backup')
    (work / 'contents.list').write_text('\n'.join(wanted_entries(listing, manifest)) + '\n')
    again = '' if throwaway else f' Do not use {database}: it holds student records that were not verified. Drop it before you try again.'
    try:
        # Owners and grants are left out: the restoring account owns everything. The guide lists the grants for a separate runtime account.
        try:
            run([tool('pg_restore'), '--no-password', '--no-owner', '--no-acl', '--exit-on-error', '--single-transaction',
                 f"--use-list={work / 'contents.list'}", '--dbname', database, str(dump)], 'The restore')
        except BackupError as error:
            hint = f"\nThe original database had these extensions, which are missing here: {', '.join(sorted(absent))}." if absent else ''
            again = ''
            raise BackupError(f'{error}{hint}\nNothing was kept in {database}.') from None
        with Session(database) as session:
            found = differences(manifest, fingerprint(session))
        if found:
            raise BackupError('The restored database is NOT the same as the backup:\n' + '\n'.join(found[:40]))
    except BaseException:
        if again:
            say(f'WARNING:{again}')
        raise
    rows = sum(table['rows'] for table in manifest['tables'].values())
    say(f"Verified: all {len(manifest['tables'])} tables and {rows} rows match the backup, with their rules and number sequences.")
    if not folds:
        say('WARNING: this database treats upper-case and lower-case letters such as Ñ differently, so some searches will miss names. '
            'Create it with the language settings of the original: ' + json.dumps(manifest['language'], ensure_ascii=False))


def administer(sql, detached=False):
    with Session(setting('ICI_BACKUP_MAINTENANCE_DB', 'postgres'), detached) as session:
        return session.rows(sql)


def drop_database(name):
    """PostgreSQL's own table maintenance often works in a new database, and only an administrator may end it by FORCE.
    An ordinary DROP asks it to stop, so end this account's own sessions and use that."""
    for attempt in range(10):
        try:
            administer(f"SELECT to_json(pg_terminate_backend(pid)) FROM pg_stat_activity WHERE datname='{name}' AND usename=current_user", detached=True)
            administer(f'DROP DATABASE IF EXISTS {name}', detached=True)
            return
        except BackupError:
            if attempt == 9:
                raise
            time.sleep(1)


def create_database(name, wanted):
    """Creates it with the original's language settings, or with the server's own when it does not have those."""
    with Session(setting('ICI_BACKUP_MAINTENANCE_DB', 'postgres')) as session:
        refuse_superuser(session)
    values = {key: value if re.fullmatch(r'[\w.@-]{1,63}', str(value or '')) else None for key, value in wanted.items()}
    libc = f" LC_COLLATE '{values['collate']}' LC_CTYPE '{values['ctype']}'" if values['collate'] and values['ctype'] else ''
    provider = {'i': f" LOCALE_PROVIDER icu ICU_LOCALE '{values['locale']}'", 'b': f" LOCALE_PROVIDER builtin BUILTIN_LOCALE '{values['locale']}'"
                }.get(wanted['provider'], '') if values['locale'] else ''
    command = f"CREATE DATABASE {name} TEMPLATE template0 ENCODING 'UTF8'"
    for options in dict.fromkeys((provider + libc, provider)):
        if options:
            with contextlib.suppress(BackupError):
                administer(command + options)
                return
    administer(command)


@contextlib.contextmanager
def private_folder():
    """Unencrypted student records pass through here, so it is private and never outlives the command."""
    for leftover in Path(tempfile.gettempdir()).glob('ici-restore-*'):
        # The lock of a run that was cut off is free. One that is still working holds it.
        if leftover.stat().st_uid == os.getuid() and (leftover / '.lock').is_file():
            free = try_lock(leftover / '.lock')
            if free:
                shutil.rmtree(leftover, ignore_errors=True)
                free.close()
                say(f'Removed unencrypted files that an interrupted run left in {leftover}.')
    folder = Path(tempfile.mkdtemp(prefix='ici-restore-'))
    try:
        with try_lock(folder / '.lock'):
            yield folder
    finally:
        with finishing():
            shutil.rmtree(folder, ignore_errors=True)


def source_file(value):
    path = Path(value)
    if not path.is_file():
        raise BackupError(f'{path} does not exist.')
    expected = read_json(path.with_name(path.name + '.json')).get('sha256')
    if expected and expected != sha256(path):
        raise BackupError(f'{path.name} is damaged: it does not match its details file. Use the other copy.')
    return path


def check(arguments):
    source, name = source_file(arguments.file), 'ici_check_' + secrets.token_hex(6)
    with private_folder() as work:
        dump, manifest = decrypt(source, work)
        for other in administer("SELECT to_json(datname) FROM pg_database WHERE datname LIKE 'ici\\_check\\_%'"):
            say(f'WARNING: the database {other} holds student records from another check. If none is running now, remove it: DROP DATABASE {other};')
        failure = None
        try:
            create_database(name, manifest['language'])
            restore_into(dump, manifest, name, work, throwaway=True)
        except BaseException as error:
            failure = error
            raise
        finally:
            with finishing():
                try:
                    drop_database(name)
                except BackupError as error:
                    say(f'WARNING: the throwaway database {name} holds student records and could not be removed. Drop it yourself. {error}')
                    if not failure:  # otherwise the first problem matters more: the backup may be bad
                        raise
    folder = setting('ICI_BACKUP_DIR')
    if folder and Path(folder).is_dir():
        write_json(Path(folder) / 'last-check.json', {'file': source.name, 'finished': now().isoformat(timespec='seconds')})
    say(f'{source.name} can be restored. The throwaway database was removed.')


def restore(arguments):
    source, name = source_file(arguments.file), arguments.into
    if not re.fullmatch(r'[a-z_][a-z0-9_]{0,62}', name):
        raise BackupError('Use a database name of lower-case letters, digits and underscores.')
    with private_folder() as work:
        dump, manifest = decrypt(source, work)
        try:
            # Some providers offer one database and no other, so try the target before asking the server for a new one.
            Session(name).close()
        except BackupError as unreachable:
            try:
                create_database(name, manifest['language'])
            except BackupError as error:
                raise BackupError(f'{name} could not be opened: {unreachable}\nIt could not be created either: {error}') from None
        restore_into(dump, manifest, name, work)
    needed = f" Start a release that includes migration V{manifest['migration']} or later." if manifest['migration'] else ''
    say(f'Restored into {name}. Point DB_URL at it to use it.{needed}')


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest='command', required=True)
    commands.add_parser('backup', help='make one encrypted backup').set_defaults(action=backup)
    item = commands.add_parser('status', help='exit 1 when backups need attention')
    item.add_argument('--max-age-hours', type=float, default=26)
    item.set_defaults(action=status)
    item = commands.add_parser('check', help='prove that a backup can be restored')
    item.add_argument('file')
    item.set_defaults(action=check)
    item = commands.add_parser('restore', help='restore into a new or empty database')
    item.add_argument('file')
    item.add_argument('--into', required=True, metavar='NAME')
    item.set_defaults(action=restore)
    arguments = parser.parse_args()
    os.umask(0o077)
    listen(stop)
    try:
        arguments.action(arguments)
    except BackupError as error:
        raise SystemExit(str(error)) from None
    except OSError as error:  # for example a full disk
        raise SystemExit(f'Stopped by a problem on this computer: {error}') from None
    except Stopped as stopped:
        print('Stopped.', file=sys.stderr)
        raise SystemExit(128 + stopped.args[0]) from None


if __name__ == '__main__':
    main()
