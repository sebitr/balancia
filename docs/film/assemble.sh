#!/bin/sh
# Join the rendered frames and the soundtrack into the two files that ship.
#
#   build/balancia-film-master.mp4   near-lossless, for the GitHub Pages player
#   ../assets/balancia-intro.mp4     under 10 MB, for the README
#   ../assets/balancia-film-cover.jpg
#
# Both are H.264 in yuv420p with the index at the front (`+faststart`), which
# is what plays everywhere a README or a <video> tag is shown. The README copy
# is encoded in two passes to a bitrate rather than to a quality, because the
# limit it has to respect is a size: GitHub refuses a larger attachment.
set -eu

HERE="$(cd "$(dirname "$0")" && pwd)"
BUILD="$HERE/build"
ASSETS="$HERE/../assets"
FPS=60
SECONDS_LONG=52
# 9.3 MB for the whole file, less the sound.
AUDIO_KBPS=128
VIDEO_KBPS=$(( 9300 * 8 / SECONDS_LONG - AUDIO_KBPS ))

COMMON="-pix_fmt yuv420p -colorspace bt709 -color_primaries bt709 -color_trc bt709 -movflags +faststart"
FRAMES="-framerate $FPS -i $BUILD/frames/%05d.png"
# PNG frames are full-range RGB; say so, and what they are to become.
FILTER="scale=in_range=full:out_range=tv:out_color_matrix=bt709,format=yuv420p"

echo "master…"
ffmpeg -v error -y $FRAMES -i "$BUILD/soundtrack.wav" \
  -vf "$FILTER" -c:v libx264 -preset slow -crf 15 -profile:v high $COMMON \
  -c:a aac -b:a 192k -shortest "$BUILD/balancia-film-master.mp4"

echo "README copy at ${VIDEO_KBPS}k…"
ffmpeg -v error -y $FRAMES -vf "$FILTER" -c:v libx264 -preset veryslow \
  -b:v "${VIDEO_KBPS}k" -profile:v high -g 120 -pass 1 -passlogfile "$BUILD/pass" \
  -an -f null /dev/null
ffmpeg -v error -y $FRAMES -i "$BUILD/soundtrack.wav" \
  -vf "$FILTER" -c:v libx264 -preset veryslow \
  -b:v "${VIDEO_KBPS}k" -maxrate "$(( VIDEO_KBPS * 2 ))k" -bufsize "$(( VIDEO_KBPS * 4 ))k" \
  -profile:v high -g 120 -pass 2 -passlogfile "$BUILD/pass" $COMMON \
  -c:a aac -b:a "${AUDIO_KBPS}k" -shortest "$ASSETS/balancia-intro.mp4"

# The cover: the settled group, the film's one-frame summary.
ffmpeg -v error -y -i "$BUILD/frames/$(printf '%05d' $(( 39 * FPS ))).png" \
  -q:v 3 "$ASSETS/balancia-film-cover.jpg"

ls -l "$BUILD/balancia-film-master.mp4" "$ASSETS/balancia-intro.mp4" "$ASSETS/balancia-film-cover.jpg"
