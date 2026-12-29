# Guest fixture only. A second peer owns exactly the same service /32 on
# selection, never both peers at once. No configuration on a real gateway.
[[ -x /usr/bin/execlab && -d /var/lib/hub2/root && -f /lab/test ]] || exit 72

model_routes(){
  local h
  for h in site1 site2 site3 dell; do
    on "$h" ip -4 route show table main
    on "$h" ip -6 route show default
  done
}

prepare_standby(){
  primary=$(public hub1 wg0)
  site_original=$(on site1 wg show wg0 allowed-ips | awk -v key="$primary" '$1==key{for(i=2;i<=NF;i++)printf "%s%s",i==2?"":",",$i}')
  [[ ",$site_original," == *,10.91.1.2/32,* ]]
  original=$(on dell wg show hr1 allowed-ips | awk -v key="$primary" '$1==key{for(i=2;i<=NF;i++)printf "%s%s",i==2?"":",",$i}')
  [[ ",$original," == *,10.91.1.3/32,* ]]
  iface hub2 hrstandby 10.91.9.1 51920
  on hub2 ip link set hrstandby mtu 1340
  standby=$(public hub2 hrstandby)
  on hub2 python3 -B - <<'PY'
import sys,subprocess
sys.path.insert(0,'/lab')
import hr_gateway
rules=hr_gateway.firewall({'iface':'hrstandby','dell':'10.91.1.2'},
    {'id':'test-standby','nas':'10.91.1.3','ip':'10.91.1.3','api':8728,'coa':3799,'radius':True},True)
subprocess.run(['nft','-f','-'],input=rules,text=True,check=True)
PY
  peer hub2 hrstandby "$(public dell hr1)" 10.91.1.2 dell 51001
  peer hub2 hrstandby "$(public site1 wg0)" 10.91.1.3 site1 51821
  model_routes > /run/original-routes
}

standby_path(){
  local started=$EPOCHREALTIME
  on dell wg set hr1 peer "$standby" allowed-ips 10.91.1.3/32 endpoint lab-hub2:51920 persistent-keepalive 5
  on site1 wg set wg0 peer "$standby" allowed-ips 10.91.1.2/32 endpoint lab-hub2:51920 persistent-keepalive 5
  sleep 2
  radius_packet 1 auth Access-Accept guest-only
  radius_packet 1 auth Access-Reject incorrect
  radius_packet 1 acct Accounting-Response Interim-Update 120
  control_request 1 1 disconnect Disconnect-ACK
  control_request 1 2 disconnect Disconnect-NAK
  radius_packet 2 auth Access-Accept guest-only
  on hub2 wg show hrstandby transfer |awk '($2>0 && $3>0){n++} END{exit n!=2}'
  echo "PASS standby NAS verified via second gateway, guest interval $started $EPOCHREALTIME"
}

restore_path(){
  on dell wg set hr1 peer "$standby" remove peer "$primary" allowed-ips "$original"
  on site1 wg set wg0 peer "$standby" remove peer "$primary" allowed-ips "$site_original"
  model_routes > /run/final-routes
  busybox cmp /run/original-routes /run/final-routes
}
