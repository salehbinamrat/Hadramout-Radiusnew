# Sourced by the isolated guest only. Test real RADIUS packets on the paths
# managed by hr_gateway. The PAP fixture is not the application's SQL policy.
[[ -x /usr/bin/execlab && -d /var/lib/hub2/root && -f /lab/test ]] || exit 72
source /lab/denial.sh
source /lab/standby.sh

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
  local began=$EPOCHREALTIME
  local n=$1 kind=$2 expected=$3 value=$4 octets=${5:-0}
  local src="10.91.$n.3" dst="10.91.$n.2" host="site$n" port=1812
  if [[ $n == 0 ]]; then src=127.0.0.1; dst=127.0.0.1; host=dell; fi
  if [[ $kind == acct ]]; then port=1813; fi
  local dir=/run/hr-radius result rc=0
  # On radclient 3.2.7, -r 1 can terminate before polling for a response
  # when the clock ticks during send. Exercise that edge on loopback with
  # the one-second pacing option. A positive exchange still gets ONE send.
  local -a pacing=()
  if [[ $n == 0 && $expected == Access-Accept ]]; then pacing=(-n 1); fi
  local round counts decision
  if [[ $n == 1 && $kind == auth ]]; then start_auth_probe; fi
  for round in 1 2; do
    rc=0
    result=$({
      printf 'User-Name = "gateway-test"\nNAS-IP-Address = %s\nMessage-Authenticator = 0x00\n' "$src"
      if [[ $kind == acct ]]; then
        printf 'Acct-Session-Id = "shared-lab-id"\nAcct-Status-Type = %s\nAcct-Input-Octets = %s\n' "$value" "$octets"
      else
        printf 'User-Password = "%s"\n' "$value"
      fi
    } | on "$host" radclient -s -d "$dir" -S "$dir/nas$n" -r 2 -t 4 "${pacing[@]}" "$dst:$port" "$kind" 2>&1) || rc=$?
    if [[ $expected != timeout ]]; then
      echo "RADIUS sample $n $kind $expected $began $EPOCHREALTIME ${path_stage:-primary}"
      check_reply "$n" "$expected" "$result" "$rc"
      if [[ $n == 1 && $kind == auth ]]; then
        # A real positive exchange must exercise all three counters.
        counts=$(auth_counts)
        [[ $counts == '1 1 1' ]]
        stop_auth_probe
      fi
      return 0
    fi
    counts=$(auth_counts)
    decision=$(denial_result "$rc" "$result" "$round" "$counts")
    echo "RADIUS denial $decision round $round exit $rc packets $counts"
    case "$decision" in
      pass) echo "RADIUS expected-denial $n $began $EPOCHREALTIME ${path_stage:-primary}"
        stop_auth_probe; return 0 ;;
      incomplete)
        # Keep the first probes installed through the full final response
        # window. A late datagram fails; the next trial must still lose one.
        sleep 4
        [[ $(auth_counts) == '2 0 0' ]] || return 1 ;;
      *) return 1 ;;
    esac
  done
  return 1
}

check_reply() {
  local n=$1 expected=$2 result=$3 rc=$4
  # A retry on a successful path, malformed reply or empty exit 0 fails.
  if [[ $(grep -c '^Sent ' <<<"$result") != 1 ]] ||
     [[ $(grep -c "^Received $expected " <<<"$result") != 1 ]] ||
     ! grep -Eq '^[[:space:]]*Lost[[:space:]]*:[[:space:]]*0$' <<<"$result" ||
     { ((rc != 0)) && [[ $expected != Access-Reject && $expected != Disconnect-NAK ]]; }; then
    echo "Expected $expected on the first send to test NAS $n (client exit $rc)" >&2
    return 1
  fi
}

