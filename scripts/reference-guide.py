"""Build an offline Arabic index from public engineering records. No remote requests."""
import csv
import html
import json
import sys
from collections import Counter
from pathlib import Path
from urllib.parse import urlparse

base = Path(__file__).resolve().parents[1]
source = base / 'docs/qualification/combined-references.csv'
with source.open(encoding='utf-8-sig') as f:
    records = list(csv.DictReader(f))
groups = {'S':'المعايير المختارة', 'R':'السجل الأصلي', 'G':'قرارات المشروع',
          'C':'مسارات طلب RADIUS', 'L':'المراجع المستخرجة سابقًا'}
seen = {}
ids = set()
for r in records:
    if r['id'] in ids or r['group'] not in groups or not r['id'].startswith(r['group']):
        raise ValueError('Invalid or duplicate reference identifier')
    ids.add(r['id'])
    u = urlparse(r['url'])
    if u.scheme not in ('https','http') or not u.hostname or u.username or 'chatgpt.com' in u.hostname:
        raise ValueError('Private or invalid link')
    if r['same_as'] != seen.get(r['url'], ''):
        raise ValueError('Check duplicate mapping for ' + r['id'])
    seen.setdefault(r['url'], r['id'])
    if r['group'] != 'L' and r['phase'] not in map(str, range(53,61)):
        raise ValueError('Missing phase')
# The owner's primary classification is retained. Shared standards also appear
# under each phase that names them in the acceptance manifest.
links = {}
manifest = json.loads((source.parent / 'acceptance.json').read_text(encoding='utf-8'))
for check in manifest:
    for ref in check['references']:
        if ref not in ids:
            raise ValueError('Unknown acceptance reference ' + ref)
        links.setdefault(ref, []).append(check)
counts = Counter(r['group'] for r in records)
if any(counts[k] != n for k,n in {'S':25,'R':213,'G':8,'C':85}.items()) or counts['L'] < 675:
    raise ValueError('Reference group missing')
print(len(records), 'records,', len(seen), 'unique destinations')
if len(sys.argv) == 1:
    sys.exit()
esc = html.escape
output = ["""<!doctype html><html dir="rtl" lang="ar"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>حضرموت راديوس · دليل المراجع</title>
<style>
*{box-sizing:border-box}body{--bg:#eef4f5;--ink:#163348;--accent:#005e62;--line:#acbec4;--panel:white;margin:0;background:var(--bg);color:var(--ink);font:16px/1.75 Tahoma,Arial,sans-serif}
body.night{--bg:#091e2b;--ink:#e6f3fb;--accent:#81e0ca;--line:#4a6b7b;--panel:#122f40}
header,nav,main{margin:auto;width:min(1150px,94%)}header{padding:2rem 0 1rem}small,summary,a{color:var(--accent)}h1{margin:0;font-size:clamp(26px,4vw,44px)}nav{display:flex;flex-wrap:wrap;gap:8px;padding:12px 0;position:sticky;top:0;background:var(--bg);border-block:1px solid var(--line)}
input,select,button{font:inherit;min-height:44px;border:1px solid var(--line);border-radius:8px;background:var(--panel);color:inherit;padding:6px 10px;min-width:0}input{flex:1 1 240px}
article{padding:18px 0;display:grid;grid-template-columns:165px 1fr;gap:15px;border-bottom:1px solid var(--line);overflow-wrap:anywhere}
[hidden]{display:none}bdi{font-weight:bold}p{margin:6px 0}summary,button{cursor:pointer}details{font-size:14px}output{align-self:center}
:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
@media(max-width:680px){article{display:block}nav{position:static}select{flex:1}header{padding:1rem 0}}
</style><header><small>حضرموت راديوس · المراحل 53–60</small><h1>دليل المراجع الهندسية</h1>"""]
output.append(f'<p>{len(records)} إدخالًا، منها {len(seen)} وجهة فريدة. حُفظت روابط الاستخدام المتعدد مع إظهار التكرار. بقيت 53 إحالة خاصة خارج الدليل. الدليل للفهرسة ولا يثبت تحقق الوظيفة أو حداثة المحتوى.</p></header>')
output.append('<nav><input id="q" aria-label="بحث" placeholder="ابحث بالعنوان أو الموضوع أو الرمز"><select aria-label="المجموعة" id="group"><option value="">كل المجموعات</option>')
output.extend(f'<option value="{k}">{label} ({counts[k]})</option>' for k,label in groups.items())
output.append('</select><select id="phase" aria-label="المرحلة"><option value="">كل المراحل</option>')
output.extend(f'<option value="{n}">المرحلة {n}</option>' for n in range(53,61))
output.append('</select><button id="theme">تبديل المظهر</button><output id="total" aria-live="polite"></output></nav><main>')
for record in records:
    r = {k:esc(v) for k,v in record.items()}
    checks = links.get(record['id'], [])
    phases = sorted({r['phase']} | {str(check['phase']) for check in checks})
    phase = '، '.join('المرحلة ' + n for n in phases) if r['phase'] else 'الجرد السابق'
    trace = ''.join(
        f'<details><summary><bdi>{esc(c["id"])}</bdi> · {esc(c["title"])}</summary>'
        f'<p>{esc(c["acceptance"])}</p><bdi dir="ltr">{esc(c["test"])}</bdi>'
        f'<p>متطلب مفتوح — {esc(c["risk"])}</p></details>'
        for c in checks
    )
    same = ' · نفس الوجهة '+r['same_as'] if r['same_as'] else ''
    output.append(f"""<article data-group="{r['group']}" data-phase="{' '.join(phases)}">
    <small><bdi>{r['id']}</bdi> · {phase}<br>{groups[r['group']]}</small>
    <div><a rel="noopener noreferrer" target="_blank" href="{r['url']}"><bdi>{r['title']}</bdi> ↗</a>
    <p>{r['use']}{same}</p>{trace}<details><summary>الحدود والرابط</summary>{r['limits']}<div dir="ltr">{r['url']}</div></details></div></article>""")
output.append("""</main><script>
const $=id=>document.getElementById(id),rows=[...document.querySelectorAll('article')].map(el=>[el,el.textContent.toLowerCase()]);
function filter(){let n=0;for(const [el,s] of rows){
el.hidden=!!(($('phase').value&&!el.dataset.phase.split(' ').includes($('phase').value))||($('group').value&&el.dataset.group!==$('group').value)||!s.includes($('q').value.trim().toLowerCase()));
if(!el.hidden)n++;
}$('total').textContent=n+' نتيجة';}
document.querySelector('nav').oninput=filter;
$('theme').onclick=()=>document.body.classList.toggle('night');filter();
</script></html>""")
Path(sys.argv[1]).write_text(''.join(output), encoding='utf-8')
