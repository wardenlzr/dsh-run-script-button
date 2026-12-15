param()

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

# Loaded once per warm helper process. The Host keeps this process alive and
# sends one CHOOSE request per right-click, avoiding the ~1.2s PowerShell +
# WinForms + Add-Type startup on every click.
Add-Type -AssemblyName System.Windows.Forms

# A synthetic Alt tap gives this background-spawned child process the foreground
# permission Windows needs to raise the dialog above DSH. Compiling it once in
# the warm process keeps subsequent dialogs cheap.
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class NativeAltKey {
  [DllImport("user32.dll")]
  public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
}
"@

function Send-ChooserReply([string]$reply) {
  [Console]::Out.WriteLine($reply)
  [Console]::Out.Flush()
}

Send-ChooserReply 'DSH_CHOOSER_READY'

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $line = $line.Trim()
  if ($line -eq '') { continue }
  if ($line -eq 'QUIT') { break }

  if (-not $line.StartsWith('CHOOSE ')) {
    Send-ChooserReply ('ERR ' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('未知的选择器命令')))
    continue
  }

  $dialog = $null
  try {
    $encoded = $line.Substring(7)
    $initialDirectory = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($encoded))

    [NativeAltKey]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
    [NativeAltKey]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)

    $dialog = New-Object System.Windows.Forms.OpenFileDialog
    $dialog.Title = '选择要运行的脚本'
    $dialog.Filter = '脚本文件 (*.bat;*.cmd;*.ps1)|*.bat;*.cmd;*.ps1'
    $dialog.FilterIndex = 1
    $dialog.CheckFileExists = $true
    $dialog.CheckPathExists = $true
    $dialog.Multiselect = $false
    $dialog.RestoreDirectory = $true

    if ($initialDirectory -ne '' -and (Test-Path -LiteralPath $initialDirectory -PathType Container)) {
      $dialog.InitialDirectory = $initialDirectory
    }

    $result = $dialog.ShowDialog()
    if ($result -eq [System.Windows.Forms.DialogResult]::OK) {
      $pathBytes = [Text.Encoding]::UTF8.GetBytes($dialog.FileName)
      Send-ChooserReply ('OK ' + [Convert]::ToBase64String($pathBytes))
    } else {
      Send-ChooserReply 'CANCEL'
    }
  } catch {
    $message = $_.Exception.Message
    Send-ChooserReply ('ERR ' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($message)))
  } finally {
    if ($null -ne $dialog) { $dialog.Dispose() }
  }
}
