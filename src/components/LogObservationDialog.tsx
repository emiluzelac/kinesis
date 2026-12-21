import { eventValues, validEventValue } from '../domain/eventValues';
import { useState, type FormEvent } from 'react';
import { DangerTriangleLinear } from '@emiluzelac/icona';
import {
  OBSERVATION_DICTIONARY,
  REASON_CODE_LABELS,
  getDictionaryEntry,
  validateNonInferentialText,
} from '../domain/evidenceRules';
import type {
  Asset,
  ObservationState,
  ReasonCode,
  Shot,
  SourceCategory,
  Track,
} from '../domain/schema';
import {
  crossesShotBoundary,
  isValidInterval,
  secondsToUs,
  usToSeconds,
} from '../domain/timecode';
import {
  Summary,
  Button,
  Checkbox,
  Description,
  Dialog,
  DialogPanel,
  DialogTitle,
  Field,
  Input,
  Label,
  Select,
  Textarea,
} from './ui';

interface LogObservationDialogProps {
  open: boolean;
  onClose: () => void;
  asset: Asset;
  shots: Shot[];
  tracks: Track[];
  initialTimeUs: number;
  onSaveObservation: (payload: {
    event_definition_id: string;
    track_id: string;
    shot_id: string;
    source_category: SourceCategory;
    state: ObservationState;
    start_us: number;
    end_us: number;
    value: string | null;
    units: string | null;
    reason_codes: ReasonCode[];
    plain_description: string;
    transcript_quote?: string;
    transcript_ref?: string;
  }) => Promise<boolean>;
}

const SELECTABLE_REASONS: ReasonCode[] = [
  'face_occluded',
  'hand_obscured',
  'face_too_small',
  'unsupported_camera_angle',
  'motion_blur',
  'insufficient_visible_duration',
  'crossing_unresolved',
  'missing_frames',
];

