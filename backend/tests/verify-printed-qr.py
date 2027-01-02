"""Read one synthetic, ephemeral PDF from the loopback RADIUS lab only."""
import os
import sys
import fitz
from PIL import Image
import zxingcpp

assert os.environ.get("V24_DISPOSABLE_DB") == "yes"
assert os.environ.get("LAB_SCENARIO") == "plan-pressure"
expected = sys.stdin.buffer.readline(100).rstrip(b"\n")
assert 10 <= len(expected) <= 65
with fitz.open(stream=sys.stdin.buffer.read(5 * 1024 * 1024), filetype="pdf") as pdf:
    assert len(pdf) == 1
    raster = pdf[0].get_pixmap(dpi=300, colorspace=fitz.csGRAY)
    image = Image.frombytes("L", (raster.width, raster.height), raster.samples)
    codes = zxingcpp.read_barcodes(image, formats=zxingcpp.BarcodeFormat.QRCode)
    assert len(codes) == 1
    assert codes[0].bytes == expected
