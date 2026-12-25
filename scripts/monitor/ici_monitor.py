#!/usr/bin/env python3
"""Tell a person by email when ICI Local 2.0 or its backups stop working.

  ici_monitor.py run           do every check that is set up, and send an email if something changed; cron runs this every 5 minutes
  ici_monitor.py status        show the result of the last run; exit 1 when something needs attention
  ici_monitor.py test-email    send a test message

Runs on Linux and macOS and needs Python 3.9+. Use the account that makes the backups.
See docs/monitoring.md for the settings, the schedule and what this cannot notice.
"""
import argparse
import contextlib
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from email.utils import formatdate, getaddresses, make_msgid
import fcntl
import http.client
import json
import math
import os
from pathlib import Path
import shutil
import smtplib
import socket
import ssl
import subprocess
import sys
import threading
import time
import urllib.error
from urllib.parse import urlsplit
import urllib.request

BACKUP_TOOL = Path(__file__).resolve().parents[1] / 'backup/ici_backup.py'
THIS_COMPUTER = ('localhost', '127.0.0.1', '::1')
NET_LIMIT = 20  # seconds
CHECK_LIMIT = 45  # seconds for one whole check; the backups have their own limit
REMIND_AFTER = timedelta(days=1)
FAILURES_BEFORE_ALERT = 2


class MonitorError(Exception):
    """A problem of the monitor itself. Its message is shown without a stack trace."""


class Problem(Exception):
    """The check ran and found something wrong. The text is sent by email, so it never quotes data or another program's errors."""


class NotChecked(Exception):
    """The check could not run, so nothing is known. A person has to hear about that too."""


class Unfinished(Exception):
    """Neither good nor bad yet. Ask again at the next run."""


def say(message):
    print(message, flush=True)


# ---- settings ----------------------------------------------------------------------------------------------------------

def setting(name, default=None):
    return os.environ.get(name, '').strip() or default


def required(name, meaning):
    value = setting(name)
    if not value:
        raise MonitorError(f'Set {name} to {meaning}.')
    return value


def number(name, default=None):
    value = setting(name, default)
    if value is None:
        return None
    try:
        result = float(value)
    except ValueError:
        result = 0
    if not 0 < result < math.inf:
        raise MonitorError(f'{name} must be a number above 0.')
    return result


def web_address(name):
    """Returns the address in parts, or None. Plain HTTP is only for a server on this computer."""
    value = setting(name)
    if not value:
        return None
    try:
        parts = urlsplit(value)
        parts.port  # raises an error when it is not a number
        good = parts.hostname and (parts.scheme == 'https' or parts.scheme == 'http' and parts.hostname in THIS_COMPUTER)
    except ValueError:
        good = False
    if not good:
        raise MonitorError(f'{name} must be a complete address that starts with https://.')
    return parts


def state_file():
    folder = Path(required('ICI_MONITOR_DIR', 'a private folder where the monitor keeps its notes'))
    if not folder.is_dir():
        raise MonitorError(f'The folder {folder} does not exist.')
    return folder / 'state.json'


def mail_settings():
    values = {'host': required('ICI_MONITOR_SMTP_HOST', 'the mail server'), 'port': int(number('ICI_MONITOR_SMTP_PORT', '587')),
              'security': setting('ICI_MONITOR_SMTP_SECURITY', 'starttls'), 'user': setting('ICI_MONITOR_SMTP_USER'), 'password': None,
              'from': required('ICI_MONITOR_MAIL_FROM', 'the address that sends the messages'),
              'to': required('ICI_MONITOR_MAIL_TO', 'the address of the person who must hear about problems')}
    if values['security'] not in ('starttls', 'tls', 'none'):
        raise MonitorError('ICI_MONITOR_SMTP_SECURITY must be starttls, tls or none.')
    if values['security'] == 'none' and values['host'] not in THIS_COMPUTER:
        raise MonitorError('ICI_MONITOR_SMTP_SECURITY=none is only allowed when the mail server is this computer.')
    path = setting('ICI_MONITOR_SMTP_PASSWORD_FILE')
    if bool(path) != bool(values['user']):
        raise MonitorError('Set both ICI_MONITOR_SMTP_USER and ICI_MONITOR_SMTP_PASSWORD_FILE, or neither.')
    if path:
        try:
            if os.stat(path).st_mode & 0o077:
                raise MonitorError(f'Other accounts may open the password file {path}. Run: chmod 600 {path}')
            values['password'] = Path(path).read_text(errors='replace').rstrip('\r\n')
        except OSError as error:
            raise MonitorError(f'The password file {path} cannot be read: {error.strerror}.') from None
        # Python's mail library would stop with an error that shows a part of the password.
        if not values['password'] or not (values['password'] + values['user']).isascii():
            raise MonitorError('The mail user name and password must be plain letters, digits and signs, and not empty.')
    return values


