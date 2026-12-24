"""Shared by ci.py and deploy.py: where things are kept, how programs are started, and the bundled PostgreSQL."""
import contextlib
import fcntl
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import shutil
import signal
import socket
import subprocess
import sys
import tarfile
import time
import urllib.error
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parents[2]
HOME = Path(os.environ.get('ICI_LOCAL_HOME') or Path.home() / '.ici-local').expanduser().resolve()
BUILDS = HOME / 'builds'
POSTGRES = '17.6.0'
# Nothing else reaches the programs started here. DB_URL or a password left in a terminal could otherwise point a test at the shared database.
PASSED_ON = ('PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TMPDIR', 'JAVA_HOME', 'SSL_CERT_FILE', 'NODE_EXTRA_CA_CERTS',
             'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy', 'ICI_BACKUP_PG_BIN')
STOPS = (signal.SIGINT, signal.SIGTERM, signal.SIGHUP)


class LocalError(Exception):
    """A problem to show without a stack trace."""


class Busy(LocalError):
    """Another run holds the lock, so nothing was tried."""


def say(message):
    try:
        print(message, flush=True)
    except OSError:
        pass  # the terminal was closed; putting things right matters more


def stop_when_asked():
    """`kill` and closing the terminal end the run like Ctrl-C does, so that it can still clean up. A second signal does not cut that short."""
    def stop(number, _):
        for item in chosen:
            # Ctrl-C reaches every program of the terminal, so those that clean up must ignore it too: they inherit SIG_IGN.
            # The other two are not inherited, or a program that is started now could not be stopped later.
            signal.signal(item, signal.SIG_IGN if item == signal.SIGINT else lambda *_: None)
        if number == signal.SIGINT:
            raise KeyboardInterrupt
        sys.exit(128 + number)
    chosen = [item for item in STOPS if signal.getsignal(item) != signal.SIG_IGN]  # nohup ignores SIGHUP on purpose
    for item in chosen:
        signal.signal(item, stop)


@contextlib.contextmanager
def uninterrupted():
    """Holds a stop request back for a moment that must not be cut in two."""
    asked = []
    before = {item: signal.signal(item, lambda number, _: asked.append(number)) for item in STOPS if signal.getsignal(item) != signal.SIG_IGN}
    try:
        yield
    finally:
        for item, handler in before.items():
            signal.signal(item, handler)
        for item in asked[:1]:
            os.kill(os.getpid(), item)


def clean_environment(**extra):
    return {**{name: os.environ[name] for name in PASSED_ON if name in os.environ}, **extra}


def git(*arguments):
    done = subprocess.run(['git', '-C', str(ROOT), *arguments], capture_output=True, text=True)
    if done.returncode:
        raise LocalError(f'git {arguments[0]} failed: {done.stderr.strip()}')
    return done.stdout.strip()


def commit_of(ref):
    return git('rev-parse', '--verify', '--end-of-options', f'{ref}^{{commit}}')


def private_folder(path):
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    return path


def read_json(path):
    try:
        return json.loads(path.read_text())
    except (OSError, ValueError):
        return {}


def write_json(path, value):
    partial = path.with_name(path.name + '.partial')
    with open(partial, 'w') as output:
        output.write(json.dumps(value, indent=2) + '\n')
        output.flush()
        os.fsync(output.fileno())  # or a power cut could leave an empty file
    os.replace(partial, path)


@contextlib.contextmanager
def only_one(name):
    private_folder(HOME)
    with open(HOME / f'{name}.lock', 'a') as handle:
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            raise Busy(f'Another {name} run is busy. Wait for it to finish.') from None
        yield


def tree_hash(folder, skip=None):
    """One value for every file name and content in a folder."""
    digest = hashlib.sha256()
    for path in sorted(item for item in folder.rglob('*') if item.is_file() and item != folder / str(skip)):
        digest.update(f'{path.relative_to(folder)}\0{hashlib.sha256(path.read_bytes()).hexdigest()}\0'.encode())
    return digest.hexdigest()


def free_port():
    with socket.socket() as probe:
        probe.bind(('127.0.0.1', 0))
        return probe.getsockname()[1]


def port_in_use(port):
    with socket.socket() as probe:
        probe.settimeout(1)
        return probe.connect_ex(('127.0.0.1', port)) == 0


def answer(url, timeout=5):
    """Status and body of a local address, or None when nothing answers. System proxies are not used."""
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(url, timeout=timeout) as response:
            return response.status, response.read()
    except urllib.error.HTTPError as error:
        return error.code, error.read()
    except OSError:
        return None


# ---- PostgreSQL --------------------------------------------------------------------------------------------------------

