#!/usr/bin/env python3
"""Tests for ici_monitor.py. They run it as cron would, against small web and mail servers on this computer. Nothing leaves it."""
import base64
import contextlib
from datetime import datetime, timedelta, timezone
from email import message_from_bytes, policy
import fcntl
import hashlib
from http.server import BaseHTTPRequestHandler, HTTPServer
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import socketserver
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock

SCRIPT = Path(__file__).resolve().parent / 'ici_monitor.py'
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('ici_monitor', SCRIPT)
tool = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tool)
PASSWORD = 'mail-Password-41'


class Web(BaseHTTPRequestHandler):
    def do_GET(self):
        self.server.asked.append(self.path)
        code, body = self.server.answers.get(self.path, (404, b''))
        self.send_response(code)
        if code == 302:
            self.send_header('Location', '/health')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


class Mail(socketserver.StreamRequestHandler):
    """As much of a mail server as the script needs."""

    def answer(self, line):
        self.wfile.write(line.encode() + b'\r\n')

    def handle(self):
        server, secure, signed_in = self.server, isinstance(self.connection, ssl.SSLSocket), False
        self.answer('220 test')
        for line in iter(lambda: self.rfile.readline(), b''):  # STARTTLS replaces rfile
            word = line.decode().strip()
            verb = word.upper().split(' ')[0].split(':')[0]
            if verb == 'EHLO':
                extra = ['STARTTLS'] if server.context and not secure else ['AUTH PLAIN'] if secure else []
                for item in ['test', *extra]:
                    self.answer(f'250-{item}')
                self.answer('250 8BITMIME')
            elif verb == 'STARTTLS':
                self.answer('220 go on')
                self.connection = server.context.wrap_socket(self.connection, server_side=True)
                self.rfile, self.wfile, secure = self.connection.makefile('rb'), self.connection.makefile('wb', 0), True
            elif verb == 'AUTH':
                signed_in = secure and base64.b64decode(word.split(' ')[2]).decode() == f'\0monitor\0{PASSWORD}'
                self.answer('235 welcome' if signed_in else '535 wrong password')
            elif verb == 'MAIL' and (server.broken or server.context and not signed_in):
                self.answer('451 not now')
            elif verb == 'RCPT' and any(name in word for name in server.refused):
                self.answer('550 no such person')
            elif verb == 'DATA':
                self.answer('354 go on')
                lines = []
                for part in iter(self.rfile.readline, b'.\r\n'):
                    lines.append(part[1:] if part.startswith(b'..') else part)
                server.received.append(message_from_bytes(b''.join(lines), policy=policy.default))
                self.answer('250 taken')
            elif verb == 'QUIT':
                self.answer('221 bye')
                return
            else:
                self.answer('250 fine')

    def finish(self):
        super().finish()
        self.connection.close()


class Quiet:
    def handle_error(self, *_):
        pass  # a client that refuses the certificate hangs up


class MailServer(Quiet, socketserver.ThreadingTCPServer):
    daemon_threads = True


class WebServer(Quiet, HTTPServer):
    def server_bind(self):  # without the slow search for this computer's name
        socketserver.TCPServer.server_bind(self)
        self.server_name, self.server_port = 'localhost', self.server_address[1]


