# Contributing to Kinesis

Use a short synthetic recording to reproduce a problem. Include the browser, operating system, steps, expected result, and actual result. For timing issues, include the clip's frame rate and the playback time where you noticed the problem.

Keep recordings of real people, transcripts, reports, backups, and browser profiles out of issues and patches. For security or privacy problems, use [private reporting](SECURITY.md).

## Make a change

1. Start a branch from the current `main`. Follow [the setup instructions](README.md#run-locally).
2. Add a test that captures the behavior you are changing. Keep generated models, build output, and local settings out of the commit.
3. Run `bun run check` and the relevant [browser checks](README.md#build-and-verify). For changes to inference workers or network policies, run both network checks.
4. Describe the change and your test results. For interface changes, include desktop and phone screenshots using sample data. For measurement changes, explain how missing or uncertain data appears in the player and report.

## Credit and licensing

Keep [Emil Uzelac](https://github.com/emiluzelac) first in the project credits as creator. Add new names below him in [CONTRIBUTORS.md](CONTRIBUTORS.md) in alphabetical order by display name. Use each person's preferred public name and profile link.

Contribute only work you have the right to share. Code contributions use [MPL 2.0](LICENSE) and documentation text uses [CC BY 4.0](docs/CC-BY-4.0.txt). Include the source, version, license, and required notices for any new dependency or asset. See the [brand policy](TRADEMARKS.md).