export function LogObservationDialog({
  open,
  onClose,
  asset,
  shots,
  tracks,
  initialTimeUs,
  onSaveObservation,
}: LogObservationDialogProps) {
  const maxSec = usToSeconds(asset.media_properties.duration_us);
  const start = Math.max(0, Math.min(initialTimeUs, asset.media_properties.duration_us - 1));
  const initialTrack = tracks.find(t => t.association_status !== 'crossing_unresolved' && t.interval.start_us <= start && start < t.interval.end_us);
  const initialShot = shots.find(s => s.interval.start_us <= start && start < s.interval.end_us);
  const defaultStartSec = usToSeconds(start);
  const defaultEndSec = usToSeconds(Math.min(start + 1_500_000, initialTrack?.interval.end_us ?? initialShot?.interval.end_us ?? asset.media_properties.duration_us));

  const [eventDefId, setEventDefId] = useState(OBSERVATION_DICTIONARY[0].event_definition_id);
  const [trackId, setTrackId] = useState(initialTrack?.track_id ?? '');
  const [state, setState] = useState<ObservationState>('detected');
  const [startSec, setStartSec] = useState(String(defaultStartSec));
  const [endSec, setEndSec] = useState(String(defaultEndSec > defaultStartSec ? defaultEndSec : maxSec));
  const [valueStr, setValueStr] = useState('');
  const [description, setDescription] = useState('');
  const [transcriptQuote, setTranscriptQuote] = useState('');
  const [transcriptRef, setTranscriptRef] = useState('');
  const [reasonCodes, setReasonCodes] = useState<ReasonCode[]>([]);
  const [formError, setFormError] = useState<string | null>(null);

  const [saving, setSaving] = useState(false);

  const selectedDef = getDictionaryEntry(eventDefId);
  const measurement = eventValues[eventDefId];
  const isStatement = eventDefId === 'participant_statement:v1';
  const sourceCategory: SourceCategory = isStatement ? 'participant_statement' : 'human_annotation';

  const inferenceCheck = validateNonInferentialText(description, sourceCategory);

  const toggleReason = (code: ReasonCode, checked: boolean) => {
    setReasonCodes((prev) =>
      checked ? [...new Set([...prev, code])] : prev.filter((c) => c !== code),
    );
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const sUs = secondsToUs(Number(startSec));
    const eUs = secondsToUs(Number(endSec));

    if (!isValidInterval({ start_us: sUs, end_us: eUs })) {
      setFormError('End time must be strictly greater than start time (non-negative seconds).');
      return;
    }

    if (eUs > asset.media_properties.duration_us && asset.media_properties.duration_us > 0) {
      setFormError('Interval end exceeds the recorded asset duration.');
      return;
    }

    const cutTimestamps = shots.filter((s) => s.interval.start_us > 0).map((s) => s.interval.start_us);
    if (crossesShotBoundary({ start_us: sUs, end_us: eUs }, cutTimestamps)) {
      setFormError(
        'Interval crosses a camera cut boundary. Split observations at shot boundaries rather than interpolating across cuts.',
      );
      return;
    }

    if (!description.trim()) {
      setFormError('Provide a plain observable description of what is visible in the interval.');
      return;
    }

    if (!inferenceCheck.valid) {
      setFormError(
        `Scientific boundary check blocked psychological inference (${inferenceCheck.violations
          .map((v) => v.term)
          .join(', ')}). ${inferenceCheck.violations[0].guidance}`,
      );
      return;
    }

    if ((state === 'unobservable' || state === 'indeterminate') && reasonCodes.length === 0) {
      setFormError('Select at least one quality/uncertainty reason code for unobservable or indeterminate states.');
      return;
    }

    if (isStatement && (!transcriptQuote.trim() || !transcriptRef.trim())) {
      setFormError('Attributed participant statements require a verbatim quote and transcript reference.');
      return;
    }

    const track = tracks.find(t => t.track_id === trackId);
    const matchingShot = shots.find(s => sUs >= s.interval.start_us && eUs <= s.interval.end_us && (!track || s.shot_id === track.shot_id));
    if (!matchingShot || (track && (sUs < track.interval.start_us || eUs > track.interval.end_us))) {
      setFormError('Choose an interval within the selected track and a single shot. You can also create a new manual track.');
      return;
    }
    const value = isStatement || state !== 'detected' ? null : valueStr.trim();
    if (value !== null && !validEventValue({ event_definition_id: eventDefId, units: selectedDef?.default_units ?? null, value })) {
      setFormError('Select the measured value or enter a positive whole cycle count.');
      return;
    }
    setFormError(null);
    if (saving) return;
    setSaving(true);
    const saved = await onSaveObservation({
      event_definition_id: eventDefId,
      track_id: trackId,
      shot_id: matchingShot.shot_id,
      source_category: sourceCategory,
      state,
      start_us: sUs,
      end_us: eUs,
      value,
      units: selectedDef?.default_units ?? null,
      reason_codes: reasonCodes,
      plain_description: description.trim(),
      transcript_quote: isStatement ? transcriptQuote.trim() : undefined,
      transcript_ref: isStatement ? transcriptRef.trim() : undefined,
    });
    setSaving(false);
    if (!saved) { setFormError('Your note could not be saved. Your entries are still here. Check storage and try again.'); return; }
    setDescription('');
    setValueStr('');
    setTranscriptQuote('');
    setReasonCodes([]);
    onClose();
  };

  return (
    <Dialog open={open} onClose={onClose}>
      <DialogPanel className="note-dialog max-w-xl">
        <div className="space-y-1">
          <DialogTitle>Add a note</DialogTitle>
          <p className="text-xs text-muted-foreground">
            Choose a moment and describe what you saw or heard.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field>
              <Label htmlFor="obs-def-select">What happened?</Label>
              <Select
                id="obs-def-select"
                value={eventDefId}
                onChange={(e) => { setEventDefId(e.target.value); setValueStr(''); }}
              >
                {OBSERVATION_DICTIONARY.map((d) => (
                  <option key={d.event_definition_id} value={d.event_definition_id}>
                    {d.label}
                  </option>
                ))}
              </Select>
            </Field>

            <Field>
              <Label htmlFor="obs-track-select">Track</Label>
              <Select
                id="obs-track-select"
                value={trackId}
                onChange={(e) => setTrackId(e.target.value)}
              >
                <option value="">New manual track</option>
                {tracks.map((t) => (
                  <option key={t.track_id} value={t.track_id}>
                    {t.local_label}
                  </option>
                ))}
              </Select>
            </Field>
          </div>

          {selectedDef && (
            <details className="rounded-lg bg-foreground/[0.04] px-3 py-2 text-sm text-muted-foreground">
              <Summary className="cursor-pointer">How to describe this movement</Summary>
              <p>{selectedDef.operational_meaning}</p>
              <p>Avoid assumptions about {selectedDef.disallowed_interpretations.join(', ')}.</p>
            </details>
          )}

          <div className="grid gap-3 sm:grid-cols-3">
            <Field>
              <Label htmlFor="obs-state-select">What was visible?</Label>
              <Select
                id="obs-state-select"
                value={state}
                onChange={(e) => setState(e.target.value as ObservationState)}
              >
                <option value="detected">Detected</option>
                <option value="not_detected">Not detected</option>
                <option value="unobservable">Unobservable</option>
                <option value="indeterminate">Indeterminate</option>
              </Select>
            </Field>

            <Field>
              <Label htmlFor="obs-start-sec">Start (s)</Label>
              <Input
                id="obs-start-sec"
                type="number"
                step="0.000001" required max={maxSec}
                min="0"
                value={startSec}
                onChange={(e) => setStartSec(e.target.value)}
                className="font-mono tabular-nums"
              />
            </Field>

            <Field>
              <Label htmlFor="obs-end-sec">End (s)</Label>
              <Input
                id="obs-end-sec"
                type="number"
                step="0.000001" required max={maxSec}
                min="0"
                value={endSec}
                onChange={(e) => setEndSec(e.target.value)}
                className="font-mono tabular-nums"
              />
            </Field>
          </div>

          {!isStatement && state === 'detected' && measurement && (
            <Field>
              <Label htmlFor="obs-value-input">{measurement.unit === 'cycles' ? 'Number of nods' : measurement.unit === 'direction' ? 'Direction' : measurement.unit === 'side' ? 'Which wrist?' : 'Observed position'}</Label>
              {measurement.unit === 'cycles' ? (
                <Input id="obs-value-input" type="number" min={1} step={1} required value={valueStr} onChange={e => setValueStr(e.target.value)} />
              ) : (
                <Select id="obs-value-input" required value={valueStr} onChange={e => setValueStr(e.target.value)}>
                  <option value="">Select a value</option>
                  {measurement.choices.map(value => <option key={value} value={value}>{value}</option>)}
                </Select>
              )}
            </Field>
          )}

          {isStatement && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <Field className="sm:col-span-2">
                <Label htmlFor="obs-quote">Exact words spoken</Label>
                <Input
                  id="obs-quote"
                  value={transcriptQuote}
                  onChange={(e) => setTranscriptQuote(e.target.value)}
                  placeholder="Exact words spoken by participant"
                />
              </Field>
              <Field>
                <Label htmlFor="obs-tref">Transcript reference</Label>
                <Input
                  id="obs-tref"
                  value={transcriptRef}
                  onChange={(e) => setTranscriptRef(e.target.value)}
                  placeholder="TR-02:L08"
                />
              </Field>
            </div>
          )}

          {(state === 'unobservable' || state === 'indeterminate') && (
            <div className="space-y-2">
              <p className="text-xs font-medium text-foreground">
                Quality & Uncertainty Reason Codes (required)
              </p>
              <div className="grid grid-cols-2 gap-2">
                {SELECTABLE_REASONS.map((code) => {
                  const checked = reasonCodes.includes(code);
                  return (
                    <label
                      key={code}
                      className="flex items-center gap-2 rounded-lg glass-flat px-2.5 py-1.5 text-xs cursor-pointer"
                    >
                      <Checkbox aria-label={REASON_CODE_LABELS[code]}
                        checked={checked}
                        onChange={(next) => toggleReason(code, next)}
                      />
                      <span className="truncate text-foreground">{REASON_CODE_LABELS[code]}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}

          <Field>
            <Label htmlFor="obs-desc">Your description</Label>
            <Description>
              Describe what you saw or heard. Leave out guesses about feelings, character or intent.
            </Description>
            <Textarea
              id="obs-desc"
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="e.g., Head turns toward image-left for 1.4 seconds before returning to frontal plane."
              invalid={!inferenceCheck.valid}
            />
          </Field>

          {!inferenceCheck.valid && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-foreground"
            >
              <DangerTriangleLinear className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
              <div>
                <p className="font-semibold">Non-inferential evidence rule</p>
                <p className="text-muted-foreground">
                  {inferenceCheck.violations.map((v) => v.guidance).join(' ')}
                </p>
              </div>
            </div>
          )}

          {formError && (
            <p role="alert" className="text-xs font-medium text-destructive">
              {formError}
            </p>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={saving}>
              Save note
            </Button>
          </div>
        </form>
      </DialogPanel>
    </Dialog>
  );
}