class Monitor(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.keys = Path(tempfile.mkdtemp(prefix='icimonitor'))
        cls.addClassCleanup(shutil.rmtree, cls.keys, ignore_errors=True)
        (cls.keys / 'openssl.cnf').write_text('[req]\ndistinguished_name=name\nx509_extensions=more\nprompt=no\n[name]\nCN=localhost\n'
                                              '[more]\nsubjectAltName=DNS:localhost\nbasicConstraints=critical,CA:TRUE\n')
        subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '10', '-config', str(cls.keys / 'openssl.cnf'),
                        '-keyout', str(cls.keys / 'key.pem'), '-out', str(cls.keys / 'cert.pem')], check=True, capture_output=True)
        cls.context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        cls.context.load_cert_chain(cls.keys / 'cert.pem', cls.keys / 'key.pem')

    def start(self, server):
        # Asking often whether to stop makes the end of each test quick.
        threading.Thread(target=server.serve_forever, args=(0.02,), daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return server

    def setUp(self):
        self.folder = Path(tempfile.mkdtemp(prefix='icimonitor'))
        self.addCleanup(shutil.rmtree, self.folder, ignore_errors=True)
        self.notes, self.backups, self.copies = (self.folder / name for name in ('notes', 'backups', 'copies'))
        for path in (self.notes, self.backups, self.copies):
            path.mkdir()
        self.web = WebServer(('127.0.0.1', 0), Web)
        self.web.answers, self.web.asked = {'/health': (200, b'{"status":"ok"}'), '/ping/secret': (200, b'OK'), '/moved': (302, b'')}, []
        self.start(self.web)
        self.mail = self.mail_server()
        self.settings = {'PATH': os.environ['PATH'], 'ICI_MONITOR_DIR': str(self.notes), 'ICI_MONITOR_URL': f'http://127.0.0.1:{self.web.server_port}/health',
                         'ICI_MONITOR_SMTP_HOST': '127.0.0.1', 'ICI_MONITOR_SMTP_PORT': str(self.mail.server_address[1]), 'ICI_MONITOR_SMTP_SECURITY': 'none',
                         'ICI_MONITOR_MAIL_FROM': 'monitor@example.invalid', 'ICI_MONITOR_MAIL_TO': 'it@example.invalid',
                         'ICI_MONITOR_PING_URL': f'http://127.0.0.1:{self.web.server_port}/ping/secret'}

    def mail_server(self, context=None):
        server = MailServer(('127.0.0.1', 0), Mail)
        server.received, server.broken, server.refused, server.context = [], False, ['gone@'], context
        return self.start(server)

    def call(self, *arguments, code=0, **changes):
        """Runs one command and returns what it printed. A setting of None is left out."""
        environment = {name: str(value) for name, value in {**self.settings, **changes}.items() if value is not None}
        done = subprocess.run([sys.executable, '-B', str(SCRIPT), *arguments], env=environment, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=60)
        self.assertEqual(done.returncode, code, done.stdout)
        self.assertNotIn('Traceback', done.stdout)
        self.assertNotIn('secret', done.stdout)
        self.assertNotIn(PASSWORD, done.stdout)
        return done.stdout

    def silent(self, handle=lambda _: time.sleep(10)):
        """Starts a server that takes connections and does not answer, and returns its port."""
        return self.start(MailServer(('127.0.0.1', 0), type('Silent', (socketserver.BaseRequestHandler,), {'handle': handle}))).server_address[1]

    def subjects(self):
        return [message['Subject'] for message in self.mail.received]

    def pings(self):
        return self.web.asked.count('/ping/secret')

    def break_it(self, code=503):
        self.web.answers['/health'] = (code, b'{"status":"unavailable"}')

    def mend_it(self):
        self.web.answers['/health'] = (200, b'{"status":"ok"}')

    def a_day_later(self):
        state = json.loads((self.notes / 'state.json').read_text())
        for note in state['checks'].values():
            if note['mailed']:
                note['mailed'] = (datetime.fromisoformat(note['mailed']) - timedelta(days=1)).isoformat()
        (self.notes / 'state.json').write_text(json.dumps(state))

    def make_backup(self, hours_old=2, **last):
        made = datetime.now(timezone.utc) - timedelta(hours=hours_old)
        name = f'ici-{made:%Y%m%dT%H%M%SZ}.tar.gpg'
        for folder in (self.backups, self.copies):
            (folder / name).write_bytes(b'encrypted')
            (folder / (name + '.json')).write_text(json.dumps({'sha256': hashlib.sha256(b'encrypted').hexdigest()}))
        (self.backups / 'last-run.json').write_text(json.dumps({'started': made.isoformat(), 'ok': True, 'file': name, 'copies': ['folder'], **last}))
        self.settings.update(ICI_MONITOR_BACKUP_HOURS='26', ICI_BACKUP_DIR=str(self.backups), ICI_BACKUP_COPY_DIR=str(self.copies), ICI_BACKUP_COPY_SAME_DISK='yes')

    # ---- when messages are sent

    def test_one_message_when_it_breaks_one_a_day_and_one_when_it_works_again(self):
        self.assertIn('OK: Application', self.call('run'))
        self.break_it()
        self.assertIn('PROBLEM: Application', self.call('run'))
        self.assertEqual(self.subjects(), [])  # once can be chance
        self.assertIn('Sent an email', self.call('run'))
        self.call('run')
        self.assertEqual(self.subjects(), ['ICI Local: PROBLEM: Application'])
        self.assertIn('application or its database does not work', self.mail.received[0].get_content())
        self.a_day_later()
        self.call('run')
        self.call('run')
        self.assertEqual(self.subjects()[1:], ['ICI Local: STILL A PROBLEM: Application'])
        self.mend_it()
        self.call('run')
        self.call('run')
        self.assertEqual(self.subjects()[2:], ['ICI Local: WORKING AGAIN: Application'])
        self.assertEqual(self.pings(), 8)  # after every run, also while something is wrong

    def test_a_single_failure_is_not_reported(self):
        for _ in range(2):
            self.break_it()
            self.call('run')
            self.mend_it()
            self.call('run')
        self.assertEqual(self.subjects(), [])

    def test_a_message_that_could_not_be_sent_is_tried_again(self):
        self.break_it()
        self.call('run')
        self.mail.broken = True
        for _ in range(2):
            self.assertIn('Not told: it@example.invalid', self.call('run', code=1))
        self.assertIn('The last email could not be sent', self.call('status', code=1))
        self.assertEqual(self.pings(), 1)
        self.mail.broken = False
        self.call('run')
        self.assertEqual(self.subjects(), ['ICI Local: PROBLEM: Application'])
        self.mend_it()
        self.mail.broken = True
        self.call('run', code=1)
        self.mail.broken = False
        self.call('run')
        self.call('run')
        self.assertEqual(self.subjects()[1:], ['ICI Local: WORKING AGAIN: Application'])

    def test_a_new_problem_is_reported_while_another_one_lasts(self):
        self.break_it()
        self.call('run')
        self.call('run')
        self.settings['ICI_MONITOR_FOLDERS'] = str(self.folder / 'absent')
        self.call('run')
        self.call('run')
        self.assertEqual(self.subjects()[1:], [f"ICI Local: PROBLEM: Free space in {self.folder / 'absent'}; STILL A PROBLEM: Application"])

    def test_a_refused_address_is_named_and_the_others_still_get_the_message(self):
        self.settings['ICI_MONITOR_MAIL_TO'] = 'Head <gone@example.invalid>, it@example.invalid'
        self.assertIn('refused these addresses: gone@example.invalid.', self.call('test-email', code=1))
        self.assertEqual(len(self.mail.received), 1)
        self.break_it()
        self.call('run')
        shown = self.call('run', code=1)
        self.assertIn('Sent an email to it@example.invalid.', shown)
        self.assertIn('refused these addresses: gone@example.invalid.', shown)
        self.assertIn('Not told: gone@example.invalid.', self.call('run', code=1))
        self.assertIn('refused the last email for these addresses: gone@example.invalid.', self.call('status', code=1))
        self.assertEqual((len(self.mail.received), self.pings()), (2, 1))  # the others do not get it again
        self.mail.refused = []
        self.assertIn('Sent an email to gone@example.invalid.', self.call('run'))
        self.call('run')
        self.assertEqual((self.subjects()[1:], self.pings()), (['ICI Local: PROBLEM: Application'] * 2, 3))
        self.assertNotIn('refused', self.call('status', code=1))

    def test_a_refused_address_that_was_taken_out_of_the_settings_is_forgotten(self):
        self.break_it()
        self.call('run')
        self.call('run', code=1, ICI_MONITOR_MAIL_TO='gone@example.invalid, it@example.invalid')
        self.call('run')
        self.assertEqual((len(self.mail.received), self.pings()), (1, 2))
        self.assertNotIn('refused', self.call('status', code=1))

    # ---- the checks

    def test_other_answers_are_not_mistaken_for_a_working_application(self):
        for path, answer, expected in (('/health', (200, b'<html>'), 'not like the health address'), ('/health', (200, b'["ok"]'), 'not like the health address'),
                                       ('/health', (502, b''), 'code 502'), ('/moved', (302, b''), 'code 302')):
            self.web.answers[path] = answer
            address = self.settings['ICI_MONITOR_URL'].replace('/health', path)
            self.assertIn(expected, self.call('run', ICI_MONITOR_URL=address))
        self.assertIn('does not answer', self.call('run', ICI_MONITOR_URL='http://127.0.0.1:1/health'))

    def test_a_server_that_never_answers_does_not_hold_the_run(self):
        address, mail = tool.urlsplit(f'http://127.0.0.1:{self.silent()}/health'), {'host': '127.0.0.1', 'port': self.silent(), 'from': 'a@example.invalid', 'to': 'b@example.invalid', 'user': None}
        for error, action in ((tool.Problem, lambda: tool.health(address)), (tool.NotChecked, lambda: tool.certificate(address, 14)),
                              (tool.MonitorError, lambda: tool.call_outside(address)), (tool.MonitorError, lambda: tool.send({**mail, 'security': 'starttls'}, 'x', 'x')),
                              (tool.MonitorError, lambda: tool.send({**mail, 'security': 'tls'}, 'x', 'x'))):
            began = time.monotonic()
            with mock.patch.object(tool, 'NET_LIMIT', 0.3), self.assertRaises(error):
                action()
            self.assertLess(time.monotonic() - began, 5)

    def test_every_check_has_a_limit(self):
        self.settings.update(ICI_MONITOR_URL='https://localhost/health', ICI_MONITOR_CERT_DAYS='14', ICI_MONITOR_RESTORE_DAYS='35', ICI_MONITOR_FOLDERS='/')
        endless = {name: lambda *_: time.sleep(10) for name in ('health', 'certificate', 'restore_check', 'space')}
        with mock.patch.multiple(tool, CHECK_LIMIT=0.2, **endless), mock.patch.dict(os.environ, self.settings, clear=True):
            checks = tool.chosen_checks()[0]
            self.assertEqual(len(checks), 4)
            for check in checks.values():
                self.assertRaisesRegex(tool.NotChecked, 'did not finish in 0.2 seconds', check)

    def test_a_check_that_never_ends_does_not_stop_the_message(self):
        def drip(handler):  # each byte comes in time, but the answer never ends
            with contextlib.suppress(OSError):
                handler.request.sendall(b'HTTP/1.1 200 OK\r\nX: ')
                for _ in range(100):
                    handler.request.sendall(b'x')
                    time.sleep(0.1)
        self.settings.update(ICI_MONITOR_URL=f'http://127.0.0.1:{self.silent(drip)}/health', ICI_MONITOR_FOLDERS=str(self.folder))
        shown = io.StringIO()
        with mock.patch.object(tool, 'CHECK_LIMIT', 0.5), mock.patch.object(tool.shutil, 'disk_usage', lambda _: time.sleep(10)), \
                mock.patch.dict(os.environ, self.settings, clear=True), contextlib.redirect_stdout(shown):
            tool.run(None)
            tool.run(None)
        self.assertIn('NOT CHECKED: Application. The check did not finish in 0.5 seconds.', shown.getvalue())
        self.assertEqual(self.subjects(), [f'ICI Local: PROBLEM: Application, Free space in {self.folder}'])

    def test_certificates(self):
        self.web.socket = self.context.wrap_socket(self.web.socket, server_side=True)
        secure = {'ICI_MONITOR_URL': f'https://localhost:{self.web.server_port}/health', 'ICI_MONITOR_PING_URL': None}
        trusted = {**secure, 'SSL_CERT_FILE': self.keys / 'cert.pem'}
        shown = self.call('run', ICI_MONITOR_CERT_DAYS='5', **trusted)
        self.assertIn('OK: Application', shown)
        self.assertIn('OK: Certificate', shown)
        self.assertIn('PROBLEM: Certificate. It ends in 9 days', self.call('run', ICI_MONITOR_CERT_DAYS='14', **trusted))
        shown = self.call('run', ICI_MONITOR_CERT_DAYS='5', **secure)
        self.assertIn('PROBLEM: Application. The certificate of localhost is not accepted', shown)
        self.assertIn('PROBLEM: Certificate. It is not accepted', shown)
        trusted['ICI_MONITOR_URL'] = 'https://localhost:1/health'
        self.assertIn('NOT CHECKED: Certificate', self.call('run', ICI_MONITOR_CERT_DAYS='5', **trusted))

    def test_backups(self):
        self.make_backup()
        self.assertIn('OK: Backups', self.call('run'))
        self.assertIn('PROBLEM: Backups. The newest backup in', self.call('run', ICI_MONITOR_BACKUP_HOURS='1'))
        next(self.copies.glob('*.gpg')).write_bytes(b'damaged')
        self.assertIn(f'PROBLEM: Backups. The newest backup in {self.copies} is damaged', self.call('run'))

    def test_messages_do_not_repeat_the_errors_of_other_programs(self):
        self.make_backup(ok=False, error='The database refused a request: Key (last_name)=(Dela Cruz)\nPROBLEM is on row (Dela Cruz)')
        shown = self.call('run') + self.call('run')
        self.assertIn('The last run did not finish. See the backup log.', shown)
        self.assertEqual(self.subjects(), ['ICI Local: PROBLEM: Backups'])
        self.assertNotIn('Dela Cruz', shown + self.mail.received[0].get_content() + (self.notes / 'state.json').read_text())

    def test_a_running_backup_neither_repeats_nor_ends_a_problem(self):
        self.make_backup(ok=False, error='x')
        self.call('run')
        self.call('run')
        with open(self.backups / '.lock', 'a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            shown = self.call('run')
            self.assertIn('NOT FINISHED: Backups', shown)
            self.assertNotIn('OK: Backups', shown)
            self.call('status', code=1)
        self.assertEqual(self.subjects(), ['ICI Local: PROBLEM: Backups'])
        self.make_backup(hours_old=1)
        self.call('run')
        self.assertEqual(self.subjects()[1:], ['ICI Local: WORKING AGAIN: Backups'])

    def test_a_backup_check_that_hangs_is_given_up(self):
        slow = self.folder / 'slow.py'
        slow.write_text('import time\ntime.sleep(30)')
        with mock.patch.dict(os.environ, {'ICI_MONITOR_BACKUP_HOURS': '26', 'ICI_MONITOR_BACKUP_MINUTES': '0.005'}), mock.patch.object(tool, 'BACKUP_TOOL', slow), \
                self.assertRaisesRegex(tool.NotChecked, 'did not finish'):
            tool.chosen_checks()[0]['Backups']()

    def test_the_age_of_the_restore_check(self):
        self.settings.update(ICI_BACKUP_DIR=str(self.backups), ICI_MONITOR_RESTORE_DAYS='35')
        self.assertIn('PROBLEM: Restore check. No restore check is recorded', self.call('run'))
        for days, expected in ((3, 'OK: Restore check'), (40, 'PROBLEM: Restore check. The last successful restore check was 40 days ago'), (-2, 'PROBLEM: Restore check')):
            finished = datetime.now(timezone.utc) - timedelta(days=days)
            (self.backups / 'last-check.json').write_text(json.dumps({'finished': finished.isoformat(timespec='seconds')}))
            self.assertIn(expected, self.call('run'))
        (self.backups / 'last-check.json').write_text('{')
        self.assertIn('NOT CHECKED: Restore check', self.call('run'))

    def test_free_space_of_each_folder(self):
        shown = self.call('run', ICI_MONITOR_FOLDERS=f'{self.backups}:{self.copies}', ICI_MONITOR_FREE_GB='0.000001')
        self.assertIn(f'OK: Free space in {self.backups}\nOK: Free space in {self.copies}\n', shown)
        self.assertIn('The limit is 1e+09 GB', self.call('run', ICI_MONITOR_FOLDERS=self.backups, ICI_MONITOR_FREE_GB='1000000000'))

    # ---- nothing is called fine when it is not known

    def test_a_check_that_could_not_run_is_reported_and_the_outside_address_stays_silent(self):
        self.settings['ICI_MONITOR_BACKUP_HOURS'] = '26'  # without ICI_BACKUP_DIR
        for _ in range(2):
            shown = self.call('run')
            self.assertIn('NOT CHECKED: Backups', shown)
            self.assertNotIn('OK: Backups', shown)
        self.assertEqual(self.subjects(), ['ICI Local: PROBLEM: Backups'])
        self.assertEqual(self.pings(), 0)

    def test_what_is_not_set_up_is_named(self):
        shown = self.call('run', ICI_MONITOR_PING_URL=None)
        for name in ('Certificate', 'Backups', 'Restore check', 'Free space', 'Outside address'):
            self.assertIn(f'NOT SET UP: {name}', shown)
            self.assertNotIn(f'OK: {name}', shown)
        self.assertIn('Nothing is set up to be checked', self.call('run', code=1, ICI_MONITOR_URL=None))

    def test_status_knows_only_what_a_recent_run_saw(self):
        self.assertIn('No run is recorded', self.call('status', code=1))
        self.call('run')
        self.assertIn('OK: Application', self.call('status'))
        self.assertIn('NOT CHECKED: Free space', self.call('status', code=1, ICI_MONITOR_FOLDERS='/'))
        time.sleep(1.1)
        shown = self.call('status', '--max-age-minutes', '0.001', code=1)
        self.assertIn('not recent', shown)
        self.assertNotIn('OK:', shown)

    def test_an_outside_address_that_fails_is_named_without_its_secret(self):
        self.web.answers['/ping/secret'] = (500, b'')
        self.assertIn('could not be called: 500', self.call('run', code=1))

    # ---- settings, files and email

    def test_wrong_settings_stop_the_run(self):
        password = self.folder / 'password'
        password.write_text(PASSWORD + '\n')
        password.chmod(0o644)
        for changes, expected in (({'ICI_MONITOR_URL': 'http://school.invalid/health'}, 'ICI_MONITOR_URL must be'), ({'ICI_MONITOR_URL': 'https://a:b/'}, 'ICI_MONITOR_URL must be'),
                                  ({'ICI_MONITOR_PING_URL': 'http://school.invalid/'}, 'ICI_MONITOR_PING_URL must be'), ({'ICI_MONITOR_CERT_DAYS': '14'}, 'needs an ICI_MONITOR_URL'),
                                  ({'ICI_MONITOR_BACKUP_HOURS': 'nan'}, 'above 0'), ({'ICI_MONITOR_DIR': None}, 'Set ICI_MONITOR_DIR'),
                                  ({'ICI_MONITOR_DIR': '/no/such'}, 'does not exist'), ({'ICI_MONITOR_MAIL_TO': None}, 'Set ICI_MONITOR_MAIL_TO'),
                                  ({'ICI_MONITOR_SMTP_HOST': 'mail.invalid'}, 'only allowed when'), ({'ICI_MONITOR_SMTP_SECURITY': 'no'}, 'must be starttls'),
                                  ({'ICI_MONITOR_SMTP_USER': 'monitor'}, 'or neither'),
                                  ({'ICI_MONITOR_SMTP_USER': 'monitor', 'ICI_MONITOR_SMTP_PASSWORD_FILE': password}, 'chmod 600')):
            self.assertIn(expected, self.call('run', code=1, **changes))
        password.write_text('contraseña')
        password.chmod(0o600)
        self.assertNotIn('ñ', self.call('test-email', code=1, ICI_MONITOR_SMTP_USER='monitor', ICI_MONITOR_SMTP_PASSWORD_FILE=password))
        self.assertEqual(self.web.asked + self.mail.received, [])

    def test_email_over_tls_with_a_password(self):
        password = self.folder / 'password'
        password.write_text(PASSWORD + '\n')
        password.chmod(0o600)
        for security in ('tls', None):  # None is the default, starttls
            server = self.mail_server(self.context)
            if security:
                server.socket = self.context.wrap_socket(server.socket, server_side=True)
            secure = {'ICI_MONITOR_SMTP_HOST': 'localhost', 'ICI_MONITOR_SMTP_PORT': server.server_address[1], 'ICI_MONITOR_SMTP_SECURITY': security,
                      'ICI_MONITOR_SMTP_USER': 'monitor', 'ICI_MONITOR_SMTP_PASSWORD_FILE': password}
            self.assertIn('certificate verify failed', self.call('test-email', code=1, **secure))
            self.assertIn('accepted a message', self.call('test-email', SSL_CERT_FILE=self.keys / 'cert.pem', **secure))
            self.assertEqual([message['To'] for message in server.received], ['it@example.invalid'])
        # A server that does not offer encryption gets neither the password nor the message.
        secure['ICI_MONITOR_SMTP_PORT'] = self.settings['ICI_MONITOR_SMTP_PORT']
        self.assertIn('STARTTLS', self.call('test-email', code=1, SSL_CERT_FILE=self.keys / 'cert.pem', **secure))
        self.assertEqual(self.mail.received, [])

    def test_only_one_run_at_a_time_and_its_files_are_private(self):
        self.call('run')
        for path in self.notes.iterdir():
            self.assertEqual(path.stat().st_mode & 0o077, 0, path)
        with open(self.notes / '.lock', 'a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            self.assertIn('still busy', self.call('run', code=1))
        self.assertEqual(self.pings(), 1)

    def test_a_damaged_state_file_does_not_stop_the_monitor(self):
        for content in ('', '[]', '{"finished": "x", "checks": {}}', '{"finished": "2026-01-01T00:00:00+00:00", "checks": {"Application": {}}}',
                        '{"finished": "2026-01-01T00:00:00+00:00", "checks": {}, "refused": {"to": [1]}}'):
            (self.notes / 'state.json').write_text(content)
            shown = self.call('run')
            self.assertIn('is damaged', shown)
            self.assertIn('OK: Application', shown)

    def test_the_state_file_is_replaced_and_never_half_written(self):
        self.call('run')
        os.link(self.notes / 'state.json', self.folder / 'old')
        old = (self.folder / 'old').read_text()
        self.break_it()
        self.call('run')
        self.assertEqual((self.folder / 'old').read_text(), old)

    def test_a_state_that_cannot_be_saved_is_a_failure(self):
        (self.notes / 'state.json.partial').mkdir()
        self.assertIn('Stopped by a problem on this computer', self.call('run', code=1))
        self.assertEqual(self.pings(), 0)


if __name__ == '__main__':
    unittest.main()
