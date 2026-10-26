# sawa 2.2 (sawacod)

Renamed from PersistLink. Company: sawacod. Logo: brand/ (icons are generated from the emblem).

## What is new
- **Panic button** ("إنهاء الكل", Ctrl+Shift+X on desktop; button in the phone header): hangs up or rejects any call, says bye to the peer, stops sharing and the tunnel, releases injected keys, revokes temporary links, shows no summary. Backend op: `panic` (`app/backend.py`).
- **Temporary support links**: `POST /api/link` (account token + PL1 code) -> `https://<hub>/s/<token>`; valid 1 hour, one use, kept in hub memory only. The page never shows the code and previews do not consume it; the app redeems with `POST /api/link/<token>`. `POST /api/link/revoke` kills all of an account's links (panic and "stop sharing" call it). Deep link: `sawa://support/<token>`.
- **Test my device** (`app/ui/preflight.js`, settings): mic (3 s recording played back), speaker (you confirm), camera, server latency. Failures become short Arabic lessons with Windows/Android steps. Last report is saved in localStorage (`pl_devtest`) and included in the diagnostics report.
- **Adaptive quality** (`app/ui/quality.js`): host reads `getStats` every 2 s (loss, RTT, encoder limit reason) and moves between high/medium/low (8000/3000/1000 kbps, 30/24/15 fps, scale 1/1.5/2.5). Steps down after ~4 s of bad network, up after ~16 s of clean network. Colored pill in the session bar. Screen sharing only (the phone sends camera/mic, not a screen).

## Tests
`python tools/run_all_tests.py` (hub 47, client 19, UI wiring, desktop journey 15, mobile journey 10), `node app/tests/test_quality.js`, `node app/tests/test_preflight.js`.

## Not verified on real hardware
Panic and links on a real phone; the device test with a real mic/camera/speaker (jsdom has none); adaptive quality under a really degraded network; the APK.

## Kept on purpose
Android package id `com.persistlink.app`, origin `app.persistlink.local`, keystore name, wire codes `PL1`/`PLH1`/`PLA1`. Changing them would make the phone treat sawa as a new app and lose the account. `persistlink://` links still open the app.
