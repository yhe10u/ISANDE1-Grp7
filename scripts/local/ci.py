#!/usr/bin/env python3
"""Local CI: runs every check on this computer, on a clean copy of one commit.

  python3 scripts/local/ci.py                  check the current commit
  python3 scripts/local/ci.py --ref origin/main
  python3 scripts/local/ci.py --working-tree   check the files as they are now, before a commit (cannot be deployed)
  python3 scripts/local/ci.py --install-hook   run it before every git push from this clone

When every check passes, the exact build that was tested is kept for deploy.py. See docs/local-ci-cd.md.
"""
import argparse
import datetime
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time

from common import (BUILDS, HOME, LocalError, ROOT, clean_environment, client_tools, commit_of, disposable_server, git, only_one, private_folder,
                    read_json, say, server_archive, stop_when_asked, tree_hash, write_json)

HOOK = '''#!/bin/sh
# Installed by scripts/local/ci.py. Checks each commit that is being pushed. To skip once: git push --no-verify
top=$(git rev-parse --show-toplevel) || exit 1
[ -f "$top/scripts/local/ci.py" ] || { echo 'NOT checked: the branch in this folder does not have scripts/local/ci.py.' >&2; exit 0; }
while read -r local_ref local_commit remote_ref remote_commit; do
  case "$local_commit" in *[!0]*) python3 "$top/scripts/local/ci.py" --ref "$local_commit" --unless-passed </dev/null || exit 1 ;; esac
done
'''


class Runner:
    """Runs the steps of all lanes and can stop every program it started."""

    def __init__(self, logs):
        self.logs, self.running, self.results, self.stopping = logs, set(), {}, False
        self.lock = threading.Lock()

    def step(self, name, command, folder, **environment):
        log = self.logs / f'{name}.log'
        began = time.monotonic()
        with open(log, 'w') as output:
            with self.lock:
                if self.stopping:
                    return False
                try:
                    process = subprocess.Popen(command, cwd=folder, stdin=subprocess.DEVNULL, stdout=output, stderr=subprocess.STDOUT,
                                               env=clean_environment(CI='true', **environment), start_new_session=True)
                except OSError as error:
                    output.write(f'{command[0]} could not be started: {error}. See "What you need" in docs/local-ci-cd.md.\n')
                    return self.record(name, False, 0, log)
                self.running.add(process)
            code = process.wait()
        with self.lock:
            self.running.discard(process)
        return self.record(name, code == 0, time.monotonic() - began, log)

    def record(self, name, ok, seconds, log):
        self.results[name] = {'ok': ok, 'seconds': round(seconds)}
        if not self.stopping:
            say(f"  {'PASS' if ok else 'FAIL'}  {name} ({round(seconds)} s)" + ('' if ok else f'  see {log}'))
        return ok

    def stop(self):
        with self.lock:
            self.stopping = True
            for process in self.running:
                try:
                    os.killpg(process.pid, signal.SIGTERM)
                except ProcessLookupError:
                    pass


