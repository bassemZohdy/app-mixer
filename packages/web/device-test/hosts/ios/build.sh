#!/bin/sh
# Builds the app that ios-storage-loss.mjs uses, for the iOS Simulator, with the selected Xcode:
#   sh build.sh <new folder>     writes <new folder>/Host.app
set -eu
source=$(cd "$(dirname "$0")" && pwd)
mkdir "$1" "$1/Host.app"
cp "$source/Info.plist" "$1/Host.app/"
xcrun -sdk iphonesimulator clang -target "$(uname -m)-apple-ios17.0-simulator" -fobjc-arc -Wall -framework UIKit -framework WebKit -framework CoreGraphics -o "$1/Host.app/Host" "$source/Host.m"
codesign --sign - "$1/Host.app"
