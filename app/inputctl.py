"""Mouse and keyboard injection with SendInput (no pyautogui).

Keyboard: printable characters go as Unicode packets, so they arrive exactly as typed on the controller whatever
the host's layout is (the host here uses Arabic). Enter, arrows, F-keys, modifiers and shortcuts go as VK codes.
Mouse: absolute coordinates normalised to the primary monitor, which is the monitor that is shared.
"""
import ctypes
import ctypes.wintypes as wt

_u = ctypes.windll.user32
_PUL = ctypes.POINTER(ctypes.c_ulong)


class _KI(ctypes.Structure):
    _fields_ = [("wVk", wt.WORD), ("wScan", wt.WORD), ("dwFlags", wt.DWORD), ("time", wt.DWORD), ("dwExtraInfo", _PUL)]


class _MI(ctypes.Structure):
    _fields_ = [("dx", wt.LONG), ("dy", wt.LONG), ("mouseData", wt.DWORD), ("dwFlags", wt.DWORD),
                ("time", wt.DWORD), ("dwExtraInfo", _PUL)]


class _U(ctypes.Union):
    _fields_ = [("ki", _KI), ("mi", _MI)]


class _INP(ctypes.Structure):
    _fields_ = [("type", wt.DWORD), ("u", _U)]


K_UP, K_EXT, K_UNICODE = 0x2, 0x1, 0x4
M_MOVE, M_ABS, M_WHEEL, M_HWHEEL = 0x0001, 0x8000, 0x0800, 0x1000
M_BUTTONS = {0: (0x0002, 0x0004), 1: (0x0020, 0x0040), 2: (0x0008, 0x0010)}  # left, middle, right

SPECIAL = {  # JS KeyboardEvent.key -> (VK, extended)
    "Enter": (0x0D, False), "Backspace": (0x08, False), "Tab": (0x09, False), "Escape": (0x1B, False),
    "Delete": (0x2E, True), "Insert": (0x2D, True), "Home": (0x24, True), "End": (0x23, True),
    "PageUp": (0x21, True), "PageDown": (0x22, True),
    "ArrowLeft": (0x25, True), "ArrowUp": (0x26, True), "ArrowRight": (0x27, True), "ArrowDown": (0x28, True),
    "Control": (0x11, False), "Shift": (0x10, False), "Alt": (0x12, False), "Meta": (0x5B, True),
    "CapsLock": (0x14, False), "ContextMenu": (0x5D, True), "PrintScreen": (0x2C, True),
}
for _n in range(1, 13):
    SPECIAL[f"F{_n}"] = (0x6F + _n, False)
_MODS = {"Control", "Alt", "Meta"}
VK_MEDIA = {"volup": 0xAF, "voldown": 0xAE, "mute": 0xAD, "playpause": 0xB3, "next": 0xB0, "prev": 0xB1, "stop": 0xB2}
# Power commands the phone remote may send. Deliberately no shutdown/restart: a wrong tap must not cost unsaved work.
SYS_COMMANDS = {
    "lock": ["rundll32.exe", "user32.dll,LockWorkStation"],
    "sleep": ["rundll32.exe", "powrprof.dll,SetSuspendState", "0,1,0"],
}


