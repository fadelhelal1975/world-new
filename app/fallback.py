"""JPEG screen frames for when a direct WebRTC path cannot be made (no P2P route, no TURN).
They travel through the signaling relay, so quality and frame rate are deliberately modest."""
import base64
import io

import mss
from PIL import Image


class FrameGrabber:
    def __init__(self, max_w=1280, quality=55):
        self.max_w, self.quality = max_w, quality
        self._sct = None
        self._last = None

    def grab(self):
        """Returns (w, h, base64 jpeg) or None when the screen did not change."""
        if self._sct is None:
            self._sct = mss.MSS() if hasattr(mss, "MSS") else mss.mss()
        shot = self._sct.grab(self._sct.monitors[1])
        img = Image.frombuffer("RGB", shot.size, shot.bgra, "raw", "BGRX", 0, 1)
        if img.width > self.max_w:
            img = img.resize((self.max_w, round(img.height * self.max_w / img.width)), Image.BILINEAR)
        buf = io.BytesIO()
        img.save(buf, "JPEG", quality=self.quality)
        data = buf.getvalue()
        if data == self._last:
            return None
        self._last = data
        return img.width, img.height, base64.b64encode(data).decode()

    def reset(self):
        self._last = None
