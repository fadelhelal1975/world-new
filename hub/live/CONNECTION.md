# Local hub public connection

The stable HTTPS endpoint is https://sawa-hub.tailb71bf8.ts.net.
Tailscale Funnel forwards it to http://127.0.0.1:8791 with `tailscale funnel --bg`.
Windows Tailscale is configured for unattended operation and automatic startup.

The `sawa Hub Watchdog` scheduled task runs `tools/keep_hub_running.ps1` at user sign-in with ordinary user privileges.
It checks health every 10 seconds and starts the hub with the existing database and Firebase service account if port 8791 is free.
It adopts an already running healthy hub without interrupting it. It does not kill a process occupying the port.
Check `logs/hub-watch.out` and `logs/hub-watch.err` for a hub started by this task.

The PC and its internet connection must remain available. Power-off and sleep interrupt service.
After a reboot, sign in to Windows for the hub watchdog to resume. Tailscale itself runs unattended before sign-in.
Tailscale authentication expiry may require reauthentication; review the device's expiry in the Tailscale admin console.
Funnel is a beta feature and this setup does not guarantee continuous availability.

Do not delete the Tailscale machine or change its name or tailnet DNS suffix: that changes the public hostname.
Never package the Firebase service-account key with the app or in a deployment archive.

`app/config.json` and `android/src/assets/www/config.js` use the stable endpoint by default.
The shared Hub client migrates only the two previous deployment URLs (fridge-societies-existence-suitable and isolated-student-prizes-pointer on trycloudflare.com) to this same server.
The migration changes only the stored hub address; account credentials, contacts, encryption keys and conversation data remain untouched.
Existing phones need the updated `android/out/sawa.apk` installed over the existing app without uninstalling or clearing its data.
