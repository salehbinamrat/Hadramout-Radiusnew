"""Isolated certificates, sockets and files. No host service or LAN changes."""
import importlib.util
import json
import os
import re
import socket
import time
import threading
from contextlib import ExitStack
from pathlib import Path
import ssl
import subprocess
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('tls', Path(__file__).with_name('mobile-local-tls.py'))
tls = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tls)
ADDRESS = '10.0.3.39'


class MobileTLS(unittest.TestCase):
    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.root = Path(d.name)
        tls.STATE = self.root
        tls.WORKER = self.root/'update'/'worker.lock'
        tls.PROVISION = self.root/'provision.lock'
        tls.KEY = self.root/'key'
        tls.CERT = self.root/'cert'

    def test_flutter_vector(self):
        fixture = (Path(__file__).resolve().parents[1]/'mobile/shared_ui/test/hadramout_connection_test.dart').read_text()
        authority = re.search("const authority = '([^']+)'", fixture)[1]
        address = re.search("const address = '([^']+)'", fixture)[1]
        expected = tls.pin(dict(origin=address, localCa=authority))
        self.assertIn("verifies('"+expected.lower()+"')", fixture)

    def test_server_and_qr(self):
        data = tls.generate(self.root, ADDRESS)
        self.assertFalse((self.root/'ca.key').exists())
        self.assertEqual(len(tls.pin(data)), 16)
        self.assertNotEqual(tls.pin(data), tls.pin(dict(data, origin='https://10.0.3.40')))
        cert = self.root/'leaf.crt'
        payload = self.root/'data'
        payload.write_text(json.dumps(data))
        script = """
        import {readFileSync} from 'node:fs'
        import assert from 'node:assert/strict'
        import {checkedLocalPairing,mobilePin} from './backend/src/server/network/mobile-pairing.ts'
        import {mobilePairingPayload} from './backend/src/lib/mobile-connection.ts'
        import QR from './backend/node_modules/qrcode/lib/index.js'
        const config=readFileSync(process.argv[1],'utf8'), cert=readFileSync(process.argv[2],'utf8')
        const {origin,localCa}=JSON.parse(config)
        const qr=checkedLocalPairing(mobilePairingPayload(origin),config,cert)
        assert.equal(JSON.parse(qr).localCa,localCa)
        assert.equal(mobilePin(qr),process.argv[3])
        assert.ok(qr.length<2048)
        for(const [role,path] of Object.entries({admin:'/admin/login',technician:'/technician/login',
            collector:'/collector/login',agent:'/agent',customer:'/customer/login'})){
          const link=origin.replace('https:', 'http:')+path
          const appQR=checkedLocalPairing(mobilePairingPayload(link,role),config,cert)
          assert.deepEqual(JSON.parse(appQR),{...JSON.parse(qr),role})
          assert.ok(appQR.length<2048)
          assert.ok((await QR.toDataURL(appQR,{margin:4,width:650})).startsWith('data:image/png'))
        }
        assert.ok((await QR.toDataURL(qr,{margin:4,width:650})).startsWith('data:image/png'))
        for(const addr of ['https://10.0.3.40','https://example.org','https://127.0.0.1']){
          assert.throws(()=>checkedLocalPairing(mobilePairingPayload(addr),config,cert))
          assert.throws(()=>checkedLocalPairing(mobilePairingPayload(addr),JSON.stringify({origin:addr,localCa}),cert))
        }
        """
        subprocess.run(['node', '--experimental-strip-types', '--input-type=module', '-e', script,
                        payload, cert, tls.pin(data)], check=True, cwd=Path(__file__).resolve().parents[1])
        server = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        server.load_cert_chain(cert, self.root/'leaf.key')

        def handshake(address, trust):
            client = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
            if trust:
                client.load_verify_locations(cafile=str(self.root/'ca'))
            left, right = ssl.MemoryBIO(), ssl.MemoryBIO()
            session = client.wrap_bio(left, right, server_hostname=address)
            peer = server.wrap_bio(right, left, server_side=True)
            for _ in range(10):
                try:
                    session.do_handshake()
                    return
                except ssl.SSLWantReadError:
                    try:
                        peer.do_handshake()
                    except ssl.SSLWantReadError:
                        pass
            self.fail('handshake did not complete')

        handshake(ADDRESS, True)
        with self.assertRaises(ssl.SSLCertVerificationError):
            handshake('10.0.3.40', True)
        with self.assertRaises(ssl.SSLCertVerificationError):
            handshake(ADDRESS, False)

    def test_restore(self):
        original = tls.run
        original('openssl', 'req', '-x509', '-nodes', '-newkey', 'rsa:2048', '-keyout', tls.KEY,
                 '-out', tls.CERT, '-subj', '/CN=localhost/O=SalfaNet/C=ID')
        before = (tls.KEY.read_bytes(), tls.CERT.read_bytes())

        def fake(*args, **options):
            if args[0] == 'openssl':
                return original(*args, **options)
            if args[0] == 'ip':
                return json.dumps([link(ADDRESS)])
            if args == ('nginx','-T'):
                return stock_config().encode()
            self.assertIn(args, [('nginx', '-t'), ('systemctl', 'reload', 'nginx')])
        with patch.object(tls, 'run', fake), patch.object(tls, 'verify_listener', return_value=None) as probe:
            probe.side_effect = [None, OSError(), None]
            with self.assertRaises(OSError):
                tls.switch('install', ADDRESS)
            self.assertEqual(before, (tls.KEY.read_bytes(), tls.CERT.read_bytes()))
            self.assertFalse((self.root/'pairing.json').exists())
            probe.side_effect = None
            tls.switch('install', ADDRESS)
            self.assertNotEqual(before, (tls.KEY.read_bytes(), tls.CERT.read_bytes()))
            with self.assertRaises(ValueError):
                tls.switch('install', ADDRESS)
            tls.switch('rollback')
            self.assertEqual(before, (tls.KEY.read_bytes(), tls.CERT.read_bytes()))
            self.assertFalse((self.root/'pairing.json').exists())