def trusted():
    """Accepts what this computer trusts. Apple's Python ignores SSL_CERT_FILE unless it is named here."""
    return ssl.create_default_context(cafile=setting('SSL_CERT_FILE'))


# ---- the checks --------------------------------------------------------------------------------------------------------

def within(check, *arguments):
    """Gives up a check that never ends, for example on a network drive that went away. It would hold every later run too."""
    def work():
        try:
            check(*arguments)
            outcome.append(None)
        except Exception as error:
            outcome.append(error)
    outcome = []
    thread = threading.Thread(target=work, daemon=True)
    thread.start()
    thread.join(CHECK_LIMIT)
    if not outcome:
        raise NotChecked(f'The check did not finish in {CHECK_LIMIT} seconds.')
    if outcome[0]:
        raise outcome[0]


def health(address):
    kind, extra = (http.client.HTTPSConnection, {'context': trusted()}) if address.scheme == 'https' else (http.client.HTTPConnection, {})
    connection = kind(address.hostname, address.port, timeout=NET_LIMIT, **extra)
    try:
        connection.request('GET', (address.path or '/') + (f'?{address.query}' if address.query else ''), headers={'User-Agent': 'ici-monitor'})
        answer = connection.getresponse()
        body = answer.read(1000)
    except ssl.SSLCertVerificationError as error:
        raise Problem(f'The certificate of {address.hostname} is not accepted: {error.verify_message}.') from None
    except (OSError, http.client.HTTPException) as error:
        raise Problem(f'{address.hostname} does not answer ({getattr(error, "strerror", None) or type(error).__name__}).') from None
    finally:
        connection.close()
    if answer.status == 503:
        raise Problem('The server answers, but the application or its database does not work (503).')
    if answer.status != 200:
        raise Problem(f'{address.hostname} answers with code {answer.status} instead of 200.')
    try:
        good = json.loads(body)['status'] == 'ok'
    except (ValueError, KeyError, TypeError):
        good = False
    if not good:  # for example the start page of the web app
        raise Problem(f'{address.hostname} answers, but not like the health address of the application. Check ICI_MONITOR_URL.')


def certificate(address, days):
    try:
        with socket.create_connection((address.hostname, address.port or 443), timeout=NET_LIMIT) as plain, \
                trusted().wrap_socket(plain, server_hostname=address.hostname) as secure:
            ends = ssl.cert_time_to_seconds(secure.getpeercert()['notAfter'])
    except ssl.SSLCertVerificationError as error:
        raise Problem(f'It is not accepted: {error.verify_message}.') from None
    except OSError as error:
        raise NotChecked(f'It could not be read, because {address.hostname} does not answer ({error.strerror or type(error).__name__}).') from None
    left = (ends - time.time()) / 86400
    if left < days:
        raise Problem(f'It ends in {int(left)} days, on {datetime.fromtimestamp(ends):%Y-%m-%d}. Renew it.')


def backups(hours, minutes):
    process = subprocess.Popen([sys.executable, str(BACKUP_TOOL), 'status', '--max-age-hours', str(hours)], stdin=subprocess.DEVNULL,
                               stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors='replace')
    try:
        lines = process.communicate(timeout=minutes * 60)[0].splitlines()
    except subprocess.TimeoutExpired:
        process.kill()
        # A network drive that went away can keep even a killed program waiting, so do not wait for it long.
        with contextlib.suppress(subprocess.TimeoutExpired):
            process.communicate(timeout=5)
        raise NotChecked(f'The check did not finish in {minutes:g} minutes (ICI_MONITOR_BACKUP_MINUTES). Does the drive of the second copy still answer?') from None
    found = [line[9:] for line in lines if line.startswith('PROBLEM: ')]
    if process.returncode == 1 and found:
        # What follows here is the error text of another program, which could quote a record.
        cut = 'The last run did not finish'
        raise Problem(' '.join(f'{cut}. See the backup log.' if line.startswith(cut) else line for line in found))
    if process.returncode == 0 and lines and lines[-1].startswith('NOT FINISHED: '):
        raise Unfinished('A backup is running now.')
    if process.returncode or not lines or not lines[-1].startswith('OK: '):
        raise NotChecked('The check could not run. Run ici_backup.py status with the same settings to see why.')


