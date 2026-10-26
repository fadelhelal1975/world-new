"""Keyboard injection through SendInput.

pyautogui's keyboard calls produced no input on this machine (Windows 11 26300), and VK codes depend on the
active layout (Arabic here), so printable characters go as Unicode packets (layout independent) and
everything else (Enter, arrows, F-keys, modifiers, shortcuts) goes as VK + scan code.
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


UP, EXT, UNICODE = 0x2, 0x1, 0x4

# JS KeyboardEvent.key -> (VK, extended)
SPECIAL = {
    "Enter": (0x0D, False), "Backspace": (0x08, False), "Tab": (0x09, False), "Escape": (0x1B, False),
    "Delete": (0x2E, True), "Insert": (0x2D, True), "Home": (0x24, True), "End": (0x23, True),
    "PageUp": (0x21, True), "PageDown": (0x22, True),
    "ArrowLeft": (0x25, True), "ArrowUp": (0x26, True), "ArrowRight": (0x27, True), "ArrowDown": (0x28, True),
    "Control": (0x11, False), "Shift": (0x10, False), "Alt": (0x12, False), "Meta": (0x5B, True),
    "CapsLock": (0x14, False),
}
for _n in range(1, 13):
    SPECIAL[f"F{_n}"] = (0x6F + _n, False)

_held = {}  # key name -> (vk, ext) for keys currently down, so a dropped link can't leave them stuck
_MODS = {"Control", "Alt", "Meta"}


def _send(inp):
    _u.SendInput(1, ctypes.byref(inp), ctypes.sizeof(_INP))


def _vk(vk, ext, up):
    flags = (UP if up else 0) | (EXT if ext else 0)
    _send(_INP(1, _U(ki=_KI(vk, _u.MapVirtualKeyW(vk, 0), flags, 0, None))))


def _char(ch):
    for up in (False, True):
        _send(_INP(1, _U(ki=_KI(0, ord(ch), UNICODE | (UP if up else 0), 0, None))))


def _vk_for_char(ch):
    c = ch.upper()
    if "A" <= c <= "Z" or "0" <= c <= "9":
        return ord(c)
    r = _u.VkKeyScanW(ord(ch))  # punctuation: layout dependent, best effort
    return r & 0xFF if r != -1 else None


def key_event(key, down):
    if key in SPECIAL:
        vk, ext = SPECIAL[key]
        if down:
            _held[key] = (vk, ext)
        else:
            _held.pop(key, None)
        _vk(vk, ext, not down)
        return
    if len(key) != 1:
        return
    if any(m in _held for m in _MODS):  # shortcut: must be a real key press so Ctrl+C etc. work
        vk = _vk_for_char(key)
        if vk is not None:
            _vk(vk, False, not down)
        return
    if down:
        _char(key)  # Unicode packet: one tap on key-down, key-up is ignored


def release_all():
    for vk, ext in list(_held.values()):
        _vk(vk, ext, True)
    _held.clear()
