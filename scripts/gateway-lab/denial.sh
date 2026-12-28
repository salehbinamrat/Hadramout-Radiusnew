# Only the disposable, unconnected gateway VM sources these probes. They count
# before the managed filter (-10), with no accept, reject or redirect verdict.
start_auth_probe() {
  on site1 nft -f - <<'NFT'
create table inet lab_auth
add chain inet lab_auth site_out { type filter hook output priority -30; }
add chain inet lab_auth site_in { type filter hook input priority -30; }
add rule inet lab_auth site_out ip saddr 10.91.1.3 ip daddr 10.91.1.2 udp dport 1812 counter
add rule inet lab_auth site_in ip daddr 10.91.1.3 udp sport 1812 counter
NFT
  on dell nft -f - <<'NFT'
create table inet lab_auth
add chain inet lab_auth dell_in { type filter hook input priority -30; }
add rule inet lab_auth dell_in ip daddr 10.91.1.2 udp dport 1812 counter
NFT
}

auth_counts() {
  # Site sends, arrivals at the protected host, replies back at the site.
  { on site1 nft -j list table inet lab_auth && on dell nft -j list table inet lab_auth; } |
    python3 -c '
import json, sys
rows = {}
for line in sys.stdin:
    for item in json.loads(line)["nftables"]:
        rule = item.get("rule")
        if not rule:
            continue
        chain = rule["chain"]
        if chain in rows:
            sys.exit(1)
        [counter] = [e["counter"] for e in rule["expr"] if "counter" in e]
        rows[chain] = counter["packets"]
print(rows["site_out"], rows["dell_in"], rows["site_in"])'
}

stop_auth_probe() {
  on site1 nft delete table inet lab_auth
  on dell nft delete table inet lab_auth
}

# A premature 3.2.7 summary is never a pass. Permit one new measurement only
# after independent packet evidence excludes delivery in both directions.
denial_result() {
  local rc=$1 report=$2 round=$3 counts=$4
  if [[ $round != 1 && $round != 2 ]]; then echo fail; return; fi
  if [[ "$counts" != "$((2*round)) 0 0" ||
        $(grep -c '^Sent Access-Request ' <<<"$report") != 2 ||
        $(grep -c '^Sent ' <<<"$report") != 2 ||
        $(grep -Ec '^[[:space:]]*Lost[[:space:]]*:' <<<"$report") != 1 ||
        $(grep -c '^Packet summary:' <<<"$report") != 1 ]] ||
     grep -q '^Received ' <<<"$report"; then
    echo fail
  elif [[ $rc == 1 ]] && grep -Eq '^[[:space:]]*Lost[[:space:]]*:[[:space:]]*1$' <<<"$report"; then
    echo pass
  elif [[ $rc == 0 && $round == 1 ]] &&
       grep -Eq '^[[:space:]]*Lost[[:space:]]*:[[:space:]]*0$' <<<"$report" &&
       grep -Eq '^[[:space:]]*Accepted[[:space:]]*:[[:space:]]*0$' <<<"$report" &&
       grep -Eq '^[[:space:]]*Rejected[[:space:]]*:[[:space:]]*0$' <<<"$report"; then
    echo incomplete
  else
    echo fail
  fi
}
