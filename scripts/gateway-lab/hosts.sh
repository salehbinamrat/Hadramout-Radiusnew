#!/bin/bash
# Execute only inside the disposable guest with six independent network namespaces.
[[ -x /usr/bin/execlab && -d /var/lib/hub2/root ]] || exit 72
set -Eeuo pipefail
tag=lab
on(){ execlab "$@"; }
# Observe an actual listener before testing reachability/denial. Scheduling
# delays in the emulated guest must not look like packet isolation.
wait_listener(){
  local i
  for i in {1..30}; do
    if on "$1" ss -H -ln"$2" "sport = :$3" | grep . >/dev/null; then return 0; fi
    sleep 0.5
  done
  return 1
}
public(){ on "$1" wg show "$2" public-key; }
iface(){
  on "$1" bash -eu -c '
    umask 077
    wg genkey > "/tmp/$1.key"
    ip link add "$1" type wireguard
    wg set "$1" private-key "/tmp/$1.key" listen-port "$3"
    ip address add "$2/32" dev "$1"
    ip link set "$1" up
    printf "[Interface]\n" > "/etc/wireguard/$1.conf"
  ' lab "$2" "$3" "$4"
}
peer(){
  on "$1" wg set "$2" peer "$3" allowed-ips "$4/32" endpoint "$tag-$5:$6" persistent-keepalive 5
  on "$1" ip route add "$4/32" dev "$2"
  on "$1" bash -c 'printf "[Peer]\nPublicKey = %s\nAllowedIPs = %s/32\n" "$2" "$3" >> "/etc/wireguard/$1.conf"' lab "$2" "$3" "$4"
}
request(){
  on dell python3 -B - "$1" "$2" "$3" "${4:-3}" "${5:-management}" "${6:-0}" <<'PY'
import sys,base64,json
sys.path.insert(0,'/lab')
import hr_gateway as m
n,op,pub,slot,mode,failed=sys.argv[1:]
g=json.loads(base64.urlsafe_b64decode(open('/tmp/public'+n).read()))
g['iface']='hr'+n
site={'id':'site'+n+'-'+slot,'api':8728,'coa':3799,'key':pub,'ip':'10.91.'+n+'.'+slot,'nas':'10.91.'+n+'.'+slot,'radius':mode=='radius','existing':False}
result=m.bridge({'op':op,'gateway':g,'site':site,'authorized':True})
assert result['ok']
if op=='isolate':
    assert result['dellClosed'] and result['gatewayClosed']
if op=='unpair_confirm':
    assert result == {'ok':True,'revoked':True,'confirmed':True}
if op=='health':
    assert result['dellVersion']==m.VERSION and result['version']==m.VERSION
    assert result['dellRecovery']==int(failed) and result['recovery']==0
if op=='inspect':
    assert result['ready'] and result['routes'] and result['firewall'], result
print('PASS',n,op)
PY
}
trap 'echo "Host test failed at line $LINENO"' ERR
source /lab/independent.sh
setup_internet_fixture
test_internet_fixture baseline
for n in 1 2; do
  base="10.91.$n"
  iface dell "hr$n" "$base.2" "5100$n"
  iface "hub$n" wg0 "$base.1" 51820
  iface "site$n" wg0 "$base.3" 51821
  peer dell "hr$n" "$(public "hub$n" wg0)" "$base.1" "hub$n" 51820
  peer "hub$n" wg0 "$(public dell "hr$n")" "$base.2" dell "5100$n"
  peer "site$n" wg0 "$(public "hub$n" wg0)" "$base.2" "hub$n" 51820
  on "hub$n" bash -eu -c '
    cd /var/lib/hadramout-links
    openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 1 -subj /CN=lab -keyout key.pem -out cert.pem 2>/dev/null
    python3 -I /lab/hr_gateway.py init wg0 "$1.1" "$1.2"
  ' lab "$base" | on dell tee "/tmp/public$n" >/dev/null
  on "hub$n" python3 -I /lab/hr_gateway.py serve </dev/null &
  wait_listener "hub$n" t 48961
  pub=$(public "site$n" wg0)
  request "$n" pair "$pub"
  request "$n" preview "$pub"
  request "$n" apply "$pub"
  request "$n" apply "$pub"
  # An actual application connection must work, not only the handshake.
  on "site$n" python3 -m http.server 8728 --bind "$base.3" --directory /var/empty </dev/null &
  wait_listener "site$n" t 8728
  sleep 7
  on dell python3 -c "import socket;socket.create_connection(('$base.3',8728),8).close()"
  request "$n" inspect "$pub"
  on "hub$n" nft list tables | grep -q '^table inet hr_'
  on "hub$n" wg show wg0 peers | grep -Fxq "$(public dell "hr$n")"
done
# Third site shares hub1. Give both lab sites explicit paths to each other so
# absence of a route cannot be mistaken for isolation by the gateway.
iface site3 wg0 10.91.1.4 51822
peer site3 wg0 "$(public hub1 wg0)" 10.91.1.2 hub1 51820
first=$(public site1 wg0)
third=$(public site3 wg0)
request 1 preview "$third" 4
request 1 apply "$third" 4
on site3 python3 -m http.server 8728 --bind 10.91.1.4 --directory /var/empty </dev/null &
for n in 1 3; do
  target=10.91.1.4
  if [[ $n == 3 ]]; then target=10.91.1.3; fi
  on "site$n" ip route add "$target/32" dev wg0
  on "site$n" wg set wg0 peer "$(public hub1 wg0)" allowed-ips "10.91.1.2/32,$target/32"
