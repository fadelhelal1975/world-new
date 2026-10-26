"""Checks that remote input really lands: cursor position and typed text in an isolated tk window."""
import ctypes
import subprocess
import sys
import tkinter as tk

ctypes.windll.user32.SetProcessDPIAware()
sid = sys.argv[1]
root = tk.Tk()
root.geometry("320x70+40+40")
root.title("sawa input probe")
root.attributes("-topmost", True)
entry = tk.Entry(root, font=("Segoe UI", 16))
entry.pack(fill="x", padx=10, pady=10)
root.update()
entry.focus_force()

sw, sh = ctypes.windll.user32.GetSystemMetrics(0), ctypes.windll.user32.GetSystemMetrics(1)
ex = entry.winfo_rootx() + entry.winfo_width() // 2
ey = entry.winfo_rooty() + entry.winfo_height() // 2
subprocess.Popen(
    f"npx tsx src/ctl-input.ts {sid} {ex / sw} {ey / sh}",
    cwd=r"C:\Users\DELL\Desktop\persistlink\server", shell=True,
)


class P(ctypes.Structure):
    _fields_ = [("x", ctypes.c_long), ("y", ctypes.c_long)]


def report():
    p = P()
    ctypes.windll.user32.GetCursorPos(ctypes.byref(p))
    print(f"cursor=({p.x},{p.y}) expected=({sw // 2},{sh // 2})  typed={entry.get()!r}")
    ok_mouse = abs(p.x - ex) <= 2 and abs(p.y - ey) <= 2
    print("MOUSE", "PASS" if ok_mouse else "FAIL", "| KEYBOARD", "PASS" if entry.get() == "hell" else "FAIL")
    root.destroy()


root.after(9000, report)
root.mainloop()
