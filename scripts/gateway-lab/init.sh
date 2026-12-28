#!/bin/bash
[[ $$ == 1 && -f /lab/test ]] || exit 72
set -Eeu
export PATH=/usr/local/sbin:/usr/sbin:/usr/bin:/sbin:/bin
mount -t devtmpfs none /dev
mount -t proc none /proc
mount -t sysfs none /sys
mount -t tmpfs none /run
mount -t tmpfs none /tmp
mount -t tmpfs none /var
mkdir -p /var/lib/hadramout-links /var/run /etc/wireguard
exec >/dev/console 2>&1 </dev/console
trap 'echo "FAILED at $LINENO"; sleep 1; busybox poweroff -f' ERR
echo "Debian kernel" "$(uname -a)"
modprobe wireguard
modprobe nf_tables
modprobe nft_ct
ip link add br0 type bridge
ip link set br0 up
for id in dell hub1 site1 hub2 site2 site3; do
 ip netns add $id
 ip netns exec $id ip link set lo up
 ip link add "eth-$id" type veth peer name eth0 netns "$id"
 ip link set "eth-$id" master br0 up
 ip netns exec $id ip link set eth0 up
 dir=/var/lib/$id
 mkdir -p "$dir"/{etc,root,tmp}
 chmod 700 "$dir/root"
 ip netns exec $id sysctl -w net.ipv4.ip_forward=1
done
i=10
for id in dell hub1 site1 hub2 site2 site3; do
 ip netns exec "$id" ip addr add "172.19.0.$i/24" dev eth0
 echo "172.19.0.$i lab-$id" >> /etc/hosts
 i=$((i+1))
done
cat > /usr/bin/execlab <<'BASH'
#!/bin/bash
id=$1; shift
exec ip netns exec "$id" unshare --mount --propagation private bash -c '
  dir=/var/lib/$0
  mount --bind "$dir/root" /var/lib/hadramout-links
  mount --bind "$dir/etc" /etc/wireguard
  mount --bind "$dir/tmp" /tmp
  exec "$@"
' "$id" "$@"
BASH
chmod +x /usr/bin/execlab
bash /lab/test
echo "END OF GUEST"
sleep 1
busybox poweroff -f
