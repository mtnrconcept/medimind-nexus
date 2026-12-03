param([string]$Distribution = 'Ubuntu-24.04', [switch]$Tick)
$ErrorActionPreference = 'Stop'
$name = 'MediMindNexus-CellGemma-ResearchWatch'
$wsl = (Get-Command wsl.exe -CommandType Application | Select-Object -First 1).Source
$file = Join-Path $PSScriptRoot 'lab_watch.py'
$linuxPath = (& $wsl -d $Distribution --exec wslpath -a $file).Trim()
if ($LASTEXITCODE -ne 0 -or $linuxPath -notmatch '^/[a-zA-Z0-9_./ -]+$' -or $Distribution -notmatch '^[a-zA-Z0-9_.-]+$') {
    throw 'Le chemin du moteur WSL est inaccessible.'
}
if ($Tick) {
    & $wsl -d $Distribution --exec /usr/bin/python3 $linuxPath tick
    exit $LASTEXITCODE
}
# Let PowerShell pass the distribution and Linux file as distinct arguments to WSL.
$shell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$arguments = '-NoProfile -NonInteractive -WindowStyle Hidden -File "' + $PSCommandPath + '" -Tick -Distribution ' + $Distribution
$action = New-ScheduledTaskAction -Execute $shell -Argument $arguments
$existing = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
if ($existing) {
    if ($existing.Actions.Count -eq 1) {
        $old = $existing.Actions[0]
        if ($old.Execute -eq $shell -and $old.Arguments -eq $arguments) { return }
        $previousArguments = '-d "' + $Distribution + '" --exec /usr/bin/python3 "' + $linuxPath + '" tick'
        if ($old.Execute -eq $wsl -and $old.Arguments -eq $previousArguments) {
            Set-ScheduledTask -TaskName $name -Action $action | Select-Object TaskName, State
            return
        }
    }
    throw 'Une autre tâche de ce nom est déjà installée.'
}
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$triggers = @((New-ScheduledTaskTrigger -AtLogOn -User $user),
    (New-ScheduledTaskTrigger -Once -At (Get-Date).AddHours(1) -RepetitionInterval (New-TimeSpan -Hours 1)))
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 12)
Register-ScheduledTask -TaskName $name -Action $action -Trigger $triggers -Principal $principal -Settings $settings |
    Select-Object TaskName, State
