"""Correct the name table of the bundled OFL static 700 instance, offline.
Run from the repository root using fontTools. No glyphs or metrics are edited.
The source font is from a9d07b2, also used for the original editor and apps.
"""
import hashlib
from io import BytesIO
from pathlib import Path
from fontTools.ttLib import TTFont

paths = [Path(root) / 'fonts/Cairo-Bold.ttf' for root in (
    'backend/public', 'frontend/public', 'frontend/src/app',
)]
source = paths[0].read_bytes()
assert all(path.read_bytes() == source for path in paths)
assert hashlib.sha256(source).hexdigest() == 'd0d15c1ea4718aae1458f6f441f531154717b75c336aa9263ae8b1a7990fe925'
font = TTFont(BytesIO(source), recalcTimestamp=False, recalcBBoxes=False)
assert font['OS/2'].usWeightClass == 700 and font['name'].getDebugName(6) == 'Cairo-Regular'
for record in font['name'].names:
    if record.nameID in (2, 3, 4, 6):
        record.string = record.toUnicode().replace('Regular', 'Bold').encode(record.getEncoding())
font['OS/2'].fsSelection = (font['OS/2'].fsSelection & ~64) | 32
font['head'].macStyle |= 1
target = BytesIO()
font.save(target)
new = TTFont(target)
prior = TTFont(BytesIO(source))
assert new['name'].getDebugName(6) == 'Cairo-Bold'
for tag in prior.reader.keys():
    if tag not in ('head', 'OS/2', 'name'):
        assert prior.reader[tag] == new.reader[tag], tag
for path in paths:
    path.write_bytes(target.getvalue())
