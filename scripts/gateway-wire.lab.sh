#!/bin/bash
# Disposable internal Docker bridge. No host network, Docker socket or external endpoint in the lab.
set -euo pipefail
tag=hr-wg-lab-$$
net=$tag
containers=()
cleanup(){
  for c in "${containers[@]}"; do docker container rm -f "$c" >/dev/null || true; done
  docker network rm "$net" >/dev/null || true
}
docker network create --internal "$net" >/dev/null
trap cleanup EXIT
docker build --quiet -t "$tag" - <<'BUILD'
FROM debian:13-slim
RUN apt-get update -q && apt-get install -y --no-install-recommends iproute2 wireguard-tools nftables openssl python3 && mkdir -p /etc/wireguard && install -d -m700 /var/lib/hadramout-links
BUILD
host(){
  docker run -d --rm --name "$tag-$1" --network "$net" --cap-add NET_ADMIN \
    --sysctl net.ipv4.ip_forward=1 -v "$PWD/frontend/vps-install/hr_gateway.py:/lab/hr_gateway.py:ro" \
    "$tag" sleep 480 >/dev/null
  containers+=("$tag-$1")
}
on(){ local name=$1; shift; docker exec -i "$tag-$name" "$@"; }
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
  on dell python3 -B - "$1" "$2" "$3" <<'PY'
import sys,base64,json
sys.path.insert(0,'/lab')
import hr_gateway as m
n,op,pub=sys.argv[1:]
g=json.loads(base64.urlsafe_b64decode(open('/tmp/public'+n).read()))
g['iface']='hr'+n
site={'id':'site'+n,'api':8728,'coa':3799,'key':pub,'ip':'10.91.'+n+'.3','nas':'10.91.'+n+'.3','radius':False,'existing':False}
result=m.bridge({'op':op,'gateway':g,'site':site,'authorized':True})
assert result['ok']
if op=='inspect':
    assert result['ready'] and result['routes'] and result['firewall'], result
print('PASS',n,op)
PY
}
host dell
for n in 1 2; do
  host "hub$n";host "site$n"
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
  docker exec -d "$tag-hub$n" python3 -I /lab/hr_gateway.py serve
  sleep 1
  pub=$(public "site$n" wg0)
  request "$n" pair "$pub"
  request "$n" preview "$pub"
  request "$n" apply "$pub"
  request "$n" apply "$pub"
  # An actual application connection must work, not only the handshake.
  docker exec -d "$tag-site$n" python3 -m http.server 8728 --bind "$base.3" --directory /var/empty
  sleep 7
  on dell python3 -c "import socket;socket.create_connection(('$base.3',8728),8).close()"
  request "$n" inspect "$pub"
  on "hub$n" nft list tables | grep -q '^table inet hr_'
  on "hub$n" wg show wg0 peers | grep -Fxq "$(public dell "hr$n")"
done
on site1 ip route add 10.91.2.3/32 dev wg0
on site1 wg set wg0 peer "$(public hub1 wg0)" allowed-ips 10.91.1.2/32,10.91.2.3/32
if on site1 python3 -c "import socket;socket.create_connection(('10.91.2.3',8728),2).close()" 2>/dev/null; then exit 1; fi
request 1 suspend "$(public site1 wg0)"
test "$(on hub1 wg show wg0 peers)" = "$(public dell hr1)"
test -z "$(on dell ip route show exact 10.91.1.3/32)"
request 2 inspect "$(public site2 wg0)"
request 2 rollback "$(public site2 wg0)"
echo 'PASS Debian 13 dual WireGuard, TLS enrollment, real private TCP, isolation and scoped rollback'
