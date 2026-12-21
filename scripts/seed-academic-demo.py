#!/usr/bin/env python3
"""Seed a ready-to-grade demo class through real APIs on a local running app.

Creates, as NEW records (nothing is deleted or overwritten):
  * a demo academic year, term and grading period (Q1) and a subject
  * a Subject Teacher, a Teacher Adviser and a Registrar login
  * one Grade 11 STEM section with N fictional students who are enrolled, confirmed and assigned to it
  * a class offering (section + subject + teacher) and the section's adviser

The demo then starts at Grade Entry: the teacher encodes grades, the registrar reviews and finalizes.
Names, LRNs and dates are fictional. Passwords are prompted for privately and never printed or saved.
"""
import argparse
from datetime import date
import getpass
import json
import os
import random
import time
import urllib.error
import urllib.parse
import urllib.request

FIRST = ['Maria', 'Jose', 'Angela', 'Miguel', 'Sofia', 'Carlo', 'Isabel', 'Rafael', 'Patricia', 'Daniel',
         'Camille', 'Joshua', 'Bianca', 'Lorenzo', 'Katrina', 'Gabriel', 'Nicole', 'Adrian', 'Louise', 'Emmanuel']
LAST = ['Dela Cruz', 'Reyes', 'Bautista', 'Santos', 'Garcia', 'Mendoza', 'Ramos', 'Villanueva', 'Aquino', 'Castillo',
        'Navarro', 'Fernandez', 'Domingo', 'Salazar', 'Pascual', 'Soriano', 'Valdez', 'Corpuz', 'Tolentino', 'Magsaysay']
MANDATORY = ['PSA', 'FORM137', 'COMPLETION', 'GOOD_MORAL']


