# Sourced by the isolated guest only. Test real RADIUS packets on the paths
# managed by hr_gateway. The PAP fixture is not the application's SQL policy.
[[ -x /usr/bin/execlab && -d /var/lib/hub2/root && -f /lab/test ]] || exit 72

radius_start() {
  local dir=/run/hr-radius n ip kind port
  install -d -m 0750 -g freerad "$dir"
  install -d -m 0700 -o freerad "$dir/records"
  touch "$dir/dictionary"
  cat >"$dir/radiusd.conf" <<'CONF'
libdir = /usr/lib/freeradius
proxy_requests = no
security {
  user = freerad
  group = freerad
  allow_core_dumps = no
  require_message_authenticator = yes
  reject_delay = 0
}
modules {
  always reject {
    rcode = reject
  }
  pap {
  }
  linelog receipt {
    filename = /run/hr-radius/records/events
    format = "%{Packet-Src-IP-Address} %{NAS-IP-Address} %{Acct-Session-Id} %{Acct-Status-Type} %{Acct-Input-Octets}"
  }
}
CONF
  # Independent secrets, discarded with the guest. Never pass them in argv.
  for n in 0 1 2; do
    ip="10.91.$n.3"
    if [[ $n == 0 ]]; then ip=127.0.0.1; fi
    openssl rand -hex 24 > "$dir/nas$n"
    chmod 600 "$dir/nas$n"
    cat >>"$dir/radiusd.conf" <<CONF
client nas$n {
  ipaddr = $ip
  secret = $(cat "$dir/nas$n")
  require_message_authenticator = yes
}
CONF
  done
  cat >>"$dir/radiusd.conf" <<'CONF'
server gateway_lab {
CONF
  for ip in 127.0.0.1 10.91.1.2 10.91.2.2; do
    for kind in auth acct; do
      port=1812
      if [[ $kind == acct ]]; then port=1813; fi
      cat >>"$dir/radiusd.conf" <<CONF
  listen {
    type = $kind
    ipaddr = $ip
    port = $port
  }
CONF
    done
  done
  cat >>"$dir/radiusd.conf" <<'CONF'
  authorize {
    if (&User-Name != "gateway-test" || &NAS-IP-Address != &Packet-Src-IP-Address) {
      reject
    }
    update control {
      Cleartext-Password := "guest-only"
    }
    pap
  }
  authenticate {
    Auth-Type PAP {
      pap
    }
  }
  accounting {
    receipt
  }
}
CONF
  chown root:freerad "$dir/radiusd.conf"
  chmod 640 "$dir/radiusd.conf"
  on dell freeradius -f -l stdout -d "$dir" >"$dir/log" 2>&1 </dev/null &
  local pid=$! i
  for ((i=0; i<60; i++)); do
    if grep -q 'Ready to process requests' "$dir/log"; then return; fi
    kill -0 "$pid" || break
    sleep 0.25
  done
  echo 'Radius fixture did not start' >&2
  return 1
}

radius_packet() {
  local n=$1 kind=$2 expected=$3 value=$4 octets=${5:-0}
  local src="10.91.$n.3" dst="10.91.$n.2" host="site$n" port=1812
  if [[ $n == 0 ]]; then src=127.0.0.1; dst=127.0.0.1; host=dell; fi
  if [[ $kind == acct ]]; then port=1813; fi
  local dir=/run/hr-radius result rc=0
  result=$({
    printf 'User-Name = "gateway-test"\nNAS-IP-Address = %s\nMessage-Authenticator = 0x00\n' "$src"
    if [[ $kind == acct ]]; then
      printf 'Acct-Session-Id = "shared-lab-id"\nAcct-Status-Type = %s\nAcct-Input-Octets = %s\n' "$value" "$octets"
    else
      printf 'User-Password = "%s"\n' "$value"
    fi
  } | on "$host" radclient -s -d "$dir" -S "$dir/nas$n" -r 1 -t 4 "$dst:$port" "$kind" 2>&1) || rc=$?
  if [[ $expected == timeout ]]; then
    if (( rc != 1 )) || ! grep -q '^Sent Access-Request ' <<<"$result" ||
       ! grep -Eq '^[[:space:]]*Lost[[:space:]]*:[[:space:]]*1$' <<<"$result" ||
       grep -q '^Received ' <<<"$result"; then
      echo "Expected one unanswered request on NAS $n" >&2
      return 1
    fi
    return 0
  fi
  # A timeout or a malformed reply must never count as an Access-Reject.
  if ! grep -q "^Received $expected " <<<"$result" ||
     { [[ $expected != Access-Reject ]] && ((rc != 0)); }; then
    echo "Missing $expected on NAS $n ($kind)" >&2
    return 1
  fi
}

radius_flow() {
  local n second
  second=$(public site2 wg0)
  radius_start
  echo "PASS FreeRADIUS started on the private endpoints"
  radius_packet 0 auth Access-Accept guest-only
  radius_packet 1 auth timeout guest-only
  echo "PASS local login and denial on the management-only gateway"
  request 1 apply "$first" 3 radius
  request 2 apply "$second" 3 radius
  for n in 1 2; do
    radius_packet "$n" auth Access-Accept guest-only
    radius_packet "$n" auth Access-Reject incorrect
    radius_packet "$n" acct Accounting-Response Start
    radius_packet "$n" acct Accounting-Response Interim-Update "$((n*100))"
  done
  echo 'PASS FreeRADIUS accepts and rejects, both tunnels carry accounting'
  # Isolate only the disposable first hub. The local service and second NAS
  # must still work without any application or gateway reconfiguration.
  on hub1 ip link set eth0 down
  radius_packet 1 auth timeout guest-only
  radius_packet 0 auth Access-Accept guest-only
  radius_packet 2 auth Access-Accept guest-only
  radius_packet 2 acct Accounting-Response Stop 270
  on hub1 ip link set eth0 up
  sleep 6
  radius_packet 1 auth Access-Accept guest-only
  radius_packet 1 acct Accounting-Response Stop 140
  # The same session id from two NAS must arrive under distinct source IPs.
  python3 - <<'PY'
from pathlib import Path
expected = [
    (1, 'Start', 0), (1, 'Interim-Update', 100),
    (2, 'Start', 0), (2, 'Interim-Update', 200),
    (2, 'Stop', 270), (1, 'Stop', 140)
]
events = Path('/run/hr-radius/records/events').read_text().splitlines()
assert events == [f'10.91.{i}.3 10.91.{i}.3 shared-lab-id {kind} {octets}'
                  for i,kind,octets in expected], 'Unexpected RADIUS source, session or event sequence'
PY
  request 1 apply "$first"
  request 2 apply "$second"
  radius_packet 1 auth timeout guest-only
  radius_packet 0 auth Access-Accept guest-only
  echo 'PASS FreeRADIUS on two WireGuard gateways, NAS identity, accounting and outage recovery'
}