def backend(runner, source, work):
    # Each part has its own database. One part alone takes more than ten minutes.
    parts = max(1, min(4, (os.cpu_count() or 2) // 3))
    # The two skip settings win over a personal Maven configuration that leaves the tests out.
    return runner.step('backend', ['./mvnw', '-B', '-ntp', f'-DforkCount={parts}', '-DreuseForks=true', '-DskipTests=false', '-Dmaven.test.skip=false', 'verify'],
                       source / 'ICILocal2.0/backend')


def frontend(runner, source, work):
    folder = source / 'ICILocal2.0/frontend'
    if not runner.step('frontend-install', ['npm', 'ci', '--prefer-offline', '--no-audit', '--no-fund'], folder):
        return False
    # Every check runs even when an earlier one fails, so one run shows all the problems.
    return all([runner.step(f'frontend-{name}', ['npm', 'run', script], folder)
                for name, script in (('unit', 'test:unit'), ('schema', 'test:schema'), ('build', 'build'))])


def backup(runner, source, work):
    tests = source / 'scripts/backup/test_ici_backup.py'
    if not tests.exists():
        return absent('backup-restore')
    began = time.monotonic()
    try:
        tools = client_tools()
        with disposable_server(work) as port:
            return runner.step('backup-restore', [sys.executable, '-B', str(tests)], source, ICI_BACKUP_TEST='1', PGHOST='127.0.0.1', PGPORT=str(port),
                               PGUSER='postgres', ICI_BACKUP_PG_BIN=tools)
    except LocalError as error:
        log = runner.logs / 'backup-restore.log'
        log.write_text(f'{error}\n')
        return runner.record('backup-restore', False, time.monotonic() - began, log)


def scripts(runner, source, work):
    return all([runner.step(name, [sys.executable, '-B', str(source / tests)], source) if (source / tests).exists() else absent(name)
                for name, tests in (('local-scripts', 'scripts/local/test_local.py'), ('demo-scripts', 'scripts/test_demo_only.py'))])


def monitor(runner, source, work):
    tests = source / 'scripts/monitor/test_ici_monitor.py'
    return runner.step('monitor', [sys.executable, '-B', str(tests)], source) if tests.exists() else absent('monitor')


def absent(name):
    say(f'  NONE  {name}: this commit does not have these tests')
    return True


def copy_source(commit, target):
    """Only what is in the commit, as a teammate would get it. For --working-tree: the files as they are, without ignored ones."""
    target.mkdir()
    if commit:
        pack = subprocess.Popen(['git', '-C', str(ROOT), 'archive', commit], stdout=subprocess.PIPE)
        subprocess.run(['tar', '-xf', '-', '-C', str(target)], stdin=pack.stdout, check=True)
        pack.stdout.close()
        if pack.wait():
            raise LocalError('The commit could not be copied.')
        return
    for name in subprocess.run(['git', '-C', str(ROOT), 'ls-files', '-coz', '--exclude-standard'], capture_output=True, check=True).stdout.decode().split('\0'):
        if name and (ROOT / name).is_file():
            (target / name).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(ROOT / name, target / name)


def keep_build(commit, source, results):
    """Stores what was tested, so that a deployment never builds again."""
    jars = [path for path in (source / 'ICILocal2.0/backend/target').glob('ici-local-*.jar')]
    if len(jars) != 1:
        raise LocalError(f'Expected one built application, found {len(jars)}.')
    partial = BUILDS / f'.{commit}.partial'
    shutil.rmtree(partial, ignore_errors=True)
    private_folder(partial)
    shutil.copy2(jars[0], partial / 'app.jar')
    shutil.copytree(source / 'ICILocal2.0/frontend/dist', partial / 'web')
    write_json(partial / 'build.json', {'commit': commit, 'title': git('log', '-1', '--format=%s', commit), 'checked': results, 'hash': tree_hash(partial),
                                       'finished': datetime.datetime.now().astimezone().isoformat(timespec='seconds')})
    shutil.rmtree(BUILDS / commit, ignore_errors=True)
    partial.rename(BUILDS / commit)
    # Keep the ten newest, and whatever is deployed now or was before.
    state = read_json(HOME / 'deploy/state.json')
    if not state and (HOME / 'deploy/state.json').exists():
        return  # damaged, so what is still needed is not known
    used = {commit, state.get('commit'), (state.get('previous') or {}).get('commit')}
    old = sorted((item for item in BUILDS.iterdir() if not item.name.startswith('.')), key=lambda item: item.stat().st_mtime, reverse=True)[10:]
    for item in old:
        if item.name not in used:
            shutil.rmtree(item)


def passed(commit):
    return (BUILDS / commit / 'build.json').exists()


def check(commit):
    """Returns True when every check passes. `commit` is None for the working tree."""
    with only_one('ci'):
        private_folder(BUILDS)
        logs = HOME / 'ci-logs' / (commit or 'working-tree')
        shutil.rmtree(logs, ignore_errors=True)
        private_folder(logs)
        work = Path(tempfile.mkdtemp(prefix='ici-ci-'))
        runner = Runner(logs)
        try:
            say(f"Checking {commit[:9] + ' ' + git('log', '-1', '--format=%s', commit) if commit else 'the working tree'}")
            source = work / 'source'
            copy_source(commit, source)
            outcomes = {}

            def lane(*jobs):
                for job in jobs:
                    outcomes[job.__name__] = False
                for job in jobs:
                    outcomes[job.__name__] = bool(job(runner, source, work))
            # Two lanes keep a laptop usable. The script and backup tests need the PostgreSQL that the backend job downloads the first time.
            ready = server_archive().exists()
            lanes = [(backend,), (scripts, monitor, frontend, backup)] if ready else [(backend, scripts, backup), (monitor, frontend)]
            threads = [threading.Thread(target=lane, args=jobs, daemon=True) for jobs in lanes]
            began = time.monotonic()
            for thread in threads:
                thread.start()
            for thread in threads:
                while thread.is_alive():
                    thread.join(0.5)
            ok = len(outcomes) == 5 and all(outcomes.values())
            say(f"{'All checks passed' if ok else 'Checks FAILED'} in {round(time.monotonic() - began)} s. Logs: {logs}")
            if ok and commit:
                keep_build(commit, source, runner.results)
            return ok
        finally:
            runner.stop()
            for process in list(runner.running):
                process.wait()
            for thread in locals().get('threads', []):
                thread.join(30)
            shutil.rmtree(work, ignore_errors=True)


def install_hook():
    folder = Path(git('rev-parse', '--path-format=absolute', '--git-path', 'hooks'))
    hook = folder / 'pre-push'
    if hook.exists() and hook.read_text() != HOOK:
        raise LocalError(f'{hook} already exists and is not from this script, so it was left alone.')
    folder.mkdir(exist_ok=True)
    hook.write_text(HOOK)
    hook.chmod(0o755)
    say(f'Installed {hook}. It applies to every worktree of this clone that has these scripts. Delete that file to switch it off.')


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--ref', default='HEAD', help='commit, branch or tag to check')
    parser.add_argument('--working-tree', action='store_true')
    parser.add_argument('--unless-passed', action='store_true', help='do nothing when this commit already passed')
    parser.add_argument('--install-hook', action='store_true')
    arguments = parser.parse_args()
    stop_when_asked()
    try:
        if arguments.install_hook:
            return install_hook()
        commit = None if arguments.working_tree else commit_of(arguments.ref)
        if commit and arguments.unless_passed and passed(commit):
            return say(f'{commit[:9]} already passed.')
        if commit and arguments.ref == 'HEAD' and git('status', '--porcelain'):
            say('Note: files that are not committed are not part of this check. Use --working-tree to check them.')
        if not check(commit):
            raise SystemExit(1)
    except LocalError as error:
        raise SystemExit(str(error)) from None
    except KeyboardInterrupt:
        raise SystemExit('Stopped.') from None


if __name__ == '__main__':
    main()