done
wait_listener site3 t 8728
sleep 6
tcp(){
  on "$1" python3 -c "import socket;socket.create_connection(('$2',8728),3).close()"
}
tcp dell 10.91.1.4
tcp dell 10.91.1.3
if tcp site1 10.91.1.4 2>/dev/null || tcp site3 10.91.1.3 2>/dev/null; then exit 1; fi
request 1 inspect "$third" 4
echo 'PASS shared gateway isolation with bidirectional test routes'
source /lab/managed.sh

# Test packet direction, source address and policy changes with synthetic UDP
# echoes before handing the same ports to the FreeRADIUS test.
listener(){
  on "$1" python3 -u - "$2" "$3" <<'PY'
import os,socket,sys
s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM)
s.bind((sys.argv[1],int(sys.argv[2])))
s.settimeout(0.5)
while not os.path.exists('/run/echo.finished'):
    try:
        msg,peer=s.recvfrom(32)
    except TimeoutError:
        continue
    if msg==b'fixture':
        s.sendto(peer[0].encode(),peer)
PY
}
listener dell 10.91.1.2 1812 &
auth_echo=$!
listener dell 10.91.1.2 1813 &
acct_echo=$!
listener site1 10.91.1.3 3799 &
coa_echo=$!
wait_listener dell u 1812
wait_listener dell u 1813
wait_listener site1 u 3799
udp(){
  on "$1" python3 - "$2" "$3" "$4" "$5" <<'PY'
import socket,sys
_,source,target,port,mode=sys.argv
s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM)
s.bind((source,0))
s.settimeout(2)
try:
    s.sendto(b'fixture',(target,int(port)))
except PermissionError:
    # nftables OUTPUT rejects the local send before it can reach the relay.
    assert mode=='deny' and sys.argv[1]=='10.91.1.2' and port=='3799'
    sys.exit(0)
try:
    body,peer=s.recvfrom(64)
except TimeoutError:
    assert mode=='deny', (port,mode)
else:
    assert mode=='allow' and body.decode()==source and peer==(target,int(port))
PY
}
udp site1 10.91.1.3 10.91.1.2 1812 deny
udp dell 10.91.1.2 10.91.1.3 3799 deny
request 1 apply "$first" 3 radius
request 1 inspect "$first" 3 radius
udp site1 10.91.1.3 10.91.1.2 1812 allow
udp site1 10.91.1.3 10.91.1.2 1813 allow
udp dell 10.91.1.2 10.91.1.3 3799 allow
udp site3 10.91.1.4 10.91.1.2 1813 deny
request 1 apply "$first"
udp site1 10.91.1.3 10.91.1.2 1813 deny
echo 'PASS UDP scopes, NAS source preservation and management-only reset'

touch /run/echo.finished
wait "$auth_echo"
wait "$acct_echo"
wait "$coa_echo"
source /lab/radius.sh
radius_flow

# Synthetic boot recovery. An external change at site 1 must stay intact while
# the missing owned route for site 3 is restored on the same Dell interface.
table=$(python3 -c 'import hashlib;print("hr_"+hashlib.sha256(b"site1-3").hexdigest()[:20])')
on dell nft add chain inet "$table" lab_drift
on dell ip -4 route del 10.91.1.4/32 dev hr1 proto 242
if on dell python3 -I /lab/hr_gateway.py restore 2>/dev/null; then exit 1; fi
request 1 health "$first" 3 management 1
request 2 health "$(public site2 wg0)"
on dell nft list chain inet "$table" lab_drift >/dev/null
tcp dell 10.91.1.4
on dell nft delete chain inet "$table" lab_drift
request 1 apply "$first"
request 1 health "$first"
# Simulate an interrupted local close after removing the owned overlay but
# before replacing the old committed state. Restore must never reopen site 3.
on dell python3 -B - <<'PY'
import sys
sys.path.insert(0,'/lab')
import hr_gateway as m
class Interrupted(BaseException): pass
with m.lock():
    old=next(v for v in m.states() if v['s']['id']=='site1-4')
    name=m.table(old['s'])
    original=m.save
    def cut(filename,value):
        if filename==name+'.json' and value is None:
            raise Interrupted
        original(filename,value)
    m.save=cut
    try: m.change(old['g'],old['s'],False,'suspend')
    except Interrupted: pass
    else: raise AssertionError
    assert m.read(name+'.pending')['active'] is False
PY
on dell python3 -I /lab/hr_gateway.py restore
test -z "$(on dell ip route show exact 10.91.1.4/32)"
request 1 suspend "$third" 4
test -z "$(on dell ip route show exact 10.91.1.4/32)"
tcp dell 10.91.1.3
request 1 inspect "$first"
echo 'PASS independent restoration, drift reporting and sibling suspension'

on site1 ip route add 10.91.2.3/32 dev wg0
on site1 wg set wg0 peer "$(public hub1 wg0)" allowed-ips 10.91.1.2/32,10.91.2.3/32
if on site1 python3 -c "import socket;socket.create_connection(('10.91.2.3',8728),2).close()" 2>/dev/null; then exit 1; fi
request 1 suspend "$(public site1 wg0)"
test "$(on hub1 wg show wg0 peers)" = "$(public dell hr1)"
test -z "$(on dell ip route show exact 10.91.1.3/32)"
request 2 inspect "$(public site2 wg0)"
request 1 isolate "$first"
request 1 unpair_confirm "$first"
request 1 unpair_confirm "$first"
request 2 inspect "$(public site2 wg0)"
request 2 rollback "$(public site2 wg0)"
test_internet_fixture rollback
echo 'PASS Debian 13 dual WireGuard, TLS enrollment, real private TCP, isolation and scoped rollback'
