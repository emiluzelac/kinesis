[![Kinesis — See more in every frame. A speaker in three moments with facial tracking points.](docs/kinesis-header.jpg)](https://kinesis-alpha.vercel.app/)

# Kinesis

*An [Emil Uzelac](https://github.com/emiluzelac) kinetoscope*

Kinesis helps you review a recorded conversation. Replay a pause, check a quote against the audio, and save a note about what to try next time. Video analysis and English transcription run in your browser by default.

[Open Kinesis](https://kinesis-alpha.vercel.app/) · [Illustrated guides](https://kinesis-alpha.vercel.app/docs/) · [Track one person](https://kinesis-alpha.vercel.app/docs/track-one-person/)

![Kinesis showing a sample recording with a tracked speaker, readings, and a timeline](public/guide-images/movement.jpg)

## Review a conversation

1. Import a video or start a camera session. Use only recordings you have permission to analyze.
2. For a group recording, turn off **Automatic read** before import. In the player, choose **Track one person**, select a face, and choose **Analyze selection**. You can also change the selection on a saved recording.
3. Use the timeline to replay an exchange. Check how much time each measurement covers. A gap in tracking can hide movement.
4. Open **View report**. Check the transcript and speaker labels against the original before using a quote or sharing a report.

Tracking follows the selected face by position and size. A cut, an obstruction, or a crossing can interrupt tracking. Speech and transcripts cover the whole recording. Kinesis cannot match a voice to a face.

**Research software.** A movement, pause, or expression can have several explanations. These measurements cannot establish intent, emotion, truthfulness, or a diagnosis. See the [validation requirements](docs/VALIDATION_REQUIREMENTS.md).

## Run locally

Use Node.js 24 and Bun 1.4.5. The first start or build needs internet access for the pinned model files. No hosted AI account or API key is required.

```sh
bun install --frozen-lockfile
bun run dev
```

Open the local URL printed by Vite. Use the same browser profile and site address to reopen saved sessions. Each port and hostname has its own storage.

The build checks the model and runtime bytes against the pinned digests in [vision assets](config/vision-assets.ts) and [language models](config/language-models.json). It prepares local files under `public/mediapipe/` and `public/language/`. Subsequent builds reuse verified files. See [third-party notices](THIRD_PARTY.md) for sources and terms.

### Recording limits

- MP4, MOV, and WebM files up to 512 MiB. Playback depends on browser codec support.
- Full tracking requires WebCodecs, module workers, and OffscreenCanvas. The limit is 30 minutes or 54,000 frames, whichever comes first.
- Automatic English transcripts support eligible recordings up to 15 minutes with detected speech. Private practice sessions skip automatic transcription.

## Privacy and storage

Kinesis stores sessions in the current browser profile. Before clearing site data or switching devices, back up the workspace and keep your original recordings separately. Backups can include transcripts and notes. They omit video files and private practice plans. A local link cannot transfer a session between devices.

The standard analysis processes recordings on the device. An optional [facial action unit provider](docs/AU_PROTOCOL.md) can receive face crops after separate configuration and authorization. Review [data handling and hosting](docs/PRIVACY.md) before configuring a provider or hosting Kinesis.

## Build and verify

```sh
bun run check
bun run preview
```

The check runs TypeScript, unit tests, and a production build. Install Poppler for the PDF text extraction tests. They skip when `pdftotext` is unavailable.

For browser checks, install the Playwright browsers with `bunx playwright install chromium firefox webkit`. You can point Chromium at an existing installation with `CHROMIUM_EXECUTABLE_PATH`. Media tests use FFmpeg and either the macOS system voice or espeak-ng. Run the following from a completed build.

```sh
bun run test:browser
bun run test:browser:production
bun run test:routes
bun run test:ui
bun run test:network
bun run test:network:production
bun run test:audio
bun run test:practice
bun run test:audit
```

The network checks observe the inference workers for a full reporting interval. Browser tests use isolated profiles and synthetic inputs. See [decoder fixtures](tests/fixtures/README.md) and [timestamp fixtures](src/services/fixtures/README.md).

### Hosting

Serve `dist/` over HTTPS and preserve the response headers in [vercel.json](vercel.json), especially the worker policy. The landing page and [guides](src/guides.tsx) render to static HTML. Workspace routes use `noindex`. The site URLs in the page metadata, sitemap, and crawler files refer to the hosted Kinesis site. Update those URLs together for a different deployment.

If you distribute a modified build, update the source link in [the distribution notice](public/licenses/source.txt) so visitors can obtain the source for your version.

## Contributors

[Emil Uzelac](https://github.com/emiluzelac) created and maintains Kinesis.

See the [contributor credits](CONTRIBUTORS.md) and [contribution guide](CONTRIBUTING.md). To report a vulnerability privately, follow the [security policy](SECURITY.md).

## License

Copyright © 2026 Emil Uzelac and the Kinesis contributors.

The Kinesis application, scripts, and tests are licensed under the [Mozilla Public License 2.0](LICENSE). This notice applies to the source files in this repository unless a file carries separate terms.

> This Source Code Form is subject to the terms of the Mozilla Public
> License, v. 2.0. If a copy of the MPL was not distributed with this
> file, You can obtain one at https://mozilla.org/MPL/2.0/.

The original documentation text, including this README and the published guides, is available under [CC BY 4.0](docs/CC-BY-4.0.txt). Credit [Emil Uzelac](https://github.com/emiluzelac) and the [Kinesis contributors](CONTRIBUTORS.md), link to the [source](https://github.com/emiluzelac/kinesis) and [license](https://creativecommons.org/licenses/by/4.0/), and identify any changes.

The [brand policy](TRADEMARKS.md) covers the Kinesis name and artwork. Dependencies, model files, icons, and fonts retain their [own terms](THIRD_PARTY.md).
