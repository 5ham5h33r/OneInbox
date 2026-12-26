@echo off
rem Rebuilds the engine after changing anything in this folder. Needs Go 1.26 or newer.
cd /d "%~dp0"
if not exist go.sum go mod tidy || exit /b 1
set CGO_ENABLED=0
set GOOS=android
set GOARCH=arm64
go build -trimpath -ldflags="-s -w" -o ..\app\src\main\jniLibs\arm64-v8a\libengine.so . || exit /b 1
set GOOS=linux
set GOARCH=amd64
go build -trimpath -ldflags="-s -w" -o ..\app\src\main\jniLibs\x86_64\libengine.so . || exit /b 1
echo Done. Run the app again from Android Studio.