def restore_check(days):
    folder = setting('ICI_BACKUP_DIR')
    if not folder or not Path(folder).is_dir():
        raise NotChecked('ICI_BACKUP_DIR is not set, or that folder does not exist.')
    try:
        finished = datetime.fromisoformat(json.loads((Path(folder) / 'last-check.json').read_text())['finished'])
        age = datetime.now(timezone.utc) - finished
    except FileNotFoundError:
        raise Problem('No restore check is recorded, so nobody knows whether the backups can be used.') from None
    except (ValueError, KeyError, TypeError):
        raise NotChecked('last-check.json in the backup folder cannot be read.') from None
    if age > timedelta(days=days):
        raise Problem(f'The last successful restore check was {age.days} days ago.')
    if age < timedelta(hours=-1):
        raise Problem('The last restore check has a date in the future. Check the clock.')


def space(folder, gigabytes):
    try:
        free = shutil.disk_usage(folder).free / 1e9
    except OSError as error:
        raise NotChecked(f'The folder cannot be read ({error.strerror}).') from None
    if free < gigabytes:
        raise Problem(f'Only {free:.1f} GB is free. The limit is {gigabytes:g} GB.')


def chosen_checks():
    """The checks that are set up, by name, and the names of the others."""
    address, days = web_address('ICI_MONITOR_URL'), number('ICI_MONITOR_CERT_DAYS')
    hours, restore_days = number('ICI_MONITOR_BACKUP_HOURS'), number('ICI_MONITOR_RESTORE_DAYS')
    minutes = number('ICI_MONITOR_BACKUP_MINUTES', '4')
    folders, gigabytes = [item for item in setting('ICI_MONITOR_FOLDERS', '').split(':') if item], number('ICI_MONITOR_FREE_GB', '5')
    if days and (not address or address.scheme != 'https'):
        raise MonitorError('ICI_MONITOR_CERT_DAYS needs an ICI_MONITOR_URL that starts with https://.')
    chosen, absent = {}, []
    for name, variable, wanted, check in (
            ('Application', 'ICI_MONITOR_URL', address, lambda: within(health, address)),
            ('Certificate', 'ICI_MONITOR_CERT_DAYS', days, lambda: within(certificate, address, days)),
            ('Backups', 'ICI_MONITOR_BACKUP_HOURS', hours, lambda: backups(hours, minutes)),
            ('Restore check', 'ICI_MONITOR_RESTORE_DAYS', restore_days, lambda: within(restore_check, restore_days))):
        if wanted:
            chosen[name] = check
        else:
            absent.append(f'{name} ({variable})')
    for folder in folders:
        chosen[f'Free space in {folder}'] = lambda folder=folder: within(space, folder, gigabytes)
    if not folders:
        absent.append('Free space (ICI_MONITOR_FOLDERS)')
    if not chosen:
        raise MonitorError(f"Nothing is set up to be checked. Set at least one of these: {', '.join(absent)}.")
    return chosen, absent


def look(check):
    try:
        check()
        return 'OK', ''
    except Problem as error:
        return 'PROBLEM', str(error)
    except Unfinished as error:
        return 'NOT FINISHED', str(error)
    except NotChecked as error:
        return 'NOT CHECKED', str(error)
    except Exception as error:  # one broken check must not stop the others
        return 'NOT CHECKED', f'The check itself failed ({type(error).__name__}).'


# ---- what was seen before ----------------------------------------------------------------------------------------------

def now():
    return datetime.now(timezone.utc)


def text_of(moment):
    return moment.isoformat(timespec='seconds')


def age_of(text):
    return now() - datetime.fromisoformat(text)


def shown(text):
    return f'{datetime.fromisoformat(text).astimezone():%Y-%m-%d %H:%M}'


def write_json(path, value):
    partial = path.with_name(path.name + '.partial')
    with open(partial, 'w') as handle:
        json.dump(value, handle, indent=2)
        handle.write('\n')
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(partial, path)


