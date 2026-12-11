@echo off
powershell.exe -NoProfile -Command "$key = Get-Content -LiteralPath (Join-Path '%~dp0' 'data/cloudflare-access.dpapi') -ErrorAction Stop | ConvertTo-SecureString; $secret = [System.Net.NetworkCredential]::new('', $key).Password; Set-Clipboard -Value $secret; Start-Process 'https://moodchiliar-travels.dennis-cc7.workers.dev'"
if errorlevel 1 pause
