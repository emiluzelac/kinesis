import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluationWorkspace, observationFixture, SECOND, relationshipFixture, FIXTURE_DATE } from './evaluationFixtures';
import { buildAssetReportRevision, buildSubjectReportRevision, evaluateHistoricalComparison, computeSubjectPersonalBaseline, deserializeWorkspaceBundle, serializeWorkspaceBundle } from './evidenceRules';
import { evaluateValidationStudy, computeInterAnnotatorAgreement } from './validationMetrics';
import { changedEvidenceAssetIds } from './workspaceMutations';
import { validateAndMigrateWorkspace } from './workspaceValidation';
import { buildReportHtmlDocument, buildReportJsonExport } from '../services/exporter';
import type { Review } from './schema';

test('partial attempts cannot contribute final counts or predictions and disclose the interruption', () => {
  const ws = evaluationWorkspace();
  ws.analysis_runs[0].completion_state = 'incomplete';
  const report = buildAssetReportRevision(ws, 'a', 'partial');
  assert.match(report.sentences[1].text, /0 final automated/);
  assert.match(buildReportHtmlDocument(report), /incomplete attempt/i);
  assert.equal(evaluateValidationStudy(ws).total_automated_events, 1);
});

test('do not normalize predictions outside or straddling usable time', () => {
  for (const end of [59, 5.5]) {
    const ws = evaluationWorkspace();
    ws.observations.push({ ...observationFixture('gap','a','track-a','human_annotation',0,end*SECOND), state:'unobservable', value:null });
    const side = evaluateHistoricalComparison(ws,'subject-A','a','b','head_turn:v1').left!;
    assert.equal(side.detected_count, 0);
    assert.equal(side.rate_per_usable_min, 0);
    assert.equal(evaluateValidationStudy(ws).per_event.find(row=>row.event_definition_id==='head_turn:v1')?.fp_per_usable_subject_hour, 1 / ((120-end) / 3600));
  }
});

test('subject sharing omits former aliases and notes even from the nested snapshot', () => {
  const ws = evaluationWorkspace();
  ws.subjects.push({...ws.subjects[0],subject_id:'prior',alias:'private alias'});
  ws.subject_links.push({...ws.subject_links[0],subject_link_id:'prior-link',subject_id:'prior',status:'superseded',supporting_note:'private note'});
  Object.assign(ws.subject_links[0], {revision:2, supersedes_link_id:'prior-link'});
  ws.observations[0].subject_link_id='prior-link';
  ws.relationships.push({...relationshipFixture('duplicate'),notes:'private relationship'});
  const report = buildSubjectReportRevision(ws,'subject-A','shared');
  assert.match(JSON.stringify(report),/private alias/);
  for (const output of [buildReportJsonExport(report),buildReportHtmlDocument(report)]) assert.doesNotMatch(output,/private (alias|note|relationship)/);
});

test('reject contradictory run, track, evidence, dictionary, review, value and snapshot claims', () => {
  type Workspace = ReturnType<typeof evaluationWorkspace>;
  const cases: ((ws:Workspace)=>void)[] = [
    w=>{w.analysis_runs.push({...w.analysis_runs[0],analysis_run_id:'other'}); w.observations[0].analysis_run_id=w.observations[0].evidence_refs[0].analysis_run_id='other';},
    w=>{ w.tracks[0].interval.start_us=10*SECOND; w.tracks[0].usable_intervals=[]; },
    w=>{w.observations[0].evidence_refs=[];}, w=>{w.observations[0].event_definition_id='other';},
    w=>{w.observations[0].review_status='confirmed';}, w=>{w.observations[0].value='angry';},
    w=>{w.report_revisions[0].sentences.at(-1)!.review_status='confirmed';},
    w=>{w.report_revisions[0].sentences.at(-1)!.evidence_refs[0].interval.end_us += 1;},
  ];
  for (const change of cases) {
    const w=evaluationWorkspace();
    w.report_revisions.push(buildAssetReportRevision(w,'a','initial'));
    assert.ok(validateAndMigrateWorkspace(w).ok);
    change(w);
    assert.equal(validateAndMigrateWorkspace(w).ok,false,String(change));
  }
});

test('review changes target one asset and agreement respects real UTC instants', () => {
  const row = (id:string, obs:string, reviewer:string, at:string, decision:Review['decision']) => ({
    review_id:id, observation_id:obs, reviewer, reviewed_at_iso:at, decision,
  } as Review);
  const ws=evaluationWorkspace();
  ws.reviews=[row('1','auto-a','A',FIXTURE_DATE,'confirmed')];
  assert.deepEqual(changedEvidenceAssetIds(ws,{...ws,reviews:[...ws.reviews,row('2','auto-b','B',FIXTURE_DATE,'confirmed')]}),['b']);
  const result=computeInterAnnotatorAgreement([row('1','a','A','2026-12-15T10:00:00+02:00','confirmed'),row('2','a','A','2026-12-15T09:00:00Z','rejected'),row('3','a','B','2026-12-15T09:05:00Z','rejected')]);
  assert.equal(result.observed_agreement,1);
  assert.equal(result.cohens_kappa,null);
  const tied = [row('2','a','A','2026-12-15T08:00:00Z','rejected'),row('1','a','A','2026-12-15T10:00:00+02:00','confirmed'),row('3','a','B',FIXTURE_DATE,'rejected')];
  assert.equal(computeInterAnnotatorAgreement(tied).observed_agreement,1);
  assert.equal(computeInterAnnotatorAgreement(tied.reverse()).observed_agreement,1);
});

test('uncertain relationships leave two candidate groups and no eligible aggregate', () => {
  const ws = evaluationWorkspace();
  ws.relationships = [relationshipFixture('uncertain')];
  const baseline = computeSubjectPersonalBaseline(ws, 'subject-A');
  assert.equal(baseline.distinct_recordings, 2);
  const turn = baseline.rows.find(row => row.event_definition_id === 'head_turn:v1')!;
  assert.equal(turn.eligible_recordings, 0);
  assert.match(turn.withheld_reason!, /unresolved/);
});

test('large backups share repeated revision rows and round-trip every sentence and snapshot', () => {
  const ws=evaluationWorkspace();
  for(let i=0;i<40;i++){
    ws.observations.push(observationFixture('human-'+i,'a','track-a','human_annotation'));
    ws.report_revisions.push(buildAssetReportRevision(ws,'a','annotation',ws.report_revisions.at(-1)));
  }
  const data=serializeWorkspaceBundle(ws);
  assert.ok(data.length<JSON.stringify(ws).length/3);
  const result=deserializeWorkspaceBundle(data);
  assert.ok(result.ok);
  assert.deepEqual(result.workspace.report_revisions,ws.report_revisions);
});
