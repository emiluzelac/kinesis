import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { ReportRevision } from './schema';

// Imported identifiers may contain names. Only opaque keys go in the fragment,
// which stays in the browser and is never sent to the web server.
function key(parts: string[]) {
  return bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(parts)))).slice(0, 12);
}
export function sessionId(report: ReportRevision) {
  return key([report.scope, report.scope_id]);
}
export function reportFragment(report: ReportRevision) {
  return '#session=' + sessionId(report) + '.' + key([report.report_revision_id]);
}
export function linkedRevision(reports: ReportRevision[], fragment: string) {
  if (!fragment.startsWith('#session=')) return undefined;
  return reports.find((r) => reportFragment(r) === fragment)?.report_revision_id ?? null;
}
