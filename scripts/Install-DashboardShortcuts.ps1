$ErrorActionPreference = 'Stop'
$launcher = Join-Path $PSScriptRoot 'Open-MySwarm.ps1'
$icon = Join-Path $PSScriptRoot 'MySwarm.ico'
$shell = New-Object -ComObject WScript.Shell
foreach ($place in @('Desktop','Programs')) {
    $path = Join-Path ([Environment]::GetFolderPath($place)) 'MySwarm.lnk'
    $shortcut = $shell.CreateShortcut($path)
    if ((Test-Path -LiteralPath $path) -and !$shortcut.Arguments.Contains($launcher)) {
        throw "Another shortcut already uses $path."
    }
    $shortcut.TargetPath = (Get-Command powershell.exe).Source
    $shortcut.Arguments = '-NoProfile -NonInteractive -WindowStyle Hidden -File "' + $launcher + '"'
    $shortcut.WorkingDirectory = Split-Path -Parent $PSScriptRoot
    $shortcut.Description = 'Open the saved MySwarm dashboard on this computer'
    $shortcut.IconLocation = "$icon,0"
    $shortcut.WindowStyle = 7
    $shortcut.Save()
    $saved = $shell.CreateShortcut($path)
    if (!$saved.Arguments.Contains($launcher) -or !(Test-Path -LiteralPath $saved.TargetPath)) { throw "Invalid shortcut $path." }
    Write-Output $path
}
