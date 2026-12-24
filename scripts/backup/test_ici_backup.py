#!/usr/bin/env python3
"""Tests for ici_backup.py against a real PostgreSQL server and real gpg.

Set PGHOST, PGPORT and PGUSER to a DISPOSABLE server and an account that may create databases, and ICI_BACKUP_TEST=1.
Every database the tests create is dropped again.
"""
import argparse
import contextlib
import importlib.util
import json
import os
from pathlib import Path
import re
import resource
import secrets
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock
from datetime import datetime, timedelta, timezone

HERE = Path(__file__).resolve().parent
SCRIPT = HERE / 'ici_backup.py'
MIGRATIONS = HERE.parent.parent / 'ICILocal2.0/backend/src/main/resources/db/migration'
spec = importlib.util.spec_from_file_location('ici_backup', SCRIPT)
tool = importlib.util.module_from_spec(spec)
sys.dont_write_bytecode = True
spec.loader.exec_module(tool)

ROWS = """
CREATE TABLE flyway_schema_history(installed_rank int PRIMARY KEY,version varchar(50),success boolean NOT NULL);
INSERT INTO flyway_schema_history VALUES(1,'1',true),(2,'{latest}',true);
INSERT INTO subjects(code,name,units) SELECT 'BK'||n,'Backup subject '||n,1.5 FROM generate_series(1,300) n;
INSERT INTO subjects(code,name,units) VALUES('UNI','Peña “quoted” ''single'' \\\\ slash'||chr(10)||'new line',0.25);
CREATE TABLE evidence_sample(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,content bytea NOT NULL,details jsonb,score double precision,happened timestamptz);
INSERT INTO evidence_sample(content,details,score,happened)
  SELECT decode(repeat(md5(n::text),20000),'hex'),jsonb_build_object('b',n,'a',null),n/3.0,'2026-06-01 08:00+08'::timestamptz+n*interval '1 second' FROM generate_series(1,12) n;
INSERT INTO evidence_sample(content) VALUES('\\x00'),('\\x00');
"""


def psql(database, sql):
    done = subprocess.run([tool.tool('psql'), '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-d', database], input=sql, text=True, capture_output=True)
    if done.returncode:
        raise AssertionError(done.stderr)
    return done.stdout.strip()


def databases():
    return set(psql('postgres', 'SELECT datname FROM pg_database').split())


class Rules(unittest.TestCase):
    def names(self, *moments):
        return [f'ici-{tool.stamp(moment)}.tar.gpg' for moment in moments]

    def test_old_backups_thin_out_and_the_newest_always_stays(self):
        start = datetime(2026, 12, 31, 2, tzinfo=timezone.utc)
        every_day = self.names(*(start - timedelta(days=n) for n in range(400)))
        gone = set(tool.expired(every_day, (14, 8, 12)))
        kept = [name for name in every_day if name not in gone]
        self.assertEqual(kept[:14], every_day[:14])
        self.assertEqual({name[4:10] for name in kept}, {f'2026{month:02}' for month in range(1, 13)})
        self.assertLessEqual(len(kept), 14 + 8 + 12)

    def test_a_long_gap_never_removes_the_last_backups(self):
        old = self.names(datetime(2020, 1, 1, tzinfo=timezone.utc), datetime(2020, 1, 2, tzinfo=timezone.utc))
        self.assertEqual(tool.expired(old, (14, 8, 12)), [])
        self.assertEqual(tool.expired(old, (1, 0, 0)), [old[0]])

    def test_a_backup_made_before_an_upgrade_survives_the_next_nightly_run(self):
        # 01:30 in Manila is 17:30 the day before in UTC, so both files carry the same date.
        nightly = self.names(*(datetime(2026, 6, day, 17, 30, tzinfo=timezone.utc) for day in range(1, 11)))
        before_upgrade = self.names(datetime(2026, 6, 10, 9, tzinfo=timezone.utc))
        self.assertEqual(tool.expired(nightly + before_upgrade, (14, 8, 12)), [])

    def test_every_packaged_version_text_is_understood(self):
        for text in ('17.6', '17.6 (Debian 17.6-1.pgdg13+1)', '17.6 (Ubuntu 17.6-1.pgdg24.04+1)', '17.2 (Homebrew)', '17beta1'):
            self.assertEqual(tool.client_version(f'pg_dump (PostgreSQL) {text}\n'), 17)
        with self.assertRaises(tool.BackupError):
            tool.client_version('something else')

    def test_other_files_are_never_chosen_for_removal(self):
        self.assertEqual(tool.expired(['notes.txt', 'ici-old.tar.gpg', 'ici-20200101T000000Z.tar.gpg.partial'], (1, 0, 0)), [])


FOLDERS = []  # made by these tests