def link(ip=ADDRESS, name='lan', state='UP'):
    return dict(ifname=name, flags=['UP'], operstate=state, addr_info=[
        dict(local=ip, scope='global', prefixlen=24)])


def stock_config():
    return f"""server {{
    listen 443 ssl default_server;
    server_name _;
    ssl_certificate {tls.CERT};
    ssl_certificate_key {tls.KEY};
}}"""


class Lifecycle(unittest.TestCase):
    setUp = MobileTLS.setUp

    def prepare(self):
        self.original = tls.run
        self.original('openssl', 'req', '-x509', '-nodes', '-newkey', 'rsa:2048', '-keyout', tls.KEY,
                      '-out', tls.CERT, '-subj', '/CN=localhost/O=SalfaNet/C=ID')
        self.initial = tls.snapshot()
        self.links = [link()]
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        self.stack.enter_context(patch.object(tls, 'run', self.runner))
        self.stack.enter_context(patch.object(tls, 'display', return_value=False))

    def runner(self, *args, **kwargs):
        if args[0] == 'ip':
            return json.dumps(self.links)
        if args == ('nginx', '-T'):
            return stock_config().encode()
        if args[0] in ('nginx', 'systemctl'):
            return b''
        return self.original(*args, **kwargs)

    def test_filters_and_refusals(self):
        self.prepare()
        self.links += [link('192.168.10.2'), link('172.16.0.1','docker0'), link('10.1.2.3','mgmt0'),
                       link('127.0.0.1'), link('10.3.2.1','eth3','DOWN'), link('8.8.8.8')]
        self.assertEqual(tls.addresses(), [ADDRESS,'192.168.10.2'])
        self.assertEqual(tls.status()['state'], 'UNCONFIGURED')
        for address in ('1.1.1.1', '10.9.0.3', '127.0.0.1'):
            with self.assertRaises(ValueError):
                tls.switch('install', address)
        with self.assertRaises(ValueError):
            tls.execute(dict(action='status', command='ignored'))
        with self.assertRaises(ValueError):
            tls.execute(dict(action='recovery'))
        self.assertEqual(self.initial, tls.snapshot())
        with tls.exclusive(True), self.assertRaisesRegex(tls.Failure, 'BUSY'):
            tls.switch('install', ADDRESS)
        with patch.object(tls, 'stamp', return_value=100):
            self.assertEqual(tls.status()['state'], 'CLOCK')
        with patch.object(tls, 'run', return_value=(stock_config()*2).encode()):
            with self.assertRaisesRegex(tls.Failure,'CUSTOM'):
                tls.nginx_guard()
        # The service must reject writable parent directories, even for a new file.
        unsafe = self.root/'unsafe'
        unsafe.mkdir()
        unsafe.chmod(0o777)
        with self.assertRaisesRegex(tls.Failure,'PERMISSIONS'):
            tls.safe(unsafe/'state', directory=True)
        tls.KEY.rename(tls.STATE/'private')
        tls.KEY.symlink_to(tls.STATE/'private')
        self.assertEqual(tls.status()['state'], 'PERMISSIONS')

    def test_rotate_renew_restore_and_stale_replay(self):
        self.prepare()
        with patch.object(tls,'verify_listener',return_value=dict.fromkeys(tls.ROLES,True)):
            tls.switch('install',ADDRESS)
            prior = tls.snapshot()
            original_pin = tls.status('pin')['fingerprint']
            self.assertNotIn('fingerprint',tls.status())
            self.assertNotIn('PRIVATE',json.dumps(tls.status()))
            self.assertFalse(list(tls.STATE.rglob('ca.key')))
            self.assertEqual(tls.status()['days'],365)
            old = dict(id=str(tls.uuid.uuid4()), action='renew', revision=tls.digest(prior), address=ADDRESS)
            with patch.object(tls,'stamp',return_value=tls.status()['expires']+1):
                self.assertEqual(tls.status()['state'],'EXPIRED')
            tls.execute(old)
            self.assertNotEqual(tls.status('pin')['fingerprint'],original_pin)
            with self.assertRaisesRegex(tls.Failure,'STALE'):
                tls.execute(old)
            tls.switch('rollback')
            self.assertEqual(tls.snapshot(),prior)
            self.links = [link('172.18.2.1')]
            self.assertEqual(tls.status()['state'],'IP_CHANGED')
            tls.switch('rotate','172.18.2.1')
            self.assertEqual(tls.status()['ip'],'172.18.2.1')
            self.assertFalse(tls.status()['rollback'])
            tls.write(tls.CERT,self.initial['crt'].encode(),0o644)
            self.assertEqual(tls.status()['state'],'CUSTOM')
            with self.assertRaisesRegex(tls.Failure,'CUSTOM'):
                tls.switch('rollback')

    def test_legacy_inventory_and_expired_renewal(self):
        self.prepare()
        with patch.object(tls, 'verify_listener', return_value=dict.fromkeys(tls.ROLES, True)):
            tls.switch('install', ADDRESS)
            managed = tls.snapshot()
            backup = self.root/'original'
            backup.mkdir(mode=0o700)
            for field in ('key','crt'):
                tls.write(backup/field, self.initial[field].encode(), 0o600)
                tls.write(backup/('new.'+field), managed[field].encode(), 0o600)
            tls.save('vault.json', None)
            self.assertTrue(tls.status()['rollback'])
            metadata = tls.metadata
            def expired(path):
                data = metadata(path)
                if path.read_text() == managed['crt']:
                    data['expires'] = tls.stamp()-1
                return data
            with patch.object(tls,'metadata',expired):
                self.assertEqual(tls.status()['state'],'EXPIRED')
                tls.switch('renew')
                self.assertEqual(tls.status()['state'],'VALID')
                self.assertFalse(tls.status()['rollback'])
            self.assertNotEqual(managed['pair'],tls.snapshot()['pair'])

    def test_expired_failed_renewal_can_be_retried_without_trusting_old_leaf(self):
        self.prepare()
        with patch.object(tls, 'verify_listener', return_value=dict.fromkeys(tls.ROLES, True)):
            tls.switch('install', ADDRESS)
            old = tls.snapshot()
            metadata = tls.metadata
            def expired(path):
                result = metadata(path)
                if path.read_text() == old['crt']:
                    result['expires'] = tls.stamp()-1
                return result
            with patch.object(tls, 'metadata', expired):
                with patch.object(tls, 'verify_listener', side_effect=tls.Failure('API')):
                    with self.assertRaisesRegex(tls.Failure, 'API'):
                        tls.switch('renew')
                self.assertEqual(tls.snapshot(), old)
                self.assertIsNone(tls.load('pending.json'))
                info = tls.status('pin')
                self.assertEqual(info['state'], 'EXPIRED')
                self.assertEqual(info['operation']['state'], 'FAILED')
                self.assertFalse(info['https'])
                self.assertNotIn('fingerprint', info)
                with patch.object(tls, 'reload_nginx') as reload:
                    tls.switch('recovery')
                    reload.assert_not_called()
                tls.switch('renew')
                self.assertEqual(tls.status('verify')['state'], 'VALID')

    def test_moved_listener_interrupted_rotation_and_failed_recovery(self):
        self.prepare()
        target = '172.18.2.1'
        with patch.object(tls, 'verify_listener', return_value=dict.fromkeys(tls.ROLES, True)):
            tls.switch('install', ADDRESS)
            old = tls.snapshot()
            self.links = [link(target)]
            self.assertFalse(tls.status()['rollback'])
            with patch.object(tls, 'reload_nginx', side_effect=SystemExit):
                with self.assertRaises(SystemExit):
                    tls.switch('rotate', target)
            tls.switch('boot')
            self.assertEqual(tls.snapshot(), old)
            with patch.object(tls, 'reload_nginx', side_effect=tls.Failure('RELOAD')):
                with self.assertRaisesRegex(tls.Failure, 'RECOVERY'):
                    tls.switch('recovery')
            self.assertEqual(tls.status()['state'], 'RECOVERY')
            with self.assertRaisesRegex(tls.Failure, 'RECOVERY'):
                tls.switch('rotate', target)
            tls.switch('recovery')
            self.assertIsNone(tls.load('pending.json'))
            info = tls.status('pin')
            self.assertEqual(info['state'], 'IP_CHANGED')
            self.assertEqual(info['operation']['state'], 'FAILED')
            self.assertNotIn('fingerprint', info)
            tls.switch('rotate', target)
            self.assertEqual(tls.status('verify')['ip'], target)

    @unittest.skipIf(os.geteuid()==0, 'run non-root to verify the restricted service account')
    def test_socket_disconnect_and_peer_identity(self):
        self.prepare()
        user = os.geteuid()
        left, right = socket.socketpair()
        with left, right, self.assertRaisesRegex(tls.Failure, 'DENIED'):
            tls.serve(left, user+1)
        req = dict(id=str(tls.uuid.uuid4()), action='install', address=ADDRESS, revision=tls.digest(self.initial))
        resume = threading.Event()
        def hold(*args, **kwargs):
            if not resume.wait(5):
                raise RuntimeError('client did not close')
            return dict.fromkeys(tls.ROLES,True)
        with patch.object(tls,'verify_listener', side_effect=hold):
            server, client = socket.socketpair()
            with server, client:
                client.settimeout(3)
                job = threading.Thread(target=tls.serve,args=(server,user))
                job.start()
                client.sendall(json.dumps(req).encode()+b'\n')
                response = json.loads(client.recv(4096))
                self.assertEqual(response['operation']['id'], req['id'])
                self.assertEqual(response['operation']['state'], 'RUNNING')
                self.assertNotIn('key', json.dumps(response))
                client.close()
                resume.set()
                job.join(10)
                self.assertFalse(job.is_alive())
            self.assertEqual(tls.status()['operation']['state'], 'SUCCESS')
            self.assertIsNone(tls.load('pending.json'))

    def test_interrupted_and_failed_changes(self):
        self.prepare()
        with patch.object(tls,'verify_listener',return_value=None):
            tls.switch('install',ADDRESS)
            before=tls.snapshot()
            for stage in ['nginx','reload','api']:
                with self.subTest(stage=stage):
                    def fail(*args, **kwargs):
                        if (stage=='nginx' and args==('nginx','-t') or
                            stage=='reload' and args[0]=='systemctl') and tls.snapshot()!=before:
                            raise subprocess.CalledProcessError(1,args)
                        return self.runner(*args,**kwargs)
                    with patch.object(tls,'run',fail), patch.object(tls,'verify_listener',
                          side_effect=[None,tls.Failure('API') if stage=='api' else None,None]):
                        with self.assertRaises(tls.Failure):
                            tls.switch('renew',ADDRESS)
                    self.assertEqual(tls.snapshot(),before)
                    self.assertEqual(tls.status()['operation']['state'],'RESTORED')
            with patch.object(tls,'reload_nginx',side_effect=SystemExit):
                with self.assertRaises(SystemExit):
                    tls.switch('renew',ADDRESS)
            self.assertNotEqual(tls.snapshot(),before)
            tls.switch('boot')
            self.assertEqual(tls.snapshot(),before)
            tls.switch('recovery')
            self.assertIsNone(tls.load('pending.json'))
            self.assertEqual(tls.status()['operation']['state'],'RESTORED')

    @unittest.skipUnless(os.environ.get('MOBILE_LAB_NGINX'), 'isolated Nginx binary required')
    def test_live_nginx(self):
        self.prepare()
        nginx = os.environ['MOBILE_LAB_NGINX']
        folder = self.root
        real_connect = socket.create_connection
        with socket.socket() as binding:
            binding.bind(('127.0.0.1',0))
            port = binding.getsockname()[1]
        body = dict(success=True, databaseReady=True, product='hadramout-radius',apiVersion=1,
                    role='admin',loginVerified=False,roles=dict.fromkeys(tls.ROLES,True))
        location = "location /api/public/mobile-connection {default_type application/json; return 200 '"+json.dumps(body)+"';}"
        config=stock_config().replace('443', '127.0.0.1:'+str(port),1).replace('}',location+'\n}')
        (folder/'nginx.conf').write_text(f'pid {folder}/nginx.pid; error_log {folder}/log; events {{}} http {{access_log off;client_body_temp_path body;proxy_temp_path proxy;fastcgi_temp_path fcgi;uwsgi_temp_path uwsgi;scgi_temp_path scgi;'+config+'}')
        launch=[nginx,'-p',str(folder),'-c',str(folder/'nginx.conf'),'-e',str(folder/'log')]
        proc=subprocess.Popen([*launch,'-g','daemon off;'],stdout=subprocess.DEVNULL)
        def stop():
            proc.terminate()
            proc.wait(timeout=8)
        self.addCleanup(stop)
        for _ in range(80):
            if (folder/'nginx.pid').exists():
                break
            time.sleep(.05)
        self.assertIsNone(proc.poll(), (folder/'log').read_text())
        def isolated(*args, **kwargs):
            if args[0]=='nginx':
                return self.original(*launch,args[1]).replace(('127.0.0.1:'+str(port)).encode(),b'443')
            if args[0]=='systemctl':
                return self.original(*launch,'-s','reload')
            if args[:2]==('openssl','s_client'):
                return self.original(*args[:3],'127.0.0.1:'+str(port),*args[4:])
            return self.runner(*args,**kwargs)
        def loopback(host, **kwargs):
            self.assertEqual(host,(ADDRESS,443))
            return real_connect(('127.0.0.1',port),**kwargs)
        with patch.object(tls,'run',isolated),patch.object(socket,'create_connection',loopback):
            self.assertIn('STOCK',tls.status('preflight',ADDRESS)['checks'])
            tls.switch('install',ADDRESS)
            before=tls.status('pin')['fingerprint']
            self.assertEqual(tls.status('verify')['roles'],body['roles'])
            tls.switch('renew',ADDRESS)
            self.assertNotEqual(tls.status('pin')['fingerprint'],before)
            tls.switch('rollback')
            self.assertEqual(tls.status('pin')['fingerprint'],before)


if __name__ == '__main__':
    unittest.main()
