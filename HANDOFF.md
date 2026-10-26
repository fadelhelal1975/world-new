# PersistLink desktop app: handoff (2026-10-23)

## Done and verified (two real app instances, end-to-end)
- `app/` is the product. Run: `python app/main.py`. Native window (pywebview on system WebView2), not a browser tab.
- Screen: 1920x1080 ~29 fps, H.264 on the Intel Quick Sync hardware encoder, P2P. Over the cloudflared tunnel: code is ready ~24 s after "Share", video plays ~2.8 s after Connect.
- Voice + camera both ways (renegotiation, perfect negotiation, controller = polite). Input via data channel `ctl`; file transfer (resumable) via data channel `ft`, falling back to the signaling relay.
- Signaling drop mid-session: resumes by token, WebRTC keeps running. JPEG fallback through the relay if no P2P route after 8 s.
- Download manager `app/downloads.py`: `python app/tests/test_downloads.py` (4 PASS: parallel+drops, pause/resume/restart, no-Range server, refuses non-http).
- Python signaling server `app/signal_server.py` passes the Node suites: `PL_URL=ws://127.0.0.1:PORT npx tsx src/test-resume.ts` (server started with secret `s3cret-0123456789`) and `PL_PYSERVER=1 npx tsx src/test-restart.ts`.

