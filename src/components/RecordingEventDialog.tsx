import { useEffect, useState, type FormEvent } from 'react';
import type {
  Asset,
  RecordingEvent,
  SegmentConditionMeta,
  ValidationSplit,
} from '../domain/schema';
import {
  Button,
  Dialog,
  DialogPanel,
  DialogTitle,
  Field,
  Input,
  Label,
  Select,
  Textarea,
} from './ui';

interface RecordingEventDialogProps {
  open: boolean;
  onClose: () => void;
  asset: Asset;
  events: RecordingEvent[];
  onSaveAssetMetadata: (payload: {
    asset_id: string;
    recording_event_id: string | null;
    new_event?: {
      title: string;
      asserted_date_iso: string | null;
      date_precision: RecordingEvent['date_precision'];
      location: string | null;
      context_notes: string;
    };
    claimed_recording_date_iso: string | null;
    segment_condition: SegmentConditionMeta;
    validation_split: ValidationSplit;
    rights_notes: string;
  }) => Promise<boolean>;
}

export function RecordingEventDialog({
  open,
  onClose,
  asset,
  events,
  onSaveAssetMetadata,
}: RecordingEventDialogProps) {
  const [selectedEventId, setSelectedEventId] = useState<string>(
    asset.recording_event_id ?? '__none__',
  );
  const [newEventTitle, setNewEventTitle] = useState('');
  const [newEventDate, setNewEventDate] = useState('');
  const [newEventPrecision, setNewEventPrecision] =
    useState<RecordingEvent['date_precision']>('unknown');
  const [newEventLocation, setNewEventLocation] = useState('');
  const [newEventNotes, setNewEventNotes] = useState('');

  const [claimedDate, setClaimedDate] = useState(asset.claimed_recording_date_iso ?? '');
  const [speakingState, setSpeakingState] = useState<SegmentConditionMeta['speaking_state']>(
    asset.segment_condition?.speaking_state ?? 'unknown',
  );
  const [postureState, setPostureState] = useState<SegmentConditionMeta['posture_state']>(
    asset.segment_condition?.posture_state ?? 'unknown',
  );
  const [cameraView, setCameraView] = useState(
    asset.segment_condition?.camera_view ?? 'Frontal',
  );
  const [validationSplit, setValidationSplit] = useState<ValidationSplit>(
    asset.validation_split ?? 'unassigned',
  );
  const [rightsNotes, setRightsNotes] = useState(asset.rights_notes);
  const [error, setError] = useState<string | null>(null);

  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setSelectedEventId(asset.recording_event_id ?? '__none__');
      setClaimedDate(asset.claimed_recording_date_iso ?? '');
      setSpeakingState(asset.segment_condition?.speaking_state ?? 'unknown');
      setPostureState(asset.segment_condition?.posture_state ?? 'unknown');
      setCameraView(asset.segment_condition?.camera_view ?? 'Frontal');
      setValidationSplit(asset.validation_split ?? 'unassigned');
      setRightsNotes(asset.rights_notes);
      setNewEventTitle('');
      setNewEventDate('');
      setNewEventPrecision('unknown');
      setNewEventLocation('');
      setNewEventNotes('');
      setError(null);
    }
  }, [open, asset]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (selectedEventId === '__new__' && !newEventTitle.trim()) {
      setError('Enter a title for the new Recording Event.');
      return;
    }
    setError(null);
    if (saving) return;
    setSaving(true);
    const saved = await onSaveAssetMetadata({
      asset_id: asset.asset_id,
      recording_event_id:
        selectedEventId === '__none__' || selectedEventId === '__new__'
          ? null
          : selectedEventId,
      new_event:
        selectedEventId === '__new__'
          ? {
              title: newEventTitle.trim(),
              asserted_date_iso: newEventDate.trim() || null,
              date_precision: newEventDate.trim() ? newEventPrecision : 'unknown',
              location: newEventLocation.trim() || null,
              context_notes: newEventNotes.trim(),
            }
          : undefined,
      claimed_recording_date_iso: claimedDate.trim() || null,
      segment_condition: {
        speaking_state: speakingState,
        posture_state: postureState,
        camera_view: cameraView.trim() || 'Unspecified',
      },
      validation_split: validationSplit,
      rights_notes: rightsNotes.trim() || asset.rights_notes,
    });
    setSaving(false);
    if (!saved) { setError('The change was not saved. Your entries are still here; retry after resolving the storage error.'); return; }
    onClose();
  };

  return (
    <Dialog open={open} onClose={onClose}>
      <DialogPanel className="max-w-xl">
        <div className="space-y-1">
          <DialogTitle>Recording details</DialogTitle>
          <p className="text-xs text-muted-foreground">
            Group {asset.filename} with other recordings of the same event. Add viewing conditions to help compare similar recordings.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <Field>
            <Label htmlFor="asset-event-select">Recording event</Label>
            <Select
              id="asset-event-select"
              value={selectedEventId}
              onChange={(e) => setSelectedEventId(e.target.value)}
            >
              <option value="__none__">Unassigned (unknown event)</option>
              {events.map((ev) => (
                <option key={ev.recording_event_id} value={ev.recording_event_id}>
                  {ev.title} ({ev.asserted_date_iso ?? 'date unknown'})
                </option>
              ))}
              <option value="__new__">+ Create new RecordingEvent…</option>
            </Select>
          </Field>

          {selectedEventId === '__new__' && (
            <div className="rounded-xl bg-foreground/[0.04] p-3.5 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Field>
                  <Label htmlFor="new-event-title">Event title</Label>
                  <Input
                    id="new-event-title"
                    value={newEventTitle}
                    onChange={(e) => setNewEventTitle(e.target.value)}
                    placeholder="e.g., Interview Session 1"
                  />
                </Field>
                <Field>
                  <Label htmlFor="new-event-location">Location (optional)</Label>
                  <Input
                    id="new-event-location"
                    value={newEventLocation}
                    onChange={(e) => setNewEventLocation(e.target.value)}
                    placeholder="Unknown"
                  />
                </Field>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Field>
                  <Label htmlFor="new-event-date">Event date (optional, ISO format)</Label>
                  <Input
                    id="new-event-date"
                    value={newEventDate}
                    onChange={(e) => {
                      setNewEventDate(e.target.value);
                      if (e.target.value && newEventPrecision === 'unknown') {
                        setNewEventPrecision('exact');
                      }
                    }}
                    placeholder="YYYY-MM-DD (leave empty if unknown)"
                  />
                </Field>
                <Field>
                  <Label htmlFor="new-event-precision">Date precision</Label>
                  <Select
                    id="new-event-precision"
                    value={newEventPrecision}
                    onChange={(e) =>
                      setNewEventPrecision(e.target.value as RecordingEvent['date_precision'])
                    }
                  >
                    <option value="unknown">Unknown</option>
                    <option value="approximate">Approximate</option>
                    <option value="exact">Exact</option>
                  </Select>
                </Field>
              </div>
              <Field>
                <Label htmlFor="new-event-notes">Context notes</Label>
                <Input
                  id="new-event-notes"
                  value={newEventNotes}
                  onChange={(e) => setNewEventNotes(e.target.value)}
                  placeholder="Recording setting, camera distance, lighting..."
                />
              </Field>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Field>
              <Label htmlFor="seg-speaking">Speaking</Label>
              <Select
                id="seg-speaking"
                value={speakingState}
                onChange={(e) =>
                  setSpeakingState(e.target.value as SegmentConditionMeta['speaking_state'])
                }
              >
                <option value="unknown">Unknown</option>
                <option value="speaking">Speaking</option>
                <option value="listening">Listening</option>
                <option value="mixed">Mixed</option>
              </Select>
            </Field>
            <Field>
              <Label htmlFor="seg-posture">Posture</Label>
              <Select
                id="seg-posture"
                value={postureState}
                onChange={(e) =>
                  setPostureState(e.target.value as SegmentConditionMeta['posture_state'])
                }
              >
                <option value="unknown">Unknown</option>
                <option value="seated">Seated</option>
                <option value="standing">Standing</option>
                <option value="mixed">Mixed</option>
              </Select>
            </Field>
            <Field>
              <Label htmlFor="seg-camera">Camera view</Label>
              <Input
                id="seg-camera"
                value={cameraView}
                onChange={(e) => setCameraView(e.target.value)}
                placeholder="e.g., Frontal 1.5m"
              />
            </Field>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field>
              <Label htmlFor="val-split-select">Validation group</Label>
              <Select
                id="val-split-select"
                value={validationSplit}
                onChange={(e) => setValidationSplit(e.target.value as ValidationSplit)}
              >
                <option value="unassigned">Unassigned (general analysis)</option>
                <option value="calibration">Calibration / threshold tuning split</option>
                <option value="locked_evaluation">Locked held-out evaluation split</option>
              </Select>
            </Field>
            <Field>
              <Label htmlFor="claimed-date-input">Recording date (optional)</Label>
              <Input
                id="claimed-date-input"
                value={claimedDate}
                onChange={(e) => setClaimedDate(e.target.value)}
                placeholder="Unknown"
              />
            </Field>
          </div>

          <Field>
            <Label htmlFor="rights-notes-input">Rights and consent notes</Label>
            <Textarea
              id="rights-notes-input"
              rows={2}
              value={rightsNotes}
              onChange={(e) => setRightsNotes(e.target.value)}
            />
          </Field>

          {error && (
            <p role="alert" className="text-xs font-medium text-destructive">
              {error}
            </p>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={saving}>
              Save details
            </Button>
          </div>
        </form>
      </DialogPanel>
    </Dialog>
  );
}
