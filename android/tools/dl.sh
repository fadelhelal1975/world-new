#!/bin/bash
set -e
cd "$(dirname "$0")"
echo "== JDK 17 (Temurin)"
[ -f jdk.zip ] || curl -fL --retry 3 -o jdk.zip "https://api.adoptium.net/v3/binary/latest/17/ga/windows/x64/jdk/hotspot/normal/eclipse"
ls -la jdk.zip
echo "== Android command-line tools"
[ -f cmdline.zip ] || curl -fL --retry 3 -o cmdline.zip "https://dl.google.com/android/repository/commandlinetools-win-11076708_latest.zip"
ls -la cmdline.zip
echo ALL_DONE
