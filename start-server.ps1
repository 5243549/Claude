<#
.SYNOPSIS
Zero-dependency Windows PowerShell HTTP + REST Persistence Server for Activity Diagram Studio.
Works out-of-the-box on Windows without installing Node.js or Python!

.EXAMPLE
powershell -ExecutionPolicy Bypass -File .\start-server.ps1 -Port 8080
#>
param(
  [string]$HostAddress = "127.0.0.1",
  [int]$Port = 8080
)

$ErrorActionPreference = "Stop"
$BaseDir   = Split-Path -Parent $MyInvocation.MyCommand.Path
$PublicDir = Join-Path $BaseDir "public"
$DataDir   = Join-Path $BaseDir "data"
New-Item -ItemType Directory -Force -Path $DataDir | Out-Null

$MimeTypes = @{
  ".html" = "text/html; charset=utf-8"
  ".js"   = "text/javascript; charset=utf-8"
  ".css"  = "text/css; charset=utf-8"
  ".json" = "application/json; charset=utf-8"
  ".svg"  = "image/svg+xml"
  ".png"  = "image/png"
  ".ico"  = "image/x-icon"
}

function Send-HttpResponse($Stream, [int]$StatusCode, [string]$StatusText, [byte[]]$BodyBytes, [string]$ContentType) {
  $header = "HTTP/1.1 $StatusCode $StatusText`r`n" +
            "Content-Type: $ContentType`r`n" +
            "Content-Length: $($BodyBytes.Length)`r`n" +
            "Cache-Control: no-store`r`n" +
            "Connection: close`r`n`r`n"
  $headerBytes = [System.Text.Encoding]::ASCII.GetBytes($header)
  $Stream.Write($headerBytes, 0, $headerBytes.Length)
  if ($BodyBytes.Length -gt 0) {
    $Stream.Write($BodyBytes, 0, $BodyBytes.Length)
  }
  $Stream.Flush()
}

function Send-Json($Stream, [int]$StatusCode, [string]$StatusText, $Obj) {
  $json = ConvertTo-Json $Obj -Depth 20 -Compress
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
  Send-HttpResponse $Stream $StatusCode $StatusText $bytes "application/json; charset=utf-8"
}

$ip = [System.Net.IPAddress]::Parse($HostAddress)
$listener = [System.Net.Sockets.TcpListener]::new($ip, $Port)
$listener.Start()
Write-Host "Activity Diagram Studio (PowerShell) running at http://${HostAddress}:${Port}/"
Write-Host "Diagrams persisted in $DataDir"

