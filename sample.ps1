param(
  [string]$Message = '示例脚本'
)
$stamp = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
Write-Output "已运行示例脚本：$Message（$stamp）"
