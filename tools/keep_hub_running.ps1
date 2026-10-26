param(
    [string]$Python = 'C:\Users\DELL\AppData\Local\Programs\Python\Python312\python.exe'
)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$accountPath = Join-Path $projectRoot 'firebase\service-account.json'
$hubPath = Join-Path $projectRoot 'hub\hub.py'
$databasePath = Join-Path $projectRoot 'hub\live\hub.db'
$logsPath = Join-Path $projectRoot 'logs'
if (!(Test-Path -LiteralPath $Python) -or !(Test-Path -LiteralPath $databasePath) -or !(Test-Path -LiteralPath $accountPath)) {
    throw 'Missing Python, existing hub database, or Firebase credentials.'
}
New-Item -ItemType Directory -Path $logsPath -Force | Out-Null
$env:PL_TRUST_PROXY = '1'
$env:FCM_SERVICE_ACCOUNT = $accountPath
$env:PYTHONUNBUFFERED = '1'
$managedHub = $null

while ($true) {
    $healthy = $false
    try {
        $health = Invoke-RestMethod 'http://127.0.0.1:8791/health' -TimeoutSec 5
        $healthy = $health.ok -eq $true
    } catch { }
    if (!$healthy -and (!$managedHub -or $managedHub.HasExited)) {
        $connection = New-Object System.Net.Sockets.TcpClient
        $portOccupied = $false
        try {
            $pending = $connection.ConnectAsync('127.0.0.1', 8791)
            $portOccupied = $pending.Wait(2000) -and $connection.Connected
        } catch { } finally { $connection.Dispose() }
        if (!$portOccupied) {
            $hubArguments = @('-u', ('"' + $hubPath + '"'), '--host', '127.0.0.1', '--port', '8791', '--db', ('"' + $databasePath + '"'))
            $managedHub = Start-Process -FilePath $Python -ArgumentList $hubArguments -WorkingDirectory $projectRoot -WindowStyle Hidden -RedirectStandardOutput (Join-Path $logsPath 'hub-watch.out') -RedirectStandardError (Join-Path $logsPath 'hub-watch.err') -PassThru
        }
    }
    Start-Sleep -Seconds 10
}