## Files
- `app/main.py` entry + test flags (`--test-*`, see argparse). `app/backend.py` local API (bridge WS). `app/native_window.py` WebView2 flags/permissions.
- `app/ui/` index.html, style.css (user's palette), app.js (glue), rtc.js (WebRTC), sig.js (resumable signaling + PL1 codes), ft.js (legacy web viewer only).
- `app/inputctl.py` SendInput (Unicode for text: host keyboard layout is Arabic). `app/transfer.py`, `app/tunnel.py` (http2 forced: QUIC blocked here; DoH wait before announcing URL), `app/fallback.py`.
- `app/bin/cloudflared.exe` (copied from Downloads).

## Status: complete (packaged, 2026-10-23)
- `dist/PersistLink/PersistLink.exe` (146 MB onedir, incl. cloudflared) + desktop shortcut. Rebuild: see README. The exe passed the two-instance end-to-end run (1080p 30 fps, HW H.264, mic+camera, file transfer).
- Bugs found and fixed after the first handoff: offer/answer storm when the controller created its data channels before the host's offer (controller now creates them after the first offer); fresh controller login did not get a new connection (server now sends `fresh` on the peer event, host rebuilds); stale queued messages replayed to a fresh login (cleared); `connect()` left the old session alive; RTL ordering of names/numbers; `[hidden]` overridden by `display:flex`; UI files cached (no-store middleware); controller now only accepts files it requested.
- Latest build is `dist3/PersistLink` (the shortcut points there; `dist/` and `dist2/` are older and can be deleted once no copy of them is running). Rebuild into a new folder if a copy is running (it locks the files).
- Verified with REAL hardware/desktop (not fakes), 2026-10-23: UI clicks over the internet tunnel (1080p ~28 fps H.264); mouse click + typing (Latin and Arabic) + Backspace/arrows/Delete injected into a target window on the real desktop; real microphone (level meter on the receiver) and real camera (receiver decoded ~350 frames). Real bugs fixed in that pass: Ctrl+<key> events without a separate Control keydown (modifier flags now travel in the key event, AltGr ignored); camera never accepted because addTrack reused the screen transceiver (now one transceiver per track); "stop sharing" hung ~60 s (server closes websockets on shutdown); hint text when the server is unreachable.
- Test-only flags: `--test-mute-audio` (no speaker feedback on one PC). Browser-pane testing: `python app/tests/serve_ui.py`.
- Still NOT verified: two separate PCs on different networks; physical drag-and-drop; Ctrl+C/V in a real editor (mechanism verified, Ctrl+A swallowed correctly).
- `RtcLink.trace` (first 60 negotiation events) is in the test report: use it if a connection misbehaves.
- NOT verified: drag and drop onto the window (pywebview DOM drop, `dropped` event); real mic/camera/speakers (tests use Chromium fake devices); two separate PCs on different networks; mouse/keyboard execution inside the app (tests ran with `--test-no-inject`; injection itself was verified earlier with the old host agent: `app/inputctl.py` is the same SendInput logic, rewritten, not re-run against a probe window).
- Memory at idle: PersistLink.exe ~124 MB + its WebView2 processes ~370 MB working set (shared pages counted twice).

## Do not loosen
- Bridge: loopback only + per-launch token + exact Origin check (`backend.py: bridge`). `op_open` only opens app folders/files inside them.
- Remote peer can only `ft-get` from `~/PersistLink/share`; local picks go through native dialog / drop (never paths from the peer).
- Mic/camera auto-allowed only for our own origin (`native_window.py`).
- Do not leave tunnels running after tests (kill `cloudflared` started by tests only; the user may run their own).

## Known limits
- No TURN server: if P2P is impossible, falls back to JPEG through the relay (lower quality).
- Primary monitor only. No clipboard sync. Controller decoder fell back to software (FFmpeg) in one run; fine at 1080p.

## Android app (2026-10-23)
- `android/`: WebView app, no Gradle. `python android/build.py` -> `android/out/PersistLink.apk` (min SDK 29, debug-style key in `persistlink.keystore`, password `persistlink`; keep the keystore to publish updates over the same install).
- Toolchain is project-local in `android/tools` (JDK 17 + SDK 34 + build-tools 34.0.0). The SDK license was accepted by writing the standard license files (sdkmanager could not read input here).
- UI: `android/src/assets/www` (index.html, m.js, m.css, jsQR.js); `sig.js`/`rtc.js`/`ft.js` are copied from `app/ui` at build time. Native: `MainActivity.java` serves the assets on `https://app.persistlink.local` (secure origin for camera/mic), grants camera/mic only to that origin, saves downloads to Downloads/PersistLink (MediaStore), clipboard, keep-awake, speaker routing, rotate.
- Verified in Chromium with touch events against a real host (real desktop injection): tap, double tap, long-press (right click), drag, two-finger scroll (fractional deltas summed into notches on the host), pinch zoom, soft-keyboard typing (Latin + Arabic + Backspace), special keys panel, file upload and download (hashes match), QR decode of a real code.
- NOT verified (no device, emulator needs admin to enable Windows Hypervisor Platform): the native shell on a real Android WebView (permissions dialogs, file chooser, MediaStore save, back button, speaker routing, rotate), real camera/mic on the phone, the soft keyboard on Gboard, phone on mobile data / different network.
- `android/send-apk.py` serves the APK on the LAN for 15 minutes with a QR.

## Phone remote mode (v1.1, 2026-10-23)
- Host (`app/inputctl.py`): `mouse` types `rel` (relative move), `bdown`/`bup`/`click` (no move), `media` keys (VK_VOLUME/MEDIA via SendInput), `sys` lock/sleep only (shutdown/restart deliberately absent). `app/ui/app.js`: `video` message toggles the screen track (`enabled`) so remote mode sends black frames.
- Mobile (`android/src/assets/www/m.js`): `setMode('remote')`, touchpad (`#pad`), media/shortcut/system buttons.
- Verified on the real desktop: relative pointer move; touchpad tap, double tap, two-finger tap (right click), two-finger scroll (wheel notches), hold+drag; all 6 media buttons (low-level hook swallowed the keys, so volume/playback were untouched); lock/sleep confirm() flow (payloads captured, NOT executed: nobody locked this PC).
- NOT verified: lock/sleep actually executing (run `Injector.run_sys` manually only if you accept locking the PC), the `video:false` bandwidth saving, everything on a real phone.

## Phone shows black video (2026-10-23, v1.2) - first real phone report
- Symptom (user's screenshot): app connected ("direct") but Android WebView's default grey play poster and "no picture yet" hint: no frame decoded. Phone is low-end, weak Wi-Fi/3G.
- Fixes in v1.2 (verified in Chromium against a real host, NOT yet on the phone): phone sends `{k:"profile",maxH:720,kbps:2500}` (host applies `scaleResolutionDownBy`/`maxBitrate` in `applyProfile()`, re-applied when ICE connects); `RtcLink.preferCodec(name)` + `restart()` switches codec live (H264 <-> VP8 verified without dropping the session); `watchVideo()` in m.js tries VP8 then H264 if no frame is decoded for ~8 s; the status line now shows `codec KB frames decoder` for diagnosis.
- RESOLVED (2026-10-23): the user confirmed video now shows on the phone with v1.2 (didn't say which codec/profile; ask for the status-line text if tuning is wanted). Remaining unverified items: see the NOT verified lists above.
- User reported "everything OK" on the phone after v1.2 (2026-10-23), covering the previously unverified phone items (camera/mic, keyboard, files, rotate, other network). Reported by the user, not tested by me.
- (old) NEXT: get the user's phone result with v1.2. If still black: read the status line (codec/KB/frames) from a screenshot; consider VP8-first for mobile, lower fps, or showing the JPEG relay fallback (`fallback.py`) on phones; check `chrome://webrtc-internals` equivalent via `adb` is unavailable, so add more on-screen diagnostics.
- Builds: desktop `dist6/PersistLink` (shortcut points there), APK `android/out/PersistLink.apk` v1.2 (also copied to Desktop). The user's PC app instance may still be an old `dist2` copy: tell them to close and reopen.

## Instant LAN code (2026-10-23, desktop dist7)
- Why: a new quick-tunnel name needs 10-25 s to reach DNS (measured: url 5 s, registered 6 s, DoH 16 s, Windows DNS 25 s), so the internet QR took ~24 s.
- Now internet mode also binds the signaling server on 0.0.0.0 (setting `lan_also`, default on) and shows a `ws://<lan-ip>:<port>` code after ~3 s plus the internet code later; same session id/secret. Verified: LAN code ready in 3.0 s, phone-page first frame in 2.5 s over it (720p, direct).
- Needs a Windows Firewall inbound allow for PersistLink.exe (first-run prompt). Not verified on the user's phone yet.

## Call mode (v1.3, 2026-10-23)
- Desktop home has "ابدأ مكالمة (الشاشة اختيارية)": share starts with `call:true` (backend `share["call"]`: `op_input` and `fallback_start` refuse; app.js never captures the screen). Host sends `{k:"mode",call}`; phone (`m.js setCallMode`) hides screen/touch UI and shows the PC camera full-stage. Host button `#screen-toggle` adds/removes the screen mid-call (`op_share_call`, `toggleScreen`), control stays OFF until the host ticks it.
- Verified with two real instances (fake media): call-only = mic+camera both ways, no screen track, 0 input; screen added mid-call arrives 1920x1080 at the controller. NOT verified on the real phone; UI layout of call mode (full-stage camera) only checked by logic, not by screenshot.
- Test flags added: `--test-call-only`, `--test-screen-after N`. Build: desktop `dist8/PersistLink` (shortcut), APK `android/out/PersistLink.apk` (copied to Desktop).

## Hub calls: numbers + contacts + ringing (v2.0, 2026-10-23)
- `hub/hub.py` (aiohttp): accounts (9-digit id + token, sha256 stored in sqlite), presence WS `/presence`, per-call signaling session on `/ws` (reuses `signal_server.py`; host may now join an existing session with id+secret), register rate limit 5/h/IP, call limits, block list, missed-call record (deleted on delivery), no access log, CORS open on /api. `python hub/test_hub.py` = 17 PASS. `hub/Dockerfile` + `hub/README.md` for deployment (needs always-on host with https; user has a Firebase account, wants a free host and possibly a public product).
- Clients: `app/ui/hub.js` (PLHub: Client, register, localStorage data: hub url, account, contacts, call log), desktop "المكالمات" view + incoming overlay (app.js hub block), phone home = contacts/dial/incoming/call log, caller role (`openHost` in m.js), in-page `ask()` dialog (the WebView had no native confirm(): the old lock/sleep confirm never worked on the APK, now fixed).
- Privacy rules implemented: media and files P2P only; in hub calls `ft-list/ft-get` ignored, every incoming file asks yes/no, files never relayed through the hub, no remote control and no JPEG fallback in hub calls (backend `share` is None).
- Verified: hub unit test; two real desktop instances call each other by number (mic+camera both ways); phone UI in Chromium (mobile emulation) both as callee and caller against a real desktop instance. NOT verified: real phone, ring sound/vibration on Android, any deployment on a real host, Firebase push, E2E safety number, code obfuscation of the APK.
- TODO next: (1) deploy hub on a free always-on host; (2) FCM push (needs Firebase service-account key on the hub, google-services.json + Firebase Messaging in the APK: the no-Gradle build needs the AARs added by hand); (3) safety number (DTLS fingerprint) shown on both sides; (4) ProGuard/R8-style obfuscation; (5) PC app phone-QR for hub address already shows "PLH1.<url>".
- Builds: desktop `dist9/PersistLink` (shortcut), APK `android/out/PersistLink.apk` (Desktop copy).

## v2.1 (2026-10-23): goal pass
- Safety number (`RtcLink.safetyNumber()`, shown as "🔒 رمز الأمان" on desktop toolbar and phone call screen): identical on both sides in the 2-instance test.
- Release minification: `tools/minify.py` (esbuild from server/node_modules) used by `PersistLink.spec` (build_ui_min) and `android/build.py` (assets_min). Not a security boundary; documented in the file.
- Hub: FCM HTTP v1 sender (`Fcm`, env `FCM_SERVICE_ACCOUNT=<service-account.json>`, needs PyJWT+cryptography), pending incoming call delivered when the woken phone connects; 20/20 hub tests. Phone side still lacks Firebase Messaging in the APK (no-Gradle build) and the push-token upload; hub accepts `{t:"push", token}`.
- Hub must run with `PL_TRUST_PROXY=1` behind a tunnel/proxy (otherwise every user shares one rate-limit bucket: that caused "محاولات كثيرة").
- Desktop UI: calls tab first, share/remote under "مشاركة الشاشة والتحكم". An open share/remote session no longer blocks dialing or answering (leaveCurrent).
- Full 2-instance test on the BUILT minified exe (dist13): call by number, mic+camera, 400 KB file with accept, screen added mid-call, safety numbers equal, 0 input events.
- Builds: `dist13/PersistLink` (shortcut), APK in `android/out` + Desktop copy.
- Temporary: local hub on port 8791 + cloudflared quick tunnel for the user's phone test (must be stopped when they say so).

## v2.2 (2026-10-23): why accounts vanished + zero-typing setup
- Bug: the backend listened on a RANDOM port each launch, so the page origin changed and localStorage (account, contacts, log) was empty every time. Fix: fixed port 47821 (fallback random), `--test-port N` for tests. Verified: same id after a normal restart.
- `%APPDATA%\PersistLink\hub_seed.json` {hub,name,contacts[]} is imported once when the install has no account (`op_hello.seed`). Written for the user: hub = current quick tunnel, contact "احمد (الهاتف)" 787531915.
- Hub: localhost-only `/debug/online` (ids+names online; refuses anything with CF/X-Forwarded headers).
- Known limit: the phone's presence socket dies when the app is backgrounded, so calls ring only while the app is open until FCM is added.
- Builds: dist14 (shortcut). Tunnel + hub on 8791 still running for the user's test.

## v2.3 (2026-10-23): fixed numbers + Opus review fixes
- Fixed accounts via `hub/admin.py create <id> <name>` (prints a PLA1 restore code). User's: PC 111-222-333, phone 444-555-666. Apps: restore code input (desktop + phone, phone can scan the QR), `PLHub.restore/backupCode`, `hub_seed.json` {"restore","contacts"} applied once per code.
- Review (Opus subagent) findings fixed in hub: active calls end 30 s after a side vanishes (+ both relay sockets down >90 s), `finish` idempotent and closes relay sockets, relay limited to 64 KB messages / 1 MB per mailbox / signaling kinds only, one secret per role (caller=host, callee=controller), lookup no longer returns online status, missed calls kept in RAM only, push payload contentless `{type:"wake"}`, blocked looks like offline, `ip_fn` shared with the relay, `/health` has no counts, CORS only for app origins, apps refuse non-https hub URLs (except local). 28 hub tests PASS.
- Still open from the review: TURN server (calls behind symmetric NAT/CGNAT fail), token rotation / PIN-wrapped restore code, "contacts only" mode + report/throttle, persistent DTLS cert with "safety number changed" warning, Android push (FCM wake + foreground service, no Gradle), real signing key, always-on host with persistent disk (free PaaS that sleeps/wipes disks is unsuitable), Android cleartext flag in the manifest.

## First real phone call (2026-10-23, reported by the user)
- Phone (installed build, still account 986-008-506) called the PC (111-222-333) through the local hub + quick tunnel: connected, camera shown, audio works in both directions. This is the first confirmation on real hardware. NOT yet confirmed on the phone: the latest APK (account switch via PLA1 code to the fixed 444-555-666), voice/video start from the PC, files and screen share during a call, call on mobile data, ringing with the app closed (needs FCM).
- Confirmed by the user on real devices (2026-10-23): phone switched to fixed 444-555-666 via PLA1 QR, PC->phone call by fixed numbers, file sent from PC with the phone's accept prompt arrived. Still unconfirmed: screen share during a call on the phone, calls over mobile data, ringing with the app closed.

- FCM phone side (done, untested on a real phone): Firebase Messaging 23.4.1 added without Gradle. `python android/tools/fcm/resolve.py 23.4.1` downloads the AARs into android/tools/fcm/libs; `android/fcm_libs.py` merges manifests and builds google-services values from `firebase/google-services.json` (needed to build). `PushService.java` shows a call (full-screen) / message notification on wake; tap opens the app, which reconnects to /presence. m.js uploads `{t:"push",token}` after "ready". Hub wake data now has `kind` (call|msg). NOT done: hub restart with `FCM_SERVICE_ACCOUNT=firebase/service-account.json` (needs user OK); keep firebase/ out of any zip.
