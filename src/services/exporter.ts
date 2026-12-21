import { sessionId } from '../domain/sessionLink';
import { reportHeading, atTime, pauseText, type Coaching } from '../domain/coaching';
import { moveNames, speakerNames } from '../domain/conversationMoves';
import { studies } from '../domain/conversation';
import { readReport } from '../domain/reading';
import type { Observation, ReportRevision, WorkspaceState } from '../domain/schema';
import { formatDurationCompactUs, formatIntervalUs, formatTimecodeUs } from '../domain/timecode';
import { reportSnapshotNotice } from '../domain/reportSnapshots';

function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
}

function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let text = String(value);
  // Quoting alone does not prevent spreadsheet execution. Treat string cells as text.
  if (typeof value === 'string' && (/^[\s\u0000-\u001f]*[=+\-@]/u.test(text) || /^[\t\r\n]/.test(text))) text = `'${text}`;
  return /[",\n\r\t]/.test(text) || typeof value === 'string' ? `"${text.replace(/"/g, '""')}"` : text;
}

export function triggerFileDownload(filename: string, content: string | Blob, mimeType = 'application/octet-stream'): void {
  const blob = typeof content === 'string' ? new Blob([content], { type: mimeType }) : content;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Keep the full revision internally. Subject reports expose only the active assignment.
function forSharing(report: ReportRevision): ReportRevision {
  if (report.scope !== 'subject' || !report.dependency_snapshot) return report;
  const snap = report.dependency_snapshot;
  const links = snap.subject_links.filter(l => l.subject_id === report.scope_id && l.status === 'active')
    .map(l => ({ ...l, supporting_note: '', supersedes_link_id: null }));
  return { ...report, dependency_snapshot: {
    ...snap, subjects: snap.subjects.filter(s => s.subject_id === report.scope_id),
    subject_links: links,
    observations: snap.observations.map(o => ({ ...o, subject_link_id: links.find(l => l.track_id === o.track_id)?.subject_link_id ?? null })),
    relationships: snap.relationships.map(r => ({ ...r, notes: '' })),
  } };
}

function conversationHtml(c: Coaching['conversation']): string {
  if (!c) return '';
  return `<p class="lead">${escapeHtml(c.headline)}</p><p>${escapeHtml(c.advice)}</p>
<p><b>You said ${c.share.self}% of the words. They said ${c.share.other}%.</b></p>
${c.openings.map(o => `<article><h2>${escapeHtml(moveNames[o.move])} · ${atTime(o.range.start_us)}</h2>${o.lines.map(l => `<p><b>${speakerNames[l.who]}:</b> “${escapeHtml(l.text)}”</p>`).join('')}<p>${escapeHtml(o.why)}</p><p class="context"><b>Say this instead</b><br>${escapeHtml(o.instead)}</p></article>`).join('')}
${c.worked ? `<article><h2>What worked · ${atTime(c.worked.range.start_us)}</h2><p>${escapeHtml(c.worked.text)}</p></article>` : ''}
<article><h2>Your habits</h2><ul>${c.habits.map(h => `<li><b>${escapeHtml(h.name)}: ${escapeHtml(h.value)}.</b> ${escapeHtml(h.tip)}</li>`).join('')}</ul></article>
${c.next ? `<article><h2>Open your next conversation like this</h2><p>${escapeHtml(c.next)}</p></article>` : ''}`;
}

/** Every format uses the immutable dependency set, never current workspace observations. */
export function buildReportHtmlDocument(report: ReportRevision, _state?: WorkspaceState): string {
  report = forSharing(report);
  const snapshot = report.dependency_snapshot;
  const assets = snapshot?.assets ?? [];
  const observations = snapshot?.observations ?? [];
  const reader = readReport(report);
  const notice = reportSnapshotNotice(report);
  const points = assets.flatMap(a => (a.live_markers ?? []).map(m =>
    `<li>${escapeHtml(a.filename)} · ${formatTimecodeUs(m.at_us)} · ${escapeHtml(m.event_definition_id)} · ${escapeHtml(m.track_id ?? 'Unassigned person')} · ${escapeHtml(m.plain_description)} · ${escapeHtml(m.timestamp_provenance)} · ${escapeHtml(m.quality_flags.join(', '))}</li>`)).join('');
  const sourceRows = assets.map((asset) => `<tr><td>${escapeHtml(asset.asset_id)}<br>${escapeHtml(asset.filename)}</td><td class="mono">${escapeHtml(asset.content_hash)}</td><td>${escapeHtml(asset.recording_event_id ?? 'Unassigned')}</td><td>${escapeHtml(asset.claimed_recording_date_iso ?? 'Unknown')}</td><td>${escapeHtml(asset.retention_status)} (at report creation)</td></tr>`).join('');
  const lineageRows = (snapshot?.lineage_assets ?? []).map((asset) => `<tr><td>${escapeHtml(asset.asset_id)}</td><td class="mono">${escapeHtml(asset.content_hash)}</td><td>${escapeHtml(asset.recording_event_id ?? 'Unassigned')}</td></tr>`).join('');
  const obsRows = observations.map((obs) => {
    const link = snapshot?.subject_links.find((item) => item.subject_link_id === obs.subject_link_id)
      ?? snapshot?.subject_links.find((item) => item.track_id === obs.track_id && item.status === 'active');
    const subject = snapshot?.subjects.find((item) => item.subject_id === link?.subject_id);
    return `<tr><td>${escapeHtml(obs.asset_id)}<br>${escapeHtml(assets.find((asset) => asset.asset_id === obs.asset_id)?.filename)}</td><td>${escapeHtml(subject?.alias ?? 'Unlinked')}<br>${escapeHtml(obs.track_id)}</td><td class="mono">${escapeHtml(formatIntervalUs(obs.interval))}<br>[${escapeHtml(obs.interval.start_us)}, ${escapeHtml(obs.interval.end_us)}) μs</td><td>${escapeHtml(obs.event_definition_id)}<br>${escapeHtml(obs.state)} / ${escapeHtml(obs.finality)}</td><td>${escapeHtml(obs.review_status)}<br>${escapeHtml(obs.source_category)}</td><td>${escapeHtml(obs.plain_description)}</td><td class="mono">${escapeHtml(obs.analysis_run_id)}<br>${escapeHtml(obs.evidence_refs.map((ref) => ref.evidence_id).join(', '))}</td></tr>`;
  }).join('');
  const sentences = report.sentences.map((sentence) => `<li>${escapeHtml(sentence.text)}${sentence.evidence_refs.length ? ` <span class="mono">[${escapeHtml(sentence.evidence_refs.map((ref) => `${ref.evidence_id}: ${ref.asset_id} [${ref.interval.start_us}, ${ref.interval.end_us}) μs`).join('; '))}]</span>` : ''}</li>`).join('');
  const relationships = (snapshot?.relationships ?? []).map((rel) => `<tr><td>${escapeHtml(rel.source_asset_id)} → ${escapeHtml(rel.target_asset_id)}</td><td>${escapeHtml(rel.relation_type)}</td><td>${escapeHtml(rel.sync_offset_us ?? 'unknown')} μs</td><td>${escapeHtml(rel.sync_drift_ppm ?? 'unestimated')} ppm</td><td>${escapeHtml(rel.sync_uncertainty_us ?? 'unknown')} μs</td><td>${escapeHtml(rel.notes)}</td></tr>`).join('');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'" />
<title>${escapeHtml(report.title)} (Revision ${escapeHtml(report.revision_number)}) | Kinesis</title>
<style>
*{box-sizing:border-box}html{background:#f4f3f8;color:#171521}body{font:16px/1.6 system-ui,sans-serif;max-width:900px;margin:32px auto;border-radius:18px;background:#fff;overflow-wrap:anywhere}
header{padding:44px;background:#171521;color:white;border-radius:18px 18px 0 0}header b{color:#ffffff}h1{font-size:clamp(24px,4vw,36px);line-height:1.1;margin:.7em 0 .3em;letter-spacing:-.035em}
main{padding:12px clamp(18px,4vw,44px) 38px}article{break-inside:avoid;border-bottom:1px solid #e1deea;padding:22px 0}p{margin:.4em 0;color:#393545}h2{font-size:18px;margin:0;color:#5c39bd}article.voice h2,article.warning h2{color:#8b4909}article.note h2{font:600 15px system-ui}
.context{border-left:3px solid #7655ed;background:#f6f3ff;margin-top:14px;padding:16px 20px;font-size:15px}a{color:#5c39bd}details+details{margin-top:15px}footer{margin:24px 0;padding:18px;background:#f3f2f8;border-radius:10px;font-size:14px}
.coverage{margin-top:16px}.coverage div{display:grid;grid-template-columns:6em minmax(0,1fr) 7em;gap:8px;align-items:center;font-size:14px;line-height:2}.coverage b{text-align:right;font-weight:550}.coverage meter{width:100%;accent-color:#6440cd}.coverage meter::-webkit-meter-optimum-value{background:#6440cd}.coverage meter::-moz-meter-bar{background:#6440cd}
summary{cursor:pointer;font-weight:600}summary:focus-visible,a:focus-visible{outline:2px solid #5c39bd;outline-offset:-2px}details{max-width:100%;overflow:auto}table{width:100%;border-collapse:collapse;font-size:12px}th,td{text-align:left;border-bottom:1px solid #ddd;padding:8px;vertical-align:top;overflow-wrap:anywhere}.notice{padding:12px;background:#f6f7f8}.mono{font-family:monospace}
.lead{font-size:clamp(22px,3vw,30px);line-height:1.15;font-weight:650;letter-spacing:-.03em;color:#171521;margin:.5em 0 .2em}
.overview{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;padding:16px 20px;font-size:14px;background:#f4f1fc;border-radius:12px;break-inside:avoid}.overview dd{margin:0;font-size:22px;font-weight:600}
@media(max-width:700px){.overview{grid-template-columns:repeat(2,1fr)}body{margin:0}header{padding:28px 18px}table{min-width:680px}}
@media print{body{margin:0;max-width:none}header{color:#171521;background:white;padding:12px}header b{color:#5c39bd}details:not([open]){display:none}}
</style></head>
<body><header><b>Kinesis &nbsp; / &nbsp; Session ${sessionId(report)}</b><h1>${escapeHtml(reader.title)}</h1>${escapeHtml(reader.subtitle)}</header>
<main>${reader.coaching.map(c => `<section><h2>${reportHeading(c)}${reader.coaching.length > 1 ? ' · ' + escapeHtml(c.filename) : ''}</h2>
${conversationHtml(c.conversation)}
${c.conversation ? '<h2>Measurements and movement</h2>' : ''}<p>${escapeHtml(c.opening)}</p>
${c.lessons.map(l => `<article><h2>${escapeHtml(l.title)} · ${atTime(l.range.start_us)}</h2>${l.passage ? '<p><strong>'+escapeHtml((l.who ? l.who+' ' : '')+l.passage)+'</strong></p>' : ''}${l.listen ? '<p>'+escapeHtml(l.listen)+'</p>' : ''}${l.tryNext ? '<p class="context"><b>Ask next</b> '+escapeHtml(l.tryNext)+'</p>' : ''}<p>${escapeHtml(l.what)}</p></article>`).join('')}
${c.pauses.length > 0 ? `<h3>Pause timeline</h3><ul>${c.pauses.map(p => '<li>'+pauseText(p)+' '+escapeHtml(c.pauseWords?.[p.start_us])+'</li>').join('')}</ul>` : ''}
${c.transcript ? '<h3>Timed transcript</h3><p>'+escapeHtml(c.transcriptLabel)+'</p>'+c.transcript.cues.map(line=>'<p><b>'+atTime(line.start)+' – '+atTime(line.end)+'</b> '+(line.who ? speakerNames[line.who]+': ' : '')+escapeHtml(line.text)+'</p>').join('') : ''}
${c.timingNote ? '<p>'+escapeHtml(c.timingNote)+'</p>' : ''}</section>`).join('')}
${reader.coaching.length ? '<h2>All findings</h2>' : ''}${reader.overview.length ? `<dl class="overview">${reader.overview.map(({label,count})=>`<div><dt>${escapeHtml(label)}</dt><dd>${count}</dd></div>`).join('')}</dl>` : ''}
${reader.items.map(row=>`<article class="${row.kind}">${row.subject ? `<small>${escapeHtml(row.subject)}</small>` : ''}<h2>${escapeHtml(row.heading)}</h2>${row.badge?`<small>${escapeHtml(row.badge)}</small>`:''}<p>${escapeHtml(row.text)}</p>
${row.findings?.length ? `<ul>${row.findings.map(f => `<li>${escapeHtml(f)}</li>`).join('')}</ul>` : ''}
${row.coverage ? `<div class="coverage">${row.coverage.map(c => `<div><span>${escapeHtml(c.label)}</span><meter min="0" max="1" aria-label="${escapeHtml(c.label)}" value="${c.fraction}"></meter><b>${escapeHtml(c.duration)}</b></div>`).join('')}<small>${escapeHtml(row.coverageCaption)}</small></div>` : ''}
${row.activity?.length ? `<div style="display:flex;gap:1px;align-items:end;height:32px">${row.activity.map(v=>`<i style="flex:1;background:${v===null?'#edf1f2':v?'#ce7c3c':'#bbb6d0'};height:${3+(v??0)*.24}px"></i>`).join('')}</div><small>Taller orange bars show where more of the audio sounded like speech.</small>` : ''}${row.context?`<div class="context"><b>What Kinesis measured</b><p>${escapeHtml(row.context.meaning)}</p><a href="https://doi.org/${studies[row.context.study].doi}" rel="noreferrer">${escapeHtml(studies[row.context.study].name)}</a></div>`:''}</article>`).join('')}
<footer>${escapeHtml(reader.guide)}</footer>
<details><summary>Research behind the explanations</summary><p>These studies give context. They do not validate a conclusion about any individual.</p><ul>${reader.references.map(s=>`<li><a href="https://doi.org/${s.doi}" rel="noreferrer">${escapeHtml(s.topic)} · ${escapeHtml(s.name)}</a></li>`).join('')}</ul></details>
<details><summary>Evidence, sources and technical notes</summary>
<p>Revision ${escapeHtml(report.revision_number)} · ${escapeHtml(new Date(report.created_at_iso).toLocaleString('en-US', {dateStyle:'medium', timeStyle:'short'}))} · ${escapeHtml(report.report_revision_id)}</p>
<p>Source time: ${escapeHtml(formatDurationCompactUs(report.total_duration_us))}. Tracked subject-time: ${escapeHtml(report.total_subject_us === undefined ? 'not recorded in this legacy revision' : formatDurationCompactUs(report.total_subject_us))}. Positive usable face time: ${escapeHtml(formatDurationCompactUs(report.usable_face_us))}.</p>
<div class="notice"><strong>Research report; source media omitted.</strong> This export preserves saved evidence metadata, not the video files. Media availability and hash verification must be checked before replay; snapshot flags describe the time of report creation.
${notice ? `<p>${escapeHtml(notice)}</p>` : ''}
${report.invalidated_by_change ? `<p>Invalidated: ${escapeHtml(report.invalidated_by_change)}</p>` : ''}
${report.non_replayable_notice ? `<p>${escapeHtml(report.non_replayable_notice)}</p>` : ''}</div>
<h2>1. Source snapshots</h2><table><thead><tr><th>Source</th><th>SHA-256</th><th>Recording event</th><th>Claimed date</th><th>Retention snapshot</th></tr></thead><tbody>${sourceRows}</tbody></table>
<h2>2. Saved findings</h2><ul>${sentences}</ul>
<h2>3. Evidence snapshots</h2><table><thead><tr><th>Source</th><th>Subject / track</th><th>Interval</th><th>Definition / state</th><th>Review / category</th><th>Description</th><th>Run / evidence</th></tr></thead><tbody>${obsRows}</tbody></table>
${points ? `<h3>Provisional live point notes</h3><p>Excluded from duration counts. Camera times may be unaligned.</p><ul>${points}</ul>` : ''}
<h2>4. Source relationships and synchronization</h2><table><thead><tr><th>Source → target</th><th>Relation</th><th>Offset</th><th>Drift</th><th>Uncertainty</th><th>Notes</th></tr></thead><tbody>${relationships}</tbody></table>
${lineageRows ? `<h3>Lineage-only source dependencies</h3><p>These metadata rows preserve source-family connections. They do not add recordings, observations, or subject time to this report.</p><table><thead><tr><th>Source</th><th>SHA-256</th><th>Recording event</th></tr></thead><tbody>${lineageRows}</tbody></table>` : ''}
<h2>5. Method and limitations</h2><ul>${report.limitations.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>
</details></main></body></html>`;
}

export function buildReportJsonExport(report: ReportRevision, _state?: WorkspaceState): string {
  report = forSharing(report);
  const snapshot = report.dependency_snapshot;
  return JSON.stringify({ export_type: 'observable_evidence_report', schema_version: report.schema_version,
    exported_at_iso: new Date().toISOString(), media_included: false,
    media_notice: 'Source media omitted. All dependency rows are snapshots from this revision; verify source bytes before replay.',
    snapshot_status: snapshot ? 'captured_at_revision_creation' : 'legacy_snapshot_unavailable',
    snapshot_notice: reportSnapshotNotice(report), report_revision: report,
    coaching: readReport(report).coaching,
    sources: snapshot?.assets ?? [], lineage_assets: snapshot?.lineage_assets ?? [], events: snapshot?.events ?? [], relationships: snapshot?.relationships ?? [],
    shots: snapshot?.shots ?? [], tracks: snapshot?.tracks ?? [], subjects: snapshot?.subjects ?? [], subject_links: snapshot?.subject_links ?? [],
    analysis_runs: snapshot?.analysis_runs ?? [], observations: snapshot?.observations ?? [], reviews: snapshot?.reviews ?? [],
  }, null, 2);
}

export function buildReportObservationsCsvExport(report: ReportRevision): string {
  report = forSharing(report);
  if (!report.dependency_snapshot) throw new Error('This legacy report has no observation snapshot. Export its saved sentences as HTML or JSON; current rows cannot reconstruct the historical CSV.');
  return buildObservationsCsvExport(report.dependency_snapshot.observations, report.dependency_snapshot, report.limitations.filter(l => /^(incomplete|failed|cancelled) attempt/i.test(l)).join(' '));
}

export function buildObservationsCsvExport(
  observations: Observation[],
  state: Pick<WorkspaceState, 'assets'>,
  excludedAttempts = '',
): string {
  const headers = [
    'observation_id',
    'asset_id',
    'filename',
    'source_hash',
    'shot_id',
    'track_id',
    'subject_link_id',
    'event_definition_id',
    'source_category',
    'state',
    'finality',
    'review_status',
    'start_us',
    'end_us',
    'start_timecode',
    'end_timecode',
    'value',
    'units',
    'raw_score',
    'calibrated_confidence',
    'calibration_version',
    'reason_codes',
    'plain_description', 'excluded_attempts',
  ];

  const rows = observations.map((obs) => {
    const asset = state.assets.find((a) => a.asset_id === obs.asset_id);
    return [
      obs.observation_id,
      obs.asset_id,
      asset?.filename ?? '',
      asset?.content_hash ?? '',
      obs.shot_id,
      obs.track_id,
      obs.subject_link_id,
      obs.event_definition_id,
      obs.source_category,
      obs.state,
      obs.finality,
      obs.review_status,
      obs.interval.start_us,
      obs.interval.end_us,
      formatTimecodeUs(obs.interval.start_us),
      formatTimecodeUs(obs.interval.end_us),
      obs.value,
      obs.units,
      obs.raw_score,
      obs.calibrated_confidence,
      obs.calibration_version,
      obs.reason_codes.join(';'),
      obs.plain_description, excludedAttempts,
    ]
      .map(escapeCsvCell)
      .join(',');
  });

  return [headers.join(','), ...rows].join('\n');
}
