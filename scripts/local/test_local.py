#!/usr/bin/env python3
"""Tests for the local CI and CD. They use a real PostgreSQL, the real backup tool and a small stand-in for the application, in a temporary folder."""
import contextlib
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock

sys.dont_write_bytecode = True
TEMPORARY = Path(tempfile.mkdtemp(prefix='icilocal', dir='/tmp')).resolve()  # gpg needs a short path
os.environ['ICI_LOCAL_HOME'] = str(TEMPORARY / 'home')
sys.path.insert(0, str(Path(__file__).resolve().parent))
import ci  # noqa: E402
import common  # noqa: E402
import deploy  # noqa: E402

REAL_HOME = Path.home() / '.ici-local'
# Behaves like the application where deploy.py can tell: it changes the database when it starts, reads it, and refuses strangers.
STAND_IN = '''
import json, os, re, subprocess, sys
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
here = Path(__file__).parent
plan = json.loads((here / 'plan.json').read_text())
port, name = re.match(r'jdbc:postgresql://127.0.0.1:(\\d+)/(\\w+)', os.environ['DB_URL']).groups()
def sql(text):
    done = subprocess.run([plan['psql'], '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', port, '-U', os.environ['DB_USER'], '-d', name],
                          input=text, text=True, capture_output=True, env={'PGPASSWORD': os.environ['DB_PASSWORD'], 'PATH': os.environ['PATH']})
    if done.returncode: sys.exit(done.stderr)
    return done.stdout.strip()
sql("SET client_min_messages=error; CREATE TABLE IF NOT EXISTS flyway_schema_history(installed_rank int PRIMARY KEY, version text, checksum int, success boolean); CREATE TABLE IF NOT EXISTS notes(id bigint GENERATED ALWAYS AS IDENTITY, note text)")
for rank in range(int(sql('SELECT count(*) FROM flyway_schema_history')) + 1, plan['migrations'] + 1):
    sql(f"BEGIN; ALTER TABLE notes ADD COLUMN added_{rank} int; INSERT INTO flyway_schema_history VALUES({rank},'{rank}',{rank},true); COMMIT")
if int(sql('SELECT count(*) FROM flyway_schema_history')) > plan['migrations']: sys.exit('The database is newer than this release.')
if plan.get('crash'): sys.exit('crashed')
class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == '/api/auth/me': return self.reply(401, {})
        if plan.get('broken'): return self.reply(500, {})
        self.reply(200, {'release': plan['name'], 'notes': int(sql('SELECT count(*) FROM notes')), 'first': os.environ['BOOTSTRAP_ADMIN_ENABLED'], 'path': self.path,
                         'leaked': [n for n in os.environ if n.startswith('DATABASE_') or n == 'STRAY_SECRET']})
    def do_POST(self):
        if self.path == '/api/refused': return self.reply(401, {})  # like the application: without reading what was sent
        body = self.rfile.read(int(self.headers['Content-Length']))
        sql("INSERT INTO notes(note) VALUES('n')"); self.reply(201, {'length': len(body)})
    def reply(self, code, value):
        content = json.dumps(value).encode()
        self.send_response(code); self.send_header('Content-Length', str(len(content))); self.end_headers(); self.wfile.write(content)
    def log_message(self, *_): pass
HTTPServer(('127.0.0.1', int(os.environ['SERVER_PORT'])), Handler).serve_forever()
'''


def build(name, migrations, **plan):
    """A tested build, as ci.py would leave it."""
    commit = (name.encode().hex() + '0' * 40)[:40]
    folder = common.private_folder(common.BUILDS / commit)
    (folder / 'web/assets').mkdir(parents=True, exist_ok=True)
    (folder / 'web/index.html').write_text(f'<div id="root"></div>{name}')
    (folder / 'web/assets/app.js').write_text('1')
    (folder / 'app.py').write_text(STAND_IN)
    (folder / 'plan.json').write_text(json.dumps({'name': name, 'migrations': migrations, 'psql': str(Path(common.client_tools()) / 'psql'), **plan}))
    common.write_json(folder / 'build.json', {'commit': commit, 'title': name, 'hash': common.tree_hash(folder, skip='build.json')})
    return commit


