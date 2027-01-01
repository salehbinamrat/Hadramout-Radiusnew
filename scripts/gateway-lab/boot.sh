#!/bin/bash
[[ -f /.dockerenv && -f /agent.py && -f /fixture/hosts.sh ]] || exit 72
set -eu
mkdir -p /lab
cp /fixture/hosts.sh /lab/test
cp /fixture/radius.sh /lab/radius.sh
cp /fixture/independent.sh /lab/independent.sh
cp /fixture/standby.sh /lab/standby.sh
cp /fixture/denial.sh /lab/denial.sh
cp /agent.py /lab/hr_gateway.py
cp /managed.py /fixture/managed.sh /lab/
cp /fixture/init.sh /init
chmod +x /init
mkdir -p /var/lib /etc/wireguard
{ printf '%s\n' proc sys dev run var tmp usr usr/share; find usr/share/freeradius bin lib lib64 sbin usr/bin usr/sbin usr/lib usr/lib64 etc init lab -xdev \( -path 'etc/freeradius' -o -name 'qemu*' -o -name 'apt' -o -name 'dpkg' -o -name 'systemd' -o -name locales -o -name 'firmware' \) -prune -o -print 2>/dev/null; } |cpio --quiet -o -H newc >/tmp/guest-img
ls -lh /boot/vmlinuz-* /tmp/guest-img
exec timeout 350 qemu-system-x86_64 -m 2304 -smp 2 -accel tcg -cpu max -nodefaults -nographic -no-reboot -serial stdio -append "console=ttyS0 quiet panic=2 rdinit=/init" -kernel "$(ls /boot/vmlinuz-* |head -1)" -initrd /tmp/guest-img
