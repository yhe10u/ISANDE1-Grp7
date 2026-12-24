#!/usr/bin/env python3
"""Serves the built web pages of one release and passes /api to the application. Started by deploy.py; reachable from this computer only."""
import http.client
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import mimetypes
from pathlib import Path
import shutil
import sys
from urllib.parse import unquote, urlsplit

HOP_BY_HOP = {'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade'}
LARGEST_BODY = 8 * 1024 * 1024  # the application itself accepts up to 6 MB


class Handler(SimpleHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    timeout = 60
    root = Path()
    app_port = 0

    def handle_any(self):
        if urlsplit(self.path).path.startswith('/api/'):
            self.pass_on()
        elif self.command in ('GET', 'HEAD'):
            self.page()
        else:
            self.send_error(405)

    do_GET = do_HEAD = do_POST = do_PUT = do_PATCH = do_DELETE = do_OPTIONS = handle_any

    def page(self):
        path = unquote(urlsplit(self.path).path)
        target = (self.root / path.lstrip('/')).resolve()
        if not target.is_relative_to(self.root) or not target.is_file():
            if '.' in path.rsplit('/', 1)[-1]:
                return self.send_error(404)
            target = self.root / 'index.html'  # an address inside the application, such as /students
        self.send_response(200)
        self.send_header('Content-Type', mimetypes.guess_type(target.name)[0] or 'application/octet-stream')
        self.send_header('Content-Length', str(target.stat().st_size))
        # Files under assets/ have a new name in every build. Everything else must be asked for again after a deployment.
        self.send_header('Cache-Control', 'public, max-age=31536000, immutable' if path.startswith('/assets/') else 'no-cache')
        self.end_headers()
        if self.command == 'GET':
            with open(target, 'rb') as content:
                shutil.copyfileobj(content, self.wfile)

    def pass_on(self):
        self.close_connection = True  # an unread body must not be taken for the next request
        length = self.headers.get('Content-Length', '0')
        if self.headers.get('Transfer-Encoding') or not length.isdigit():
            return self.send_error(411)
        if int(length) > LARGEST_BODY:
            return self.send_error(413)
        body = self.rfile.read(int(length))
        headers = {name: value for name, value in self.headers.items() if name.lower() not in HOP_BY_HOP}
        connection = http.client.HTTPConnection('127.0.0.1', self.app_port, timeout=120)
        try:
            try:
                connection.request(self.command, self.path, body or None, headers)
            except (BrokenPipeError, ConnectionResetError):
                pass  # it may answer before it has read everything, for example 401 or 413 to a large file
            answer = connection.getresponse()
            content = answer.read()
        except (OSError, http.client.HTTPException):
            return self.send_error(502, 'The application does not answer')
        finally:
            connection.close()
        self.send_response(answer.status)
        for name, value in answer.getheaders():
            if name.lower() not in HOP_BY_HOP | {'content-length', 'date', 'server'}:
                self.send_header(name, value)
        self.send_header('Content-Length', str(len(content)))
        self.send_header('Connection', 'close')
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(content)

    def log_message(self, *_):
        """Addresses can hold names that were searched for, so nothing is logged."""


def main():
    Handler.root, port, Handler.app_port = Path(sys.argv[1]).resolve(), int(sys.argv[2]), int(sys.argv[3])
    ThreadingHTTPServer(('127.0.0.1', port), Handler).serve_forever()


if __name__ == '__main__':
    main()
