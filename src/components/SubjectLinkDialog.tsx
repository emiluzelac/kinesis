import { useEffect, useState, type FormEvent } from 'react';
import type { Subject, Track } from '../domain/schema';
import {
  Button,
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

interface SubjectLinkDialogProps {
  open: boolean;
  onClose: () => void;
  track: Track | null;
  subjects: Subject[];
  currentSubjectId: string | null;
  onSaveLink: (payload: {
    trackId: string;
    subjectId: string | null;
    newSubjectAlias?: string;
    linkedBy: string;
    supportingNote: string;
  }) => Promise<boolean>;
}

function RequiredLabel({ htmlFor, children }: { htmlFor: string; children: string }) {
  return (
    <Label htmlFor={htmlFor} className="flex items-baseline justify-between gap-2">
      {children}
      <span aria-hidden="true" className="text-xs font-normal text-muted-foreground">
        Required
      </span>
    </Label>
  );
}

export function SubjectLinkDialog({
  open,
  onClose,
  track,
  subjects,
  currentSubjectId,
  onSaveLink,
}: SubjectLinkDialogProps) {
  const initialSubjectId = currentSubjectId ?? (subjects.length ? '' : '__new__');
  const [selectedSubjectId, setSelectedSubjectId] = useState(initialSubjectId);
  const [newAlias, setNewAlias] = useState('');
  const [linkedBy, setLinkedBy] = useState('');
  const [supportingNote, setSupportingNote] = useState('');
  const [attempted, setAttempted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setSelectedSubjectId(initialSubjectId);
    setNewAlias('');
    setLinkedBy('');
    setSupportingNote('');
    setAttempted(false);
    setError(null);
  }, [open, initialSubjectId, track?.track_id]);

  if (!track) return null;

  const creating = selectedSubjectId === '__new__';
  const missingPerson = !selectedSubjectId;
  const missingAlias = creating && !newAlias.trim();
  const missingAuthor = !linkedBy.trim();
  const missingNote = !supportingNote.trim();

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (saving) return;
    setError(null);
    setAttempted(true);
    const firstMissing =
      (missingPerson && 'link-subject-select') ||
      (missingAlias && 'new-subject-alias') ||
      (missingAuthor && 'link-author') ||
      (missingNote && 'link-note');
    if (firstMissing) {
      e.currentTarget.querySelector<HTMLElement>('#' + firstMissing)?.focus();
      return;
    }

    setSaving(true);
    try {
      const saved = await onSaveLink({
        trackId: track.track_id,
        subjectId: creating ? null : selectedSubjectId,
        newSubjectAlias: creating ? newAlias.trim() : undefined,
        linkedBy: linkedBy.trim(),
        supportingNote: supportingNote.trim(),
      });
      if (saved) onClose();
      else
        setError('Could not save the link. Your entries are still here. Check your storage and try again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onClose={onClose}>
      <DialogPanel>
        <div className="space-y-1">
          <DialogTitle>Link a person to this track</DialogTitle>
          <p className="text-sm text-muted-foreground">
            You identify the person in <strong>{track.local_label}</strong>. Changing this link creates a new
            version of each affected review.
          </p>
        </div>

        <form noValidate onSubmit={handleSubmit} className="space-y-4">
          <Field>
            <RequiredLabel htmlFor="link-subject-select">Person or alias</RequiredLabel>
            <Select
              id="link-subject-select"
              required
              invalid={attempted && missingPerson}
              value={selectedSubjectId}
              onChange={(e) => setSelectedSubjectId(e.target.value)}
            >
              {subjects.length > 0 && (
                <option value="" disabled>
                  Choose a person or alias
                </option>
              )}
              {subjects.map((s) => (
                <option key={s.subject_id} value={s.subject_id}>
                  {s.alias} ({s.subject_id})
                </option>
              ))}
              <option value="__new__">Create an alias</option>
            </Select>
            {attempted && missingPerson && (
              <Description role="alert" className="field-feedback">
                Choose a person or create an alias.
              </Description>
            )}
          </Field>

          {creating && (
            <Field>
              <RequiredLabel htmlFor="new-subject-alias">New alias</RequiredLabel>
              <Input
                id="new-subject-alias"
                required
                invalid={attempted && missingAlias}
                value={newAlias}
                onChange={(e) => setNewAlias(e.target.value)}
                placeholder="e.g., Participant C"
              />
              {attempted && missingAlias && (
                <Description role="alert" className="field-feedback">
                  Enter an alias for this person.
                </Description>
              )}
            </Field>
          )}

          <Field>
            <RequiredLabel htmlFor="link-author">Confirmed by</RequiredLabel>
            <Input
              id="link-author"
              required
              invalid={attempted && missingAuthor}
              value={linkedBy}
              onChange={(e) => setLinkedBy(e.target.value)}
              placeholder="Your name or initials"
            />
            {attempted && missingAuthor && (
              <Description role="alert" className="field-feedback">
                Enter your name or initials.
              </Description>
            )}
          </Field>

          <Field>
            <RequiredLabel htmlFor="link-note">Supporting note</RequiredLabel>
            <Textarea
              id="link-note"
              rows={2}
              required
              invalid={attempted && missingNote}
              value={supportingNote}
              onChange={(e) => setSupportingNote(e.target.value)}
              placeholder="e.g., Same blue shirt and seat after the cut."
            />
            {attempted && missingNote ? (
              <Description role="alert" className="field-feedback">
                Describe the visual detail that confirms this link.
              </Description>
            ) : (
              <Description>Explain how you recognized this person in the video.</Description>
            )}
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
              Save link
            </Button>
          </div>
        </form>
      </DialogPanel>
    </Dialog>
  );
}
