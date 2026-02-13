param(
  [string]$MainDir = "",
  [string]$SlackBotToken = "",
  [string]$Channels = "",
  [switch]$AutoDiscoverChannels
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

function Convert-ToPosixPath {
  param(
    [Parameter(Mandatory = $true)]
    [string]$PathValue
  )
  return ($PathValue -replace "\\", "/")
}

function Write-Utf8NoBom {
  param(
    [Parameter(Mandatory = $true)]
    [string]$Path,
    [Parameter(Mandatory = $true)]
    [string]$Value
  )
  $dir = Split-Path -Parent $Path
  if (-not [string]::IsNullOrWhiteSpace($dir)) {
    New-Item -ItemType Directory -Path $dir -Force | Out-Null
  }
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($Path, $Value, $utf8NoBom)
}

function Read-NonEmpty {
  param(
    [Parameter(Mandatory = $true)]
    [string]$Prompt
  )
  while ($true) {
    $v = Read-Host $Prompt
    if (-not [string]::IsNullOrWhiteSpace($v)) {
      return $v.Trim()
    }
    Write-Host "Please enter a value." -ForegroundColor Yellow
  }
}

function To-SafeName {
  param(
    [Parameter(Mandatory = $true)]
    [string]$Name
  )
  return ($Name.ToLower() -replace "[^a-z0-9_-]", "-").Trim("-")
}

function Get-FieldValue {
  param(
    [Parameter(Mandatory = $true)]
    [object]$Obj,
    [Parameter(Mandatory = $true)]
    [string[]]$Names
  )
  foreach ($n in $Names) {
    if ($Obj -is [hashtable]) {
      if ($Obj.ContainsKey($n)) { return $Obj[$n] }
      $alt = ($Obj.Keys | Where-Object { "$_" -ieq $n } | Select-Object -First 1)
      if ($null -ne $alt) { return $Obj[$alt] }
    } else {
      $prop = $Obj.PSObject.Properties | Where-Object { $_.Name -ieq $n } | Select-Object -First 1
      if ($null -ne $prop) { return $prop.Value }
    }
  }
  return $null
}

function Ensure-UniqueNames {
  param(
    [Parameter(Mandatory = $true)]
    [array]$Items
  )
  $used = @{}
  $result = @()
  foreach ($i in @($Items)) {
    $rawName = Get-FieldValue -Obj $i -Names @("Name", "name")
    $rawId = Get-FieldValue -Obj $i -Names @("ChannelId", "channel_id", "Id", "id")
    if ([string]::IsNullOrWhiteSpace([string]$rawId)) {
      throw "Channel item is missing id/channel_id: $($i | ConvertTo-Json -Compress)"
    }

    $base = To-SafeName -Name ([string]$rawName)
    if ([string]::IsNullOrWhiteSpace($base)) {
      $base = "channel"
    }
    $name = $base
    $n = 2
    while ($used.ContainsKey($name)) {
      $name = "$base-$n"
      $n++
    }
    $used[$name] = $true
    $result += [PSCustomObject]@{
      Name      = $name
      ChannelId = [string]$rawId
    }
  }
  return $result
}

function Parse-ChannelPairs {
  param(
    [Parameter(Mandatory = $true)]
    [string]$Raw
  )
  $items = @()
  foreach ($part in ($Raw -split ",")) {
    $token = $part.Trim()
    if ([string]::IsNullOrWhiteSpace($token)) {
      continue
    }

    $kv = $token -split ":", 2
    if ($kv.Count -ne 2) {
      throw "Invalid channel format: '$token' (example: dev:C0123456789)"
    }

    $name = $kv[0].Trim()
    $channelId = $kv[1].Trim()
    if ([string]::IsNullOrWhiteSpace($name) -or [string]::IsNullOrWhiteSpace($channelId)) {
      throw "Invalid channel format: '$token' (name and channelId are required)"
    }

    $items += [PSCustomObject]@{
      Name      = $name
      ChannelId = $channelId
    }
  }

  if ($items.Count -eq 0) {
    throw "At least one channel is required."
  }

  return Ensure-UniqueNames -Items $items
}

function Get-PublicChannelsFromSlack {
  param(
    [Parameter(Mandatory = $true)]
    [string]$Token
  )

  $headers = @{ Authorization = "Bearer $Token" }
  $cursor = ""
  $items = @()

  while ($true) {
    $url = if ([string]::IsNullOrWhiteSpace($cursor)) {
      "https://slack.com/api/conversations.list?types=public_channel&exclude_archived=true&limit=200"
    } else {
      "https://slack.com/api/conversations.list?types=public_channel&exclude_archived=true&limit=200&cursor=$([uri]::EscapeDataString($cursor))"
    }

    $res = Invoke-RestMethod -Method Get -Uri $url -Headers $headers
    if (-not $res.ok) {
      throw "Slack API conversations.list failed: $($res.error)"
    }

    foreach ($c in $res.channels) {
      if ([string]::IsNullOrWhiteSpace($c.id)) { continue }
      $name = if ([string]::IsNullOrWhiteSpace($c.name)) { $c.id } else { [string]$c.name }
      $items += [PSCustomObject]@{
        Name      = $name
        ChannelId = [string]$c.id
      }
    }

    $next = [string]$res.response_metadata.next_cursor
    if ([string]::IsNullOrWhiteSpace($next)) {
      break
    }
    $cursor = $next
  }

  if ($items.Count -eq 0) {
    throw "No public channels found. Check bot scope (channels:read) and workspace channel state."
  }

  return Ensure-UniqueNames -Items $items
}

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = Resolve-Path (Join-Path $scriptDir "..")
$repoRootPath = $repoRoot.Path
$serverEntry = Join-Path $repoRootPath "mcp-servers/slack/dist/wrapper.js"

Write-Host ""
Write-Host "=== Codex Slack Workspace Bootstrap (OpenAI-Only) ===" -ForegroundColor Cyan
Write-Host "Repo Root: $repoRootPath"
Write-Host ""

if (-not (Test-Path $serverEntry)) {
  throw "Missing build output: $serverEntry`nRun npm run build in mcp-servers/slack first."
}

$defaultMainDir = Join-Path $repoRootPath "workspaces"
if ([string]::IsNullOrWhiteSpace($MainDir)) {
  $mainDirInput = Read-Host "Main directory path (default: $defaultMainDir)"
  $mainDir = if ([string]::IsNullOrWhiteSpace($mainDirInput)) { $defaultMainDir } else { $mainDirInput.Trim() }
} else {
  $mainDir = $MainDir.Trim()
}
$mainDirResolved = [System.IO.Path]::GetFullPath($mainDir)

$slackBotToken = if ([string]::IsNullOrWhiteSpace($SlackBotToken)) {
  Read-NonEmpty "SLACK_BOT_TOKEN (xoxb-...)"
} else {
  $SlackBotToken.Trim()
}

$useAuto = $AutoDiscoverChannels.IsPresent
if (-not $useAuto -and [string]::IsNullOrWhiteSpace($Channels)) {
  $autoInput = Read-Host "Use auto-discover public channels? (Y/n)"
  $useAuto = [string]::IsNullOrWhiteSpace($autoInput) -or $autoInput.Trim().ToLower() -eq "y"
}

if ($useAuto) {
  Write-Host "Discovering public channels..." -ForegroundColor Cyan
  $channelItems = Get-PublicChannelsFromSlack -Token $slackBotToken
} else {
  $channelRaw = if ([string]::IsNullOrWhiteSpace($Channels)) {
    Read-NonEmpty "Channel list (example: dev:C0123456789,ops:C0987654321)"
  } else {
    $Channels.Trim()
  }
  $channelItems = Parse-ChannelPairs -Raw $channelRaw
}

New-Item -ItemType Directory -Path $mainDirResolved -Force | Out-Null

$serverEntryPosix = Convert-ToPosixPath -PathValue ([System.IO.Path]::GetFullPath($serverEntry))
$workspaceRows = @()

foreach ($ch in @($channelItems)) {
  $rawWsName = Get-FieldValue -Obj $ch -Names @("Name", "name", "workspace", "workspace_name")
  $rawChannelId = Get-FieldValue -Obj $ch -Names @("ChannelId", "channel_id", "Id", "id")

  if ([string]::IsNullOrWhiteSpace([string]$rawChannelId) -and $ch -is [string]) {
    $kv = $ch -split ":", 2
    if ($kv.Count -eq 2) {
      $rawWsName = $kv[0]
      $rawChannelId = $kv[1]
    }
  }

  if ([string]::IsNullOrWhiteSpace([string]$rawChannelId)) {
    throw "Cannot resolve channel id from item: $($ch | ConvertTo-Json -Compress)"
  }

  $wsName = To-SafeName -Name ([string]$rawWsName)
  if ([string]::IsNullOrWhiteSpace($wsName)) {
    $wsName = "channel-" + ([string]$rawChannelId).ToLower()
  }
  $channelId = [string]$rawChannelId

  $wsDir = Join-Path $mainDirResolved $wsName
  $wsCodexDir = Join-Path $wsDir ".codex"
  $wsPromptsDir = Join-Path $wsCodexDir "prompts"
  $wsStateDir = Join-Path $wsDir ".mcp-state/slack"

  New-Item -ItemType Directory -Path $wsDir -Force | Out-Null
  New-Item -ItemType Directory -Path $wsCodexDir -Force | Out-Null
  New-Item -ItemType Directory -Path $wsPromptsDir -Force | Out-Null
  New-Item -ItemType Directory -Path $wsStateDir -Force | Out-Null

  $wsStateDirPosix = Convert-ToPosixPath -PathValue ([System.IO.Path]::GetFullPath($wsStateDir))
  $configPath = Join-Path $wsCodexDir "config.toml"

  $envPairs = @(
    'SLACK_BOT_TOKEN = "' + $slackBotToken + '"'
    'SLACK_DEFAULT_CHANNEL = "' + $channelId + '"'
    'MCP_STATE_DIR = "' + $wsStateDirPosix + '"'
  )
  $envLine = "env = { " + ($envPairs -join ", ") + " }"

  $configToml = @(
    'approval_policy = "never"'
    'sandbox_mode = "workspace-write"'
    ""
    "[mcp_servers.slack]"
    'command = "node"'
    'args = ["' + $serverEntryPosix + '"]'
    $envLine
    "tool_timeout_sec = 300"
    "required = true"
  ) -join "`r`n"

  Write-Utf8NoBom -Path $configPath -Value $configToml

  $sourcePrompts = Join-Path $repoRootPath "codex-prompts"
  if (Test-Path $sourcePrompts) {
    Get-ChildItem -Path $sourcePrompts -Filter "*.md" -File | ForEach-Object {
      Copy-Item -Path $_.FullName -Destination (Join-Path $wsPromptsDir $_.Name) -Force
    }
  }

  $launcherPath = Join-Path $wsDir "start-codex.ps1"
  $launcher = @(
    'Set-StrictMode -Version Latest'
    '$ErrorActionPreference = "Stop"'
    '$ws = Split-Path -Parent $MyInvocation.MyCommand.Path'
    'Set-Location $ws'
    'Write-Host "Workspace: $ws"'
    '$repoRoot = Resolve-Path (Join-Path $ws "../..")'
    '$bridgePath = Join-Path $repoRoot "mcp-servers/slack/dist/app-server-approval-bridge.js"'
    ''
    '# Load env file from workspace first, then shared slack server env.'
    '$envCandidates = @('
    '  (Join-Path $ws ".env"),'
    '  (Join-Path $repoRoot "mcp-servers/slack/.env")'
    ')'
    ''
    'foreach ($envFile in $envCandidates) {'
    '  if (Test-Path $envFile) {'
    '    Write-Host "Loading env file: $envFile"'
    '    Get-Content $envFile | ForEach-Object {'
    '      $line = $_.Trim()'
    '      if ([string]::IsNullOrWhiteSpace($line)) { return }'
    '      if ($line.StartsWith("#")) { return }'
    '      $eq = $line.IndexOf("=")'
    '      if ($eq -lt 1) { return }'
    ''
    '      $name = $line.Substring(0, $eq).Trim()'
    '      $value = $line.Substring($eq + 1).Trim()'
    ''
    '      if ($value.StartsWith(''"'') -and $value.EndsWith(''"'')) {'
    '        if ($value.Length -ge 2) {'
    '          $value = $value.Substring(1, $value.Length - 2)'
    '        }'
    '      }'
    ''
    '      [Environment]::SetEnvironmentVariable($name, $value, "Process")'
    '    }'
    '    break'
    '  }'
    '}'
    ''
    '# Resolve codex executable for bridge child process.'
    'if ([string]::IsNullOrWhiteSpace($env:CODEX_BIN)) {'
    '  $codexCmd = Get-Command codex -ErrorAction SilentlyContinue'
    '  if ($codexCmd) {'
    '    [Environment]::SetEnvironmentVariable("CODEX_BIN", $codexCmd.Source, "Process")'
    '  }'
    '}'
    ''
    'if (-not (Test-Path $bridgePath)) {'
    '  throw "Missing bridge build output: $bridgePath`nRun npm run build in mcp-servers/slack first."'
    '}'
    'if ([string]::IsNullOrWhiteSpace($env:APP_SERVER_APPROVAL_CHANNEL) -and [string]::IsNullOrWhiteSpace($env:SLACK_DEFAULT_CHANNEL)) {'
    '  Write-Warning "APP_SERVER_APPROVAL_CHANNEL or SLACK_DEFAULT_CHANNEL is not set. Approvals may fail."'
    '}'
    'Write-Host "Starting Codex app-server approval bridge..."'
    'node $bridgePath'
  ) -join "`r`n"
  Write-Utf8NoBom -Path $launcherPath -Value $launcher

  $manualLauncherPath = Join-Path $wsDir "start-codex-manual.ps1"
  $manualLauncher = @(
    'Set-StrictMode -Version Latest'
    '$ErrorActionPreference = "Stop"'
    '$ws = Split-Path -Parent $MyInvocation.MyCommand.Path'
    'Set-Location $ws'
    'Write-Host "Workspace: $ws"'
    'codex'
  ) -join "`r`n"
  Write-Utf8NoBom -Path $manualLauncherPath -Value $manualLauncher

  $workspaceRows += [PSCustomObject]@{
    name       = $wsName
    channel_id = $channelId
    workspace  = [System.IO.Path]::GetFullPath($wsDir)
    config     = [System.IO.Path]::GetFullPath($configPath)
    launcher   = [System.IO.Path]::GetFullPath($launcherPath)
    manual_launcher = [System.IO.Path]::GetFullPath($manualLauncherPath)
  }
}

$manifestPath = Join-Path $mainDirResolved "workspace-map.json"
Write-Utf8NoBom -Path $manifestPath -Value ($workspaceRows | ConvertTo-Json -Depth 4)

$openScriptPath = Join-Path $mainDirResolved "open-workspace.ps1"
$openScript = @(
  'Set-StrictMode -Version Latest'
  '$ErrorActionPreference = "Stop"'
  '$root = Split-Path -Parent $MyInvocation.MyCommand.Path'
  '$mapPath = Join-Path $root "workspace-map.json"'
  'if (-not (Test-Path $mapPath)) { throw "workspace-map.json not found: $mapPath" }'
  '$items = Get-Content $mapPath | ConvertFrom-Json'
  '$target = if ($args.Count -gt 0) { $args[0] } else { Read-Host "workspace name" }'
  '$row = $items | Where-Object { $_.name -eq $target } | Select-Object -First 1'
  'if ($null -eq $row) { throw "workspace not found: $target" }'
  '$launcher = Join-Path $row.workspace "start-codex.ps1"'
  'if (-not (Test-Path $launcher)) { throw "launcher not found: $launcher" }'
  '& $launcher'
) -join "`r`n"
Write-Utf8NoBom -Path $openScriptPath -Value $openScript

Write-Host ""
Write-Host "Completed:" -ForegroundColor Green
Write-Host "  Main Dir : $mainDirResolved"
Write-Host "  Manifest : $manifestPath"
Write-Host ""
Write-Host "Workspaces:" -ForegroundColor Green
foreach ($row in $workspaceRows) {
  Write-Host "  - $($row.name) -> $($row.channel_id)"
  Write-Host "    $($row.workspace)"
}
Write-Host ""
Write-Host "How to run:"
Write-Host "  1) Run start-codex.ps1 in each workspace (app-server approval bridge)"
Write-Host "  2) Or run $openScriptPath <workspace-name>"

