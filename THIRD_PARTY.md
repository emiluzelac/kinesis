# Third-party software and assets

The lockfile pins the software dependencies. The production build emits bundled package notices under `licenses/bundled-dependencies.txt`, plus the MediaPipe SDK license and notice. Preserve those files and the [asset notices](public/licenses/) when distributing a build. The table below explains the main sources and the separately loaded assets.

## Video, audio, and language models

| Component | Source and terms |
| --- | --- |
| MediaPipe Tasks Vision | The [SDK](https://www.npmjs.com/package/@mediapipe/tasks-vision/v/1.4.0) is licensed under Apache 2.0. The build copies its verified WebAssembly module and loader. |
| Face, hand, and pose models | The [installer](config/prepare-assets.mjs) downloads Google's unmodified float16 version 1 models. The [pinned hashes](config/vision-assets.ts) match the Apache 2.0 model cards for [Face Landmarker](https://huggingface.co/litert-community/MediaPipe-FaceLandmarker/blob/cfb66f449dc5cb9f8dada3d52174d4cdae1c9ef1/README.md), [Hand Landmarker Full](https://huggingface.co/litert-community/MediaPipe-HandLandmarker-Full/blob/74806d5014cdd5bd6ce94a80a0e4e93ae4cf2f9b/README.md), and [Pose Landmarker Lite](https://huggingface.co/litert-community/MediaPipe-PoseLandmarker-Lite/blob/105f65fd3484e46a25fe517a3722932d4392083c/README.md). The build includes the Apache 2.0 terms in `licenses/mediapipe-license.txt`. |
| MediaBunny | [MediaBunny 1.66.7](https://www.npmjs.com/package/mediabunny/v/1.66.7) is covered by the [Mozilla Public License 2.0](https://www.mozilla.org/MPL/2.0/). The [published package](https://registry.npmjs.org/mediabunny/-/mediabunny-1.66.7.tgz) includes the unmodified source in its `src/` directory. |
| Voice activity detection | The [WebAssembly wrapper](https://github.com/OzymandiasTheGreat/libfvad-wasm) uses WebRTC code through libfvad. Preserve the [license](public/licenses/libfvad.txt) and [patent grant](public/licenses/libfvad-patents.txt). |
| Speech and passage matching | [Transformers.js](public/licenses/transformers-js.txt), [Jinja](public/licenses/jinja.txt), and [ONNX Runtime](public/licenses/onnxruntime.txt). [OpenAI](https://github.com/openai/whisper#license) publishes Whisper code and weights under MIT. The [Whisper Tiny English model card](https://huggingface.co/openai/whisper-tiny.en) and [MiniLM conversion](https://huggingface.co/Xenova/all-MiniLM-L6-v2) also identify Apache 2.0 terms. Both license texts accompany the [model notices](public/licenses/language-models.txt). See the [pinned conversions](config/language-models.json). |
| Hashing and PDF reports | [Noble hashes](public/licenses/noble-hashes.txt) and [jsPDF](public/licenses/jspdf.txt) use the MIT license. |

The pose model targets a single person. Overlapping people, partial views, and camera cuts can make measurements unreliable. Use recordings you have permission to review. The models are unsuitable for surveillance, identity recognition, or decisions about someone's health or safety. Model licenses do not establish rights to training data or to user recordings.

## Interface and examples

- Emil Uzelac authored the [Graphite components and theme](https://github.com/emiluzelac/graphite/tree/e876b46cde2f9f5b7126f935240109b274357e06) adapted for Kinesis. The copies included in Kinesis are covered by [MPL 2.0](LICENSE). This grant applies only to the included code and leaves the separate Graphite repository's terms unchanged.
- [Icona](https://github.com/emiluzelac/icona) supplies icons derived from Solar by 480 Design. Preserve the [CC BY 4.0 attribution](public/licenses/icona.txt).
- The local DM Sans font and its PDF instances are covered by the [SIL Open Font License](public/licenses/dm-sans-OFL.txt).
- The [Kinesis wordmark and brand icon](TRADEMARKS.md) are separate from the Icona artwork. The README header, guide screenshots, and social previews use generated portraits. The header is an illustration. Only the guide screenshots show the actual review interface.
- Decoder test clips are synthetic patterns. Reproduction details appear in [the fixture notes](tests/fixtures/README.md) and [timestamp tests](src/services/fixtures/README.md).