def read_password(label, env_name):
    """Prompt privately; an environment variable is accepted for unattended rehearsals."""
    if os.environ.get(env_name):
        return os.environ[env_name]
    while True:
        value = getpass.getpass(label)
        if len(value) < 12 or len(value.encode()) > 72:
            print('Use at least 12 characters and at most 72 UTF-8 bytes.')
            continue
        return value


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--base-url', default='http://127.0.0.1:8081')
    parser.add_argument('--campus-code', default='ILIGAN')
    parser.add_argument('--students', type=int, default=6, help='number of fictional students to enrol (1-30, default 6)')
    args = parser.parse_args()
    if not 1 <= args.students <= 30:
        parser.error('--students must be between 1 and 30.')
    parsed = urllib.parse.urlparse(args.base_url)
    if parsed.scheme != 'http' or parsed.hostname not in ('localhost', '127.0.0.1', '::1') or parsed.username or parsed.password or parsed.path not in ('', '/') or parsed.query or parsed.fragment:
        parser.error('This demo tool accepts only a plain localhost HTTP base URL.')
    base = args.base_url.rstrip('/')
    token = None

    def request(path, method='GET', body=None, bearer=None):
        headers = {'Content-Type': 'application/json'}
        if bearer:
            headers['Authorization'] = 'Bearer ' + bearer
        req = urllib.request.Request(base + '/api' + path, data=None if body is None else json.dumps(body).encode(), headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=60) as response:
                data = response.read()
                return json.loads(data) if data else None
        except urllib.error.HTTPError as error:
            try:
                detail = json.loads(error.read()).get('detail', 'Request rejected')
            except (ValueError, AttributeError):
                detail = 'Request rejected'
            raise RuntimeError(f'{method} {path}: HTTP {error.code}: {detail}') from None
        except urllib.error.URLError:
            raise RuntimeError(f'Cannot reach {base}. Start the backend first (python3 run-review.py).') from None

    print('Creates NEW demo records: term, subject, three staff logins, one section with enrolled students, a class and an adviser.')
    print('No records are deleted or overwritten.')
    username = os.environ.get('ICI_DEMO_ADMIN_USERNAME') or input('Administrator username [linus_admin]: ').strip() or 'linus_admin'
    admin_password = os.environ.get('ICI_DEMO_ADMIN_PASSWORD') or getpass.getpass('Administrator password: ')
    staff_password = read_password('Choose a password for the demo Registrar, Teacher and Adviser (12+ characters): ', 'ICI_DEMO_STAFF_PASSWORD')
    if not os.environ.get('ICI_DEMO_STAFF_PASSWORD') and staff_password != getpass.getpass('Confirm that password: '):
        raise SystemExit('Passwords did not match. Nothing was created.')
    try:
        token = request('/auth/login', 'POST', {'username': username, 'password': admin_password})['accessToken']

        def api(path, method='GET', body=None):
            return request(path, method, body, token)

        ref = api('/intake/reference-data')
        campus = next((c for c in ref['campuses'] if c['code'] == args.campus_code), None)
        if not campus:
            raise RuntimeError('Selected campus is not available to this administrator.')
        program = next(p for p in ref['programs'] if p['code'] == 'STEM')
        stamp = str(time.time_ns())[-12:]
        year = date.today().year

        # --- calendar and subject
        # Starts Jan 2 (prepare-demo.py uses Jan 1) so this year sorts first: Grade Entry opens on the newest year by default.
        academic = api('/setup/academic-years', 'POST', {'label': f'Demo {stamp}', 'startsOn': f'{year}-01-02', 'endsOn': f'{year + 1}-12-31'})
        term = api('/setup/terms', 'POST', {'academicYearId': academic['id'], 'code': 'DEMO', 'name': f'Demo term {stamp}', 'startsOn': f'{year}-01-02', 'endsOn': f'{year}-12-31'})
        period = api('/setup/grading-periods', 'POST', {'termId': term['id'], 'code': 'Q1', 'sequence': 1, 'startsOn': f'{year}-01-02', 'endsOn': f'{year}-12-31'})
        # Subject names are unique, so a second run on the same database needs a distinct name.
        try:
            subject = api('/setup/subjects', 'POST', {'code': f'GENMATH-{stamp[-6:]}', 'name': 'General Mathematics', 'units': 1, 'active': True})
        except RuntimeError as error:
            if 'HTTP 409' not in str(error):
                raise
            subject = api('/setup/subjects', 'POST', {'code': f'GENMATH-{stamp[-6:]}', 'name': f'General Mathematics {stamp[-4:]}', 'units': 1, 'active': True})

        # --- staff logins (verified, then signed out)
        def staff(role, label):
            name = f'demo_{label}_{stamp}'
            created = api('/admin/accounts', 'POST', {'username': name, 'email': name + '@example.invalid', 'fullName': f'Demo {label.capitalize()} {stamp[-4:]}', 'password': staff_password, 'role': role, 'campusIds': [campus['id']]})
            verified = request('/auth/login', 'POST', {'username': name, 'password': staff_password})
            request('/auth/logout', 'POST', {}, verified['accessToken'])
            return {'id': created['id'], 'username': name}

        registrar = staff('ROLE_REGISTRAR', 'registrar')
        teacher = staff('ROLE_TEACHER', 'teacher')
        adviser = staff('ROLE_ADVISER', 'adviser')

        # --- one section, students enrolled through the real intake -> credentials -> attendance -> confirm -> assign path
        section = api('/sections', 'POST', {'campusId': campus['id'], 'termId': term['id'], 'programId': program['id'], 'name': f'Demo STEM 11-{stamp[-4:]}', 'gradeLevel': '11', 'room': 'Demo room 1', 'capacity': args.students + 4})
        rng = random.Random(time.time_ns())
        names, used = [], set()
        while len(names) < args.students:
            pair = (rng.choice(FIRST), rng.choice(LAST))
            if pair not in used and pair[0] not in {n[0] for n in names}:   # distinct first names also avoid look-alike duplicate flags
                used.add(pair)
                names.append(pair)
        roster = []
        for index, (first, last) in enumerate(names):
            born = date(2009, rng.randint(1, 12), rng.randint(1, 28)).isoformat()
            app = api('/intake/applications', 'POST', {'campusId': campus['id'], 'termId': term['id'], 'programId': program['id'], 'category': 'new',
                                                      'firstName': first, 'lastName': last, 'birthDate': born, 'voucher': 'QVR', 'track': 'ACADEMIC',
                                                      'gradeLevel': '11', 'guardians': [], 'lrn': '9' + f'{int(stamp[-8:]) + index:011d}'[-11:]})
            if app.get('status') == 'duplicate_flag':
                raise RuntimeError(f'{first} {last} was flagged as a duplicate of an existing record. Re-run the script for a different random roster.')
            app = api(f"/intake/applications/{app['id']}/review", 'POST', {'version': app['version']})
            for code in MANDATORY:
                api(f"/applications/{app['id']}/requirements/{code}", 'PUT', {'status': 'submitted', 'version': 0, 'notes': 'Demo credential (fictional)'})
            api(f"/applications/{app['id']}/attendance/{year}-01-05", 'PUT', {'status': 'present', 'version': 0})
            enrolled = api(f"/applications/{app['id']}/confirm-enrollment", 'POST', {'version': app['version']})
            api(f"/enrollments/{enrolled['enrollment']['id']}/section", 'PUT', {'sectionId': section['id'], 'version': enrolled['enrollment']['version']})
            roster.append(f'{last}, {first}')

        # --- class offering and adviser
        offering = api('/academic/class-offerings', 'POST', {'academicYearId': academic['id'], 'termId': term['id'], 'sectionId': section['id'], 'subjectId': subject['id'], 'teacherId': teacher['id']})
        current = api(f"/sections/{section['id']}")
        api(f"/academic/sections/{section['id']}/adviser", 'PUT', {'academicYearId': academic['id'], 'termId': term['id'], 'adviserId': adviser['id'], 'version': current['version']})

        print('\nAcademic demo ready. Keep both app terminals running; do not stop a disposable backend or the data is lost.')
        print('Password for all three logins: the one you chose above (not printed or saved).')
        print(f"  Registrar : {registrar['username']}")
        print(f"  Teacher   : {teacher['username']}")
        print(f"  Adviser   : {adviser['username']}")
        print(f"Campus: {campus['name']} | Academic year: {academic['label']} | Term: {term['name']} | Grading period: {period['code']}")
        print(f"Section: {section['name']} (Grade 11 STEM) | Class: {subject['name']} (class id {offering.get('id', offering.get('classId'))}) | {len(roster)} students:")
        for name in sorted(roster):
            print('   -', name)
        print('\nNext: sign in as the Teacher > Grade Entry. Enter grades (use INC for one student), save, then submit.')
        print('Then as the Registrar: Incomplete Grades, Grade Finalization, Academic History. See docs/demo-walkthrough.md.')
        print('Dates and credentials are fictional and not institution-approved.')
    finally:
        if token:
            try:
                request('/auth/logout', 'POST', {}, token)
            except Exception:
                pass


if __name__ == '__main__':
    try:
        main()
    except (KeyboardInterrupt, EOFError):
        print('\nSeeding cancelled. Any completed creates remain; nothing was deleted.')
    except Exception as error:
        raise SystemExit(str(error))
