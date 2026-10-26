"""cloudflared quick tunnel: gives the local signaling port a public https URL, restarted if it dies.

HTTP/2 transport is forced: this network blocks QUIC (UDP 7844), which made the default mode unreliable.
"""
import asyncio
import os
import re
import subprocess
import sys

import aiohttp

URL_RE = re.compile(rb"https://[a-z0-9-]+\.trycloudflare\.com")


def find_cloudflared(app_dir):
    for p in (os.path.join(app_dir, "bin", "cloudflared.exe"),
              os.path.join(getattr(sys, "_MEIPASS", app_dir), "bin", "cloudflared.exe"),
              os.path.join(os.path.expanduser("~"), "Downloads", "cloudflared", "cloudflared.exe")):
        if os.path.isfile(p):
            return p
    return None


def _kill_with_parent(proc):
    """Windows job object with KILL_ON_JOB_CLOSE: when this app dies for any reason (crash, Task Manager, power
    off of the window) the OS closes the job and kills cloudflared with it, so no public tunnel is left behind."""
    import ctypes
    from ctypes import wintypes as wt

    class IO(ctypes.Structure):
        _fields_ = [(n, ctypes.c_ulonglong) for n in ("a", "b", "c", "d", "e", "f")]

    class BASIC(ctypes.Structure):
        _fields_ = [("PerProcessUserTimeLimit", ctypes.c_longlong), ("PerJobUserTimeLimit", ctypes.c_longlong),
                    ("LimitFlags", wt.DWORD), ("MinimumWorkingSetSize", ctypes.c_size_t),
                    ("MaximumWorkingSetSize", ctypes.c_size_t), ("ActiveProcessLimit", wt.DWORD),
                    ("Affinity", ctypes.c_size_t), ("PriorityClass", wt.DWORD), ("SchedulingClass", wt.DWORD)]

    class EXT(ctypes.Structure):
        _fields_ = [("Basic", BASIC), ("Io", IO), ("ProcessMemoryLimit", ctypes.c_size_t),
                    ("JobMemoryLimit", ctypes.c_size_t), ("PeakProcessMemoryUsed", ctypes.c_size_t),
                    ("PeakJobMemoryUsed", ctypes.c_size_t)]

    k = ctypes.windll.kernel32
    k.CreateJobObjectW.restype = wt.HANDLE
    job = k.CreateJobObjectW(None, None)
    info = EXT()
    info.Basic.LimitFlags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    k.SetInformationJobObject(wt.HANDLE(job), 9, ctypes.byref(info), ctypes.sizeof(info))
    popen = proc._transport.get_extra_info("subprocess")
    k.AssignProcessToJobObject(wt.HANDLE(job), wt.HANDLE(int(popen._handle)))
    return job  # keep the handle alive for the life of the app


class Tunnel:
    def __init__(self, exe, port, on_url):
        self.exe, self.port, self.on_url = exe, port, on_url
        self.proc = None
        self.url = None
        self._task = None
        self._stopping = False

    def start(self):
        self._stopping = False
        self._task = asyncio.create_task(self._run())

    async def _run(self):
        delay = 2
        while not self._stopping:
            self.url = None
            self.proc = await asyncio.create_subprocess_exec(
                self.exe, "tunnel", "--no-autoupdate", "--protocol", "http2", "--url", f"http://127.0.0.1:{self.port}",
                stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.PIPE,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            try:
                self._job = _kill_with_parent(self.proc)
            except Exception as e:  # not fatal: stop() still ends it on a normal exit
                print("could not bind tunnel to the app lifetime:", e)
            found, announcing = None, None
            async for line in self.proc.stderr:
                m = URL_RE.search(line)
                if m and not found:
                    found = m.group(0).decode()
                if found and not announcing and b"Registered tunnel connection" in line:
                    announcing = asyncio.create_task(self._announce_when_resolvable(found))
                    delay = 2
            if announcing:
                announcing.cancel()
            await self.proc.wait()
            if self._stopping:
                break
            self.on_url(None)  # tunnel died: say so, then try again
            await asyncio.sleep(delay)
            delay = min(delay * 2, 60)

    async def _announce_when_resolvable(self, url):
        """A fresh trycloudflare name takes a few seconds to exist in DNS. Handing it out earlier makes the other
        side's resolver cache "no such name" for minutes. So ask DNS-over-HTTPS (which does not touch the Windows
        cache) until the name resolves, then announce it."""
        host = url.split("//", 1)[1]
        try:
            async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=5)) as s:
                for _ in range(40):
                    try:
                        async with s.get("https://cloudflare-dns.com/dns-query", params={"name": host, "type": "A"},
                                         headers={"accept": "application/dns-json"}) as r:
                            j = await r.json(content_type=None)
                            if j.get("Status") == 0 and j.get("Answer"):
                                break
                    except (aiohttp.ClientError, asyncio.TimeoutError, ValueError):
                        pass
                    await asyncio.sleep(1)
        except asyncio.CancelledError:
            raise
        self.url = url
        self.on_url(url)

    async def stop(self):
        self._stopping = True
        if self.proc and self.proc.returncode is None:
            self.proc.terminate()
            try:
                await asyncio.wait_for(self.proc.wait(), 5)
            except asyncio.TimeoutError:
                self.proc.kill()
        if self._task:
            self._task.cancel()
        self.url = None