try {
  while ($true) {
    $client = $listener.AcceptTcpClient()
    try {
      $stream = $client.GetStream()
      $stream.ReadTimeout = 5000
      $ms = New-Object System.IO.MemoryStream
      $buf = New-Object byte[] 8192
      $headerEnd = -1
      while ($headerEnd -lt 0) {
        $read = $stream.Read($buf, 0, $buf.Length)
        if ($read -le 0) { break }
        $ms.Write($buf, 0, $read)
        $arr = $ms.ToArray()
        for ($i = 0; $i -le $arr.Length - 4; $i++) {
          if ($arr[$i] -eq 13 -and $arr[$i+1] -eq 10 -and $arr[$i+2] -eq 13 -and $arr[$i+3] -eq 10) {
            $headerEnd = $i + 4
            break
          }
        }
      }
      if ($headerEnd -lt 0) { continue }
      $allBytes = $ms.ToArray()
      $headerStr = [System.Text.Encoding]::ASCII.GetString($allBytes, 0, $headerEnd)
      $lines = $headerStr -split "`r`n"
      $reqParts = $lines[0] -split " "
      if ($reqParts.Length -lt 2) { continue }
      $method = $reqParts[0].ToUpperInvariant()
      $rawUrl = $reqParts[1]
      $urlPath = ($rawUrl -split "\?")[0]

      $contentLength = 0
      foreach ($ln in $lines) {
        if ($ln -match "^Content-Length:\s*(\d+)") { $contentLength = [int]$Matches[1] }
      }
      $bodyAlready = $allBytes.Length - $headerEnd
      while ($bodyAlready -lt $contentLength) {
        $read = $stream.Read($buf, 0, [Math]::Min($buf.Length, $contentLength - $bodyAlready))
        if ($read -le 0) { break }
        $ms.Write($buf, 0, $read)
        $bodyAlready += $read
      }
      $finalBytes = $ms.ToArray()
      $bodyText = if ($contentLength -gt 0) {
        [System.Text.Encoding]::UTF8.GetString($finalBytes, $headerEnd, [Math]::Min($contentLength, $finalBytes.Length - $headerEnd))
      } else { "" }

      $segments = @($urlPath.Split("/") | Where-Object { $_ -ne "" })
      if ($segments.Count -ge 1 -and $segments[0] -eq "api") {
        if ($segments.Count -eq 2 -and $segments[1] -eq "ping") {
          Send-Json $stream 200 "OK" @{ ok = $true; runtime = "powershell" }
          continue
        }
        if ($segments.Count -eq 2 -and $segments[1] -eq "diagrams" -and $method -eq "GET") {
          $list = @()
          foreach ($f in Get-ChildItem -Path $DataDir -Filter "*.json" -File) {
            $savedAt = $f.LastWriteTimeUtc.ToString("o")
            try {
              $parsed = Get-Content -LiteralPath $f.FullName -Raw -Encoding UTF8 | ConvertFrom-Json
              if ($parsed.meta -and $parsed.meta.savedAt) { $savedAt = [string]$parsed.meta.savedAt }
            } catch {}
            $list += @{ name = $f.BaseName; savedAt = $savedAt; size = $f.Length }
          }
          $jsonArr = if ($list.Count -eq 0) { "[]" } elseif ($list.Count -eq 1) { "[" + (ConvertTo-Json $list[0] -Compress) + "]" } else { ConvertTo-Json $list -Compress }
          Send-HttpResponse $stream 200 "OK" ([System.Text.Encoding]::UTF8.GetBytes($jsonArr)) "application/json; charset=utf-8"
          continue
        }
        if ($segments.Count -eq 3 -and $segments[1] -eq "diagrams") {
          $name = [System.Uri]::UnescapeDataString($segments[2])
          if ($name -notmatch "^[\p{L}\p{N}_\-]{1,64}$") {
            Send-Json $stream 400 "Bad Request" @{ error = "invalid name" }
            continue
          }
          $filePath = Join-Path $DataDir "$name.json"
          if ($method -eq "GET") {
            if (-not (Test-Path -LiteralPath $filePath)) {
              Send-Json $stream 404 "Not Found" @{ error = "not found" }
            } else {
              $raw = [System.IO.File]::ReadAllBytes($filePath)
              Send-HttpResponse $stream 200 "OK" $raw "application/json; charset=utf-8"
            }
            continue
          }
          if ($method -eq "PUT") {
            $tmpPath = "$filePath.tmp"
            [System.IO.File]::WriteAllText($tmpPath, $bodyText, [System.Text.UTF8Encoding]::new($false))
            Move-Item -LiteralPath $tmpPath -Destination $filePath -Force
            Send-Json $stream 200 "OK" @{ ok = $true; name = $name }
            continue
          }
          if ($method -eq "DELETE") {
            if (Test-Path -LiteralPath $filePath) { Remove-Item -LiteralPath $filePath -Force }
            Send-Json $stream 200 "OK" @{ ok = $true }
            continue
          }
        }
        Send-Json $stream 404 "Not Found" @{ error = "not found" }
        continue
      }

      $rel = if ($urlPath -eq "/" -or $urlPath -eq "") { "index.html" } else { ([System.Uri]::UnescapeDataString($urlPath)).TrimStart("/") }
      $fullTarget = [System.IO.Path]::GetFullPath((Join-Path $PublicDir $rel))
      $fullPublic = [System.IO.Path]::GetFullPath($PublicDir)
      if (-not $fullTarget.StartsWith($fullPublic) -or -not (Test-Path -LiteralPath $fullTarget -PathType Leaf)) {
        Send-HttpResponse $stream 404 "Not Found" ([System.Text.Encoding]::UTF8.GetBytes("Not Found")) "text/plain; charset=utf-8"
        continue
      }
      $ext = [System.IO.Path]::GetExtension($fullTarget).ToLowerInvariant()
      $ct = if ($MimeTypes.ContainsKey($ext)) { $MimeTypes[$ext] } else { "application/octet-stream" }
      $fileBytes = [System.IO.File]::ReadAllBytes($fullTarget)
      Send-HttpResponse $stream 200 "OK" $fileBytes $ct
    } finally {
      $client.Close()
    }
  }
} finally {
  $listener.Stop()
}
