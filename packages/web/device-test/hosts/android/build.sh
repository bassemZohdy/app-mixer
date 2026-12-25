#!/bin/sh
# Builds the app that android-storage-loss.mjs backs up and restores, with the newest tools and platform of the Android SDK in ANDROID_HOME:
#   sh build.sh <new folder>     writes <new folder>/host.apk
set -eu
source=$(cd "$(dirname "$0")" && pwd)
tools=$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)
platform=$(ls -d "$ANDROID_HOME"/platforms/android-[0-9]* | sort -V | tail -1)/android.jar
mkdir "$1"
cd "$1"
"$tools/aapt2" link -o host.apk --manifest "$source/AndroidManifest.xml" -I "$platform"
mkdir classes
javac --release 11 -Xlint:-options -classpath "$platform" -d classes "$source/Host.java"
"$tools/d8" --min-api 24 --lib "$platform" --output . classes/dev/appmixer/storagehost/Host.class
zip -q host.apk classes.dex
"$tools/zipalign" 4 host.apk aligned.apk
keytool -genkeypair -keystore key -storepass storagehost -alias host -keyalg RSA -dname CN=host -validity 2
"$tools/apksigner" sign --ks key --ks-pass pass:storagehost --out host.apk aligned.apk
