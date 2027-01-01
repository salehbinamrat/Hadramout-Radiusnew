"""Optional isolated PDF verification. Never persist generated codes or PDF pages."""
import json
import os
import sys

import fitz
import numpy
import zxingcpp

if os.environ.get("V24_DISPOSABLE_DB") != "yes" or os.environ.get("LAB_SCENARIO") != "scope":
    raise SystemExit("Requires disposable scope scenario")
expected = set(json.loads(sys.stdin.buffer.readline()))
doc = fitz.open(stream=sys.stdin.buffer.read(),filetype="pdf")
found = set()
for page in doc:
    # Rasterize the occupied region with a quiet margin, in printer coordinates.
    box = fitz.Rect(0,0, min(page.rect.width, 180*72/25.4), min(page.rect.height, 90*72/25.4))
    bitmap = page.get_pixmap(dpi=240, colorspace=fitz.csGRAY, clip=box)
    gray = numpy.frombuffer(bitmap.samples, dtype=numpy.uint8).reshape(bitmap.height,bitmap.width)
    for result in zxingcpp.read_barcodes(gray,formats=zxingcpp.BarcodeFormat.QRCode):
        if not result.valid:
            raise ValueError("invalid QR")
        if result.text in found or result.text not in expected:
            raise ValueError("duplicate or wrong QR payload")
        found.add(result.text)
if not expected or expected != found:
    raise ValueError(f"QR mismatch expected {len(expected)} decoded {len(found)}")
print("PASS R34",len(found),"QR codes decoded on",len(doc),"pages at 240 dpi")
