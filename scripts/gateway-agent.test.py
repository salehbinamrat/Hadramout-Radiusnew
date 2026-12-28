"""Disposable protocol, targeting, drift and interrupted replay checks. No real network."""
import base64
import hashlib
import importlib.util
import json
from pathlib import Path
import ssl
import subprocess
import tempfile
import time
import unittest
from unittest.mock import patch

path = Path(__file__).resolve().parents[1] / 'frontend/vps-install/hr_gateway.py'
spec = importlib.util.spec_from_file_location('agent', path)
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)


def key(i):
    return base64.b64encode(bytes([i])*32).decode()


def sample(n):
    prefix = f'10.60.{n}.'
    g = dict(hub=prefix+'1', dell=prefix+'2', iface=f'hrwg{n}', port=51820,
             public=key(n), pin=hashlib.sha256(key(n).encode()).hexdigest())
    site = dict(id='site_'+str(n), ip=prefix+'3', nas=prefix+'3', api=8728, coa=3799,
                radius=False, existing=False, key=key(n+50))
    return g, site


class Lab(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.dir = Path(temp.name)
        self.g, self.s = sample(1)
        self.env = patch.multiple(m, ROOT=self.dir, WG_DIR=self.dir)
        self.env.start()
        self.addCleanup(self.env.stop)
        self.hub_peer = key(120)
        self.unrelated = key(101)
        self.live = {}
        self.tables = {}
        self.routes = {}
        self.stamp = int(time.time())
        self.fail = False
        self.inject = patch.object(m, 'run', self.run_tool)
        self.inject.start()
        self.addCleanup(self.inject.stop)
        self.host(self.g)

    def test_local_preflight_never_discovers_or_contacts_peers(self):
        spec = importlib.util.spec_from_file_location('helper', path.with_name('hadramout-remote-site.py'))
        helper = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(helper)
        payload = dict(action='gateway', op='preflight', authorized=True)
        with patch.object(helper, 'trusted'), patch.object(helper, 'Path', return_value=self.dir), \
                patch.object(helper.runpy, 'run_path', return_value={'VERSION': m.VERSION}), \
                patch.object(helper.shutil, 'which', side_effect=lambda name, path: name != 'nft'), \
                patch.object(helper, 'run', side_effect=AssertionError('no commands')):
            self.assertFalse(helper.dispatch(payload)['host'])
            (self.dir/'dell-host').touch()
            self.assertEqual(helper.dispatch(payload), dict(ok=True, host=True, dellVersion=m.VERSION,
                action='gateway-preflight', tools={'wg': True, 'ip': True, 'nft': False}))
            (self.dir/'gateway').touch()
            self.assertFalse(helper.dispatch(payload)['host'])
            for invalid in (dict(authorized=1), dict(authorized=False), dict(gateway=self.g), dict(command='wg')):
                with self.assertRaises(PermissionError):
                    helper.dispatch({**payload, **invalid})

    def host(self, g, server=True):
        local = g['hub' if server else 'dell']
        remote = g['dell' if server else 'hub']
        owner = self.hub_peer if server else g['public']
        self.live[g['iface']] = dict(g=g, local=local, server=server,
            peers={self.unrelated: ['192.168.9.77/32'],owner:[remote+'/32']})
        (self.dir/(g['iface']+'.conf')).write_text(
            '[Interface]\n[Peer]\nPublicKey = '+self.unrelated+'\nAllowedIPs = 192.168.9.77/32\n'
            '[Peer]\nPublicKey = '+owner+'\nAllowedIPs = '+remote+'/32\n')

    def test_health_reports_local_helper_version_independently(self):
        self.host(self.g, False)
        with patch.object(m, 'call', return_value={'ok': True, 'version': '1.1.0',
                         'dellVersion': '9.9.9', 'secret': 'placeholder', 'recovery': 0}):
            info = m.bridge(dict(authorized=True, gateway=self.g, op='health'))
        self.assertEqual(info['dellVersion'], m.VERSION)
        self.assertEqual(info['version'], '1.1.0')
        self.assertNotIn('secret', info)

    def run_tool(self, *args, stdin=None):
        if args[0]=='wg':
            _, op, dev, field, *more = args
            host = self.live[dev]
            peers = host['peers']
            if op=='show':
                if field=='public-key':
                    return host['g']['public'] if host['server'] else self.hub_peer
                if field=='listen-port':
                    return '51820'
                if field=='allowed-ips':
                    return '\n'.join(k+'\t'+' '.join(v) for k,v in peers.items())
                if field in ('latest-handshakes','transfer'):
                    return '\n'.join(k+'\t'+(str(self.stamp) if field=='latest-handshakes' else '10\t20') for k in peers)
            if op=='set' and field=='peer':
                pub, action, *values = more
                if action=='remove':
                    del peers[pub]
                else:
                    self.assertEqual(action,'allowed-ips')
                    peers[pub]=values[0].split(',')
                return ''
        if args[0]=='nft':
            if args[1]=='list':
                return '\n'.join('table inet '+name for name in self.tables)
            if args[1]=='-n':
                return self.tables[args[-1]]
            if args[1]=='-f':
                if stdin.startswith('delete'):
                    first,stdin = stdin.split('\n',1)
                    del self.tables[first.split()[-1]]
                if stdin:
                    self.tables[stdin.split()[2]]=stdin
                return ''
        if args[:4]==('ip','-j','-4','addr'):
            return json.dumps([{'addr_info':[{'local':self.live[args[-1]]['local']}]}])
        if args[:4]==('ip','-j','-4','route'):
            if 'get' in args:
                dev=next(dev for dev,data in self.live.items() if data['local']==args[-1])
                return json.dumps([{'dev':dev}])
            if 'match' in args:
                return '[]'
            return json.dumps(self.routes.get(args[-1],[]))
        if args[:3]==('ip','-4','route'):
            if args[3]=='add':
                if self.fail:
                    self.fail=False
                    raise ValueError('INTERRUPTED')
                self.routes[args[4]]=[{'dev':args[6],'protocol':242}]
            else:
                del self.routes[args[4]]
            return ''
        self.fail_tool(args)

    def fail_tool(self,args):
        raise AssertionError(args)

    def test_two_gateways_idempotence_radius_reboot_suspend_remove(self):
        for n in (1,2):
            g,s=sample(n)
            self.host(g)
            before=(self.dir/(g['iface']+'.conf')).read_bytes()
            for _ in range(2):
                m.change(g,s,True,'apply')
            self.assertEqual(m.change(g,s,True,'inspect')['rx'],10)
            self.assertNotIn('1812',self.tables[m.table(s)])
            s['radius']=True
            m.change(g,s,True,'apply')
            self.assertIn('1812',self.tables[m.table(s)])
            self.assertIn('drop',self.tables[m.table(s)])
            self.assertEqual(before,(self.dir/(g['iface']+'.conf')).read_bytes())
        self.host(self.g)
        self.routes.clear()
        self.tables.clear()
        m.restore(True)
        self.assertEqual(len(self.tables),2)
        m.change(self.g,self.s,True,'suspend')
        self.assertEqual(len(self.routes),1)
        self.assertEqual(self.live[self.g['iface']]['peers'][self.unrelated],['192.168.9.77/32'])
        m.change(self.g,self.s,True,'apply')
        m.change(self.g,self.s,True,'revoke')
        self.assertEqual(len(self.tables),1)

    def test_dell_targets_exact_owner_and_restores(self):
        self.host(self.g,False)
        m.change(self.g,self.s,False,'apply')
        nets=self.live[self.g['iface']]['peers']
        self.assertEqual(nets[self.g['public']],['10.60.1.1/32','10.60.1.3/32'])
        self.assertEqual(nets[self.unrelated],['192.168.9.77/32'])
        m.change(self.g,self.s,False,'rollback')
        self.assertEqual(nets[self.g['public']],['10.60.1.1/32'])

    def test_reject_collision_key_drift_and_unowned_route(self):
        g,s=self.g,self.s
        self.routes[s['ip']+'/32']=[{'dev':'other'}]
        with self.assertRaisesRegex(ValueError,'ROUTE_CONFLICT'):
            m.change(g,s,True,'preview')
        self.routes.clear()
        m.change(g,s,True,'apply')
        with self.assertRaisesRegex(ValueError,'SITE_CONFLICT'):
            m.change(g,{**s,'id':'other'},True,'apply')
        with self.assertRaisesRegex(ValueError,'OWNER_CHANGED'):
            m.change(g,{**s,'key':key(202)},True,'revoke')
        self.tables[m.table(s)]+='drift'
        with self.assertRaisesRegex(ValueError,'FIREWALL_DRIFT'):
            m.change(g,s,True,'apply')

    def test_adoption_read_only_and_overlap(self):
        g,s=self.g,self.s
        peers=self.live[g['iface']]['peers']
        peers[s['key']]=[s['ip']+'/32']
        s['existing']=True
        self.assertTrue(m.change(g,s,True,'preview')['adopted'])
        with self.assertRaisesRegex(ValueError,'READ_ONLY'):
            m.change(g,s,True,'revoke')
        peers[self.unrelated]=['10.60.1.0/24']
        with self.assertRaisesRegex(ValueError,'PEER_CONFLICT'):
            m.change(g,s,True,'preview')

    def test_interruption_compensates_new_peer_route_and_filter(self):
        self.fail=True
        with self.assertRaisesRegex(ValueError,'INTERRUPTED'):
            m.change(self.g,self.s,True,'apply')
        self.assertFalse(self.tables or self.routes)
        self.assertNotIn(self.s['key'],self.live[self.g['iface']]['peers'])
        m.change(self.g,self.s,True,'apply')

    def test_failed_apply_cannot_undo_external_edits_during_compensation(self):
        g,s=self.g,self.s
        name=m.table(s)
        # An independent administrator edits the table after our commit to nft
        # but before route installation returns an error.
        def interrupted(*args,stdin=None):
            if args[:4]==('ip','-4','route','add'):
                self.tables[name]+='external-change'
                raise ValueError('INTERRUPTED')
            return self.run_tool(*args,stdin=stdin)
        with patch.object(m, 'run', interrupted):
            with self.assertRaises(ValueError) as failure:
                m.change(g,s,True,'apply')
        self.assertTrue(self.tables.get(name,'').endswith('external-change'))
        self.assertEqual(str(failure.exception),'FIREWALL_DRIFT')
        self.assertIsNotNone(m.read(name+'.pending'))
        self.assertEqual(m.restore(True),1)
        self.assertTrue(self.tables[name].endswith('external-change'))
        # The administrator explicitly restores the expected table, then retries.
        self.tables[name]=self.tables[name].removesuffix('external-change')
        self.assertEqual(m.restore(True),0)
        self.assertIsNone(m.read(name+'.pending'))
        self.assertNotIn(s['key'],self.live[g['iface']]['peers'])
        self.assertNotIn(name,self.tables)

    def test_one_time_enrollment_expiry_auth_replay_revocation(self):
        g=self.g
        m.save('gateway',g)
        m.save('dell',self.hub_peer)
        m.save('auth',{'token':'a'*64,'until':600})
        msg={'action':'challenge','id':m.gateway(g)}
        with self.assertRaisesRegex(ValueError,'EXPIRED'):
            m.receive(msg,601)
        token=m.receive(msg,3)['token']
        join=dict(msg,action='enroll',token=token,secret='b'*64)
        self.assertTrue(m.receive(join.copy(),4)['paired'])
        with self.assertRaises(ValueError):
            m.receive(join,4)
        def auth(op,nonce,secret='b'*64):
            data=dict(msg,action=op,nonce=nonce*32,site=None,at=5)
            return {**data,'mac':m.signed(secret,data)}
        with self.assertRaisesRegex(ValueError,'DENIED'):
            m.receive(auth('health','1','c'*64),5)
        with self.assertRaisesRegex(ValueError,'STALE'):
            m.receive(auth('health','1'),100)
        self.assertNotIn('secret',m.receive(auth('health','1'),5))
        with self.assertRaisesRegex(ValueError,'REPLAY'):
            m.receive(auth('health','1'),6)
        with self.assertRaises(ValueError):
            m.receive(auth('shell','2'),7)
        m.receive(auth('unpair','3'),8)
        with self.assertRaisesRegex(ValueError,'REVOKED'):
            m.receive(auth('health','4'),9)

    def test_stale_future_and_unbound_handshake_never_ready(self):
        g,s=self.g,self.s
        self.host(g,False)
        m.change(g,s,False,'apply')
        for n in (181,-3,0):
            self.stamp=int(time.time())-n
            remote={**m.change(g,s,False,'inspect'),'age':n if n>=0 else None}
            with patch.object(m,'call',return_value=remote):
                result=m.bridge(dict(authorized=True,gateway=g,site=s,op='inspect'))
                self.assertEqual(result['ready'],n==0)
        with self.assertRaises(ValueError):
            m.bridge(dict(authorized=False,gateway=g,site=s,op='apply'))
        with self.assertRaises(ValueError):
            m.bridge(dict(authorized=True,gateway=g,site={**s,'cmd':'bad'},op='preview'))

    def test_cold_start_one_unavailable_gateway_must_not_block_the_other(self):
        good, site2 = sample(2)
        for g, site in ((self.g, self.s), (good, site2)):
            self.host(g, False)
            m.change(g, site, False, 'apply')
            self.host(g, False)
        self.routes.clear()
        self.tables.clear()
        # Simulate a missing first interface during Dell boot.
        original = m.run
        def unavailable(*args, **kwargs):
            if self.g['iface'] in args:
                raise ValueError('TOOL_FAILED')
            return original(*args, **kwargs)
        with patch.object(m, 'run', unavailable):
            failed = m.restore(False)
        self.assertIn(site2['ip']+'/32', self.routes)
        self.assertEqual(failed, 1)
        self.assertEqual(m.recovery_count(self.g), 1)
        self.assertEqual(m.recovery_count(good), 0)
        self.assertIsNotNone(m.read(m.table(self.s)+'.json'))
        m.change(self.g, self.s, False, 'apply')
        self.assertEqual(m.recovery_count(self.g), 0)
        self.assertEqual(len(self.routes), 2)

    def test_drift_does_not_block_other_sites_or_get_overwritten(self):
        g,s = self.g,self.s
        other = {**s,'id':'second','ip':'10.60.1.4','nas':'10.60.1.4','key':key(91)}
        for item in (s,other):
            m.change(g,item,True,'apply')
        # Make the first committed site encountered by restore inconsistent.
        first,second = [item['s'] for item in m.states()]
        self.tables[m.table(first)]='external rules'
        self.tables.pop(m.table(second))
        self.routes.clear()
        self.host(g)
        failures=m.restore(True)
        self.assertEqual(failures,1)
        self.assertEqual(self.tables[m.table(first)],'external rules')
        self.assertIn(second['ip']+'/32',self.routes)
        self.assertNotIn(first['ip']+'/32',self.routes)
        m.save('dell',self.hub_peer)
        self.assertEqual(m.report(g,'health',None)['recovery'],1)
        self.assertEqual(m.change(g,second,True,'inspect')['peer'],True)
        self.assertEqual(m.restore(True),1)
        self.assertEqual(m.recovery_count(g),1)

    def test_uncommitted_intent_is_not_ownership_or_a_permanent_lock(self):
        g,s=self.g,self.s
        name=m.table(s)
        intent={'g':g,'s':s,'digest':None,'active':True}
        m.save(name+'.pending',intent)
        before=json.dumps(self.live,sort_keys=True)
        self.assertTrue(m.change(g,s,True,'preview')['pending'])
        with self.assertRaisesRegex(ValueError,'RECOVERY_REQUIRED'):
            m.change(g,s,True,'inspect')
        m.restore(True)
        self.assertIsNone(m.read(name+'.pending'))
        self.assertEqual(json.dumps(self.live,sort_keys=True),before)
        self.assertEqual(self.tables,{})
        self.assertEqual(self.routes,{})
        m.save(name+'.pending',intent)
        self.tables[name]='unrecognized'
        self.assertEqual(m.restore(True),1)
        self.assertEqual(self.tables[name],'unrecognized')
        self.assertEqual(m.read(name+'.pending'),intent)
        with self.assertRaisesRegex(ValueError,'FIREWALL_DRIFT'):
            m.change(g,s,True,'rollback')

    def test_removal_wins_on_both_hosts_across_every_journal_write(self):
        class Interruption(BaseException):
            pass
        g, s = self.g, self.s
        name = m.table(s)
        for server in (True, False):
            self.host(g, server)
            for op in ('suspend', 'revoke', 'rollback'):
                for stage in ('intent', 'backup', 'runtime', 'commit', 'settled'):
                    with self.subTest(server=server, action=op, stage=stage):
                        m.change(g, s, server, 'apply')
                        original = m.save
                        def cut(filename, value):
                            if filename == name+'.json' and stage == 'runtime':
                                raise Interruption
                            original(filename, value)
                            if (filename == name+'.pending' and stage == ('intent' if value else 'settled') or
                                    filename == name+'.backup' and stage == 'backup' or
                                    filename == name+'.json' and stage == 'commit'):
                                raise Interruption
                        with patch.object(m, 'save', cut), self.assertRaises(Interruption):
                            m.change(g, s, server, op)
                        if m.read(name+'.pending'):
                            self.assertEqual(m.recovery_count(g), 1)
                            with self.assertRaisesRegex(ValueError, 'RECOVERY_REQUIRED'):
                                m.change(g, s, server, 'apply')
                        self.assertEqual(m.restore(server), 0)
                        self.assertEqual(m.restore(server), 0)
                        self.assertEqual(m.recovery_count(g), 0)
                        self.assertFalse(self.routes or self.tables or list(m.states()))
                        self.assertNotIn(s['key'], self.live[g['iface']]['peers'])
                        self.assertIn(self.unrelated, self.live[g['iface']]['peers'])

    def test_legacy_removal_and_failed_removal_are_not_rolled_back_to_active(self):
        g, s = self.g, self.s
        name = m.table(s)
        m.change(g, s, True, 'apply')
        def unavailable(*args, **kwargs):
            if args[0:3] == ('nft', '-f', '-'):
                raise ValueError('TOOL_FAILED')
            return self.run_tool(*args, **kwargs)
        with patch.object(m, 'run', unavailable), self.assertRaisesRegex(ValueError, 'TOOL_FAILED'):
            m.change(g, s, True, 'revoke')
        self.assertFalse(self.routes)
        self.assertNotIn(s['key'], self.live[g['iface']]['peers'])
        journal = m.read(name+'.pending')
        self.assertIs(journal['active'], False)
        del journal['action']
        m.save(name+'.pending', journal)
        self.assertEqual(m.restore(True), 0)
        self.assertFalse(self.routes or self.tables or list(m.states()))

    def test_quarantine_closes_dell_when_remote_cannot_reply(self):
        g, s = self.g, dict(self.s, radius=True)
        self.host(g, False)
        m.change(g, s, False, 'apply')
        cmd = dict(op='isolate', gateway=g, site=dict(s, radius=False), authorized=True)
        with patch.object(m, 'call', side_effect=TimeoutError):
            self.assertEqual(m.bridge(cmd), {'ok': True, 'dellClosed': True, 'gatewayClosed': False})
        self.assertFalse(self.routes or self.tables)
        self.assertEqual(m.restore(False), 0)
        with patch.object(m, 'call', return_value={'applied':False}):
            self.assertTrue(m.bridge(cmd)['gatewayClosed'])
        with self.assertRaisesRegex(ValueError, 'READ_ONLY_ADOPTION'):
            m.bridge({**cmd, 'site':dict(s,existing=True)})

    def test_lost_unpair_response_retrieves_only_the_original_receipt(self):
        g = self.g
        self.host(g, False)
        ident = m.gateway(g)
        folder = self.dir/'hub'
        folder.mkdir()
        secret = '1'*64
        m.save(ident, {'g':g, 'secret':secret})
        responses = []
        def rpc(g, msg):
            before = self.live[g['iface']]
            with patch.multiple(m, ROOT=folder, WG_DIR=folder):
                try:
                    self.host(g)
                    if not m.read('gateway'):
                        m.save('gateway',g)
                        m.save('dell',self.hub_peer)
                        m.save('auth',{'secret':secret,'seen':{}})
                    reply = m.receive(msg, int(time.time()) + (600 if responses else 0))
                    self.assertNotIn('secret',m.read('auth'))
                    responses.append(reply)
                    with self.assertRaisesRegex(ValueError,'REVOKED'):
                        m.receive(dict(msg,nonce='f'*32),int(time.time()))
                    with self.assertRaisesRegex(ValueError,'REVOKED'):
                        m.receive(dict(msg,action='apply'),int(time.time()))
                    if len(responses)==1:
                        raise TimeoutError
                    return {'ok':True, **reply}
                finally:
                    self.live[g['iface']] = before
        cmd = dict(op='unpair_confirm',gateway=g,authorized=True)
        with patch.object(m,'rpc',rpc), self.assertRaises(TimeoutError):
            m.bridge(cmd)
        self.assertIn('closing',m.read(ident))
        with patch.object(m,'rpc',return_value={'ok':True,'revoked':True,'receipt':'0'*64}):
            with self.assertRaisesRegex(ValueError,'RECEIPT_REQUIRED'):
                m.bridge(cmd)
        with patch.object(m,'rpc',rpc):
            self.assertEqual(m.bridge(cmd),{'ok':True,'revoked':True,'confirmed':True})
            self.assertTrue(m.bridge(cmd)['confirmed'])
        self.assertEqual(len(responses),2)
        self.assertEqual(responses[0],responses[1])
        self.assertNotIn('secret',m.read(ident))
        with self.assertRaisesRegex(ValueError,'NOT_PAIRED'):
            m.call(g,'health')

    def test_real_tls_fingerprint_before_body(self):
        import socket
        import threading
        cert=self.dir/'cert'
        priv=self.dir/'key'
        subprocess.run(['openssl','req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:prime256v1',
                        '-nodes','-days','1','-subj','/CN=lab','-keyout',str(priv),'-out',str(cert)],
                       check=True,capture_output=True)
        pin=hashlib.sha256(ssl.PEM_cert_to_DER_cert(cert.read_text())).hexdigest()
        ctx=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(cert,priv)
        received=[]
        with socket.socket() as listener:
            listener.bind(('127.0.0.1',0))
            listener.listen()
            def serve():
                for _ in range(2):
                    conn,_=listener.accept()
                    with ctx.wrap_socket(conn,server_side=True) as tls:
                        try:
                            received.append(tls.recv(4096))
                        except (BrokenPipeError,ConnectionResetError):
                            received.append(b"")
                        if received[-1]:
                            tls.sendall(b'HTTP/1.0 200 OK\r\nContent-Length: 11\r\n\r\n{"ok":true}')
            thread=threading.Thread(target=serve,daemon=True)
            thread.start()
            g={**self.g,'dell':'127.0.0.1','hub':'127.0.0.1'}
            with patch.object(m,'PORT',listener.getsockname()[1]),patch.object(m,'bind'):
                with self.assertRaisesRegex(ValueError,'PIN_MISMATCH'):
                    m.rpc(g,{'test':'private'})
                self.assertTrue(m.rpc(dict(g,pin=pin),{'test':'private'})['ok'])
            thread.join(4)
        self.assertEqual(received[0],b'')
        self.assertIn(b'private',received[1])


if __name__=='__main__':
    unittest.main(verbosity=2)
