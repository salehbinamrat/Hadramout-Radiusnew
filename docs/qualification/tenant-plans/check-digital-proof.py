# Optional offline verification of synthetic fixtures only (PyMuPDF, Pillow, zxing-cpp).
from pathlib import Path
import fitz, zxingcpp, re,sys
from PIL import Image
p=Path('docs/qualification/tenant-plans/evidence/pdf')
d=fitz.open(p/'draft-preview.pdf')
page=d[0]
pix=page.get_pixmap(colorspace=fitz.csGRAY,dpi=300)
im=Image.frombytes("L",(pix.width,pix.height),pix.samples)
texts=[v.text for v in zxingcpp.read_barcodes(im,formats=zxingcpp.BarcodeFormat.QRCode)]
exp=[str(i).zfill(10) for i in range(1,61)]
print('Decoded',len(texts),'of 60 QR')
assert sorted(texts)==[f'{s}:{s}' for s in exp]
for n in [21,36,45,56,60]:
 doc=fitz.open(p/f'sheet-{n}.pdf')
 page=doc[0]
 codes=[w for w in page.get_text('words') if re.fullmatch('[0-9]{10}',w[4])]
 assert len(codes)==n
 for i,c in enumerate(codes):
  rect=fitz.Rect(c[:4])
  assert page.search_for(c[4])==[rect]
  assert page.get_textbox(rect+(-0.1,-0.1,0.1,0.1)).strip()==c[4]
  assert not any(fitz.Rect(w[:4]).intersects(rect) for w in page.get_text('words') if w!=c)
 print('PASS search, selection, word bounds and no overlap',n)
print('PASS QRx60 decoded at 300 DPI from PDF by ZXing. No physical printer.')
