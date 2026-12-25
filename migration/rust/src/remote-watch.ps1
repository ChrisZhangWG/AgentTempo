# Read-only. No paths or chat contents are sent on the notification channel.
$ErrorActionPreference = "Stop"
$root = Join-Path $HOME ".codex/sessions"
$w = New-Object System.IO.FileSystemWatcher $root,"rollout-*.jsonl"
$w.IncludeSubdirectories = $true
$reader = [IO.StreamReader]::new([Console]::OpenStandardInput())
$clock = [Diagnostics.Stopwatch]::StartNew()
$lastAck = 0
$nextPing = 0
$nextScan = 0
$nextCheck = 0
$sizes = @{}
$ack = $reader.ReadLineAsync()
Write-Output "ready"
while ($clock.Elapsed.TotalSeconds - $lastAck -lt 30) {
    $now = $clock.Elapsed.TotalSeconds
    if ($ack.IsCompleted) {
        if ($null -eq $ack.Result) { break }
        $lastAck = $now
        $ack = $reader.ReadLineAsync()
    }
    if ($now -ge $nextPing) {
        Write-Output "ping"
        $nextPing = $now + 8
    }
    if ($now -ge $nextScan) {
        $files = @(Get-ChildItem -LiteralPath $root -Filter "rollout-*.jsonl" -File -Recurse -ErrorAction SilentlyContinue |
            Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 16)
        $nextScan = $now + 60
    }
    # Windows can defer change notifications until a writer closes its handle.
    # Check actual lengths on recent files without reading their contents.
    if ($now -ge $nextCheck) {
        $nextCheck = $now + 0.8
        $changed = $false
        $current = @{}
        foreach ($file in $files) {
            $path = $file.FullName
            if ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) {continue}
            try {
                $stream = [IO.File]::Open($path,"Open","Read","ReadWrite,Delete")
                try { $current[$path] = $stream.Length } finally { $stream.Dispose() }
                if ($sizes.ContainsKey($path) -and $sizes[$path] -ne $current[$path]) { $changed = $true }
            } catch [IO.IOException] { continue } catch [UnauthorizedAccessException] { continue }
        }
        $sizes = $current
        if ($changed) { Write-Output "changed" }
    }
    $r = $w.WaitForChanged([IO.WatcherChangeTypes]::All,800)
    if (!$r.TimedOut) {
        if ($r.ChangeType -ne [IO.WatcherChangeTypes]::Changed) { $nextScan = 0 }
        Write-Output "changed"
    }
}
$w.Dispose()
