# How Kinesis handles recordings

## Local processing

The browser decodes audio and video, tracks movement, and produces reports. The host serves application files, models, and fonts. Standard hosting logs may include IP addresses and requested paths. The build downloads model files from their publishers. The browser requests those files from the application’s own origin.

Sessions and media can persist in IndexedDB. Preferences are saved in browser storage. Other people using the same profile may have access. Clearing site data, browser eviction, or switching profiles can make sessions unavailable. Keep copies of your originals and store backups securely.

A workspace backup can contain names, source metadata, transcripts, notes, and report history. It omits original media and private practice plans. Restoring a backup replaces the current workspace. Save a backup of the destination first. A re-encoded file may no longer match a saved recording.

## Sharing

Review exports before sending them to anyone. A report can contain quotes, personal details, and video stills. Clear **Include video stills in PDF** to omit those frames. A link to a local session works only in the same browser profile at the same site address.

For bug reports, use synthetic examples. Keep real recordings, workspace backups, identifiers, reports, and browser profiles out of commits and issue attachments.

## Optional provider

The facial action unit adapter is disabled by default. Automatic tracking skips it. Eligible manual analysis can send cropped face images to a configured provider after explicit authorization. Such images can identify someone. Review the [protocol](AU_PROTOCOL.md), get permission, and check the provider’s data handling terms before enabling it.

## Worker network controls

The MediaPipe SDK includes a usage logger. Kinesis restricts inference workers to verified local assets and in-memory resources. A separate Content Security Policy on worker responses limits network access. Preserve both controls when changing the runtime or the host.

- [Worker request controls](../src/services/workerNetworkBoundary.ts)
- [Worker response policy](../config/inference-network-policy.mjs)
- [Hosting headers](../vercel.json)
- [Development and production network checks](../scripts/worker-network-check.mjs)

Test both development and production builds when changing worker code or model dependencies. Verify the actual headers on your host. The HTML page policy alone does not set the worker response policy.