def client_tools():
    """The folder with psql, pg_dump and pg_restore."""
    needed = int(POSTGRES.split('.')[0])
    on_path = shutil.which('pg_dump')
    choices = [os.environ.get('ICI_BACKUP_PG_BIN'), on_path and os.path.dirname(on_path), '/opt/homebrew/opt/libpq/bin', '/usr/local/opt/libpq/bin',
               f'/usr/lib/postgresql/{needed}/bin']
    for folder in filter(None, choices):
        if all((Path(folder) / name).exists() for name in ('psql', 'pg_dump', 'pg_restore')):
            version = re.search(r'\) (\d+)', subprocess.run([str(Path(folder) / 'pg_dump'), '--version'], capture_output=True, text=True).stdout)
            if version and int(version[1]) >= needed:  # an older one, often first on the PATH, cannot back up this server
                return folder
    raise LocalError(f'The PostgreSQL client tools, version {needed} or newer, were not found. On a Mac: brew install libpq')


def server_archive():
    """The PostgreSQL server that the backend tests already download through Maven."""
    machine = platform.machine().lower()
    system = {'Darwin': 'darwin', 'Linux': 'linux'}.get(platform.system())
    chip = {'arm64': 'arm64v8', 'aarch64': 'arm64v8', 'x86_64': 'amd64', 'amd64': 'amd64'}.get(machine)
    if not system or not chip:
        raise LocalError('This works on macOS and Linux. On Windows, use WSL.')
    name = f'embedded-postgres-binaries-{system}-{chip}'
    return Path.home() / f'.m2/repository/io/zonky/test/postgres/{name}/{POSTGRES}/{name}-{POSTGRES}.jar'


def server_tools():
    """Unpacks that server once and returns its bin folder."""
    target = HOME / 'postgres' / POSTGRES
    if not (target / 'bin/postgres').exists():
        archive = server_archive()
        if not archive.exists():
            raise LocalError('The PostgreSQL server is not downloaded yet. Run ci.py once first.')
        partial = target.with_name(target.name + '.partial')
        shutil.rmtree(partial, ignore_errors=True)
        private_folder(partial)
        with zipfile.ZipFile(archive) as bundle:
            inner = next(name for name in bundle.namelist() if name.endswith('.txz'))
            with bundle.open(inner) as packed, tarfile.open(fileobj=packed, mode='r|xz') as files:
                files.extractall(partial)
        partial.rename(target)
    return target / 'bin'


def quiet(command, what, **options):
    try:
        done = subprocess.run([str(part) for part in command], stdin=options.pop('stdin', subprocess.DEVNULL) if 'input' not in options else None,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, **options)
    except FileNotFoundError as error:
        raise LocalError(f'{what} failed: {error.filename} was not found. See "What you need" in docs/local-ci-cd.md.') from None
    if done.returncode:
        detail = '\n'.join((done.stderr or done.stdout).strip().splitlines()[-8:])
        raise LocalError(f'{what} failed: {detail}')
    return done.stdout.strip()


def server_running(data):
    """After a crash the file with the process number stays, and the number may by now belong to another program."""
    try:
        pid = int((data / 'postmaster.pid').read_text().split()[0])
    except (OSError, ValueError, IndexError):
        return False
    command = subprocess.run(['ps', '-ww', '-o', 'command=', '-p', str(pid)], capture_output=True, text=True).stdout.strip()
    if command and f'-D {data} ' not in command + ' ':
        (data / 'postmaster.pid').unlink()  # PostgreSQL would take the other program for its own server
        return False
    return bool(command)


def start_server(data, port, log):
    # Only this computer can connect, and only through this port. The server's output goes to the log, or this call would never return.
    with open(log, 'a') as output:
        done = subprocess.run([str(server_tools() / 'pg_ctl'), '-D', str(data), '-l', str(log), '-w', '-t', '60', '-o',
                               f"-p {port} -c listen_addresses=127.0.0.1 -c unix_socket_directories=''", 'start'],
                              stdin=subprocess.DEVNULL, stdout=output, stderr=output, env=clean_environment(), start_new_session=True)
    if done.returncode:
        raise LocalError(f'PostgreSQL did not start. See {log}.')


def stop_server(data):
    if server_running(data):
        quiet([server_tools() / 'pg_ctl', '-D', data, '-m', 'fast', '-w', 'stop'], 'Stopping PostgreSQL')


@contextlib.contextmanager
def disposable_server(folder):
    """An empty PostgreSQL for tests. It is stopped and deleted afterwards."""
    data, port = folder / 'postgres-data', free_port()
    quiet([server_tools() / 'initdb', '-D', data, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8', '--no-sync'], 'Creating a test database', env=clean_environment())
    try:
        start_server(data, port, folder / 'postgres.log')
        yield port
    finally:
        stop_server(data)
        shutil.rmtree(data, ignore_errors=True)


def wait_until(condition, seconds):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if condition():
            return True
        time.sleep(0.25)
    return False