class Deployment(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        os.environ['STRAY_SECRET'] = 'x'
        cls.said = []
        cls.patches = [mock.patch.object(deploy, 'app_command', lambda folder: [sys.executable, '-B', folder / 'app.py']),
                       mock.patch.object(deploy, 'START_SECONDS', 6), mock.patch.object(deploy, 'say', cls.said.append)]
        for patch in cls.patches:
            patch.start()
        os.umask(0o077)
        deploy.set_up()
        text = deploy.SETTINGS.read_text()
        for name, old in (('WEB_PORT', 8090), ('APP_PORT', 8091), ('DATABASE_PORT', 55432)):
            text = text.replace(f'{name}={old}', f'{name}={common.free_port()}')
        deploy.SETTINGS.write_text(text)

    @classmethod
    def tearDownClass(cls):
        with contextlib.suppress(common.LocalError):
            deploy.stop()
        subprocess.run(['gpgconf', '--homedir', str(deploy.KEYS), '--kill', 'all'], capture_output=True)
        for patch in cls.patches:
            patch.stop()

    def setUp(self):
        """Every test begins with release `one` running on a new database that holds two notes."""
        deploy.stop_programs()
        deploy.STATE.unlink(missing_ok=True)
        self.one = build('one', 1)
        deploy.deploy(self.one)
        self.write()
        self.write()

    def site(self, path):
        return common.answer(f"http://127.0.0.1:{deploy.settings()['WEB_PORT']}{path}")

    def ask(self):
        code, body = self.site('/api/public/enrollment/reference-data')
        self.assertEqual(code, 200)
        return json.loads(body)

    def write(self):
        import urllib.request
        with urllib.request.urlopen(urllib.request.Request(f"http://127.0.0.1:{deploy.settings()['WEB_PORT']}/api/notes", data=b'x' * 5000)) as reply:
            self.assertEqual(json.loads(reply.read())['length'], 5000)

    def test_a_new_release_keeps_the_records(self):
        self.assertEqual(self.ask()['first'], 'true')
        self.assertEqual(self.ask()['leaked'], [])
        two = build('two', 2)
        deploy.deploy(two)
        self.assertEqual({**self.ask(), 'path': ''}, {'release': 'two', 'notes': 2, 'first': 'false', 'leaked': [], 'path': ''})
        self.assertIn(b'two', self.site('/students')[1])
        self.assertEqual(self.site('/assets/missing.js')[0], 404)
        self.assertEqual(self.site('/../../build.json')[0], 404)
        self.assertEqual(self.site('/%2e%2e/build.json')[0], 404)
        self.assertEqual(json.loads(self.site('/api/x?name=a%20b&c=1')[1])['path'], '/api/x?name=a%20b&c=1')
        deploy.status()
        deploy.stop()
        with self.assertRaisesRegex(common.LocalError, 'not running'):
            deploy.status()
        deploy.start()
        self.assertEqual(self.ask()['notes'], 2)

    def test_a_release_that_does_not_work_is_taken_back(self):
        for number, plan in enumerate([{'migrations': 1, 'broken': True}, {'migrations': 3, 'broken': True}, {'migrations': 2, 'crash': True}]):
            with self.subTest(plan):
                before = deploy.read_json(deploy.STATE)['database']
                with self.assertRaisesRegex(common.LocalError, 'was NOT deployed'):
                    deploy.deploy(build(f'bad{number}', **plan))
                self.assertEqual((self.ask()['release'], self.ask()['notes']), ('one', 2))
                state = deploy.read_json(deploy.STATE)
                self.assertEqual(state['commit'], self.one)
                self.assertNotIn('unfinished', state)
                self.assertEqual(state['database'] == before, plan['migrations'] == 1)
                time.sleep(1.1)

    def test_going_back_later_never_loses_work_silently(self):
        same = build('same', 1)
        deploy.deploy(same)
        self.write()
        deploy.rollback(False)
        self.assertEqual((self.ask()['release'], self.ask()['notes']), ('one', 3))
        time.sleep(1.1)
        deploy.deploy(build('newer', 2))
        self.write()
        with self.assertRaisesRegex(common.LocalError, 'loses everything saved since'):
            deploy.rollback(False)
        self.assertEqual((self.ask()['release'], self.ask()['notes']), ('newer', 4))
        time.sleep(1.1)
        deploy.rollback(True)
        self.assertEqual((self.ask()['release'], self.ask()['notes']), ('one', 3))
        with self.assertRaisesRegex(common.LocalError, 'no earlier release'):
            deploy.rollback(True)

    def test_a_deployment_that_was_cut_off_is_put_right(self):
        self.cut_off(lambda: deploy.deploy(build('cut', 2)))
        deploy.stop_programs()
        with self.assertRaisesRegex(common.LocalError, 'cut off'):
            deploy.status()
        deploy.start()
        self.assertEqual((self.ask()['release'], self.ask()['notes']), ('one', 2))

    def cut_off(self, action):
        """Runs an action as if the computer lost power when the new release had just started."""
        class PowerCut(BaseException):
            pass

        def gone(*_):
            raise PowerCut
        with mock.patch.object(deploy, 'wait_until_healthy', lambda commit: common.wait_until(lambda: not deploy.unhealthy(deploy.running("app")[0][1]), 6) and gone()), \
                mock.patch.object(deploy, 'undo', gone), self.assertRaises(PowerCut):
            action()

    def test_a_rollback_that_was_cut_off_is_put_right(self):
        deploy.deploy(build('two', 2))
        self.write()
        time.sleep(1.1)
        self.cut_off(lambda: deploy.rollback(True))
        self.assertEqual(self.ask()['release'], 'one')  # still running, although `two` was the last one that worked
        with self.assertRaisesRegex(common.LocalError, 'cut off'):
            deploy.status()
        deploy.start()
        self.assertEqual((self.ask()['release'], self.ask()['notes']), ('two', 3))
        deploy.status()
        # A deployment that was cut off: `rollback` undoes that one only, not the one before it as well.
        self.cut_off(lambda: deploy.deploy(build('three', 2)))
        deploy.rollback(False)
        self.assertEqual(self.ask()['release'], 'two')

    def test_being_stopped_goes_back_and_then_ends_the_command(self):
        two, new = build('two', 1), build('new', 2)
        for asked in (SystemExit(143), KeyboardInterrupt()):
            for moment in ('stop_programs', 'back_up', 'wait_until_healthy', 'save'):
                with self.subTest(moment, asked=type(asked)):
                    real, first = getattr(deploy, moment), [asked]

                    def once(*arguments):
                        if first:
                            raise first.pop()
                        return real(*arguments)
                    time.sleep(1.1)
                    with mock.patch.object(deploy, moment, once):
                        try:  # not assertRaises: a KeyboardInterrupt that is lost would end the whole test run
                            deploy.deploy(new)
                        except BaseException as error:
                            self.assertIs(error, asked)
                        else:
                            self.fail('The command went on.')
                    self.assertEqual((self.ask()['release'], self.ask()['notes']), ('one', 2))
                    deploy.status()
        deploy.deploy(two)
        for problem in (SystemExit(143), common.LocalError('broken')):
            time.sleep(1.1)
            with mock.patch.object(deploy, 'wait_until_healthy', mock.Mock(side_effect=[problem, None])), self.assertRaises((SystemExit, common.LocalError)):
                deploy.rollback(False)
            self.assertTrue(common.wait_until(lambda: not deploy.unhealthy(two), 10))
            self.assertEqual(self.ask()['release'], 'two')

    def test_a_deployment_that_is_busy_is_not_a_problem(self):
        state = deploy.read_state()
        common.write_json(deploy.STATE, {**state, 'unfinished': {}, 'first': True})
        code = 'import sys; sys.path.insert(0, sys.argv[1]); import common\nwith common.only_one("deploy"): print("held", flush=True); sys.stdin.read()'
        holder = subprocess.Popen([sys.executable, '-B', '-c', code, str(Path(common.__file__).parent)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        try:
            holder.stdout.readline()
            with self.assertRaises(common.Busy):
                deploy.status()
        finally:
            holder.communicate('')
            common.write_json(deploy.STATE, state)

    def test_a_first_deployment_that_was_cut_off_keeps_its_database(self):
        for finish in (deploy.start, lambda: deploy.deploy(self.one), lambda: deploy.deploy(build('fixed', 2))):
            state = common.read_json(deploy.STATE)
            common.write_json(deploy.STATE, {'commit': self.one, 'database': state['database'], 'first': True})
            with self.assertRaisesRegex(common.LocalError, 'cut off'):
                deploy.status()
            deploy.stop_programs()
            finish()
            self.assertEqual((self.ask()['notes'], self.ask()['first']), (2, 'true'))
            self.assertEqual(deploy.read_state()['database'], state['database'])
            deploy.status()
        common.write_json(deploy.STATE, {'commit': self.one, 'database': state['database'], 'first': True})
        with self.assertRaisesRegex(common.LocalError, 'was kept.*delete'):
            deploy.deploy(build('bad', 3, broken=True))
        self.assertEqual(deploy.psql(state['database'], 'SELECT count(*) FROM notes'), '2')

    def test_an_empty_database_is_never_begun_silently(self):
        database = deploy.read_state()['database']
        deploy.STATE.write_text('')
        for command in (deploy.status, deploy.start, lambda: deploy.deploy(self.one), lambda: deploy.rollback(False), lambda: deploy.check_and_deploy(self.one)):
            with self.assertRaisesRegex(common.LocalError, 'cannot be read'), mock.patch.object(deploy, 'commit_of', lambda ref: ref):
                command()
        deploy.STATE.unlink()
        time.sleep(1.1)
        deploy.deploy(self.one)
        self.assertEqual(self.ask()['notes'], 0)
        self.assertTrue(any('new, empty database' in line and database in line for line in self.said))

    def test_deploying_the_same_release_again_only_restarts_it(self):
        two = build('two', 1)
        deploy.deploy(two)
        deploy.stop()
        deploy.deploy(two)
        self.assertEqual(self.ask()['release'], 'two')
        self.assertEqual(deploy.read_state()['previous']['commit'], self.one)
        deploy.rollback(False)
        self.assertEqual(self.ask()['release'], 'one')

    def test_an_old_backup_is_still_there_when_it_is_needed(self):
        deploy.deploy(build('two', 2))
        with self.assertRaises(common.LocalError):
            time.sleep(1.1)
            deploy.deploy(build('bad', 2, broken=True))
        state = deploy.read_state()
        names = sorted(path.name for path in deploy.BACKUPS.glob('ici-*.tar.gpg'))
        for name in names:  # as if all of this happened long ago, on one day
            for path in (name, name + '.json'):
                if (deploy.BACKUPS / path).exists():
                    (deploy.BACKUPS / path).rename(deploy.BACKUPS / re.sub(r'ici-\d{8}T', 'ici-20260301T', path))
        state['previous']['backup'] = re.sub(r'ici-\d{8}T', 'ici-20260301T', state['previous']['backup'])
        common.write_json(deploy.STATE, state)
        time.sleep(1.1)
        deploy.rollback(True)
        self.assertEqual((self.ask()['release'], self.ask()['notes']), ('one', 2))

    def test_a_crashed_database_server_starts_again(self):
        other = subprocess.Popen(['sleep', '60'])
        try:
            deploy.stop_programs()
            file = deploy.DATA / 'postmaster.pid'
            lines = file.read_text().splitlines()
            common.stop_server(deploy.DATA)
            file.write_text('\n'.join([str(other.pid), *lines[1:]]) + '\n')
            deploy.stop()
            self.assertIsNone(other.poll())
            file.write_text('\n'.join([str(other.pid), *lines[1:]]) + '\n')
            deploy.start()
            self.assertEqual(self.ask()['notes'], 2)
            self.assertTrue(common.server_running(deploy.DATA))
            self.assertIsNone(other.poll())
        finally:
            other.kill()
            other.wait()

    def test_changed_database_passwords_are_explained(self):
        good, file = deploy.SETTINGS.read_text(), deploy.FOLDER / 'pgpass'
        kept = file.read_text()
        try:
            deploy.SETTINGS.write_text(good.replace('DATABASE_PASSWORD=', 'DATABASE_PASSWORD=x'))
            for command in (deploy.start, lambda: deploy.deploy(self.one)):
                with self.assertRaisesRegex(common.LocalError, 'Put them back'):
                    command()
            self.assertEqual(file.read_text(), kept)
        finally:
            deploy.SETTINGS.write_text(good)

    def test_watch_respects_a_rollback_and_tries_again_when_busy(self):
        two, tried, answers = build('two', 1), [], []
        deploy.deploy(two)
        deploy.rollback(False)

        class Enough(BaseException):
            pass

        def follow(commit, rounds):
            def attempt(ref):
                tried.append(ref)
                if answers:
                    raise answers.pop(0)
            with mock.patch.object(deploy, 'git'), mock.patch.object(deploy, 'commit_of', lambda ref: commit), mock.patch.object(deploy, 'check_and_deploy', attempt), \
                    mock.patch.object(deploy.time, 'sleep', mock.Mock(side_effect=[None] * (rounds - 1) + [Enough])), self.assertRaises(Enough):
                deploy.watch('origin/main', 5)
        follow(two, 3)
        self.assertEqual(tried, [])
        answers[:] = [common.Busy('busy'), common.LocalError('did not pass')]
        follow('c' * 40, 4)
        self.assertEqual(tried, ['c' * 40] * 2)  # once busy, once failed, then left alone

    def test_an_early_refusal_of_a_large_file_reaches_the_browser(self):
        import http.client
        for _ in range(5):
            connection = http.client.HTTPConnection('127.0.0.1', int(deploy.settings()['WEB_PORT']))
            connection.request('POST', '/api/refused', b'x' * 5_000_000)
            self.assertEqual(connection.getresponse().status, 401)
            connection.close()

    def test_only_an_untouched_tested_build_is_used(self):
        with self.assertRaisesRegex(common.LocalError, 'no tested build'):
            deploy.deploy('f' * 40)
        changed = build('changed', 1)
        (common.BUILDS / changed / 'web/index.html').write_text('something else')
        with self.assertRaisesRegex(common.LocalError, 'changed after it was tested'):
            deploy.deploy(changed)
        with mock.patch.object(ci, 'check', lambda commit: False), mock.patch.object(deploy, 'commit_of', lambda ref: 'e' * 40):
            with self.assertRaisesRegex(common.LocalError, 'did not pass'):
                deploy.check_and_deploy('HEAD')
        self.assertEqual(self.ask()['release'], 'one')

    def test_only_our_own_programs_are_stopped_also_lost_ones(self):
        other = subprocess.Popen(['tail', '-f', str(common.BUILDS / self.one / 'plan.json'), str(common.BUILDS / self.one / 'app.py')], stdout=subprocess.DEVNULL)
        # An application of a run that was cut off in the moment it was started.
        two, port = build('two', 1), common.free_port()
        lost = subprocess.Popen([str(part) for part in deploy.app_command(common.BUILDS / two)], stdout=subprocess.DEVNULL,
                                env={**os.environ, 'DB_URL': f"jdbc:postgresql://127.0.0.1:{deploy.settings()['DATABASE_PORT']}/{deploy.read_state()['database']}",
                                     'DB_USER': deploy.OWNER, 'DB_PASSWORD': deploy.settings()['DATABASE_PASSWORD'], 'SERVER_PORT': str(port)})
        try:
            self.assertTrue(common.wait_until(lambda: common.port_in_use(port), 10))
            with self.assertRaisesRegex(common.LocalError, 'another release is running'):
                deploy.status()
            deploy.start()
            self.assertEqual(lost.wait(5), -signal.SIGTERM)
            deploy.status()
            self.assertIsNone(other.poll())
        finally:
            for process in (other, lost):
                process.kill()
                process.wait()

    def test_secrets_are_private_and_not_shown(self):
        for path in (deploy.SETTINGS, deploy.FOLDER / 'pgpass'):
            self.assertEqual(path.stat().st_mode & 0o077, 0)
        shown = ' '.join(self.said) + ''.join(path.read_text(errors='replace') for path in deploy.LOGS.iterdir())
        for name, value in deploy.settings().items():
            if 'PASSWORD' in name or 'SECRET' in name:
                self.assertNotIn(value, shown)
        self.assertNotEqual(common.HOME, REAL_HOME)


class Checks(unittest.TestCase):
    def run_with(self, *jobs):
        names = ('backend', 'frontend', 'backup', 'scripts', 'monitor')
        with contextlib.ExitStack() as stack:
            for name, job in zip(names, jobs):
                job.__name__ = name
                stack.enter_context(mock.patch.object(ci, name, job))
            kept = stack.enter_context(mock.patch.object(ci, 'keep_build'))
            stack.enter_context(mock.patch.object(ci, 'say'))
            # The copy that CI tests has no Git history.
            stack.enter_context(mock.patch.object(ci, 'git', lambda *_: 'title'))
            stack.enter_context(mock.patch.object(ci, 'copy_source', lambda commit, target: target.mkdir()))
            return ci.check('a' * 40), kept.called

    def test_one_failure_fails_everything_and_keeps_no_build(self):
        def good(runner, source, work):
            return runner.step('good', ['true'], source)

        def bad(runner, source, work):
            return runner.step('bad', ['false'], source)

        def error(runner, source, work):
            raise RuntimeError('unexpected')
        self.assertEqual(self.run_with(*[lambda *a: good(*a) for _ in range(5)]), (True, True))
        self.assertEqual(self.run_with(lambda *a: good(*a), lambda *a: bad(*a), lambda *a: good(*a), lambda *a: good(*a), lambda *a: good(*a)), (False, False))
        with mock.patch('threading.excepthook'):
            self.assertEqual(self.run_with(lambda *a: good(*a), lambda *a: good(*a), lambda *a: error(*a), lambda *a: good(*a), lambda *a: good(*a)), (False, False))

    def test_the_first_run_on_a_computer_waits_for_the_database_download(self):
        for downloaded in (False, True):
            order, archive = [], TEMPORARY / f'archive-{downloaded}'
            if downloaded:
                archive.touch()

            def slow(*_):
                time.sleep(0.5)
                archive.touch()
                order.append('backend')
                return True

            def needs(*_):
                order.append('ready' if archive.exists() else 'too early')
                return archive.exists()
            with mock.patch.object(ci, 'server_archive', lambda: archive):
                self.assertEqual(self.run_with(slow, lambda *a: True, lambda *a: needs(), lambda *a: needs(), lambda *a: True), (True, True))
            self.assertNotIn('too early', order)

    def test_a_missing_program_is_a_failure(self):
        runner = ci.Runner(TEMPORARY)
        with mock.patch.object(ci, 'say'):
            self.assertFalse(runner.step('missing', ['no-such-program'], TEMPORARY))
        self.assertIn('no-such-program could not be started', (TEMPORARY / 'missing.log').read_text())

    def test_an_old_pg_dump_on_the_path_is_skipped(self):
        old = common.private_folder(TEMPORARY / 'old')
        for name in ('psql', 'pg_dump', 'pg_restore'):
            (old / name).write_text('#!/bin/sh\necho "pg_dump (PostgreSQL) 16.4"\n')
            (old / name).chmod(0o755)
        with mock.patch.dict(os.environ, {'PATH': f"{old}:{os.environ['PATH']}"}):
            self.assertNotEqual(common.client_tools(), str(old))

    def test_a_signal_ends_a_run_once_and_can_still_stop_programs(self):
        code = ('import sys, time, os, signal, subprocess; sys.path.insert(0, sys.argv[1]); import common; signal.signal(signal.SIGHUP, signal.SIG_DFL); common.stop_when_asked()\n'
                'try:\n with common.uninterrupted(): print("on", flush=True); time.sleep(0.5); print("whole", flush=True)\n time.sleep(20)\nfinally:\n os.kill(os.getpid(), signal.SIGTERM); os.kill(os.getpid(), signal.SIGINT); child = subprocess.Popen(["sleep", "20"]); child.terminate(); child.wait(5); print("clean", flush=True)')
        for number in common.STOPS:
            process = subprocess.Popen([sys.executable, '-B', '-c', code, str(Path(common.__file__).parent)], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
            self.assertEqual(process.stdout.readline(), 'on\n')
            process.send_signal(number)
            self.assertEqual(process.communicate(timeout=10)[0], 'whole\nclean\n')
            self.assertEqual(process.returncode, -number if number == signal.SIGINT else 128 + number)

    def test_settings_of_the_terminal_do_not_reach_the_checks(self):
        with mock.patch.dict(os.environ, {'DB_URL': 'jdbc:postgresql://shared', 'DB_PASSWORD': 'x', 'PGHOST': 'shared', 'JWT_SECRET': 'x'}):
            self.assertEqual({'DB_URL', 'DB_PASSWORD', 'PGHOST', 'JWT_SECRET'} & set(common.clean_environment()), set())

    def test_the_hook_checks_what_is_pushed(self):
        folder = TEMPORARY / 'clone'
        (folder / 'scripts/local').mkdir(parents=True)
        (folder / 'scripts/local/ci.py').write_text('import sys\nprint(sys.argv[1:])\nsys.exit(sys.argv[2].startswith("bad"))')
        subprocess.run(['git', 'init', '-q', str(folder)], check=True)
        hook = folder / 'hook'
        hook.write_text(ci.HOOK)

        def push(commit):
            return subprocess.run(['sh', str(hook)], cwd=folder, input=f'refs/heads/a {commit} refs/heads/a {"0" * 40}\n', text=True, capture_output=True)
        self.assertEqual(push('abc').returncode, 0)
        self.assertIn('abc', push('abc').stdout)
        self.assertEqual(push('bad').returncode, 1)
        self.assertEqual(push('0' * 40).stdout, '')  # deleting a branch needs no check
        (folder / 'scripts/local/ci.py').unlink()
        self.assertEqual(push('abc').returncode, 0)
        self.assertIn('NOT checked', push('abc').stderr)


def tearDownModule():
    shutil.rmtree(TEMPORARY, ignore_errors=True)


def stopped(*_):
    """ci.py was stopped. The servers run apart from this program, so they have to be ended here."""
    try:
        deploy.stop_programs()
        common.stop_server(deploy.DATA)
        subprocess.run(['gpgconf', '--homedir', str(deploy.KEYS), '--kill', 'all'], capture_output=True)
        tearDownModule()
    finally:
        os._exit(143)


if __name__ == '__main__':
    for item in common.STOPS:
        if signal.getsignal(item) != signal.SIG_IGN:
            signal.signal(item, stopped)
    unittest.main(warnings='ignore')  # the programs are meant to outlive the run that started them
