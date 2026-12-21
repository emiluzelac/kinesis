import { StartPractice } from './PracticeForms';
import type { Sheet } from '../domain/practice';
import { useState } from 'react';
import {
  CloseLinear,
  HistoryLinear,
  LockKeyholeLinear,
  MaximizeLinear,
  UploadLinear,
  VideocameraRecordLinear,
  PlayBold,
  EyeLinear,
  ArrowLeftLinear,
} from '@emiluzelac/icona';
import { MAX_SOURCE_BYTES, MiB } from '../services/mediaLimits';
import { TrackingControls, TrackingStill } from './TrackingStill';
import { VoiceSignal, TrackingSignal } from './SignalIcons';
import { Button, Dialog, DialogPanel, DialogTitle, Switch } from './ui';
import { initialLayers } from './trackingInk';
import illustration from './illustration.json';

function TrackingPreview() {
  const [layers, setLayers] = useState({ ...initialLayers, frame: false });
  const [expanded, setExpanded] = useState(false);
  const frame = (large: boolean) => (
    <div className="preview-frame">
      <TrackingStill
        src="/assets/tracking-preview.webp"
        alt="Sample interview portrait of a woman gesturing as she speaks"
        width={960}
        height={960}
        landmarks={illustration}
        layers={layers}
      />
      <div className="preview-bar">
        <span>
          <EyeLinear size={17} />
          Tracking preview
        </span>
        <button
          type="button"
          title={large ? 'Close preview' : 'Expand preview'}
          aria-label={large ? 'Close preview' : 'Expand preview'}
          onClick={() => setExpanded(!large)}
        >
          {large ? <CloseLinear size={20} /> : <MaximizeLinear size={17} />}
        </button>
      </div>
      <TrackingControls className="preview-controls" layers={layers} onChange={setLayers} />
    </div>
  );
  return (
    <>
      {frame(false)}
      <Dialog open={expanded} onClose={() => setExpanded(false)}>
        <DialogPanel className="preview-dialog">
          <DialogTitle className="sr-only">Tracking preview</DialogTitle>
          {frame(true)}
          <p>Toggle a layer to show or hide its landmarks on this sample image.</p>
        </DialogPanel>
      </Dialog>
    </>
  );
}

export function NewSession({
  sheet,
  onSheet,
  dragging,
  autoWords,
  onAutoWords,
  autoTrack,
  onAutoTrack,
  onImport,
  blocked,
  onCamera,
  onRestore,
  onRemoved,
  onResume,
}: {
  sheet?: Sheet;
  onSheet: (sheet?: Sheet) => void;
  dragging: boolean;
  autoWords: boolean;
  onAutoWords: (value:boolean)=>void;
  autoTrack: boolean;
  onAutoTrack: (value: boolean) => void;
  onImport: () => void;
  blocked: boolean;
  onCamera: () => void;
  onRestore: () => void;
  onRemoved?: () => void;
  onResume?: () => void;
}) {
  return (
    <section className="new-session" data-testid="empty-workspace-state" data-dragging={dragging}>
      <header>
        {onResume && (
          <Button className="mb-4" size="sm" variant="outline" onClick={onResume}>
            <ArrowLeftLinear size={17} />
            Back to recording
          </Button>
        )}
        <h1>New session</h1>
        <p>Import a video of someone talking. Get a read of how they came across, the moments that stood out and what to ask.</p>
      </header>
      <div className="session-start">
        <div className="import-panel glass">
          <div className="drop-area">
            <div className="film-stack" aria-hidden="true">
              <i />
              <i />
              <span>
                <PlayBold size={26} />
              </span>
            </div>
            <h2>{dragging ? 'Release to import your video' : 'Drop a video here'}</h2>
            <p>
              MP4, MOV, or WebM <span>·</span> Up to {MAX_SOURCE_BYTES / MiB} MiB
            </p>
            <div className="import-options">
              <Button onClick={onImport} disabled={blocked}>
                <UploadLinear size={18} />
                Import video
              </Button>
              <Button variant="outline" onClick={onCamera}>
                <VideocameraRecordLinear size={19} />
                Start camera
              </Button>
            </div>
          </div>
          <label className="auto-toggle">
            <TrackingSignal size={23} />
            <span>
              <strong>Automatic read</strong>
              {autoTrack
                ? sheet
                  ? 'Analyze your practice recording on import.'
                  : 'If a video opens on one face in close-up, follow that person. Otherwise, track everyone.'
                : 'After import, choose Track one person or Analyze video for everyone.'}
            </span>
            <Switch
              checked={autoTrack}
              onChange={onAutoTrack}
              size="default"
              aria-label="Automatic read"
            />
          </label>
          {!sheet && (
            <label className="auto-toggle">
              <VoiceSignal size={23} />
              <span>
                <strong>Automatic transcripts</strong>
                {autoWords
                  ? 'Save English words with reports and backups. Up to 15 minutes per recording. First use loads about 90 MB.'
                  : 'Get measurements only. You can add words in Session review.'}
              </span>
              <Switch
                checked={autoWords}
                onChange={onAutoWords}
                size="default"
                aria-label="Automatic transcripts"
              />
            </label>
          )}
          <StartPractice sheet={sheet} change={onSheet} />
        </div>
        <TrackingPreview />
      </div>
      <footer className="workspace-meta">
        <span data-testid="storage-save-status">
          <LockKeyholeLinear size={16} />
          {blocked ? 'Metadata only' : 'Video is processed on this device.'}
        </span>
        {onRemoved && (
          <button type="button" onClick={onRemoved}>
            Saved records for removed videos
          </button>
        )}
        <button type="button" onClick={onRestore}>
          <HistoryLinear size={17} />
          Restore backup
        </button>
      </footer>
    </section>
  );
}