# Synthetic NAS, only on the private address of the isolated guest.
control_start() {
  local n=$1 dir="/run/hr-control-$1" service_ip="10.91.$1.3" source_ip="10.91.$1.2"
  install -d -m 0750 -g freerad "$dir"
  touch "$dir/dictionary"
  cat >"$dir/radiusd.conf" <<CONF
libdir = /usr/lib/freeradius
proxy_requests = no
security {
  user = freerad
  group = freerad
  allow_core_dumps = no
  reject_delay = 0
}
modules {
  always reject {
    rcode = reject
  }
  always ok {
    rcode = ok
  }
}
client central {
  ipaddr = $source_ip
  secret = $(cat "/run/hr-radius/nas$n")
}
listen {
  type = coa
  ipaddr = $service_ip
  port = 3799
  virtual_server = nas
}
server nas {
  recv-coa {
    if (&User-Name != "gateway-test" || &NAS-IP-Address != $service_ip || &Acct-Session-Id != "lab-session-$n") {
      reject
    }
    ok
  }
  send-coa {
    ok
  }
}
CONF
  chown root:freerad "$dir/radiusd.conf"
  chmod 640 "$dir/radiusd.conf"
  on "site$n" freeradius -f -l stdout -d "$dir" >"$dir/log" 2>&1 </dev/null &
  local pid=$! i
  for ((i=0; i<60; i++)); do
    if grep -q 'Ready to process requests' "$dir/log"; then return 0; fi
    kill -0 "$pid" || break
    sleep 0.25
  done
  echo "control start failed for fixture $n"
  return 1
}
control_request(){
  local n=$1 session=$2 kind=$3 expected=$4 dst="10.91.$1.3" response rc=0
  response=$(printf 'User-Name = "gateway-test"\nNAS-IP-Address = %s\nAcct-Session-Id = "lab-session-%s"\nMessage-Authenticator = 0x00\n' "$dst" "$session" | on dell radclient -s -r 2 -t 4 -d /run/hr-radius -S "/run/hr-radius/nas$n" "$dst:3799" "$kind" 2>&1) || rc=$?
  check_reply "$n" "$expected" "$response" "$rc"
  echo "PASS $expected from isolated test NAS $n session selector $session"
}

radius_flow() {
  local n second path_stage=control
  second=$(public site2 wg0)
  radius_start
  echo "PASS FreeRADIUS started on the private endpoints"
  radius_packet 0 auth Access-Accept guest-only
  radius_packet 1 auth timeout guest-only
  echo "PASS local login and denial on the management-only gateway"
  path_stage=primary
  request 1 apply "$first" 3 radius
  request 2 apply "$second" 3 radius
  for n in 1 2; do
    radius_packet "$n" auth Access-Accept guest-only
    radius_packet "$n" auth Access-Reject incorrect
    radius_packet "$n" acct Accounting-Response Start
    radius_packet "$n" acct Accounting-Response Interim-Update "$((n*100))"
  done
  echo 'PASS FreeRADIUS accepts and rejects, both tunnels carry accounting'
  # The control endpoints validate targeting and protocol responses only.
  # They do not emulate the termination of a real subscriber session.
  control_start 1
  control_start 2
  control_request 1 2 disconnect Disconnect-NAK
  control_request 2 1 disconnect Disconnect-NAK
  control_request 1 1 coa CoA-ACK
  control_request 1 1 disconnect Disconnect-ACK
  # Isolate only the disposable first hub. The local service and second NAS
  # must still work without any application or gateway reconfiguration.
  prepare_standby
  path_stage=outage
  on hub1 ip link set eth0 down
  test_internet_fixture outage
  radius_packet 1 auth timeout guest-only
  radius_packet 0 auth Access-Accept guest-only
  radius_packet 2 auth Access-Accept guest-only
  control_request 2 2 coa CoA-ACK
  radius_packet 2 acct Accounting-Response Stop 270
  path_stage=standby
  standby_path
  test_internet_fixture standby
  on hub1 ip link set eth0 up
  path_stage=restored
  restore_path
  sleep 6
  radius_packet 1 auth Access-Accept guest-only
  radius_packet 1 acct Accounting-Response Stop 140
  test_internet_fixture restored
  # The same session id from two NAS must arrive under distinct source IPs.
  python3 - <<'PY'
from pathlib import Path
expected = [
    (1, 'Start', 0), (1, 'Interim-Update', 100),
    (2, 'Start', 0), (2, 'Interim-Update', 200),
    (2, 'Stop', 270), (1, 'Interim-Update', 120), (1, 'Stop', 140)
]
events = Path('/run/hr-radius/records/events').read_text().splitlines()
assert events == [f'10.91.{i}.3 10.91.{i}.3 shared-lab-id {kind} {octets}'
                  for i,kind,octets in expected], 'Unexpected RADIUS source, session or event sequence'
PY
  path_stage=control
  request 1 apply "$first"
  request 2 apply "$second"
  radius_packet 1 auth timeout guest-only
  radius_packet 0 auth Access-Accept guest-only
  echo 'PASS FreeRADIUS on two WireGuard gateways, NAS identity, accounting and outage recovery'
}
