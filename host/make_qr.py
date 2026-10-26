"""Makes a QR code that opens the viewer and logs in (session id + secret travel in the URL fragment).

Usage: python make_qr.py <viewer-url> <session-id> <secret> <out.png>
"""
import sys
from urllib.parse import quote

import qrcode

url, sid, secret, out = sys.argv[1:5]
link = f"{url.rstrip('/')}/#s={quote(sid)}&k={quote(secret)}"
qrcode.make(link, box_size=10, border=4).save(out)
print("saved", out)
