# Claude Code hook (Windows) that reports session activity to holonet.
# Same contract as holonet-hook.py: prints nothing and never fails. Claude Code
# waits for a hook to exit, so the POST runs in a separate hidden PowerShell
# and this script returns as soon as it has started it.
#   HOLONET_URL         or the file %USERPROFILE%\.config\holonet\url (e.g. https://holonet.example.org)
#   HOLONET_HOOK_TOKEN  or the file %USERPROFILE%\.config\holonet\token
#   HOLONET_HOST        default: %COMPUTERNAME% lowercased
$ErrorActionPreference = 'SilentlyContinue'
try {
    # Windows PowerShell reads stdin and files in the legacy code page unless told otherwise.
    [Console]::InputEncoding = [Text.Encoding]::UTF8
    $hookEvent = [Console]::In.ReadToEnd() | ConvertFrom-Json
    if (-not $hookEvent.session_id) { exit 0 }
    $token = $env:HOLONET_HOOK_TOKEN
    if (-not $token) { $token = Get-Content -Raw -Encoding UTF8 (Join-Path $HOME '.config\holonet\token') }
    if (-not $token) { exit 0 }
    $url = $env:HOLONET_URL
    if (-not $url) { $url = Get-Content -Raw -Encoding UTF8 (Join-Path $HOME '.config\holonet\url') }
    if (-not $url) { exit 0 }
    $url = $url.Trim().TrimEnd('/')
    $hostName = if ($env:HOLONET_HOST) { $env:HOLONET_HOST } else { $env:COMPUTERNAME.ToLower() }
    $configDir = if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR } else { Join-Path $HOME '.claude' }

    function Clip($value) {
        if ($value -is [string] -and $value.Length -gt 1000) { return $value.Substring(0, 1000) + [char]0x2026 }
        return $value
    }

    $registry = $null
    foreach ($file in Get-ChildItem (Join-Path $configDir 'sessions\*.json')) {
        $entry = Get-Content -Raw -Encoding UTF8 $file.FullName | ConvertFrom-Json
        if ($entry.sessionId -eq $hookEvent.session_id) {
            $registry = @{ kind = $entry.kind; entrypoint = $entry.entrypoint; name = (Clip $entry.name); nameSource = $entry.nameSource;
                           bridgeSessionId = $entry.bridgeSessionId; version = $entry.version; cwd = $entry.cwd }
            break
        }
    }
    $sentAt = [long]([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())
    $body = @{
        host     = $hostName
        sentAt   = $sentAt
        event    = @{ session_id = $hookEvent.session_id; cwd = $hookEvent.cwd; hook_event_name = $hookEvent.hook_event_name;
                      prompt = (Clip $hookEvent.prompt); message = (Clip $hookEvent.message);
                      notification_type = $hookEvent.notification_type; source = $hookEvent.source }
        registry = $registry
    } | ConvertTo-Json -Depth 4 -Compress

    # The sender gets everything through a temp file, so nothing needs quoting.
    $job = Join-Path $env:TEMP ("holonet-" + [guid]::NewGuid().ToString('N') + ".json")
    [IO.File]::WriteAllText($job, (@{ url = "$url/api/hook"; token = $token.Trim(); body = $body } | ConvertTo-Json -Compress),
                            (New-Object Text.UTF8Encoding $false))
    $sender = @'
$ErrorActionPreference = 'SilentlyContinue'
$path = $args[0]
try {
    $job = [IO.File]::ReadAllText($path, [Text.Encoding]::UTF8) | ConvertFrom-Json
    Invoke-RestMethod -Uri $job.url -Method Post -TimeoutSec 5 -ContentType 'application/json; charset=utf-8' `
        -Headers @{ Authorization = "Bearer $($job.token)" } -Body ([Text.Encoding]::UTF8.GetBytes($job.body)) | Out-Null
} catch { }
Remove-Item -LiteralPath $path -Force
'@
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes("& { $sender } '$job'"))
    Start-Process -FilePath 'powershell.exe' -WindowStyle Hidden `
        -ArgumentList '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', $encoded | Out-Null
} catch { }
exit 0
