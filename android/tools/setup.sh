#!/bin/bash
cd "$(dirname "$0")"
python - <<'PY'
import zipfile, os
for z, d in (("jdk.zip", "."), ("cmdline.zip", "sdk-tmp")):
    zipfile.ZipFile(z).extractall(d)
print("extracted")
PY
JDK_DIR=$(ls -d jdk-17* | head -1); echo "JDK dir: $JDK_DIR"
mkdir -p sdk/cmdline-tools && rm -rf sdk/cmdline-tools/latest && mv sdk-tmp/cmdline-tools sdk/cmdline-tools/latest && rmdir sdk-tmp
export JAVA_HOME="$(pwd)/$JDK_DIR"; export PATH="$JAVA_HOME/bin:$PATH"
java -version 2>&1 | head -1
SDKM="sdk/cmdline-tools/latest/bin/sdkmanager.bat"
yes | cmd //c "$SDKM" --sdk_root="$(cygpath -w "$(pwd)/sdk")" --licenses > licenses.log 2>&1; tail -2 licenses.log
cmd //c "$SDKM" --sdk_root="$(cygpath -w "$(pwd)/sdk")" "platforms;android-34" "build-tools;34.0.0" "platform-tools" > sdk-install.log 2>&1
tail -5 sdk-install.log
echo SETUP_DONE
