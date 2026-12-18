param([switch]$Register)
$ErrorActionPreference = 'Stop'
$name = 'OpenViking-Magpie-Organize-B'
$docker = (Get-Command docker.exe).Source
$action = New-ScheduledTaskAction -Execute $docker -Argument '--context desktop-linux exec magpie node /config/ov-quality/organize.mjs'
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(15) -RepetitionInterval (New-TimeSpan -Minutes 15)
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 3) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
$task = New-ScheduledTask -Action $action -Trigger $trigger -Settings $settings -Principal $principal
if ($task.Triggers[0].Repetition.Interval -ne 'PT15M') { throw 'Wrong interval' }
if (!$Register) { Write-Output 'Dry run: every 15 minutes, skip overlap. No task registered.'; exit 0 }
if (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue) { throw 'Task already exists' }
$status = & $docker --context desktop-linux exec magpie node /config/ov-quality/organize.mjs
if ($LASTEXITCODE -ne 0 -or ($status | ConvertFrom-Json).state -notin @('idle','organized')) { throw 'Organizer not ready' }
Register-ScheduledTask -TaskName $name -InputObject $task | Select-Object TaskName,State
