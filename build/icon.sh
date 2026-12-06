#!/bin/sh
# Renders the app icon from build/icon.svg (ImageMagick):
#   build/icon.png   1024 px, for the installers (electron-builder)
#   src/icon.png      256 px, the window's icon at runtime
cd "$(dirname "$0")/.." || exit 1
magick -background none -density 1200 build/icon.svg -resize 1024x1024 -depth 8 build/icon.png
magick build/icon.png -resize 256x256 src/icon.png
