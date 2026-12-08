$ErrorActionPreference='Stop'
$taskRepo=Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $taskRepo
$taskRun=[guid]::NewGuid().ToString('N')
$taskId='io.github.nicocg32.auditorium.qa.'+$taskRun
$taskName='Auditorium QA '+$taskRun.Substring(0,8)
$taskDirectory=Join-Path $taskRepo ('.vitest\windows-qa\acceptance-'+$taskRun)
$taskLogs=Join-Path $taskDirectory 'logs'
$taskInstall=Join-Path $taskDirectory 'installed'
$taskData=Join-Path $env:LOCALAPPDATA $taskId
$taskPrivate=Join-Path ([IO.Path]::GetTempPath()) ('auditorium-signing-qa-'+$taskRun)
New-Item -ItemType Directory -Path $taskLogs,$taskInstall,$taskPrivate -Force|Out-Null
$taskNode=(& node -p 'process.execPath').Trim()
$taskNpm=(Get-Command npm.cmd -ErrorAction Stop).Source
$taskExe=Join-Path $taskInstall 'auditorium-desktop.exe'
$taskQueue=Join-Path $taskDirectory 'dialogs.json'
$taskProcess=$null
$taskServer=$null
$taskLaunchCount=0
$taskPrevious=@{}
foreach($taskVariable in @('TAURI_SIGNING_PRIVATE_KEY','TAURI_SIGNING_PRIVATE_KEY_PASSWORD','WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS','WEBVIEW2_USER_DATA_FOLDER','AUDITORIUM_QA_PROFILE','AUDITORIUM_QA_DIALOGS','AUDITORIUM_QA_DIRECTORY','CARGO_BUILD_JOBS')) {$taskPrevious[$taskVariable]=[Environment]::GetEnvironmentVariable($taskVariable,'Process')}
function Invoke-Checked([string]$command,[string[]]$arguments,[string]$log) {
    & $command @arguments *> $log
    if($LASTEXITCODE -ne 0) {Get-Content -LiteralPath $log -Tail 35;throw ('Falló la comprobación: '+[IO.Path]::GetFileName($log))}
}
function Invoke-Flow([string]$name) {
    Write-Output ('Windows: '+$name)
    Invoke-Checked $taskNode @('native-tests/windows-qa.mjs',$name) (Join-Path $taskLogs ($name+'.log'))
    Get-Content -LiteralPath (Join-Path $taskLogs ($name+'.log')) -Tail 1
}
function Wait-WebView {
    for($taskAttempt=0;$taskAttempt -lt 120;$taskAttempt++) {
        try {
            $taskTargets=Invoke-RestMethod -Uri 'http://127.0.0.1:5351/json/list' -TimeoutSec 1
            if(@($taskTargets|Where-Object {$_.type -eq 'page' -and $_.url -like 'http://tauri.localhost/*'}).Count -gt 0) {return}
        } catch { }
        Start-Sleep -Milliseconds 250
    }
    $taskProcess.Refresh()
    if($taskProcess.HasExited) {Write-Output ('El proceso QA terminó con código '+$taskProcess.ExitCode)}
    else {Write-Output ('El proceso QA sigue activo sin publicar su puerto de pruebas. PID '+$taskProcess.Id)}
    Get-Content -LiteralPath (Join-Path $taskLogs ('app-'+$script:taskLaunchCount+'-stderr.log')) -Tail 20
    throw 'No se abrió el puerto de pruebas del WebView2 de QA.'
}
function Start-QA([string]$profile) {
    New-Item -ItemType Directory -Path $profile -Force|Out-Null
    $env:WEBVIEW2_USER_DATA_FOLDER=$profile
    $env:AUDITORIUM_QA_PROFILE=$profile
    $script:taskLaunchCount++
    $script:taskProcess=Start-Process -FilePath $taskExe -PassThru -WindowStyle Hidden -RedirectStandardOutput (Join-Path $taskLogs ('app-'+$script:taskLaunchCount+'-stdout.log')) -RedirectStandardError (Join-Path $taskLogs ('app-'+$script:taskLaunchCount+'-stderr.log'))
    @{pid=$script:taskProcess.Id;exe=$taskExe;profile=$profile;port=5351;dialogs=$taskQueue}|ConvertTo-Json|Set-Content (Join-Path $taskDirectory 'process.json')
    Wait-WebView
}
function Stop-QA {
    $taskOwned=@(Get-Process -Name auditorium-desktop -ErrorAction SilentlyContinue|Where-Object {$_.Path -eq $taskExe})
    if($taskOwned.Count -eq 0) {return}
    Invoke-Flow 'close'
    foreach($taskItem in $taskOwned) {if(!$taskItem.WaitForExit(10000)) {throw 'La instancia QA no terminó al cerrar su ventana.'}}
}
try {
    foreach($taskPort in @(5351,5352)) {if(Get-NetTCPConnection -LocalPort $taskPort -State Listen -ErrorAction SilentlyContinue) {throw ('El puerto de pruebas está ocupado: '+$taskPort)}}
    $env:CARGO_BUILD_JOBS='4'
    $env:AUDITORIUM_QA_DIRECTORY=$taskDirectory
    $env:AUDITORIUM_QA_DIALOGS=$taskQueue
    $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--remote-debugging-port=5351 --remote-debugging-address=127.0.0.1'
    '[]'|Set-Content -LiteralPath $taskQueue
    $taskKey=Join-Path $taskPrivate 'updater.key'
    & $taskNpm exec -- tauri signer generate --ci --write-keys $taskKey *> (Join-Path $taskPrivate 'generate.log')
    if($LASTEXITCODE -ne 0) {throw 'No se pudo generar la clave aislada de pruebas.'}
    $env:TAURI_SIGNING_PRIVATE_KEY=$taskKey
    $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD=''
    $taskBase=Get-Content src-tauri/tauri.conf.json -Raw|ConvertFrom-Json -AsHashtable
    $taskConfig=@{productName=$taskName;identifier=$taskId;version='1.2.0-beta.0';app=@{windows=$taskBase.app.windows};plugins=@{updater=@{pubkey=(Get-Content ($taskKey+'.pub') -Raw).Trim();endpoints=@('http://127.0.0.1:5352/latest.json');dangerousInsecureTransportProtocol=$true;requireSignedVersion=$true;windows=@{installMode='quiet'}}}}
    $taskConfig.app.windows[0].title='Auditórium — pruebas de Windows'
    $taskA=Join-Path $taskDirectory 'config-a.json'
    $taskB=Join-Path $taskDirectory 'config-b.json'
    $taskConfig|ConvertTo-Json -Depth 15|Set-Content $taskA
    $taskConfig.version='1.2.0-beta.1'
    $taskConfig|ConvertTo-Json -Depth 15|Set-Content $taskB
    Write-Output 'Windows: compilando instalador A.'
    Invoke-Checked $taskNpm @('exec','--','tauri','build','--bundles','nsis','--features','test-support','--config',$taskA) (Join-Path $taskLogs 'build-a.log')
    $taskInstallerA=Join-Path $taskRepo ('src-tauri\target\release\bundle\nsis\'+$taskName+'_1.2.0-beta.0_x64-setup.exe')
    $taskInstalled=Start-Process -FilePath $taskInstallerA -ArgumentList @('/S',('/D='+$taskInstall)) -Wait -PassThru -WindowStyle Hidden
    if($taskInstalled.ExitCode -ne 0) {throw 'Falló el instalador A.'}
    $taskDefaultProfile=Join-Path $taskData 'webview'
    Start-QA $taskDefaultProfile
    Invoke-Flow 'seed'
    Invoke-Flow 'media'
    Invoke-Flow 'backup'
    Stop-QA
    Start-QA $taskDefaultProfile
    $taskSecond=Start-Process -FilePath $taskExe -PassThru -WindowStyle Hidden
    if(!$taskSecond.WaitForExit(10000)) {throw 'Se abrió una segunda instancia.'}
    if(@(Get-Process -Name auditorium-desktop|Where-Object {$_.Path -eq $taskExe}).Count -ne 1) {throw 'La aplicación no mantuvo una única instancia.'}
    Write-Output 'Windows: compilando instalador B.'
    Invoke-Checked $taskNpm @('exec','--','tauri','build','--bundles','nsis','--features','test-support','--config',$taskB) (Join-Path $taskLogs 'build-b.log')
    $taskInstallerB=Join-Path $taskRepo ('src-tauri\target\release\bundle\nsis\'+$taskName+'_1.2.0-beta.1_x64-setup.exe')
    Copy-Item -LiteralPath $taskInstallerB -Destination (Join-Path $taskDirectory 'qa-b-setup.exe')
    Copy-Item -LiteralPath ($taskInstallerB+'.sig') -Destination (Join-Path $taskDirectory 'qa-b-setup.exe.sig')
    $taskServer=Start-Process -FilePath $taskNode -ArgumentList @('native-tests/update-server.mjs') -WorkingDirectory $taskRepo -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $taskLogs 'update-server.log') -RedirectStandardError (Join-Path $taskLogs 'update-server-error.log')
    for($taskAttempt=0;$taskAttempt -lt 40;$taskAttempt++) {try {$null=Invoke-WebRequest 'http://127.0.0.1:5352/latest.json' -TimeoutSec 1;break}catch {Start-Sleep -Milliseconds 250}}
    Invoke-Flow 'reject-update'
    Invoke-Flow 'update'
    Start-Sleep -Seconds 2
    Wait-WebView
    Invoke-Flow 'verify-update'
    Stop-QA
    Start-QA (Join-Path $taskDirectory 'restored-profile')
    Invoke-Flow 'restore'
    Stop-QA
    $taskInterrupted=Join-Path $taskDirectory 'interrupted-profile'
    Start-QA $taskInterrupted
    Invoke-Flow 'prepare-interrupted-restore'
    if($taskProcess.Path -ne $taskExe) {throw 'El proceso no pertenece a esta comprobación.'}
    Stop-Process -Id $taskProcess.Id -Force
    if(!$taskProcess.WaitForExit(10000)) {throw 'No se detuvo el proceso ficticio.'}
    Start-QA $taskInterrupted
    Invoke-Flow 'verify-recovered'
    Stop-QA
    $taskIndex=Join-Path $taskData 'linked-files.json'
    $taskIndexHash=(Get-FileHash -LiteralPath $taskIndex -Algorithm SHA256).Hash
    $taskUninstall=@(Get-ChildItem -LiteralPath $taskInstall -File -Filter '*uninstall*.exe')
    if($taskUninstall.Count -ne 1 -or $taskUninstall[0].DirectoryName -ne $taskInstall) {throw 'No se identificó el desinstalador de QA.'}
    $taskRemoved=Start-Process -FilePath $taskUninstall[0].FullName -ArgumentList '/S' -WindowStyle Hidden -PassThru -Wait
    if($taskRemoved.ExitCode -ne 0 -or (Get-FileHash -LiteralPath $taskIndex -Algorithm SHA256).Hash -ne $taskIndexHash) {throw 'La desinstalación no conservó el índice.'}
    $taskReinstalled=Start-Process -FilePath $taskInstallerB -ArgumentList @('/S',('/D='+$taskInstall)) -WindowStyle Hidden -PassThru -Wait
    if($taskReinstalled.ExitCode -ne 0) {throw 'No se reinstaló la aplicación.'}
    Start-QA $taskDefaultProfile
    Invoke-Flow 'verify-reinstall'
    Stop-QA
    @{passed=$true;identity=$taskId;audioMiB=129;legacyZip3=$true;portableRestore=$true;interruptedRestore=$true;signedUpdate=$true;tamperedUpdateRejected=$true;singleInstance=$true;uninstallPreservedData=$true}|ConvertTo-Json|Set-Content (Join-Path $taskDirectory 'acceptance-result.json')
    Write-Output ('Comprobación de Windows aprobada: '+$taskDirectory)
} finally {
    if($taskServer -and !$taskServer.HasExited) {Stop-Process -Id $taskServer.Id -Force}
    foreach($taskOwned in @(Get-Process -Name auditorium-desktop -ErrorAction SilentlyContinue|Where-Object {$_.Path -eq $taskExe})) {Stop-Process -Id $taskOwned.Id -Force}
    foreach($taskVariable in $taskPrevious.Keys) {[Environment]::SetEnvironmentVariable($taskVariable,$taskPrevious[$taskVariable],'Process')}
}
