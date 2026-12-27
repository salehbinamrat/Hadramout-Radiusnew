"""Build an offline review index from documentation, the source manifest and the TS inventory.
Run node frontend/scripts/production-inventory.mjs | python3 scripts/reference-catalog.py
URLs are references, never fetched or executed.
"""
import csv
import json
import re
import subprocess
import sys
from collections import defaultdict
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

ROOT = Path(__file__).resolve().parents[1]
BASE = ROOT / 'docs/phase53'


def rows(path):
    with path.open(encoding='utf-8-sig') as stream:
        return list(csv.reader(stream))[1:]


def write(name, header, values):
    with (BASE / name).open('w', encoding='utf-8-sig', newline='') as stream:
        writer = csv.writer(stream, lineterminator='\n')
        writer.writerow(header)
        for row in values:
            writer.writerow(["'" + str(x) if re.match(r'^\s*[=+@-]', str(x)) else x for x in row])


def public_url(raw):
    raw = raw.strip().rstrip('.,;،؛:|\\')
    try:
        u = urlsplit(raw)
        host = (u.hostname or '').lower()
        if u.scheme not in ('https', 'http') or not re.fullmatch('[a-z0-9.-]+[.][a-z]+', host):
            return None
        if u.username or u.password or u.port or host.endswith(('.invalid', '.test', '.local', '.example', '.internal', '.lan')):
            return None
        if re.search(r'(^|[.])example[.](com|net|org)$', host) or any(x in raw for x in ('{', '}', '$', '*', '…')):
            return None
        if host in {'abc123.ngrok-free.app', 'xxxx.ngrok-free.app', 'billing.domain.com', 'billing.isp-provider.com',
                    'billing.yourdomain.com', 'your-domain.com', 'yourdomain.com', 'domain-anda.com', 'payment.link',
                    'radius.salfa.my.id', 'server.salfa.my.id', 'api.salfanet.com', 'www.msftconnecttest.com',
                    'connectivitycheck.gstatic.com', 'static.cloudflareinsights.com', 'cloudflareinsights.com'}:
            return None
        if re.search(r'/(token|login|invite|reset|password|hooks?)/', u.path, re.I):
            return None
        # Queries, fragments, local addresses and account-specific links are never copied.
        return urlunsplit((u.scheme, host, u.path or '/', '', ''))
    except ValueError:
        return None


def sources():
    origins, ids = defaultdict(set), defaultdict(set)
    old = 'docs/reference-v24.0.2/reference-register.csv'
    for row in rows(ROOT / old):
        url = public_url(row[3])
        if url:
            origins[url].add(old)
            ids[url].add(row[0])
    files = subprocess.check_output(['git', 'ls-files', '-z', '*.md', 'docs/*.json', 'docs/*.csv', 'docs/*.txt'], cwd=ROOT).decode().split('\0')
    for file in sorted(files):
        if not file or file == old or file.startswith('docs/phase53/'):
            continue
        for line in (ROOT / file).read_text(encoding='utf-8-sig', errors='replace').splitlines():
            for raw in re.findall(r'''https?://[^\s\[\]()<>"'`|،]+''', line):
                url = public_url(raw)
                if not url:
                    continue
                origins[url].add(file)
                if file == 'docs/SYSTEM-REFERENCES-AR.md':
                    code = re.search(r'\[([A-Z]+[0-9]+) ·', line)
                    if code:
                        ids[url].add(code[1])
    verified = {}
    for key, _, _, raw, _, _, sha in rows(BASE / 'sources.csv'):
        url = public_url(raw)
        assert url and re.fullmatch('[0-9a-f]{64}', sha) and key not in verified.values()
        verified[url] = key
        ids[url].add(key)
        origins[url].add('docs/phase53/sources.csv')
    write('index.csv', ['الرموز', 'النطاق', 'الرابط الأساسي', 'حالة هذه الجولة', 'الوثائق'],
          [(' '.join(sorted(ids[url])), urlsplit(url).hostname, url,
            'تم حفظ البصمة' if url in verified else 'تاريخ المشروع' if 'github.com/salehbinamrat/' in url.lower()
            else 'تعذر الوصول في المختبر' if urlsplit(url).hostname in {'www.rfc-editor.org','help.mikrotik.com'} else 'رابط سابق', ' | '.join(sorted(origins[url]))) for url in sorted(origins)])
    return set(verified.values())


# Classification by source path gives a review checklist, never a test result.
AREAS = [
    ('ستارلينك', 'starlink', 'SL-DEVICE SL-PROTO SL-API'),
    ('الانتينات', 'antenna|airmax|airfiber', 'UBNT-MIB UBNT QUEUE'),
    ('السحابة والأنفاق', 'vpn|wireguard|cloud|tunnel|lightsail|[/-]wg[/-]', 'VPN CLOUD CLOUD-AWS MT-DICT'),
    ('الإشعارات', 'notification|push|whatsapp|telegram|smtp|email|notify|reminder|messag|notice|broadcast', 'PUSH-LIB PUSH-SPEC FCM APP SMTP TG WA QUEUE'),
    ('القوالب والطباعة', 'template|design|/print|print-|pdf|receipt-printer', 'PDF MDN-PRINT WCAG'),
    ('الكروت والموزعون', 'voucher|hotspot|agent|reseller', 'FR-SQL FR-MT QUEUE PRISMA'),
    ('الباقات', 'profile|package|upgrade|rate-limit|bandwidth|addon', 'FR-MT PRISMA MT-DICT'),
    ('المحاسبة والفصل', 'radius|radacct|session|coa[./-]|radcheck', 'FR-SQL FR-ACCT FR-UNIQUE FR-REST FR-CLIENT MT-DICT'),
    ('الموجّهات', 'mikrotik|router|/nas[./-]', 'FR-CLIENT FR-MT MT-DICT ROUTER-API'),
    ('المالية', 'invoice|payment|deposit|collect|settle|ledger|finance|keuangan|gateway|expense|revenue|cash|billing|topup|transaction|wallet|renew|laporan|commission|debt', 'MARIA PRISMA MONEY QUEUE'),
    ('المشتركون والحسابات', 'pppoe|user|subscriber|customer|role|permission|technician|auth|login|account|staff', 'PRISMA FR-CLIENT WAI'),
    ('الشبكات والمواقع', 'network|device|map|snmp|olt|odp|area|station', 'ROUTER-API UBNT-MIB'),
    ('الجدولة والتشغيل', 'cron|task|job|worker|backup|update|queue|scheduler|log|health', 'QUEUE MARIA PRISMA'),
    ('بقية الوحدات', '.*', 'PRISMA WAI WCAG'),
]


def checklist(inventory, verified):
    table = []
    def add(kind, path, action, file):
        area, _, references = next(item for item in AREAS if re.search(item[1], file.lower()))
        assert set(references.split()) <= verified
        table.append((area, kind, path, action, references, file))
    for row in inventory['pages']:
        add('صفحة', row['path'], ' / '.join(str(row[k]) for k in ('onClick', 'onChange', 'onSubmit')), row['file'])
    for row in inventory['routes']:
        for method in row['methods']:
            add('HTTP', row['path'], method, row['file'])
    for file in inventory['mobile']:
        add('Dart', file, '', file)
    write('checklist.csv', ['المجال المقترح', 'النوع', 'المسار', 'الطريقة أو نقر / تغيير / إرسال', 'مراجع للمراجعة', 'الملف'], table)


if __name__ == '__main__':
    checklist(json.load(sys.stdin), sources())