class Injector:
    def __init__(self):
        self.held = {}  # keys currently down, released if the controller goes away
        self._temp = {}  # key -> modifiers pressed only for that key (the event carried a modifier flag)
        self._wheel = {"v": 0.0, "h": 0.0}  # fractional scroll (touch swipes) is collected until it makes a full notch
        self.run_sys = self._run_sys  # replaceable in tests so they never lock or suspend the machine

    @staticmethod
    def _send(inp):
        _u.SendInput(1, ctypes.byref(inp), ctypes.sizeof(_INP))

    def _mouse(self, flags, x=0, y=0, data=0):
        self._send(_INP(0, _U(mi=_MI(x, y, data & 0xFFFFFFFF, flags, 0, None))))

    def _vk(self, vk, ext, up):
        flags = (K_UP if up else 0) | (K_EXT if ext else 0)
        self._send(_INP(1, _U(ki=_KI(vk, _u.MapVirtualKeyW(vk, 0), flags, 0, None))))

    def _char(self, ch):
        for up in (False, True):
            self._send(_INP(1, _U(ki=_KI(0, ord(ch), K_UNICODE | (K_UP if up else 0), 0, None))))

    def apply(self, p):
        k = p.get("k")
        if k == "mouse":
            x = max(0, min(65535, int(float(p.get("x", 0)) * 65535)))
            y = max(0, min(65535, int(float(p.get("y", 0)) * 65535)))
            t = p.get("type")
            if t == "move":
                self._mouse(M_MOVE | M_ABS, x, y)
            elif t in ("down", "up"):
                down_flag, up_flag = M_BUTTONS.get(int(p.get("button", 0)), M_BUTTONS[0])
                self._mouse(M_MOVE | M_ABS, x, y)
                self._mouse(down_flag if t == "down" else up_flag)
            elif t == "rel":  # touchpad: move the pointer by an offset from where it is now
                dx, dy = int(round(float(p.get("dx", 0)))), int(round(float(p.get("dy", 0))))
                dx, dy = max(-3000, min(3000, dx)), max(-3000, min(3000, dy))
                if dx or dy:
                    self._mouse(M_MOVE, dx, dy)
            elif t in ("bdown", "bup", "click"):  # button at the current pointer position (no move)
                down_flag, up_flag = M_BUTTONS.get(int(p.get("button", 0)), M_BUTTONS[0])
                if t in ("bdown", "click"):
                    self._mouse(down_flag)
                if t in ("bup", "click"):
                    self._mouse(up_flag)
            elif t == "wheel":
                # Many programs ignore wheel deltas smaller than one notch (120), so small phone swipes are summed first.
                for axis, flag, amount in (("v", M_WHEEL, -float(p.get("dy", 0)) * 120), ("h", M_HWHEEL, float(p.get("dx", 0)) * 120)):
                    if amount:
                        self._wheel[axis] += amount
                        notches = int(self._wheel[axis] / 120)
                        if notches:
                            self._mouse(flag, data=notches * 120)
                            self._wheel[axis] -= notches * 120
        elif k == "key":
            self.key(str(p.get("key", "")), bool(p.get("down")), p)
        elif k == "media":
            vk = VK_MEDIA.get(str(p.get("key", "")))
            if vk:
                self._vk(vk, True, False)
                self._vk(vk, True, True)
        elif k == "sys":
            if p.get("cmd") in SYS_COMMANDS:
                self.run_sys(p["cmd"])

    @staticmethod
    def _run_sys(cmd):
        import subprocess
        subprocess.Popen(SYS_COMMANDS[cmd], creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))

    def key(self, key, down, p=None):
        p = p or {}
        if key in SPECIAL:
            vk, ext = SPECIAL[key]
            if down:
                self.held[key] = (vk, ext)
            else:
                self.held.pop(key, None)
            self._vk(vk, ext, not down)
            return
        if len(key) != 1:
            return
        # Modifier flags travel inside the key event (on-screen keyboards and some tools never send a separate
        # Control keydown). AltGr (Ctrl+Alt on Windows) produces plain characters, so those flags are ignored.
        flags = [] if p.get("altgr") else [m for m, f in (("Control", "ctrl"), ("Alt", "alt"), ("Meta", "meta")) if p.get(f)]
        extra = [m for m in flags if m not in self.held]
        if flags or any(m in self.held for m in _MODS):  # shortcut: must be a real key so Ctrl+C etc. work on any layout
            c = key.upper()
            if "A" <= c <= "Z" or "0" <= c <= "9":
                vk = ord(c)
            else:
                r = _u.VkKeyScanW(ord(key))
                vk = r & 0xFF if r != -1 else None
            if vk is None:
                return
            if down:
                for m in extra:
                    self._vk(*SPECIAL[m], False)
                self._temp[key] = extra
                self._vk(vk, False, False)
            else:
                self._vk(vk, False, True)
                for m in self._temp.pop(key, []):
                    self._vk(*SPECIAL[m], True)
            return
        if down:
            self._char(key)  # Unicode packet: one tap on key-down, key-up ignored

    def release_all(self):
        for vk, ext in list(self.held.values()):
            self._vk(vk, ext, True)
        self.held.clear()
