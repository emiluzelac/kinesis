# Synthetic decoder fixture

`vfr-test-pattern.webm.base64` is a base64-encoded 5,922-byte VP9/WebM clip generated for regression testing. It contains an FFmpeg test pattern, no people or source recordings.

SHA-256 of decoded bytes: `ddb20f3260d2202515cb02118ef63e36a000787234a38c92cbb0e2e822b49eb2`.

The four independently inspected FFprobe presentation timestamps are `0`, `50,000`, `200,000`, and `350,000` microseconds. The file duration is `400,000` microseconds. This exercises a short, variable-rate source and catches fabricated one-second durations or nominal 30-fps frame stepping.

Reproduction command:

```sh
ffmpeg -f lavfi -i testsrc2=size=160x120:rate=20:duration=0.4 \
  -vf "select='eq(n,0)+eq(n,1)+eq(n,4)+eq(n,7)'" \
  -fps_mode vfr -c:v libvpx-vp9 -an vfr-test-pattern.webm
ffprobe -v error -select_streams v:0 -show_entries frame=pts_time -of json vfr-test-pattern.webm
```

The byte hash can vary with the encoder version. The checked-in fixture is the stable regression input. These tests validate software behavior, not recognition accuracy on people.
