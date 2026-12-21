# Synthetic presentation-origin regressions

These fixtures contain FFmpeg test patterns, no people or source recordings. They test timing support, not behavior-recognition accuracy.

| Fixture | Decoded bytes | SHA-256 | Expected behavior |
| --- | ---: | --- | --- |
| `offset-origin.webm.base64` | 3,590 | `c3e20625a72359a69051cdfb3560e32989bc481aef9c9285eb0c6032c81c511e` | Start uploaded video at review time zero and keep the 2-second offset for playback. |
| `zero-origin-edit-list.mp4.base64` | 6,634 | `acebcc908d272bc38668688d13f4b815d107c32ae2ed6c2fa48ae97df0b881be` | Accept a zero-based presented timeline with a negative decode-preroll frame. |

## Observed browser behavior

A focused Chromium 158.0.8127.0 experiment compared Mediabunny 1.66.7 decoded PTS with `HTMLVideoElement.requestVideoFrameCallback().mediaTime`.

For both a generated VP9/WebM and a generated H.264/MP4 with `-output_ts_offset 2`, native PTS and browser-presented PTS were `[2, 2.25, 2.5, 2.75]` seconds. The browser's initial `currentTime` was 2 seconds. Subtracting the first PTS only from analysis would therefore misalign playback. WebM end bounds agreed at 3 seconds. For this particular shifted MP4, the decoder's packet end was 3 seconds while the browser reported a 2.75-second duration.

A copy-trimmed MP4 edit-list fixture has decoded PTS `[-0.25, 0, 0.25, 0.5, 0.75]`. Chromium presents `[0, 0.25, 0.5, 0.75]`, with a 1-second end bound matching the demuxed timeline. The negative preroll is excluded from measurement.

For WebM uploads, the earliest nonnegative video packet timestamp defines review time zero. The decoder checks the first presented frame against that origin. Audio, excerpts and frame indexes share the same offset. Seeking adds it back to reach the source timestamp. The original bytes and hash stay intact. Other containers with a positive starting offset remain unsupported. Camera captures with an unverified live clock retain their original download and separate conversion path.

## Reproduction

Generated using FFmpeg 7.1.6:

```sh
ffmpeg -f lavfi -i testsrc2=size=96x64:rate=4:duration=1 \
  -c:v libvpx-vp9 -pix_fmt yuv420p -fps_mode passthrough \
  -output_ts_offset 2 offset.webm

ffmpeg -f lavfi -i testsrc2=size=96x64:rate=4:duration=1 \
  -c:v libx264 -pix_fmt yuv420p -bf 0 -fps_mode passthrough \
  -output_ts_offset 2 offset.mp4

ffmpeg -f lavfi -i testsrc2=size=96x64:rate=4:duration=1.5 \
  -c:v libx264 -pix_fmt yuv420p -bf 0 -g 8 base.mp4
ffmpeg -ss 0.25 -i base.mp4 -t 1 -c copy \
  -avoid_negative_ts disabled -use_editlist 1 edit-list.mp4

ffprobe -v error -show_entries stream=start_time,duration \
  -show_entries packet=pts_time,duration_time,flags -of json edit-list.mp4
```

Encoded bytes may differ across encoder versions; the checked-in base64 inputs are the fixed regression fixtures. The normal decoder unit suite demuxes their real bytes and verifies WebM offset handling and MP4 preroll. The browser audit also uses 7 ms and 24 ms lead-ins.
