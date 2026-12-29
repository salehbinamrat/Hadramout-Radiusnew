# Fresh guest namespaces only. No host NIC is attached to this VM.
[[ -x /usr/bin/execlab && -d /var/lib/hub2/root && -f /lab/test && -f /init ]] || exit 72

setup_internet_fixture() {
  local n h i
  for n in 1 2; do
    for h in "client$n" "isp$n"; do
      ip netns add "$h"
      ip -n "$h" link set lo up
    done
    # Both isolated subscribers have the same IP and contact the same simulated
    # resource. Their two ISP endpoints identify themselves independently.
    ip link add "c$n" type veth peer name lan0 netns "site$n"
    ip link set "c$n" netns "client$n"
    ip link add "p$n" type veth peer name uplink0 netns "site$n"
    ip link set "p$n" netns "isp$n"
    ip -n "client$n" addr add 192.168.50.2/24 dev "c$n"
    ip -n "site$n" addr add 192.168.50.1/24 dev lan0
    ip -n "site$n" addr add "198.18.$n.2/30" dev uplink0
    ip -n "isp$n" addr add "198.18.$n.1/30" dev "p$n"
    ip -n "isp$n" addr add 198.19.0.1/32 dev lo
    ip -n "client$n" link set "c$n" up
    ip -n "site$n" link set lan0 up
    ip -n "site$n" link set uplink0 up
    ip -n "isp$n" link set "p$n" up
    ip -n "isp$n" route add 192.168.50.0/24 via "198.18.$n.2"
    ip -n "client$n" route add default via 192.168.50.1
    ip -n "site$n" route add default via "198.18.$n.1" dev uplink0
    ip -n "site$n" route show default >"/run/wan$n"
    ip netns exec "isp$n" python3 -c '
import socket,sys
with socket.socket() as listener:
    listener.bind(("198.19.0.1",8080))
    listener.listen(2)
    while True:
        sock,addr=listener.accept()
        with sock:
            assert addr[0]=="192.168.50.2"
            sock.sendall(sys.argv[1].encode())
' "$n" </dev/null &
    for i in {1..30}; do
      if ip netns exec "isp$n" ss -H -lnt "sport = :8080" | grep . >/dev/null; then break; fi
      sleep .25
    done
  done
}

test_internet_fixture(){
  local n
  for n in 1 2; do
    ip -n "site$n" route show default >"/run/current$n"
    busybox cmp "/run/wan$n" "/run/current$n"
    ip -n "site$n" route get 198.19.0.1 from 192.168.50.2 iif lan0 | grep -F "via 198.18.$n.1 dev uplink0" >/dev/null
    ip netns exec "client$n" python3 -c '
import socket,sys
with socket.create_connection(("198.19.0.1",8080),timeout=3) as s:
    assert s.recv(1)==sys.argv[1].encode()
' "$n"
  done
  echo "PASS independent subscriber paths $1"
}
