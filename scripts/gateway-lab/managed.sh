# Linux data plane test only. The veth substitutes for the authenticated
# pppd link. No claim about IKE interoperability or a RouterOS handshake.
modprobe nft_xfrm
on hub1 ip link add ppp77 type veth peer name test77
on hub1 ip link set test77 netns site3
on hub1 ip link set ppp77 up
on site3 ip link set test77 up
on hub1 ip addr add 10.91.1.1 peer 10.91.1.8/32 dev ppp77
on site3 ip addr add 10.91.1.8/32 dev test77
# Ethernet needs an explicit L2 next hop. A real point-to-point PPP link does not ARP.
on site3 ip route add 10.91.1.2/32 via 10.91.1.1 dev test77 onlink src 10.91.1.8 table 77
on site3 ip rule add from 10.91.1.8 lookup 77
on site3 sysctl -q -w net.ipv4.conf.all.rp_filter=0 net.ipv4.conf.test77.rp_filter=0
on site3 python3 -m http.server 8728 --bind 10.91.1.8 --directory /var/empty </dev/null &
for i in {1..30}; do
  if on site3 ss -H -lnt 'sport = :8728' |grep -F '10.91.1.8:' >/dev/null; then break; fi
  sleep .3
done
# Install a default deny first and test the actual Linux nftables parser.
on hub1 python3 -B - <<'PY'
import sys
sys.path.insert(0,'/lab')
import managed as m
m.b=m.library(m.Path('/lab/hr_gateway.py'))
g=m.b.read('gateway')
m.guard(g,{},boot=True)
PY
on dell python3 -B - <<'PY'
import sys,base64,json
sys.path.insert(0,'/lab')
import managed as m
m.b=m.library(m.Path('/lab/hr_gateway.py'))
g=json.loads(base64.urlsafe_b64decode(open('/tmp/public1').read()))
g['iface']='hr1'
s=dict(slot=8,id='c'+'8'*24,ip='10.91.1.8',nas='10.91.1.8',api=8728,coa=3799,radius=False)
with m.b.lock():
    try: m.overlay(g,dict(s,ip='10.91.1.3',nas='10.91.1.3'),{},True)
    except ValueError as e: assert str(e) in ('WG_SITE','PEER_CONFLICT')
    else: raise AssertionError
    m.overlay(g,s,{},True)
PY
if tcp dell 10.91.1.8 2>/dev/null; then exit 1; fi
on hub1 python3 -B - <<'PY'
import sys,os
sys.path.insert(0,'/lab')
import managed as m
m.b=m.library(m.Path('/lab/hr_gateway.py'))
g=m.b.read('gateway')
s=dict(slot=8,id='c'+'8'*24,ip='10.91.1.8',nas='10.91.1.8',api=8728,coa=3799,radius=False)
m.b.save(m.STATE,{s['id']:dict(site=s,gateway=g,enabled=True,link=None)})
args=['ppp77','','',g['hub'],s['ip']]
os.environ['PEERNAME']='hr-7'
try: m.hook(g,True,args)
except ValueError as e: assert str(e)=='PPP_IDENTITY'
else: raise AssertionError
os.environ['PEERNAME']='hr-8'
m.hook(g,True,args)
assert m.forwarded(g['dell'],s['ip'],g['iface'],'ppp77')
assert m.forwarded(s['ip'],g['dell'],'ppp77',g['iface'])
PY
if ! tcp dell 10.91.1.8; then
  on site3 ip route get 10.91.1.2 from 10.91.1.8
  on site3 ip neigh show dev test77
  on hub1 ip neigh show dev ppp77
  on hub1 nft list table inet hr_l2tp
  exit 1
fi
tcp dell 10.91.1.3
on hub1 python3 -B - <<'PY'
import sys
sys.path.insert(0,'/lab')
import managed as m
m.b=m.library(m.Path('/lab/hr_gateway.py'))
g=m.b.read('gateway')
m.hook(g,False,['ppp77','','',g['hub'],'10.91.1.8'])
PY
if tcp dell 10.91.1.8 2>/dev/null; then exit 1; fi
on dell python3 -B - <<'PY'
import sys
sys.path.insert(0,'/lab')
import managed as m
m.b=m.library(m.Path('/lab/hr_gateway.py'))
records=m.b.read(m.STATE)
item=records['c'+'8'*24]
with m.b.lock():
    m.overlay(item['gateway'],item['site'],records,False)
PY
test -z "$(on dell ip route show exact 10.91.1.8/32)"
tcp dell 10.91.1.3
tcp dell 10.91.1.4
echo 'PASS protected Linux PPP fixture, sibling WG and scoped rollback'
