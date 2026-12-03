param([string]$Distribution = 'Ubuntu-24.04')
$ErrorActionPreference = 'Stop'
$name = 'MediMindNexus-CellGemma-ResearchWatch'
$wsl = (Get-Command wsl.exe -CommandType Application | Select-Object -First 1).Source
$file = Join-Path $PSScriptRoot 'lab_watch.py'
$linuxPath = (& $wsl -d $Distribution --exec wslpath -a $file).Trim()
if ($LASTEXITCODE -ne 0 -or $linuxPath -notmatch '^/[a-zA-Z0-9_./ -]+$' -or $Distribution -notmatch '^[a-zA-Z0-9_.-]+$') {
    throw 'Le chemin du moteur WSL est inaccessible.'
}
$arguments = '-d "' + $Distribution + '" --exec /usr/bin/python3 "' + $linuxPath + '" tick'
$action = New-ScheduledTaskAction -Execute $wsl -Argument $arguments
$existing = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
if ($existing) {
    if ($existing.Actions.Count -ne 1 -or $existing.Actions[0].Arguments -ne $arguments -or $existing.Actions[0].Execute -ne $wsl) {
        throw 'Une autre tâche de ce nom est déjà installée.'
    }
    return
}
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$triggers = @((New-ScheduledTaskTrigger -AtLogOn -User $user),
    (New-ScheduledTaskTrigger -Once -At (Get-Date).AddHours(1) -RepetitionInterval (New-TimeSpan -Hours 1)))
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 12)
Register-ScheduledTask -TaskName $name -Action $action -Trigger $triggers -Principal $principal -Settings $settings |
    Select-Object TaskName, State
