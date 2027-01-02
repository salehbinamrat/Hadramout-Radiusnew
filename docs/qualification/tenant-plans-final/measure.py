# Optional offline verification of synthetic fixtures only (PyMuPDF, Pillow, zxing-cpp).
from pathlib import Path
import fitz, zxingcpp, re
from PIL import Image
p=Path(__file__).parent/'evidence/pdf'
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
import json, hashlib
mm=25.4/72
def measures(rect):
 return [round(v*mm,4) for v in rect]
samples={}
for f in sorted(p.glob("*.pdf")):
 doc=fitz.open(f)
 entry=dict(sha256=hashlib.sha256(f.read_bytes()).hexdigest(),pages=len(doc),bytes=f.stat().st_size)
 samples[f.name]=entry
 for page in doc:
  assert abs(page.rect.width*mm-210)<.02 and abs(page.rect.height*mm-297)<.02
 if f.stem.startswith('sheet-'):
  page=doc[0]
  expected=int(f.stem.split('-')[1])
  rects=[fitz.Rect(row['bbox']) for row in page.get_image_info()]
  assert len(rects)==expected
  w,h,cols,m={21:(60,19,3,1),36:(50,19,4,5),45:(60,19,3,1),56:(50,20,4,5),60:(50,19,4,5)}[expected]
  for i,rect in enumerate(rects):
   # Simple layout centers columns on A4, fixes top inset, orders RTL.
   x=(210+cols*w)/2-w*(i%cols+1)
   y=m+h*(i//cols)
   assert all(abs(a-b)<.02 for a,b in zip(measures(rect),[x,y,x+w,y+h])),(i,measures(rect),x,y)
  entry.update(backgrounds_mm=[measures(r) for r in rects],code_bounds_mm=[
   measures(word[:4]) for word in page.get_text('words') if re.fullmatch('[0-9]{10}',word[4])])
 if f.stem in ('batch-1','batch-59','batch-60','batch-61','batch-500','part-two','batch-1000'):
  n=int(f.stem[6:]) if f.stem!='part-two' else 500
  counts=[sum(bool(re.fullmatch('[0-9]{10}',w[4])) for w in page.get_text('words')) for page in doc]
  assert len(counts)==(n+59)//60 and counts[-1]==(n-1)%60+1 and sum(counts)==n
  entry['cards_by_page']=counts
 if f.stem.startswith('qr-'):
  mode,length=f.stem[3:].rsplit('-',1)
  username='1'.zfill(int(length))
  secret='9000'.zfill(int(length)) if mode=='different' else username
  expected=username if mode=='username-only' else username+':'+secret
  assert len(doc)==1
  pix=doc[0].get_pixmap(colorspace=fitz.csGRAY,clip=fitz.Rect(0,0,595,125),dpi=300)
  image=Image.frombytes('L',(pix.width,pix.height),pix.samples)
  decoded=zxingcpp.read_barcodes(image,formats=zxingcpp.BarcodeFormat.QRCode)
  assert [v.text for v in decoded]==[expected],f.stem
  assert len(doc[0].search_for(username))==1
  entry.update(qr_match=True,login=mode,length=int(length))
  print('PASS QR payload and searchable code',mode,length)
 if f.stem=='serial-0030':
  assert '-0030' in doc[0].get_text() and 'Business500' in doc[0].get_text()
 doc.close()
(p.parent.parent/'PDF-LAYOUT-MEASUREMENTS.json').write_text(json.dumps(samples,indent=2)+'\n')
print('PASS all A4 pages, RTL original background coordinates within 0.02 mm, page split and selected serial 30')
