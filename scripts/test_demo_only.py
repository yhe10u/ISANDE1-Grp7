#!/usr/bin/env python3
"""The demo tools ask the server first, and send nothing more to one that holds real records.

  python3 scripts/test_demo_only.py
"""
import http.server
import json
import os
import subprocess
import sys
import threading
import unittest
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent
TOOLS = {'prepare-demo.py': [], 'seed-academic-demo.py': [], 'seed-sprint-demo.py': [], 'provision-review-accounts.py': ['--named-team']}


class Server(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.server.requests.append(self.path)
        status, body = self.server.answer if self.path == '/api/public/environment' else (500, {})
        self.send_response(status)
        self.end_headers()
        self.wfile.write(json.dumps(body).encode())

    def do_POST(self):
        self.rfile.read(int(self.headers.get('Content-Length', 0)))
        self.do_GET()

    def log_message(self, *_):
        pass


class DemoOnly(unittest.TestCase):
    def run_tool(self, tool, status, body):
        with http.server.ThreadingHTTPServer(('127.0.0.1', 0), Server) as server:
            server.answer, server.requests = (status, body), []
            threading.Thread(target=server.serve_forever, args=(0.02,), daemon=True).start()
            settings = {name: value for name, value in os.environ.items() if not name.lower().endswith('_proxy')}
            settings.update({f'ICI_DEMO_{name}_PASSWORD': 'only-for-this-test' for name in ('ADMIN', 'REGISTRAR', 'STAFF')})
            # In a session of its own a tool cannot ask at the terminal, so it reads the answers from here.
            done = subprocess.run([sys.executable, '-B', str(SCRIPTS / tool), '--base-url', f'http://127.0.0.1:{server.server_port}', *TOOLS[tool]],
                                  input='someone\nonly-for-this-test\n', env=settings, capture_output=True, text=True, timeout=60, start_new_session=True)
            server.shutdown()
        self.assertNotEqual(done.returncode, 0)  # the server refuses the sign-in too
        return server.requests, done.stderr

    def test_a_server_with_real_records_or_without_a_clear_answer_is_left_alone(self):
        for tool in TOOLS:
            for status, body, reason in ((200, {'environment': 'real'}, 'holds real records'), (500, {}, 'cannot say'), (200, {}, 'No usable answer')):
                with self.subTest(tool=tool, status=status, body=body):
                    requests, message = self.run_tool(tool, status, body)
                    self.assertEqual(requests, ['/api/public/environment'])
                    self.assertIn(reason, message)

    def test_a_demo_server_and_an_older_release_are_used(self):
        for tool in TOOLS:
            for status, body in ((200, {'environment': 'demo'}), (401, {}), (404, {})):
                with self.subTest(tool=tool, status=status):
                    self.assertEqual(self.run_tool(tool, status, body)[0], ['/api/public/environment', '/api/auth/login'])


if __name__ == '__main__':
    unittest.main()
