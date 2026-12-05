[CmdletBinding()]
param([switch]$Register, [string]$Distribution = 'Ubuntu-24.04')
$ErrorActionPreference = 'Stop'
if ($Distribution -notmatch '^[a-zA-Z0-9._-]+$') { throw 'Distribution WSL invalide' }
if ($Register) {
    $name = 'MediMindNexus-RenalResearch'
    $shell = Join-Path $PSHOME 'powershell.exe'
    $argsText = '-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -File "' + $PSCommandPath + '" -Distribution ' + $Distribution
    $existing = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
    if ($existing) {
        if ($existing.Actions.Count -eq 1 -and $existing.Actions[0].Arguments -eq $argsText -and $existing.Actions[0].Execute -eq $shell) { return }
        throw 'Ce nom de tâche est déjà utilisé par une autre installation.'
    }
    $user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
    $action = New-ScheduledTaskAction -Execute $shell -Argument $argsText
    $triggers = @((New-ScheduledTaskTrigger -AtLogOn -User $user),
        (New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Hours 1)))
    $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 10)
    Register-ScheduledTask -TaskName $name -Action $action -Trigger $triggers -Settings $settings -User $user -RunLevel Limited
    return
}
$file = Join-Path $PSScriptRoot 'renal_lab.py'
$linux = (& wsl.exe -d $Distribution --exec wslpath -a $file).Trim()
if ($LASTEXITCODE -ne 0 -or !$linux) { throw 'Chemin WSL inaccessible' }
$exchange = Join-Path $env:LOCALAPPDATA 'MedimindNexus/RenalExchange'
[IO.Directory]::CreateDirectory($exchange) | Out-Null
$mounted = (& wsl.exe -d $Distribution --exec wslpath -a $exchange).Trim()
if ($LASTEXITCODE -ne 0 -or !$mounted) { throw 'Répertoire de transfert indisponible' }
& wsl.exe -d $Distribution --exec /usr/bin/python3 $linux tick --exchange $mounted
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
& python (Join-Path $PSScriptRoot 'bookshelf_local.py') (Join-Path $exchange 'public-shelf/renal-review.md')
exit $LASTEXITCODE
