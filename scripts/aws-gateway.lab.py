"""Opt-in local lab. Run with python3 -I -B scripts/aws-gateway.lab.py and nginx in PATH."""
import os
from pathlib import Path
from http.server import BaseHTTPRequestHandler, HTTPServer
import socket
import subprocess
import tempfile
import threading
import time


class Service(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        size = int(self.headers.get('Content-Length', '0'))
        self.send_response(200)
        self.end_headers()
        if (self.server.label == 'api' and self.path == '/api/public/site-enrollment'
                and self.headers.get('Host') == 'join.example.org'
                and self.headers.get('Content-Type') == 'application/json'
                and self.headers.get('X-Real-IP') == '127.0.0.1'
                and self.headers.get('X-Forwarded-Proto') == 'https'
                and not self.headers.get('X-Forwarded-Host') and self.rfile.read(size) == b'{}'):
            self.wfile.write(b'ACCEPTED')

    def do_GET(self):
        self.send_response(200)
        self.end_headers()
        self.wfile.write(f"{self.server.label} {self.path} {self.headers.get('X-Forwarded-Proto')}".encode())


def port():
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        return sock.getsockname()[1]


def run(root, tmp, web, api):
    public = 'portal.example.org'
    http, https, registration = port(), port(), port()
    assert len({http, https, registration}) == 3
    env = dict(PATH=os.environ['PATH'], HOME=str(tmp), VPS_DOMAIN=public,
               INSTALL_LOG='/dev/null', INSTALL_LOG_INITIALIZED='true')
    def checked(*args):
        return subprocess.check_output(args, env=env, cwd=tmp, text=True, timeout=10, stderr=subprocess.PIPE)
    checked('openssl', 'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1',
            '-nodes', '-days', '1', '-subj', '/CN=' + public, '-addext', 'subjectAltName=DNS:' + public + ',DNS:join.example.org',
            '-keyout', 'privkey.pem', '-out', 'fullchain.pem')
    original = checked('bash', '-c', 'source "$1"; aws_nginx_site', 'gateway',
                       str(root/'frontend/vps-install/install-nginx.sh'))
    upload = (root/'deploy/nginx/uploads.inc').read_text()
    text = original.replace('include /etc/nginx/snippets/salfanet-uploads.conf;', upload)
    ingress = (root/'deploy/nginx/site-enrollment.conf.template').read_text()
    ingress = ingress.replace('__ENROLLMENT_DNS__', 'join.example.org')
    ingress = ingress.replace('__DELL_TUNNEL_IP__:8443', f'127.0.0.1:{registration}')
    text += '\n' + ingress.replace('/etc/letsencrypt/live/join.example.org/', str(tmp)+'/')
    # Redirect filesystem paths and network endpoints only. Nothing is installed.
    text = text.replace('/var/log/nginx/', str(tmp)+'/').replace('/var/www/salfanet-radius/', str(tmp)+'/')
    text = text.replace(f'/etc/letsencrypt/live/{public}/', str(tmp)+'/')
    text = text.replace('127.0.0.1:3000', f'127.0.0.1:{web}').replace('127.0.0.1:3001', f'127.0.0.1:{api}')
    for old, new in [(80, http), (443, https)]:
        text = text.replace(f'listen {old}', f'listen 127.0.0.1:{new}')
        text = text.replace(f'listen [::]:{old}', f'listen [::1]:{new}')
    assert all(('127.0.0.1:' in row or '[::1]:' in row) for row in text.splitlines() if 'listen ' in row)
    config = tmp/'nginx.conf'
    config.write_text('daemon off; master_process off; error_log stderr; pid nginx.pid; events {}\n'
                      'http { access_log off; client_body_temp_path body; proxy_temp_path proxy; '
                      'fastcgi_temp_path fastcgi; uwsgi_temp_path uwsgi; scgi_temp_path scgi;\n'+text+'\n}')
    nginx = ['nginx', '-p', str(tmp)+'/', '-c', str(config), '-e', 'stderr']
    checked(*nginx, '-t')
    with subprocess.Popen(nginx, cwd=tmp, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE) as server:
        try:
            for _ in range(60):
                if server.poll() is not None:
                    raise RuntimeError('nginx startup failed')
                try:
                    with socket.create_connection(('127.0.0.1', https), timeout=0.2):
                        break
                except OSError:
                    time.sleep(.05)
            def request(path, host=public, plain=False):
                protocol, number = ('http', http) if plain else ('https', https)
                return checked('curl', '-q', '--noproxy', '*', '--max-time', '4', '--cacert', 'fullchain.pem',
                               '-sS', '-i', '--resolve', f'{host}:{number}:127.0.0.1',
                               f'{protocol}://{host}:{number}{path}')
            redirect = request('/admin/login?a=1', plain=True)
            assert '308 ' in redirect and 'Location: https://portal.example.org/admin/login?a=1' in redirect
            assert request('/admin/login').endswith('web /admin/login https')
            assert request('/api/auth/session').endswith('web /api/auth/session https')
            assert request('/api/health').endswith('api /api/health https')
            legacy = request('/uploads/proof')
            assert legacy.endswith('api /api/uploads/proof https') and 'private, no-store' in legacy
            for plain in (True, False):
                try:
                    request('/admin/login', host='unrelated.example.org', plain=plain)
                except subprocess.CalledProcessError as error:
                    assert error.returncode == (52 if plain else 35)
                else:
                    raise AssertionError('unexpected host accepted')
            route = '/api/public/site-enrollment'

            def join(path=route, *args):
                return checked('curl', '-q', '--noproxy', '*', '--max-time', '4', '--cacert', 'fullchain.pem',
                               '-sS', '-w', ' %{http_code}', '--resolve', f'join.example.org:{registration}:127.0.0.1',
                               '-H', 'Content-Type: application/json', '-H', 'X-Real-IP: 10.1.1.1',
                               '-H', 'X-Forwarded-Host: ignored', '-d', '{}', *args,
                               f'https://join.example.org:{registration}{path}')

            assert join() == 'ACCEPTED 200'
            for path in ('/admin/login', '/api/network/gateways', '/api/health', route+'?x=1'):
                assert join(path).endswith(' 404')
            assert join(route, '-X', 'GET').endswith(' 405')
            assert join(route, '-H', 'Cookie: fixture=yes').endswith(' 403')
            assert join(route, '-d', 'x'*513).endswith(' 413')
            print('PASS dedicated TLS registration, exact POST, size limit, isolated headers and no dashboard')
            print('PASS Nginx 308, HTTPS, frontend, auth, API, private upload, default host refusal')
        finally:
            server.terminate()
            server.wait(timeout=5)


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('Assertions required')
    with tempfile.TemporaryDirectory() as folder, HTTPServer(('127.0.0.1', 0), Service) as web, \
            HTTPServer(('127.0.0.1', 0), Service) as api:
        for service, name in [(web, 'web'), (api, 'api')]:
            service.label = name
            threading.Thread(target=service.serve_forever, daemon=True).start()
        try:
            run(Path(__file__).resolve().parents[1], Path(folder), web.server_port, api.server_port)
        finally:
            web.shutdown()
            api.shutdown()
