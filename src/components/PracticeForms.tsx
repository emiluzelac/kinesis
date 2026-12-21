import { useState } from 'react';
import { LockKeyholeLinear } from '@emiluzelac/icona';
import { Summary, Button, Dialog, DialogPanel, DialogTitle, Field, Label, Input, Select, Textarea } from './ui';
import { emptySheet, goals, prompts, roles, second, type Sheet, type Turn } from '../domain/practice';
import type { Track } from '../domain/schema';

export function PracticeDialog({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: React.ReactNode;
}) {
  return (
    <Dialog open onClose={close}>
      <DialogPanel className="coach coach-dialog space-y-0">
        <DialogTitle>{title}</DialogTitle>
        {children}
      </DialogPanel>
    </Dialog>
  );
}
function Text({
  label,
  value,
  change,
  large = false,
  placeholder,
}: {
  label: string;
  value: string;
  change: (v: string) => void;
  large?: boolean;
  placeholder?: string;
}) {
  const props = {
    value,
    placeholder,
    maxLength: 4000,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => change(e.target.value),
  };
  return (
    <Field>
      <Label>{label}</Label>
      {large ? <Textarea rows={2} {...props} /> : <Input {...props} />}
    </Field>
  );
}
function Options({
  label,
  value,
  options,
  change,
}: {
  label: string;
  value: string;
  options: string[] | Record<string, string>;
  change: (v: string) => void;
}) {
  const choices = Array.isArray(options) ? options.map((x) => [x, x]) : Object.entries(options);
  return (
    <Field>
      <Label>{label}</Label>
      <Select value={value} onChange={(e) => change(e.target.value)}>
        {choices.map(([v, x]) => (
          <option key={v} value={v}>
            {x}
          </option>
        ))}
      </Select>
    </Field>
  );
}
export function SheetForm({
  initial = emptySheet,
  close,
  save,
}: {
  initial?: Sheet;
  close: () => void;
  save: (s: Sheet) => Promise<boolean>;
}) {
  const [s, set] = useState(initial);
  const [pending, busy] = useState(false);
  const [error, fail] = useState('');
  const update = (key: keyof Sheet) => (value: string) => set((prev) => ({ ...prev, [key]: value }));
  const field = (key: Exclude<keyof Sheet, 'target'>, label: string, large = false, placeholder?: string) => (
    <Text label={label} value={s[key]} change={update(key)} large={large} placeholder={placeholder} />
  );
  const pins = [
    ...new Set(
      [s.questions, s.labels, s.summary, s.concerns]
        .flatMap((x) => x.split('\n'))
        .map((x) => x.trim())
        .filter(Boolean),
    ),
  ];
  return (
    <PracticeDialog title="Prepare for a negotiation" close={close}>
      <p>
        <LockKeyholeLinear size={17} /> Private on this device. A new plan stays in this tab until you add a
        recording. Reports and backups omit it. Use recordings you have permission to review.
      </p>
      <form
        className="coach-stack"
        onSubmit={async (e) => {
          e.preventDefault();
          busy(true);
          try {
            if (await save({ ...s, pin: pins.includes(s.pin) ? s.pin : '' })) close();
            else fail('Could not save. Check storage or reload the session.');
          } finally {
            busy(false);
          }
        }}
      >
        <Options
          label="What do you want to practice?"
          options={[...goals]}
          value={s.goal}
          change={update('goal')}
        />
        <div className="coach-grid">
          <Field>
            <Label>Pause target in seconds</Label>
            <Input
              type="number"
              min="0"
              max="30"
              step=".1"
              required
              value={s.target}
              onChange={(e) => set({ ...s, target: Number(e.target.value) })}
            />
            <p>Use 0 to turn off comparisons.</p>
          </Field>
          {field('delivery', 'Delivery goal (optional)', false, 'Speak at an even pace')}
        </div>
        {field('questions', 'Questions to ask (one per line)', true, 'Which terms matter most to you?')}
        <details>
          <Summary>Outcomes and boundaries</Summary>
          <div className="coach-grid">
            {field('alias', 'Person or alias')}
            {field('role', 'Their role')}
            {field('ideal', 'Ideal outcome')}
            {field('outcome', 'Realistic target')}
            {field('floor', 'Walk-away limit')}
            {field('assumptions', 'Assumptions to check')}
            <Options
              label="Assumptions"
              options={['Open', 'Confirmed', 'Revised']}
              value={s.status}
              change={update('status')}
            />
          </div>
        </details>
        <details>
          <Summary>Concerns, reflections and summary</Summary>
          <div className="coach-stack">
            {field('concerns', 'Concerns they may raise', true)}
            {field('labels', 'Reflections to try', true, 'It sounds like timing is the main concern.')}
            {field('summary', 'Their perspective in your words', true)}
          </div>
        </details>
        <Options
          label="Pin a prompt for practice"
          options={['', ...pins].reduce<Record<string, string>>(
            (a, x) => ({ ...a, [x]: x || 'No pinned prompt' }),
            {},
          )}
          value={pins.includes(s.pin) ? s.pin : ''}
          change={update('pin')}
        />
        {error && <p role="alert">{error}</p>}
        <div className="coach-actions">
          <Button variant="outline" type="button" onClick={close}>
            Cancel
          </Button>
          <Button disabled={pending} type="submit">
            Save plan
          </Button>
        </div>
      </form>
    </PracticeDialog>
  );
}
export function StartPractice({ sheet, change }: { sheet?: Sheet; change: (s?: Sheet) => void }) {
  const [editing, edit] = useState(false);
  return (
    <div className="coach coach-invite">
      {sheet && <p>Private goal · {sheet.goal}</p>}
      <div className="coach-actions">
        {sheet && (
          <Button size="sm" variant="ghost" onClick={() => change()}>
            Remove plan
          </Button>
        )}
        <Button variant="ghost" size="sm" onClick={() => edit(true)}>
          {sheet ? 'Edit plan' : 'Add a private goal (optional)'}
        </Button>
      </div>
      {editing && (
        <SheetForm
          initial={sheet}
          close={() => edit(false)}
          save={async (s) => {
            change(s);
            return true;
          }}
        />
      )}
    </div>
  );
}
export function TurnForm({
  initial,
  sheet,
  duration,
  tracks,
  close,
  save,
}: {
  initial: Turn;
  sheet: Sheet;
  duration: number;
  tracks: Track[];
  close: () => void;
  save: (t: Turn) => Promise<boolean>;
}) {
  const [t, set] = useState(initial);
  const [pending, busy] = useState(false);
  const [error, fail] = useState('');
  const update = (key: keyof Turn) => (value: string) => set((prev) => ({ ...prev, [key]: value }));
  const pins = [
    ...new Set(
      [
        sheet.pin,
        t.pin,
        ...[sheet.labels, sheet.questions, sheet.summary, sheet.concerns].flatMap((s) => s.split('\n')),
      ]
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
  const available = tracks.filter(
    (track) =>
      track.interval.start_us <= t.start &&
      track.interval.end_us >= t.end &&
      ['continuous', 'reset_at_cut'].includes(track.association_status),
  );
  const span = (key: 'start' | 'end', label: string) => (
    <Field>
      <Label>{label} (seconds) · Required</Label>
      <Input
        type="number"
        required
        min={0}
        max={duration / second}
        step="any"
        defaultValue={t[key] / second}
        onChange={(e) =>
          set({
            ...t,
            [key]: Math.round(Number(e.target.value) * second),
            live: t.live && { ...t.live, checked: false },
            next: 'unknown',
            track: '',
            trackRole: 'unknown',
            confirmed: false,
          })
        }
      />
    </Field>
  );
  const text = (key: 'action' | 'owner' | 'due', label: string) => (
    <Text label={label} value={t[key]} change={update(key)} />
  );
  return (
    <PracticeDialog title="Review a turn" close={close}>
      <p>Set the range of one statement. Use the same start and end to mark just the pause.</p>
      <form
        className="coach-stack"
        onSubmit={async (e) => {
          e.preventDefault();
          if (t.start > t.end) {
            fail('Move the start before the end of the turn.');
            return;
          }
          busy(true);
          try {
            if (await save(t)) close();
            else fail('Could not save this turn. Check the recording and reload.');
          } finally {
            busy(false);
          }
        }}
      >
        <div className="coach-grid">
          <Options label="Turn type" options={Object.keys(prompts)} value={t.kind} change={update('kind')} />
          <Options
            label="Who spoke?"
            options={roles}
            value={t.speaker}
            change={(v) => set({ ...t, speaker: v as Turn['speaker'], confirmed: false })}
          />
          {span('start', 'Start')}
          {span('end', 'End')}
        </div>
        {t.live && (
          <label className="coach-check">
            <input
              type="checkbox"
              checked={t.live.checked ?? false}
              onChange={(e) => set({ ...t, live: { ...t.live!, checked: e.target.checked } })}
            />
            I verified this live marker against the saved recording.
          </label>
        )}
        {t.kind === 'Label' && <p>A Label reflects a concern in words. Let the other person correct you.</p>}
        {t.kind === 'Mirror' && <p>A Mirror repeats a short phrase the other person used.</p>}
        {t.draft && (
          <p>
            {t.draft.source} draft · {t.draft.text}
          </p>
        )}
        <Text
          label="Words spoken (optional)"
          large
          value={t.quote}
          change={(quote) => set({ ...t, quote, confirmed: false })}
        />
        {t.quote.trim() && (
          <label className="coach-check">
            <input
              type="checkbox"
              disabled={t.speaker === 'unknown' || t.speaker === 'both'}
              checked={t.confirmed}
              onChange={(e) => set({ ...t, confirmed: e.target.checked })}
            />
            I checked this speaker, timing and wording for the full turn.
          </label>
        )}
        <Options label="Who spoke next?" options={roles} value={t.next} change={update('next')} />
        {t.kind === 'Summary' && (
          <Options
            label="How did they respond?"
            value={t.response}
            change={update('response')}
            options={['Open', 'Confirmed', 'Corrected']}
          />
        )}
        {pins.length > 0 && (
          <Options
            label="Practice prompt"
            value={t.pin}
            change={update('pin')}
            options={Object.fromEntries([['', 'Use a suggested question'], ...pins.map((s) => [s, s])])}
          />
        )}
        {available.length > 0 && (
          <>
            <Options
              label="Show movement for this visible track"
              value={t.track}
              change={(value) => set({ ...t, track: value, trackRole: 'unknown' })}
              options={Object.fromEntries([
                ['', 'Hide movement'],
                ...available.map((a) => [a.track_id, 'Track ' + (tracks.indexOf(a) + 1)]),
              ])}
            />
            {t.track && (
              <Options
                label="I verified who is visible"
                value={t.trackRole}
                options={{ unknown: 'Unverified · hide movement', self: 'Me', other: 'Other person' }}
                change={update('trackRole')}
              />
            )}
          </>
        )}
        <details open={!!t.action || t.kind === 'Next step' || t.kind === 'Reply'}>
          <Summary>Follow-up and ownership</Summary>
          <div className="coach-stack">
            {text('action', 'Next step')}
            <div className="coach-grid">
              {text('owner', 'Owner')}
              {text('due', 'Due date')}
            </div>
          </div>
        </details>
        {error && <p role="alert">{error}</p>}
        <div className="coach-actions">
          <Button type="button" variant="outline" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" disabled={pending}>
            Save turn
          </Button>
        </div>
      </form>
    </PracticeDialog>
  );
}