def read_state(path):
    """Per check: its last result, how often in a row it failed, since when, and when the last email about that was sent."""
    try:
        state = json.loads(path.read_text())
        age_of(state['finished'])
        for note in state['checks'].values():
            for key in ('since', 'mailed'):
                if note[key]:
                    age_of(note[key])
            if not isinstance(note['failures'], int) or not {'result', 'text'} <= set(note):
                raise ValueError
        if state.get('refused'):
            ', '.join([*state['refused']['to'], *state['refused']['text']])  # raises an error when these are not texts
        return state
    except FileNotFoundError:
        return {'checks': {}}
    except (ValueError, KeyError, TypeError, AttributeError):
        say(f'WARNING: {path} is damaged, so earlier results are not known.')
        return {'checks': {}}


def updated(note, result, text):
    note = {**(note or {'failures': 0, 'since': None, 'mailed': None, 'text': text}), 'result': result}
    if result != 'NOT FINISHED' or not note['failures']:  # otherwise the earlier problem still stands
        note['text'] = text
    if result == 'OK':
        note['failures'] = 0
        if not note['mailed']:
            note['since'] = None
    elif result != 'NOT FINISHED':
        note['failures'] += 1
        note['since'] = note['since'] or text_of(now())
    return note


def due(notes):
    """The names for one email, in three groups, or None. A message about one thing also repeats what else is still wrong."""
    new = [name for name, note in notes.items() if note['failures'] >= FAILURES_BEFORE_ALERT and not note['mailed']]
    lasting = [name for name, note in notes.items() if note['failures'] and note['mailed']]
    better = [name for name, note in notes.items() if not note['failures'] and note['mailed']]
    # A date in the future means that the clock was wrong. Remind too often rather than never.
    remind = [name for name in lasting if not timedelta(0) <= age_of(notes[name]['mailed']) < REMIND_AFTER]
    return (new, lasting, better) if new or better or remind else None


# ---- email and the outside address -------------------------------------------------------------------------------------

def alert(notes, groups):
    subject, body = [], [f'The monitor on {socket.gethostname()} reports:']
    for title, names in zip(('PROBLEM', 'STILL A PROBLEM', 'WORKING AGAIN'), groups):
        if names:
            subject.append(f"{title}: {', '.join(names)}")
            body.append(f'\n{title}')
            for name in names:
                note = notes[name]
                body.append(f"- {name}, since {shown(note['since'])}. {note['text']}" if note['failures'] else f"- {name}. The problem began {shown(note['since'])}.")
    body.append('\nThe guide docs/monitoring.md says what each check means.')
    return 'ICI Local: ' + '; '.join(subject), '\n'.join(body)


def receivers(text):
    return [address for _, address in getaddresses([text or ''])]


def send(mail, subject, body, to=None):
    """Returns the addresses that the server refused while it took the message for others."""
    try:
        message = EmailMessage()
        message['Subject'], message['From'], message['To'] = subject, mail['from'], mail['to']
        message['Date'], message['Message-ID'], message['Auto-Submitted'] = formatdate(localtime=True), make_msgid(), 'auto-generated'
        message.set_content(body)
        if mail['security'] == 'tls':
            server = smtplib.SMTP_SSL(mail['host'], mail['port'], timeout=NET_LIMIT, context=trusted())
        else:
            server = smtplib.SMTP(mail['host'], mail['port'], timeout=NET_LIMIT)
        try:
            if mail['security'] == 'starttls':
                server.starttls(context=trusted())
            if mail['user']:
                server.login(mail['user'], mail['password'])
            refused = server.send_message(message, to_addrs=to)
            with contextlib.suppress(OSError):  # the server already has the message
                server.quit()
        finally:
            server.close()
    except (OSError, ValueError) as error:  # smtplib's own errors are OSErrors
        raise MonitorError(f'The email could not be sent: {error}') from None
    return list(refused)


def call_outside(address):
    try:
        with urllib.request.urlopen(address.geturl(), timeout=NET_LIMIT) as answer:
            answer.read(1000)
    except (OSError, http.client.HTTPException) as error:
        # The address is a secret of the outside service, so it is not shown.
        raise MonitorError(f'The outside address (ICI_MONITOR_PING_URL) could not be called: {getattr(error, "code", None) or type(error).__name__}.') from None


# ---- commands ----------------------------------------------------------------------------------------------------------

