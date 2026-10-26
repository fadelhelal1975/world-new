# Starts server + cloudflared quick tunnel + host agent, prints the public viewer URL.
# Ctrl+C (or closing this window) stops everything.
param([int]$Port = 8080, [switch]$ViewOnly)

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$cf = "C:\Users\DELL\Downloads\cloudflared\cloudflared.exe"
$logs = Join-Path $root "logs"
New-Item -ItemType Directory -Force $logs | Out-Null

$bytes = New-Object byte[] 18
[Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
$secret = [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')

$procs = @()
try {
    $env:PORT = "$Port"; $env:PAIR_SECRET = $secret
    $procs += Start-Process -PassThru -WindowStyle Hidden -FilePath "cmd.exe" `
        -ArgumentList "/c cd /d `"$root\server`" && npx tsx src/index.ts" `
        -RedirectStandardOutput "$logs\server.log" -RedirectStandardError "$logs\server.err"
    Remove-Item Env:PAIR_SECRET

    $procs += Start-Process -PassThru -WindowStyle Hidden -FilePath $cf `
        -ArgumentList "tunnel --no-autoupdate --url http://127.0.0.1:$Port" `
        -RedirectStandardError "$logs\tunnel.log" -RedirectStandardOutput "$logs\tunnel.out"

    $url = $null
    for ($i = 0; $i -lt 40 -and -not $url; $i++) {
        Start-Sleep 1
        if (Test-Path "$logs\tunnel.log") {
            $m = Select-String -Path "$logs\tunnel.log" -Pattern 'https://[a-z0-9-]+\.trycloudflare\.com' | Select-Object -First 1
            if ($m) { $url = $m.Matches[0].Value }
        }
    }
    if (-not $url) { throw "tunnel URL not found, see $logs\tunnel.log" }

    $hostArgs = @("-u", "$root\host\host_agent.py", "--url", "ws://127.0.0.1:$Port", "--secret", $secret)
    if ($ViewOnly) { $hostArgs += "--view-only" }
    $procs += Start-Process -PassThru -WindowStyle Hidden -FilePath "python" -ArgumentList $hostArgs `
        -RedirectStandardOutput "$logs\host.log" -RedirectStandardError "$logs\host.err"

    $sid = $null
    for ($i = 0; $i -lt 20 -and -not $sid; $i++) {
        Start-Sleep 1
        if (Test-Path "$logs\host.log") {
            $m = Select-String -Path "$logs\host.log" -Pattern 'session=([0-9a-f-]{36})' | Select-Object -First 1
            if ($m) { $sid = $m.Matches[0].Groups[1].Value }
        }
    }

    Write-Host ""
    Write-Host "Viewer URL : $url"
    Write-Host "Session ID : $sid"
    Write-Host "Secret     : $secret"
    Write-Host ""
    $qr = "$logs\connect-qr.png"
    & python "$root\host\make_qr.py" $url $sid $secret $qr | Out-Null
    if (Test-Path $qr) { Start-Process $qr }
    Write-Host "Scan the QR code that just opened with the phone camera: it logs in by itself."
    Write-Host "Or open the URL on the other device and paste session id + secret. Ctrl+C here to stop everything."
    while ($true) { Start-Sleep 5 }
}
finally {
    Remove-Item "$logs\connect-qr.png" -ErrorAction SilentlyContinue  # it contains the login secret
    foreach ($p in $procs) { if ($p -and -not $p.HasExited) { & taskkill /F /T /PID $p.Id | Out-Null } }
    Write-Host "stopped"
}
