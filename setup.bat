@echo off
chcp 65001 > nul
setlocal enabledelayedexpansion

if not exist bin mkdir bin
if not exist downloads mkdir downloads

:: ---- yt-dlp.exe ----
if exist bin\yt-dlp.exe (
    echo [SKIP] bin\yt-dlp.exe already exists
) else (
    echo Downloading yt-dlp.exe...
    aria2c --dir=bin --out=yt-dlp.exe -x4 --continue=true "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe"
)

:: ---- ffmpeg (BtbN static) ----
if exist bin\ffmpeg.exe (
    echo [SKIP] bin\ffmpeg.exe already exists
) else (
    echo Downloading ffmpeg...
    aria2c --dir=bin --out=ffmpeg.zip -x4 --continue=true "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip"
    powershell -NoProfile -Command "Expand-Archive -Path 'bin\ffmpeg.zip' -DestinationPath 'bin\ffmpeg_tmp' -Force"
    powershell -NoProfile -Command "Copy-Item (Get-ChildItem 'bin\ffmpeg_tmp\*\bin\ffmpeg.exe' | Select-Object -First 1).FullName 'bin\ffmpeg.exe'"
    rmdir /s /q bin\ffmpeg_tmp
    del bin\ffmpeg.zip
)

:: ---- npm + build ----
npm install --ignore-scripts
npm run build

echo.
echo === Done ===
echo Run in 3 terminals:
echo   1. docker compose up -d
echo   2. npm run dev:bot
echo   3. npm run dev:worker
endlocal
pause