@unittest.skipUnless(os.environ.get('ICI_BACKUP_TEST') == '1', 'Needs a disposable PostgreSQL server and ICI_BACKUP_TEST=1.')
class WithDatabase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.before = databases()
        cls.name = 'ici_source_' + secrets.token_hex(4)
        cls.reader = 'ici_reader_' + secrets.token_hex(4)
        cls.owner = 'ici_owner_' + secrets.token_hex(4)
        cls.password = secrets.token_hex(12)
        # gpg's socket path must be short.
        cls.keys = Path(tempfile.mkdtemp(prefix='icigpg', dir='/tmp'))
        FOLDERS.append(cls.keys)
        psql('postgres', f"CREATE DATABASE {cls.name} TEMPLATE template0 ENCODING 'UTF8'; "
                         f"CREATE ROLE {cls.reader} LOGIN PASSWORD '{cls.password}'; GRANT pg_read_all_data TO {cls.reader}; "
                         f"CREATE ROLE {cls.owner} LOGIN CREATEDB PASSWORD '{cls.password}'")
        files = sorted((path for path in MIGRATIONS.glob('V*__*.sql')), key=lambda path: int(re.match(r'V(\d+)', path.name)[1]))
        cls.latest = re.match(r'V(\d+)', files[-1].name)[1]
        for path in files:
            psql(cls.name, 'BEGIN;\n' + path.read_text() + '\nCOMMIT;')
        psql(cls.name, ROWS.replace('{latest}', cls.latest))
        cls.gpg('--quick-generate-key', 'ICI test', 'default', 'default', 'never')
        cls.public = cls.keys / 'public.asc'
        cls.public.write_text(cls.gpg('--armor', '--export', 'ICI test'))

    @classmethod
    def gpg(cls, *arguments):
        done = subprocess.run(['gpg', '--homedir', str(cls.keys), '--batch', '--quiet', '--passphrase', '', '--pinentry-mode', 'loopback', *arguments],
                              capture_output=True, text=True)
        if done.returncode:
            raise AssertionError(done.stderr)
        return done.stdout

    @classmethod
    def tearDownClass(cls):
        subprocess.run(['gpgconf', '--homedir', str(cls.keys), '--kill', 'all'], capture_output=True)
        shutil.rmtree(cls.keys, ignore_errors=True)
        psql('postgres', f'DROP DATABASE {cls.name} WITH (FORCE); DROP ROLE {cls.reader}; DROP ROLE {cls.owner}')
        assert databases() == cls.before, 'the tests left a database behind'

    def setUp(self):
        self.root = Path(tempfile.mkdtemp(prefix='ici-backup-test-'))
        FOLDERS.append(self.root)
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)
        self.first, self.second = self.root / 'first', self.root / 'second'
        self.first.mkdir()
        self.second.mkdir()

    def settings(self, **extra):
        return {**os.environ, 'PGDATABASE': self.name, 'GNUPGHOME': str(self.keys), 'ICI_BACKUP_DIR': str(self.first), 'ICI_BACKUP_COPY_DIR': str(self.second),
                'ICI_BACKUP_COPY_SAME_DISK': 'yes', 'ICI_BACKUP_PUBLIC_KEY': str(self.public), 'TMPDIR': str(self.root), **extra}

    def call(self, *arguments, ok=True, **extra):
        if arguments[0] in ('check', 'restore'):
            extra = {'PGUSER': self.owner, 'PGPASSWORD': self.password, **extra}
        done = subprocess.run([sys.executable, '-B', str(SCRIPT), *arguments], env=self.settings(**extra), capture_output=True, text=True)
        self.assertEqual(done.returncode == 0, ok, done.stdout + done.stderr)
        self.assertNotIn('Traceback', done.stderr)
        self.assertNothingUnencrypted()
        return done.stdout + done.stderr

    def assertNothingUnencrypted(self):
        left = [str(path) for path in self.root.rglob('*') if path.name in ('database.dump', 'manifest.json') or path.name.startswith(('.work-', 'ici-restore-')) or path.name.endswith('.partial')]
        self.assertEqual(left, [])

    def made(self, folder=None):
        return sorted((folder or self.first).glob('ici-*.tar.gpg'))[-1]

    def scratch(self):
        name = 'ici_target_' + secrets.token_hex(4)
        self.addCleanup(lambda: psql('postgres', f'DROP DATABASE IF EXISTS {name} WITH (FORCE)'))
        return name

    def test_a_backup_restores_to_an_identical_database(self):
        output = self.call('backup')
        self.assertIn('Copied it to', output)
        made = self.made()
        self.assertEqual(made.read_bytes(), self.made(self.second).read_bytes())
        self.assertNotIn(b'Backup subject', made.read_bytes())
        self.assertEqual(made.stat().st_mode & 0o077, 0)
        self.assertIn('OK: ' + made.name, self.call('status'))

        existing = databases()
        self.assertIn('can be restored', self.call('check', str(self.made(self.second))))
        self.assertEqual(databases(), existing)
        self.assertTrue(json.loads((self.first / 'last-check.json').read_text())['finished'])

        target = self.scratch()
        output = self.call('restore', str(made), '--into', target)
        self.assertIn(f'V{self.latest}', output)
        self.assertEqual(psql(target, "SELECT name FROM subjects WHERE code='UNI'"), psql(self.name, "SELECT name FROM subjects WHERE code='UNI'"))
        self.assertEqual(psql('postgres', f"SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname='{target}'"), self.owner)
        with tool.Session(target) as session:
            self.assertTrue(all(value > 0 for value in [tool.fingerprint(session)['sequences'][name] for name in ('subjects_id_seq', 'evidence_sample_id_seq')]))
        # The restored database still protects its evidence and goes on numbering where it stopped.
        with self.assertRaisesRegex(AssertionError, 'append-only'):
            psql(target, 'DELETE FROM audit_logs')
        highest = int(psql(target, 'SELECT max(id) FROM subjects'))
        self.assertGreater(int(psql(target, "INSERT INTO subjects(code,name,units) VALUES('AFTER','After',1) RETURNING id")), highest)

        self.assertIn('not empty', self.call('restore', str(made), '--into', target, ok=False))
        self.assertIn('not empty', self.call('restore', str(made), '--into', self.name, ok=False))
        self.assertEqual(psql(target, "SELECT count(*) FROM subjects WHERE code='AFTER'"), '1')

    def test_work_saved_while_the_backup_runs_does_not_spoil_it(self):
        stop, failures = threading.Event(), []

        def staff():
            number = 0
            while not stop.is_set():
                number += 1
                try:
                    psql(self.name, f"INSERT INTO subjects(code,name,units) VALUES('LIVE{secrets.token_hex(5)}','Saved during backup {number}',1); UPDATE subjects SET units=units+0.25 WHERE code='BK1'")
                except AssertionError as error:
                    failures.append(str(error))
        worker = threading.Thread(target=staff)
        worker.start()
        try:
            time.sleep(0.3)
            self.call('backup')
        finally:
            stop.set()
            worker.join()
        self.assertEqual(failures, [])
        self.call('check', str(self.made()))

    def test_an_account_that_can_only_read_is_enough(self):
        self.call('backup', PGUSER=self.reader, PGPASSWORD=self.password)
        self.call('check', str(self.made()))

    def test_a_damaged_or_swapped_file_is_refused(self):
        self.call('backup')
        made = self.made()
        content = bytearray(made.read_bytes())
        content[len(content) // 2] ^= 1
        made.write_bytes(content)
        self.assertIn('damaged', self.call('status', ok=False))
        self.assertIn('Use the other copy', self.call('check', str(made), ok=False))
        details = made.with_name(made.name + '.json')
        details.unlink()
        self.assertIn('could not be opened', self.call('check', str(made), ok=False))
        made.write_bytes(self.made(self.second).read_bytes()[:-2000])
        self.assertIn('could not be opened', self.call('check', str(made), ok=False))
        self.call('check', str(self.made(self.second)))

    def test_the_comparison_notices_every_kind_of_loss(self):
        self.call('backup')
        target = self.scratch()
        self.call('restore', str(self.made()), '--into', target)
        with tool.Session(self.name) as session:
            expected = tool.fingerprint(session)
        for change, message in [
                ("UPDATE subjects SET name='Changed' WHERE code='BK2'", 'Table subjects has rows with different contents'),
                ("DELETE FROM subjects WHERE code='BK3'", 'rows instead of'),
                ('ALTER TABLE audit_logs DISABLE TRIGGER USER', 'Missing from triggers'),
                ("ALTER TABLE grades DROP CONSTRAINT grades_state_check, ADD CONSTRAINT grades_state_check CHECK (state IN ('draft','submitted','finalized','other'))", 'Missing from constraints'),
                ('DROP INDEX subjects_code_casefold', 'Missing from indexes'),
                ('DROP TABLE evidence_sample', 'Table evidence_sample is missing'),
                ('ALTER TABLE subjects ALTER COLUMN name DROP NOT NULL', 'Missing from columns'),
                ("SELECT setval(pg_get_serial_sequence('subjects','id'),1)", 'is behind the backup')]:
            with self.subTest(change):
                psql(target, change)
                with tool.Session(target) as session:
                    self.assertIn(message, '\n'.join(tool.differences(expected, tool.fingerprint(session))))

    def bundle(self, change, encrypted=True):
        """Makes a properly packed backup whose manifest was changed first."""
        work = Path(tempfile.mkdtemp(prefix='bundle-', dir=self.root))
        made, result = self.made(), self.root / 'ici-20300101T000000Z.tar.gpg'
        environment = {'GNUPGHOME': str(self.keys)}
        with mock.patch.dict(os.environ, environment):
            dump, manifest = tool.decrypt(made, work)
            change(manifest)
            (work / 'manifest.json').write_text(json.dumps(manifest))
            if encrypted:
                tool.encrypt([dump, work / 'manifest.json'], result, str(self.public), work)
            else:
                subprocess.run(['tar', '-C', str(work), '-cf', str(work / 'plain.tar'), 'database.dump', 'manifest.json'], check=True)
                self.gpg('--yes', '--output', str(result), '--store', str(work / 'plain.tar'))
        shutil.rmtree(work)
        return result

    def test_check_and_restore_fail_when_anything_differs(self):
        self.call('backup')
        with tool.Session(self.name) as session:
            self.assertEqual({name: value for name, value in tool.fingerprint(session)['sequences'].items()},
                             self.manifest()['sequences'])
        for change in [lambda m: m['tables']['subjects'].update(rows=1), lambda m: m['tables']['subjects'].update(sum='1'),
                       lambda m: m['sequences'].update(subjects_id_seq=10 ** 9), lambda m: m['structure']['triggers'].append('missing')]:
            self.assertIn('NOT the same', self.call('check', str(self.bundle(change)), ok=False))
        target = self.scratch()
        self.assertIn(f'Do not use {target}', self.call('restore', str(self.bundle(lambda m: m['tables'].pop('subjects'))), '--into', target, ok=False))
        self.assertIn('not encrypted', self.call('check', str(self.bundle(lambda m: None, encrypted=False)), ok=False))

    def manifest(self):
        work = Path(tempfile.mkdtemp(prefix='bundle-', dir=self.root))
        try:
            with mock.patch.dict(os.environ, {'GNUPGHOME': str(self.keys)}):
                return tool.decrypt(self.made(), work)[1]
        finally:
            shutil.rmtree(work)

    def during(self, sql):
        """Starts a change to the structure that is saved two seconds later."""
        holder = subprocess.Popen([tool.tool('psql'), '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-d', self.name], stdin=subprocess.PIPE, text=True)
        holder.stdin.write(f"BEGIN; {sql}; DO $$ BEGIN PERFORM pg_sleep(2); END $$; COMMIT;\n")
        holder.stdin.close()
        time.sleep(0.7)
        return holder

    def test_an_upgrade_during_the_backup_never_produces_a_bad_backup(self):
        rows = psql(self.name, 'SELECT count(*) FROM subjects')
        # Changing a column type rebuilds the table, which looks empty to a snapshot from before.
        holder = self.during('ALTER TABLE subjects ALTER COLUMN units TYPE numeric(9,4)')
        output = self.call('backup')
        self.assertEqual(holder.wait(), 0, output)
        self.assertEqual(self.manifest()['tables']['subjects']['rows'], int(rows))
        self.call('check', str(self.made()))
        count = len(list(self.first.glob('*.gpg')))
        for sql in ['ALTER TABLE subjects ADD COLUMN extra text', "CREATE FUNCTION added_later() RETURNS int LANGUAGE sql AS 'SELECT 1'"]:
            time.sleep(1.1)
            holder = self.during(sql)
            done = subprocess.run([sys.executable, '-B', str(SCRIPT), 'backup'], env=self.settings(), capture_output=True, text=True)
            holder.wait()
            # Refusing is fine and so is a good backup. A backup that cannot be restored is not.
            if done.returncode:
                self.assertIn('Run it again when the upgrade has finished', done.stderr)
                self.assertEqual(len(list(self.first.glob('*.gpg'))), count)
            else:
                self.call('check', str(self.made()))
                count += 1
        psql(self.name, 'ALTER TABLE subjects DROP COLUMN extra; DROP FUNCTION added_later()')

    def dump_while(self, method, trigger, change):
        """Runs the dump and makes a change at the exact moment that `trigger` recognises."""
        work, original, pending = Path(tempfile.mkdtemp(prefix='bundle-', dir=self.root)), getattr(*method), [change]

        def hooked(*arguments, **options):
            if pending and trigger(arguments):
                pending.pop()()
            return original(*arguments, **options)
        try:
            with mock.patch.dict(os.environ, {'PGDATABASE': self.name}), mock.patch.object(*method, hooked):
                return tool.dump_database(work)[1]
        finally:
            self.assertEqual(pending, [], 'the change was never made')
            shutil.rmtree(work)

    def test_a_table_rebuilt_just_before_the_snapshot_is_not_saved_as_empty(self):
        rows, holders = int(psql(self.name, 'SELECT count(*) FROM subjects')), []
        manifest = self.dump_while((tool.Session, 'rows'), lambda arguments: arguments[1].startswith('BEGIN ISOLATION'),
                                   lambda: holders.append(self.during('ALTER TABLE subjects ALTER COLUMN units TYPE numeric(10,5)')))
        self.assertEqual(holders[0].wait(), 0)
        self.assertGreater(rows, 0)
        self.assertEqual(manifest['tables']['subjects']['rows'], rows)

    def test_a_rule_changed_during_the_dump_is_noticed(self):
        psql(self.name, "CREATE FUNCTION rule_of_today() RETURNS int LANGUAGE sql AS 'SELECT 1'")
        dumps = []
        try:
            manifest = self.dump_while((tool, 'run'), lambda arguments: '--format=custom' in arguments[0] and not dumps.append(1),
                                       lambda: psql(self.name, "CREATE OR REPLACE FUNCTION rule_of_today() RETURNS int LANGUAGE sql AS 'SELECT 2'"))
            self.assertIn('SELECT 2', next(item for item in manifest['structure']['functions'] if 'rule_of_today' in item))

            def always(work):
                raise tool.Busy('subjects is locked')
            with mock.patch.object(tool, 'try_dump', always), mock.patch.object(tool.time, 'sleep'):
                with self.assertRaisesRegex(tool.BackupError, 'upgrade has finished.*subjects is locked'):
                    tool.dump_database(None)
        finally:
            psql(self.name, 'DROP FUNCTION rule_of_today()')

    def test_an_upgrade_that_waits_for_the_backup_soon_goes_first(self):
        # The upgrade waits for the backup's session, and pg_dump then waits behind the upgrade.
        holders, begun = [], time.time()
        self.dump_while((tool, 'run'), lambda arguments: '--format=custom' in arguments[0],
                        lambda: holders.append(self.during('ALTER TABLE subjects ADD COLUMN waited text')))
        self.assertEqual(holders[0].wait(), 0)
        self.assertLess(time.time() - begun, 40)
        psql(self.name, 'ALTER TABLE subjects DROP COLUMN waited')

    def test_something_removed_while_it_is_read_leads_to_a_new_attempt(self):
        for kind, remove in (('FUNCTION brief() RETURNS int LANGUAGE sql AS \'SELECT 1\'', 'DROP FUNCTION brief()'),
                             ('VIEW brief_view AS SELECT code FROM subjects', 'DROP VIEW brief_view')):
            psql(self.name, f'CREATE {kind}')
            manifest = self.dump_while((tool.Session, 'one'), lambda arguments: 'pg_export_snapshot' in arguments[1],
                                       lambda: psql(self.name, remove))
            self.assertNotIn('brief', json.dumps(manifest['structure']))
        # An upgrade holds the view and wants its table: the backup must give way, not the upgrade.
        psql(self.name, 'CREATE VIEW brief_view AS SELECT code FROM subjects')
        holders = []

        def upgrade():
            holder = subprocess.Popen([tool.tool('psql'), '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-d', self.name], stdin=subprocess.PIPE, text=True)
            holder.stdin.write('BEGIN; DROP VIEW brief_view; ALTER TABLE subjects ADD COLUMN later text; COMMIT;\n')
            holder.stdin.close()
            holders.append(holder)
            time.sleep(0.5)
        self.dump_while((tool.Session, 'one'), lambda arguments: 'pg_export_snapshot' in arguments[1], upgrade)
        self.assertEqual(holders[0].wait(), 0, 'the upgrade was stopped')
        psql(self.name, 'ALTER TABLE subjects DROP COLUMN later')

    def test_extensions_and_unfinished_indexes_do_not_spoil_a_backup(self):
        psql(self.name, 'CREATE EXTENSION pgcrypto SCHEMA public')
        with self.assertRaises(AssertionError):
            psql(self.name, 'CREATE UNIQUE INDEX CONCURRENTLY never_finished ON subjects(units)')
        try:
            self.assertIn('never_finished', self.call('backup'))
            self.call('check', str(self.made()))
        finally:
            psql(self.name, 'DROP INDEX never_finished')
            psql(self.name, 'DROP EXTENSION pgcrypto')

    def test_what_belongs_to_an_extension_stays_out(self):
        source = self.scratch()
        psql('postgres', f'CREATE DATABASE {source} TEMPLATE template0')
        # An extension's settings table is dumped by pg_dump although the table itself is not. PostGIS has one.
        psql(source, """CREATE EXTENSION pgcrypto SCHEMA public; CREATE TABLE people(name text); INSERT INTO people VALUES('Ana');
            CREATE TABLE settings(id int); INSERT INTO settings VALUES(1); CREATE SEQUENCE extra; SELECT nextval('extra');
            ALTER EXTENSION pgcrypto ADD TABLE settings; ALTER EXTENSION pgcrypto ADD SEQUENCE extra;
            UPDATE pg_extension SET extconfig=ARRAY['settings'::regclass::oid,'extra'::regclass::oid],extcondition=ARRAY['',''] WHERE extname='pgcrypto'""")
        self.call('backup', PGDATABASE=source)
        self.call('check', str(self.made()))
        # A table that needs the extension cannot be restored without it. Nothing may stay behind then.
        psql(source, "CREATE TABLE tokens(token bytea DEFAULT public.gen_random_bytes(4))")
        time.sleep(1.1)
        self.call('backup', PGDATABASE=source)
        target = self.scratch()
        output = self.call('restore', str(self.made()), '--into', target, ok=False)
        self.assertIn('missing here: pgcrypto', output)
        self.assertIn('Nothing was kept', output)
        self.assertEqual(psql(target, "SELECT count(*) FROM pg_class WHERE relnamespace='public'::regnamespace"), '0')

    def test_a_time_limit_on_the_database_does_not_stop_the_backup(self):
        psql('postgres', f"ALTER DATABASE {self.name} SET statement_timeout='50ms'")
        limited = psql('postgres', "SELECT count(*) FROM pg_settings WHERE name='transaction_timeout'") == '1'
        if limited:
            psql('postgres', f"ALTER DATABASE {self.name} SET transaction_timeout='50ms'")
        try:
            self.call('backup')
        finally:
            psql('postgres', f'ALTER DATABASE {self.name} RESET ALL')

    def test_the_throwaway_database_goes_even_while_postgresql_tidies_it(self):
        name = self.scratch()
        psql('postgres', f"CREATE DATABASE {name} OWNER {self.owner}")
        psql('postgres', "ALTER SYSTEM SET autovacuum_naptime='1s'")
        psql('postgres', 'SELECT pg_reload_conf()')
        try:
            psql(name, """CREATE TABLE big(n int) WITH (autovacuum_vacuum_cost_delay=100,autovacuum_vacuum_cost_limit=1);
                INSERT INTO big SELECT generate_series(1,300000)""")
            self.wait_for(lambda: psql('postgres', f"SELECT count(*) FROM pg_stat_activity WHERE datname='{name}' AND backend_type='autovacuum worker'") != '0')
            with mock.patch.dict(os.environ, {'PGUSER': self.owner, 'PGPASSWORD': self.password}):
                tool.drop_database(name)
            self.assertNotIn(name, databases())
        finally:
            psql('postgres', 'ALTER SYSTEM RESET autovacuum_naptime')
            psql('postgres', 'SELECT pg_reload_conf()')

    def test_an_administrator_account_and_an_open_database_are_refused(self):
        self.call('backup')
        superuser = {'PGUSER': os.environ.get('PGUSER', 'postgres'), 'PGPASSWORD': os.environ.get('PGPASSWORD', '')}
        existing = databases()
        self.assertIn('is an administrator', self.call('check', str(self.made()), ok=False, **superuser))
        self.assertIn('is an administrator', self.call('restore', str(self.made()), '--into', self.scratch(), ok=False, **superuser))
        self.assertEqual(databases(), existing)
        self.call('check', str(self.made()), ICI_BACKUP_ALLOW_SUPERUSER='yes', **superuser)
        ready = self.scratch()
        psql('postgres', f"CREATE DATABASE {ready} TEMPLATE template0 ENCODING 'UTF8'")
        self.assertIn('is an administrator', self.call('restore', str(self.made()), '--into', ready, ok=False, **superuser))
        self.assertEqual(psql(ready, "SELECT count(*) FROM pg_class WHERE relnamespace='public'::regnamespace"), '0')
        # Some accounts are not administrators themselves but may become one, or may write files on the server.
        for role in (superuser['PGUSER'], 'pg_write_server_files'):
            psql('postgres', f'GRANT {role} TO {self.owner}')
            try:
                self.assertIn('may act as one', self.call('check', str(self.made()), ok=False))
            finally:
                psql('postgres', f'REVOKE {role} FROM {self.owner}')

        # Some providers let their public API read every new table.
        target = self.scratch()
        psql('postgres', f'CREATE DATABASE {target} OWNER {self.owner} TEMPLATE template0')
        psql(target, f'ALTER DEFAULT PRIVILEGES FOR ROLE {self.owner} IN SCHEMA public GRANT ALL ON TABLES TO {self.reader}')
        output = self.call('restore', str(self.made()), '--into', target, ok=False)
        fix = f'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM {self.reader};'
        self.assertIn(fix, output)
        self.assertEqual(psql(target, "SELECT count(*) FROM pg_class WHERE relnamespace='public'::regnamespace"), '0')
        psql(target, f'SET ROLE {self.owner}; {fix}')
        # The only database of a provider is enough: no other one has to be reachable.
        self.call('restore', str(self.made()), '--into', target, ICI_BACKUP_MAINTENANCE_DB='no_such_database')

        target = self.scratch()
        psql('postgres', f'CREATE DATABASE {target} OWNER {self.owner} TEMPLATE template0')
        psql(target, "CREATE FUNCTION keepme() RETURNS int LANGUAGE sql AS 'SELECT 1'")
        self.assertIn('It holds keepme()', self.call('restore', str(self.made()), '--into', target, ok=False))

    def test_too_little_room_is_not_blamed_on_the_backup(self):
        self.call('backup')
        done = subprocess.run([sys.executable, '-B', str(SCRIPT), 'check', str(self.made())], capture_output=True, text=True,
                              env=self.settings(PGUSER=self.owner, PGPASSWORD=self.password),
                              preexec_fn=lambda: resource.setrlimit(resource.RLIMIT_FSIZE, (20000, resource.getrlimit(resource.RLIMIT_FSIZE)[1])))
        self.assertEqual(done.returncode, 1)
        self.assertIn('Set TMPDIR to a folder with more free space', done.stderr)

    def test_a_bad_backup_is_reported_even_when_the_clean_up_fails_too(self):
        self.call('backup')
        bad = self.bundle(lambda manifest: manifest['tables']['subjects'].update(rows=1))
        names, real = [], tool.drop_database

        def refuse(name):
            names.append(name)
            raise tool.BackupError('in use')
        environment = {'GNUPGHOME': str(self.keys), 'PGUSER': self.owner, 'PGPASSWORD': self.password, 'TMPDIR': str(self.root)}
        with mock.patch.dict(os.environ, environment), mock.patch.object(tool, 'drop_database', refuse), mock.patch.object(tool, 'say') as said:
            with self.assertRaisesRegex(tool.BackupError, 'NOT the same'):
                tool.check(argparse.Namespace(file=str(bad)))
            self.assertIn(names[0], ' '.join(str(call) for call in said.call_args_list))
            real(names[0])

    def test_a_target_that_cannot_be_used_says_why(self):
        self.call('backup')
        target = self.scratch()
        psql('postgres', f"CREATE DATABASE {target} OWNER {self.owner} TEMPLATE template0 ENCODING 'SQL_ASCII' LC_COLLATE 'C' LC_CTYPE 'C'")
        self.assertIn("Create it again with ENCODING 'UTF8'", self.call('restore', str(self.made()), '--into', target, ok=False))
        psql('postgres', f'ALTER DATABASE {target} WITH ALLOW_CONNECTIONS false')
        self.assertIn('not currently accepting connections', self.call('restore', str(self.made()), '--into', target, ok=False))

    def held(self):
        """PostgreSQL tools whose restore finishes and then waits, so that a test can interrupt it at a known moment."""
        folder = self.root / 'held'
        if not folder.exists():
            folder.mkdir()
            for name in ('psql', 'pg_dump'):
                (folder / name).symlink_to(tool.tool(name))
            real = tool.tool('pg_restore')
            (folder / 'pg_restore').write_text(f'#!/bin/sh\n"{real}" "$@" || exit 1\ncase "$*" in *--list*) ;; *) touch "{self.root}/restored"; sleep 5 ;; esac\n')
            (folder / 'pg_restore').chmod(0o700)
        (self.root / 'restored').unlink(missing_ok=True)
        return {'PGUSER': self.owner, 'PGPASSWORD': self.password, 'ICI_BACKUP_PG_BIN': str(folder)}

    def test_an_interrupted_restore_says_that_records_were_left(self):
        self.call('backup')
        target = self.scratch()
        process = subprocess.Popen([sys.executable, '-B', str(SCRIPT), 'restore', str(self.made()), '--into', target], env=self.settings(**self.held()),
                                   stdout=subprocess.PIPE, text=True)
        self.wait_for((self.root / 'restored').exists)
        process.terminate()
        output = process.communicate(timeout=30)[0]
        self.assertEqual(process.returncode, 128 + signal.SIGTERM)
        self.assertIn(f'Do not use {target}: it holds student records that were not verified', output)
        self.assertNothingUnencrypted()

    def test_nohup_keeps_a_run_going(self):
        self.call('backup')
        target, environment = self.scratch(), self.settings(**self.held())
        process = subprocess.Popen(['nohup', sys.executable, '-B', str(SCRIPT), 'restore', str(self.made()), '--into', target], env=environment,
                                   stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        self.wait_for((self.root / 'restored').exists)
        process.send_signal(signal.SIGHUP)
        self.assertIn('Verified', process.communicate(timeout=60)[0])
        self.assertEqual(process.returncode, 0)

    def test_status_never_calls_an_unfinished_run_good(self):
        slow = {'ICI_BACKUP_COPY_DIR': '', 'ICI_BACKUP_COPY_COMMAND': "sh -c 'sleep 4; exit 1'"}
        process = subprocess.Popen([sys.executable, '-B', str(SCRIPT), 'backup'], env=self.settings(**slow), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.wait_for(lambda: json.loads((self.first / 'last-run.json').read_text()).get('file') if (self.first / 'last-run.json').exists() else None)

        def status():
            return subprocess.run([sys.executable, '-B', str(SCRIPT), 'status'], env=self.settings(**slow), capture_output=True, text=True)
        done = status()
        self.assertIn('NOT FINISHED', done.stdout)
        self.assertNotIn('OK:', done.stdout)
        record = json.loads((self.first / 'last-run.json').read_text())
        (self.first / 'last-run.json').write_text(json.dumps({**record, 'started': '2026-01-01T00:00:00+00:00'}))
        done = status()
        self.assertEqual(done.returncode, 1)
        self.assertIn('Something may be stuck', done.stderr)
        self.assertNotEqual(process.wait(), 0)
        self.assertIn('The copy command failed', status().stderr)

    def test_the_language_settings_come_back_too(self):
        source = self.scratch()
        psql('postgres', f"CREATE DATABASE {source} TEMPLATE template0 ENCODING 'UTF8' LOCALE_PROVIDER icu ICU_LOCALE 'en-US'")
        psql(source, "CREATE TABLE people(last_name text); INSERT INTO people VALUES('PEÑA')")
        self.call('backup', PGDATABASE=source)
        target = self.scratch()
        self.assertNotIn('WARNING', self.call('restore', str(self.made()), '--into', target))
        self.assertEqual(psql(target, "SELECT count(*) FROM people WHERE lower(last_name)='peña'"), '1')
        plain = self.scratch()
        psql('postgres', f"CREATE DATABASE {plain} OWNER {self.owner} TEMPLATE template0 ENCODING 'UTF8' LOCALE_PROVIDER libc LC_COLLATE 'C' LC_CTYPE 'C'")
        self.assertIn('letters such as Ñ', self.call('restore', str(self.made()), '--into', plain))

    def test_a_killed_run_is_noticed_and_cleaned_up(self):
        self.call('backup')
        time.sleep(1.1)
        slow = {'ICI_BACKUP_COPY_DIR': '', 'ICI_BACKUP_COPY_COMMAND': "sh -c 'sleep 3'"}
        process = subprocess.Popen([sys.executable, '-B', str(SCRIPT), 'backup'], env=self.settings(**slow), stdout=subprocess.DEVNULL)
        self.wait_for(lambda: len(list(self.first.glob('ici-*.gpg'))) == 2)
        process.kill()
        process.wait()
        (self.first / '.work-crashed').mkdir()
        done = subprocess.run([sys.executable, '-B', str(SCRIPT), 'status'], env=self.settings(), capture_output=True, text=True)
        self.assertEqual(done.returncode, 1)
        self.assertIn('cut off before the second copy was finished', done.stderr)
        self.assertIn('unencrypted working files', done.stderr)
        time.sleep(1.1)
        self.call('backup')
        self.call('status')
        self.assertIn('not sent by the copy command', self.call('status', ok=False, ICI_BACKUP_COPY_COMMAND='true'))

        process = subprocess.Popen([sys.executable, '-B', str(SCRIPT), 'check', str(self.made())], stdout=subprocess.DEVNULL,
                                   env=self.settings(**self.held()))
        self.wait_for((self.root / 'restored').exists)
        process.kill()
        process.wait()
        left = self.checking()
        output = self.call('check', str(self.made()))
        self.assertIn('Removed unencrypted files', output)
        self.assertIn(f'DROP DATABASE {left}', output)
        psql('postgres', f'DROP DATABASE {left} WITH (FORCE)')

    def checking(self):
        return next((name for name in databases() - self.before if name.startswith('ici_check_')), None)

    def wait_for(self, condition):
        deadline = time.time() + 20
        while not condition():
            self.assertLess(time.time(), deadline, 'waited too long')
            time.sleep(0.03)

    def test_pressing_ctrl_c_repeatedly_still_removes_the_records(self):
        self.call('backup')
        for pause in (0.01, 0.05):
            process = subprocess.Popen([sys.executable, '-B', str(SCRIPT), 'check', str(self.made())], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                       env=self.settings(**self.held()), start_new_session=True,
                                       preexec_fn=lambda: signal.signal(signal.SIGINT, signal.SIG_DFL))
            self.wait_for((self.root / 'restored').exists)
            self.assertTrue(self.checking())
            for _ in range(12):
                with contextlib.suppress(ProcessLookupError, PermissionError):
                    os.killpg(process.pid, signal.SIGINT)
                time.sleep(pause)
            self.assertNotEqual(process.wait(timeout=30), 0)
            self.assertIsNone(self.checking())
            self.assertNothingUnencrypted()

    def test_a_wrong_clock_never_removes_backups(self):
        for year in range(2090, 2099):
            for month in range(1, 13):
                (self.first / f'ici-{year}{month:02}01T010000Z.tar.gpg').write_bytes(b'later')
        self.assertIn('Check the clock', self.call('backup', ok=False, ICI_BACKUP_KEEP='1,1,1'))
        self.assertEqual(len(list(self.first.glob('*.gpg'))), 9 * 12 + 1)
        self.assertIn('date in the future', self.call('status', ok=False))

    def test_a_damaged_second_copy_raises_the_alarm(self):
        self.call('backup')
        self.made(self.second).write_bytes(b'damaged')
        self.assertIn(f'The newest backup in {self.second} is damaged', self.call('status', ok=False))
        self.made(self.second).unlink()
        self.assertIn(f'{self.second} holds no backup', self.call('status', ok=False))

    def test_problems_are_reported_and_the_good_backup_stays(self):
        self.assertIn('holds no backup', self.call('status', ok=False))
        for extra, message in [
                ({'ICI_BACKUP_COPY_DIR': str(self.root / 'unplugged')}, 'Is the drive connected?'),
                ({'ICI_BACKUP_COPY_SAME_DISK': ''}, 'on the same disk'),
                ({'ICI_BACKUP_COPY_COMMAND': 'false'}, 'The copy command failed'),
                ({'ICI_BACKUP_COPY_COMMAND': 'no-such-program'}, 'No such file or directory'),
                ({'ICI_BACKUP_COPY_COMMAND': 'upload "half'}, 'ICI_BACKUP_COPY_COMMAND cannot be read')]:
            with self.subTest(message):
                self.assertIn(message, self.call('backup', ok=False, **extra))
                self.assertTrue(self.made().is_file(), 'the first copy is kept')
                self.assertIn('The last run did not finish', self.call('status', ok=False))
                time.sleep(1.1)
        count = len(list(self.first.glob('*.gpg')))
        for extra, message in [
                ({'PGDATABASE': 'no_such_database'}, 'does not exist'),
                ({'PGDATABASE': 'postgres'}, 'has no tables'),
                ({'PGPORT': '1'}, 'refused'),
                ({'ICI_BACKUP_PUBLIC_KEY': ''}, 'never written unencrypted'),
                ({'ICI_BACKUP_KEEP': '0,0,0'}, 'ICI_BACKUP_KEEP')]:
            with self.subTest(message):
                self.assertIn(message, self.call('backup', ok=False, **extra))
        private = self.root / 'private.asc'
        private.write_text(self.gpg('--armor', '--export-secret-keys', 'ICI test'))
        self.assertIn('PRIVATE key', self.call('backup', ok=False, ICI_BACKUP_PUBLIC_KEY=str(private)))
        broken = self.root / 'broken.asc'
        broken.write_text('not a key')
        self.assertIn('Encryption failed', self.call('backup', ok=False, ICI_BACKUP_PUBLIC_KEY=str(broken)))
        self.assertEqual(len(list(self.first.glob('*.gpg'))), count)
        self.assertIn('no second copy', self.call('backup', ICI_BACKUP_COPY_DIR=''))
        self.assertIn('No second copy', self.call('status', ok=False, ICI_BACKUP_COPY_DIR=''))

    def test_the_copy_command_receives_the_backup_and_its_details(self):
        self.call('backup', ICI_BACKUP_COPY_DIR='', ICI_BACKUP_COPY_COMMAND=f"sh -c 'cp \"$0\" {self.second}'")
        self.assertEqual({path.name for path in self.second.iterdir()}, {self.made().name, self.made().name + '.json'})

    def test_an_old_backup_raises_the_alarm_and_old_files_are_removed_everywhere(self):
        for folder in (self.first, self.second):
            for day in range(1, 29):
                (folder / f'ici-202001{day:02}T010000Z.tar.gpg').write_bytes(b'old')
            (folder / 'keep-me.txt').write_text('not a backup')
        self.assertIn('hours old', self.call('status', ok=False))
        self.call('backup', ICI_BACKUP_KEEP='3,0,0')
        for folder in (self.first, self.second):
            self.assertEqual(len(list(folder.glob('*.gpg'))), 3)
            self.assertTrue((folder / 'keep-me.txt').is_file())

    def test_stopping_a_run_leaves_no_readable_records_behind(self):
        # A table lock holds pg_dump long enough to stop it in the middle.
        holder = subprocess.Popen([tool.tool('psql'), '-X', '-q', '-d', self.name], stdin=subprocess.PIPE, text=True)
        try:
            holder.stdin.write('BEGIN; LOCK TABLE voucher_types IN ACCESS EXCLUSIVE MODE;\n' if psql(self.name, "SELECT to_regclass('voucher_types') IS NOT NULL") == 't'
                               else 'BEGIN; LOCK TABLE subjects IN ACCESS EXCLUSIVE MODE;\n')
            holder.stdin.flush()
            time.sleep(0.5)
            process = subprocess.Popen([sys.executable, '-B', str(SCRIPT), 'backup'], env=self.settings(), stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            deadline = time.time() + 15
            while not list(self.first.glob('.work-*')) and time.time() < deadline:
                time.sleep(0.05)
            time.sleep(0.5)
            self.assertIn('Another backup', self.call_while_running('backup'))
            process.send_signal(signal.SIGTERM)
            process.communicate(timeout=20)
            self.assertNotEqual(process.returncode, 0)
            self.assertNothingUnencrypted()
            self.assertIn('stopped', json.loads((self.first / 'last-run.json').read_text())['error'])
        finally:
            holder.stdin.close()
            holder.wait()
        leftover = self.first / '.work-crashed'
        leftover.mkdir()
        (leftover / 'database.dump').write_text('left by a power cut')
        self.call('backup')

    def call_while_running(self, *arguments):
        done = subprocess.run([sys.executable, '-B', str(SCRIPT), *arguments], env=self.settings(), capture_output=True, text=True)
        self.assertNotEqual(done.returncode, 0)
        return done.stderr


def stopped(*_):
    """Leaves no keys, gpg programs or folders behind when the tests are ended early."""
    try:
        for folder in filter(Path.exists, FOLDERS):
            subprocess.run(['gpgconf', '--homedir', str(folder), '--kill', 'all'], capture_output=True)
            shutil.rmtree(folder, ignore_errors=True)
    finally:
        os._exit(143)


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, stopped)
    unittest.main()
