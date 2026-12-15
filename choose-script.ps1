param(
  [string]$InitialDirectory = ''
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms

# A synthetic Alt tap gives this background-spawned child process the foreground
# permission Windows needs to raise the dialog above DSH.
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class NativeAltKey {
  [DllImport("user32.dll")]
  public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
}
"@
[NativeAltKey]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
[NativeAltKey]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)

[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$dialog = New-Object System.Windows.Forms.OpenFileDialog
$dialog.Title = '选择要运行的脚本'
$dialog.Filter = '脚本文件 (*.bat;*.cmd;*.ps1)|*.bat;*.cmd;*.ps1'
$dialog.FilterIndex = 1
$dialog.CheckFileExists = $true
$dialog.CheckPathExists = $true
$dialog.Multiselect = $false
$dialog.RestoreDirectory = $true

if ($InitialDirectory -ne '' -and (Test-Path -LiteralPath $InitialDirectory)) {
  $dialog.InitialDirectory = $InitialDirectory
}

$result = $dialog.ShowDialog()
if ($result -eq [System.Windows.Forms.DialogResult]::OK) {
  Write-Output ('DSH_RUN_SCRIPT_PATH=' + $dialog.FileName)
}

exit 0