def run(_):
    path = state_file()
    checks, absent = chosen_checks()
    mail, outside = mail_settings(), web_address('ICI_MONITOR_PING_URL')
    with open(path.with_name('.lock'), 'a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            raise MonitorError('Another run is still busy, so nothing was checked.') from None
        earlier, notes = read_state(path), {}
        for name, check in checks.items():
            notes[name] = updated(earlier['checks'].get(name), *look(check))
        report(notes)
        for item in absent + ([] if outside else ['Outside address (ICI_MONITOR_PING_URL)']):
            say(f'NOT SET UP: {item}')
        groups, letter, known = due(notes), earlier.get('refused'), receivers(mail['to'])
        if letter:  # only those who did not get the last email, unless they were taken out of the settings
            letter['to'] = [address for address in letter['to'] if address in known]
            letter = letter if letter['to'] else None
        state = {'finished': text_of(now()), 'unsent': bool(groups), 'refused': letter, 'checks': notes}
        # Saved before sending as well: a full disk must not lead to the same email every five minutes.
        write_json(path, state)
        if groups:
            letter = {'to': known, 'text': alert(notes, groups)}
        if letter:
            try:
                refused = send(mail, *letter['text'], letter['to'])
            except MonitorError as error:
                raise MonitorError(f"{error}\nNot told: {', '.join(letter['to'])}. The next run tries again.") from None
            for name in sum(groups or (), []):
                note = notes[name]
                note.update(mailed=text_of(now())) if note['failures'] else note.update(mailed=None, since=None)
            state.update(unsent=False, refused={**letter, 'to': refused} if refused else None)
            write_json(path, state)
            say(f"Sent an email to {', '.join(address for address in letter['to'] if address not in refused)}.")
            if refused:
                raise MonitorError(f"The mail server refused these addresses: {', '.join(refused)}. The next run tries them again.")
        if any(note['result'] == 'NOT CHECKED' for note in notes.values()):
            say('The outside address was not called, because a check could not run.' if outside else 'A check could not run.')
        elif outside:
            call_outside(outside)


def report(notes):
    for name, note in notes.items():
        say(f"{note['result']}: {name}" + (f". {note['text']}" if note['text'] else ''))


def status(arguments):
    path = state_file()
    checks, _ = chosen_checks()
    state = read_state(path)
    if not state.get('finished'):
        raise MonitorError('PROBLEM: No run is recorded. Is the scheduled job set up?')
    say(f"Last run: {shown(state['finished'])}.")
    if not timedelta(minutes=-5) <= age_of(state['finished']) <= timedelta(minutes=arguments.max_age_minutes):
        raise MonitorError('PROBLEM: That is not recent, so nothing is known about now. Does the scheduled job still run?')
    notes = {name: state['checks'].get(name) or {'result': 'NOT CHECKED', 'text': 'It was set up after the last run.', 'failures': 1} for name in checks}
    report(notes)
    if state.get('unsent'):
        say('PROBLEM: The last email could not be sent.')
    if state.get('refused'):
        say(f"PROBLEM: The mail server refused the last email for these addresses: {', '.join(state['refused']['to'])}.")
    if state.get('unsent') or state.get('refused') or any(note['failures'] for note in notes.values()):
        raise SystemExit(1)


def test_email(_):
    mail = mail_settings()
    refused = send(mail, 'ICI Local: test message', f'This is a test from the monitor on {socket.gethostname()}. Messages about problems will look like this one.')
    if refused:
        raise MonitorError(f"The mail server refused these addresses: {', '.join(refused)}. It accepted the message for the others.")
    say(f"The mail server accepted a message to {mail['to']}. Check that it really arrived, and not among the spam.")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest='command', required=True)
    commands.add_parser('run', help='do the checks and send an email if needed').set_defaults(action=run)
    item = commands.add_parser('status', help='exit 1 when something needs attention')
    item.add_argument('--max-age-minutes', type=float, default=20)
    item.set_defaults(action=status)
    commands.add_parser('test-email', help='send a test message').set_defaults(action=test_email)
    arguments = parser.parse_args()
    os.umask(0o077)
    try:
        arguments.action(arguments)
    except MonitorError as error:
        raise SystemExit(str(error)) from None
    except OSError as error:  # for example a full disk
        raise SystemExit(f'Stopped by a problem on this computer: {error}') from None


if __name__ == '__main__':
    main()
