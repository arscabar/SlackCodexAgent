Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = Resolve-Path (Join-Path $scriptDir "..")
$repoRootPath = $repoRoot.Path
$defaultMainDir = Join-Path $repoRootPath "workspaces"
$setupScript = Join-Path $scriptDir "setup-channel-workspaces.ps1"

if (-not (Test-Path $setupScript)) {
  [System.Windows.Forms.MessageBox]::Show(
    "Required script not found: $setupScript",
    "Error",
    [System.Windows.Forms.MessageBoxButtons]::OK,
    [System.Windows.Forms.MessageBoxIcon]::Error
  ) | Out-Null
  exit 1
}

$form = New-Object System.Windows.Forms.Form
$form.Text = "Codex Slack Workspace Setup (OpenAI)"
$form.Size = New-Object System.Drawing.Size(760, 640)
$form.StartPosition = "CenterScreen"
$form.FormBorderStyle = "FixedDialog"
$form.MaximizeBox = $false
$form.MinimizeBox = $false

$labelTitle = New-Object System.Windows.Forms.Label
$labelTitle.Text = "Workspace setup per channel (OpenAI only)"
$labelTitle.Font = New-Object System.Drawing.Font("Segoe UI", 12, [System.Drawing.FontStyle]::Bold)
$labelTitle.AutoSize = $true
$labelTitle.Location = New-Object System.Drawing.Point(20, 16)
$form.Controls.Add($labelTitle)

$labelDesc = New-Object System.Windows.Forms.Label
$labelDesc.Text = "Default: auto-discover public channels (requires channels:read)"
$labelDesc.AutoSize = $true
$labelDesc.Location = New-Object System.Drawing.Point(22, 46)
$form.Controls.Add($labelDesc)

$lblMain = New-Object System.Windows.Forms.Label
$lblMain.Text = "Main directory"
$lblMain.AutoSize = $true
$lblMain.Location = New-Object System.Drawing.Point(22, 80)
$form.Controls.Add($lblMain)

$txtMain = New-Object System.Windows.Forms.TextBox
$txtMain.Size = New-Object System.Drawing.Size(600, 24)
$txtMain.Location = New-Object System.Drawing.Point(22, 102)
$txtMain.Text = $defaultMainDir
$form.Controls.Add($txtMain)

$btnBrowse = New-Object System.Windows.Forms.Button
$btnBrowse.Text = "Browse"
$btnBrowse.Size = New-Object System.Drawing.Size(96, 25)
$btnBrowse.Location = New-Object System.Drawing.Point(634, 100)
$btnBrowse.Add_Click({
  $dlg = New-Object System.Windows.Forms.FolderBrowserDialog
  $dlg.SelectedPath = $txtMain.Text
  if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
    $txtMain.Text = $dlg.SelectedPath
  }
})
$form.Controls.Add($btnBrowse)

$lblToken = New-Object System.Windows.Forms.Label
$lblToken.Text = "SLACK_BOT_TOKEN"
$lblToken.AutoSize = $true
$lblToken.Location = New-Object System.Drawing.Point(22, 142)
$form.Controls.Add($lblToken)

$txtToken = New-Object System.Windows.Forms.TextBox
$txtToken.Size = New-Object System.Drawing.Size(708, 24)
$txtToken.Location = New-Object System.Drawing.Point(22, 164)
$txtToken.UseSystemPasswordChar = $false
$form.Controls.Add($txtToken)


$chkMaskSecrets = New-Object System.Windows.Forms.CheckBox
$chkMaskSecrets.Text = "Mask token"
$chkMaskSecrets.Checked = $false
$chkMaskSecrets.AutoSize = $true
$chkMaskSecrets.Location = New-Object System.Drawing.Point(22, 254)
$chkMaskSecrets.Add_CheckedChanged({
  $txtToken.UseSystemPasswordChar = $chkMaskSecrets.Checked
})
$form.Controls.Add($chkMaskSecrets)

$chkAuto = New-Object System.Windows.Forms.CheckBox
$chkAuto.Text = "Use auto-discover public channels (recommended)"
$chkAuto.Checked = $true
$chkAuto.AutoSize = $true
$chkAuto.Location = New-Object System.Drawing.Point(22, 282)
$form.Controls.Add($chkAuto)

$lblChannels = New-Object System.Windows.Forms.Label
$lblChannels.Text = "Manual channels (used only when auto-discover is OFF, one per line: workspace_name:CHANNEL_ID)"
$lblChannels.AutoSize = $true
$lblChannels.Location = New-Object System.Drawing.Point(22, 312)
$form.Controls.Add($lblChannels)

$txtChannels = New-Object System.Windows.Forms.TextBox
$txtChannels.Multiline = $true
$txtChannels.ScrollBars = "Vertical"
$txtChannels.Size = New-Object System.Drawing.Size(708, 190)
$txtChannels.Location = New-Object System.Drawing.Point(22, 334)
$txtChannels.Text = "dev:C0123456789`r`nops:C0987654321"
$txtChannels.Enabled = $false
$form.Controls.Add($txtChannels)

$chkAuto.Add_CheckedChanged({
  $txtChannels.Enabled = -not $chkAuto.Checked
})

$btnRun = New-Object System.Windows.Forms.Button
$btnRun.Text = "Run setup"
$btnRun.Size = New-Object System.Drawing.Size(120, 36)
$btnRun.Location = New-Object System.Drawing.Point(486, 530)
$form.Controls.Add($btnRun)

$btnCancel = New-Object System.Windows.Forms.Button
$btnCancel.Text = "Cancel"
$btnCancel.Size = New-Object System.Drawing.Size(120, 36)
$btnCancel.Location = New-Object System.Drawing.Point(610, 530)
$btnCancel.Add_Click({ $form.Close() })
$form.Controls.Add($btnCancel)

$btnRun.Add_Click({
  try {
    $mainDir = $txtMain.Text.Trim()
    $token = $txtToken.Text.Trim()
    $useAuto = $chkAuto.Checked

    if ([string]::IsNullOrWhiteSpace($mainDir)) {
      throw "Please enter Main directory."
    }
    if ([string]::IsNullOrWhiteSpace($token)) {
      throw "Please enter SLACK_BOT_TOKEN."
    }

    $params = @{
      MainDir       = $mainDir
      SlackBotToken = $token
    }

    if ($useAuto) {
      $params["AutoDiscoverChannels"] = $true
    } else {
      $channelLines = @(
        $txtChannels.Lines |
          ForEach-Object { $_.Trim() } |
          Where-Object { -not [string]::IsNullOrWhiteSpace($_) }
      )
      if ($channelLines.Count -eq 0) {
        throw "In manual mode, add at least one channel."
      }
      $params["Channels"] = ($channelLines -join ",")
    }

    & $setupScript @params

    $result = [System.Windows.Forms.MessageBox]::Show(
      "Setup completed.`nMain directory: $mainDir`nOpen folder now?",
      "Completed",
      [System.Windows.Forms.MessageBoxButtons]::YesNo,
      [System.Windows.Forms.MessageBoxIcon]::Information
    )

    if ($result -eq [System.Windows.Forms.DialogResult]::Yes) {
      Start-Process explorer.exe $mainDir
    }

    $form.Close()
  } catch {
    [System.Windows.Forms.MessageBox]::Show(
      $_.Exception.Message,
      "Setup failed",
      [System.Windows.Forms.MessageBoxButtons]::OK,
      [System.Windows.Forms.MessageBoxIcon]::Error
    ) | Out-Null
  }
})

[void]$form.ShowDialog()
