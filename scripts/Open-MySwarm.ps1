$ErrorActionPreference = 'Stop'
try {
    $root = Split-Path -Parent $PSScriptRoot
    $server = Join-Path $root 'plugins\myswarm\server\dashboard.mjs'
    if (!(Test-Path -LiteralPath $server)) { throw 'Missing dashboard bundle. Build MySwarm before opening the dashboard.' }
    $node = (Get-Command node.exe -ErrorAction Stop).Source
    $proc = Start-Process -FilePath $node -ArgumentList @('"' + $server + '" --open') -WorkingDirectory $root -WindowStyle Hidden -PassThru
    if ($proc.WaitForExit(1800) -and $proc.ExitCode -ne 0) { throw 'Could not open MySwarm. Check whether another program is using port 47831.' }
} catch {
    Add-Type -AssemblyName PresentationFramework
    [void][System.Windows.MessageBox]::Show($_.Exception.Message, 'MySwarm')
    exit 1
}
