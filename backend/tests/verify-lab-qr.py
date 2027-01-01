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
samples = {}
for page in doc:
    # Rasterize the occupied region with a quiet margin, in printer coordinates.
    box = fitz.Rect(0,0, min(page.rect.width, 180*72/25.4), min(page.rect.height, 90*72/25.4))
    bitmap = page.get_pixmap(dpi=240, colorspace=fitz.csGRAY, clip=box)
    gray = numpy.frombuffer(bitmap.samples, dtype=numpy.uint8).reshape(bitmap.height,bitmap.width)
    # p0-scope's A4 fixture: 2 x 3 cards, 80 x 22 mm, 2 mm gutter.
    # Compare each rendered label to the same position on page 1. Only the
    # usageScope rectangle is eligible for visual inspection, never the QR or code.
    for x in (25, 107):
        for y in (16, 40, 64):
            region = gray[round(y*240/25.4):round((y+8)*240/25.4),
                          round(x*240/25.4):round((x+56)*240/25.4)]
            if numpy.count_nonzero(region < 150) < 100 or not numpy.array_equal(
                samples.setdefault((x,y),region.copy()), region
            ):
                raise ValueError("missing or inconsistent printed scope")
            if (region[:, :2] < 150).any() or (region[:, -2:] < 150).any():
                raise ValueError("printed scope touches clipping boundary")
    for result in zxingcpp.read_barcodes(gray,formats=zxingcpp.BarcodeFormat.QRCode):
        if not result.valid:
            raise ValueError("invalid QR")
        if result.text in found or result.text not in expected:
            raise ValueError("duplicate or wrong QR payload")
        found.add(result.text)
if not expected or expected != found:
    raise ValueError(f"QR mismatch expected {len(expected)} decoded {len(found)}")
print("PASS R34",len(found),"QR codes decoded on",len(doc),"pages at 240 dpi")
print("PASS R34",len(samples)*len(doc),"rendered scope labels compared by position")
if os.getenv("LAB_SCOPE_LABELS") == "yes":
    from pathlib import Path
    # Only in the guarded synthetic fixture, with exactly six expected labels.
    if len(samples) != 6 or len(found) != 504:
        raise ValueError("unexpected scope fixture")
    with (Path(os.environ["LAB_TMPDIR"])/"scope-labels.png").open("xb") as out:
        pixels = numpy.vstack([a[:74,:528] for a in samples.values()])
        out.write(fitz.Pixmap(fitz.csGRAY,pixels.shape[1],pixels.shape[0],pixels.tobytes(),False).tobytes("png"))
