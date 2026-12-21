import { PageLink } from './Navigation';
import { routes, type Page } from '../routes';
import { Fragment, useState, type ReactNode } from 'react';
import {
  WidgetLinear,
  SidebarLinear,
  SettingsLinear,
  ShieldCheckLinear,
  VideocameraRecordLinear,
  UploadLinear,
  MoonLinear,
  Sun2Linear,
  GraphLinear,
  QuestionCircleLinear,
  CloseLinear,
  VideoFramePlayHorizontalLinear,
  AddCircleLinear,
} from '@emiluzelac/icona';
import { Button, CloseButton, Dialog, DialogPanel, DialogTitle } from './ui';
import { useTheme } from '../theme';
import type { Asset } from '../domain/schema';
import type { Layers } from './trackingInk';
import { previewLayers } from './TrackingStill';
import { FrameSignal, VoiceSignal, ReviewSignal, ComparisonSignal, TrackingSignal } from './SignalIcons';

const links = [
  ['workspace', 'Workspace', 'Workspace', WidgetLinear],
  ['camera', 'Live camera', 'Camera', VideocameraRecordLinear],
  ['reports', 'Session review', 'Review', ReviewSignal],
  ['comparison', 'Comparison', 'Compare', ComparisonSignal],
  ['validation', 'Validation', 'Validate', GraphLinear],
  ['gates', 'Settings', 'Settings', SettingsLinear],
] as const;

export function WorkspaceChrome({
  active,
  navigate,
  outdated,
  onImport,
  blocked,
  recordings,
  selected,
  onSelect,
  children,
}: {
  active: Page;
  navigate: (page: Page) => void;
  outdated: number;
  onImport: () => void;
  blocked: boolean;
  recordings: Asset[];
  selected?: string;
  onSelect: (id: string) => void;
  children: ReactNode;
}) {
  const [compact, setCompact] = useState(false);
  const [guide, setGuide] = useState(false);
  const { resolved, setTheme } = useTheme();
  const nextTheme = resolved === 'dark' ? 'light' : 'dark';
  const collapse = compact ? 'Expand navigation' : 'Collapse navigation';
  const recent = recordings.filter((a) => a.retention_status !== 'deleted_source_unavailable').slice(0, 5);
  return (
    <div className={'workbench' + (compact ? ' compact' : '')}>
      <PageLink
        page="start"
        navigate={navigate}
        className="brand"
        aria-label="Kinesis, new session"
        title="New session"
      >
        <img className="brand-logo" src="/kinesis-logo.svg" width="144" height="31" alt="" />
        <img className="brand-icon" src="/favicon.svg" width="36" height="36" alt="" />
      </PageLink>
      <nav className="studio-rail" aria-label="Main navigation">
        {links.map(([id, label, short, Icon]) => (
          <Fragment key={id}>
          {id === 'comparison' && <div className="recording-label rail-label" aria-hidden="true">Research tools</div>}
          <PageLink
            page={id}
            navigate={navigate}
            aria-label={label}
            title={label}
            className={'nav-' + id}
            aria-current={
              id === (active === 'details' ? 'reports' : active === 'start' ? 'workspace' : active)
                ? 'page'
                : undefined
            }
          >
            <Icon size={20} />
            <span>{label}</span>
            <span className="short-name">{short}</span>
            {id === 'reports' && outdated > 0 && (
              <small title="Reviews with changed evidence">{outdated}</small>
            )}
          </PageLink>
          </Fragment>
        ))}
        {recent.length > 0 && (
          <div className="recordings">
            <div className="recording-label">
              Recent recordings
              <PageLink page="start" navigate={navigate} aria-label="New session" title="New session">
                <AddCircleLinear size={18} />
              </PageLink>
            </div>
            {recent.map((asset) => {
              const selectedRecording = active === 'workspace' && selected === asset.asset_id;
              return (
                <button
                  key={asset.asset_id}
                  title={asset.filename}
                  type="button"
                  onClick={() => onSelect(asset.asset_id)}
                  data-selected={selectedRecording}
                >
                  <VideoFramePlayHorizontalLinear size={18} />
                  <span>{asset.filename}</span>
                </button>
              );
            })}
          </div>
        )}
      </nav>
      <header className="workbar">
        <Button
          size="icon"
          variant="ghost"
          className="collapse-rail"
          aria-label={collapse}
          title={collapse}
          aria-expanded={!compact}
          onClick={() => setCompact(!compact)}
        >
          <SidebarLinear size={19} />
        </Button>
        <span className="section-name">{routes[active].title}</span>
        <div className="work-actions">
          {active !== 'camera' && active !== 'start' && (selected || active !== 'workspace') && (
            <Button
              size="sm"
              onClick={onImport}
              disabled={blocked}
              aria-label="Import Video"
              className="import-action"
              title="Import video"
            >
              <UploadLinear size={17} />
              <span>Import video</span>
            </Button>
          )}
          <span className="local-badge">
            <ShieldCheckLinear size={17} />
            Local session
          </span>
          <Button
            size="icon"
            variant="ghost"
            aria-label="Quick guide"
            title="Quick guide"
            onClick={() => setGuide(true)}
          >
            <QuestionCircleLinear size={20} />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            aria-label={'Switch to ' + nextTheme + ' theme'}
            title={'Switch to ' + nextTheme + ' theme'}
            onClick={() => setTheme(nextTheme)}
          >
            {resolved === 'dark' ? <Sun2Linear size={19} /> : <MoonLinear size={19} />}
          </Button>
        </div>
      </header>
      {children}
      <Dialog open={guide} onClose={() => setGuide(false)}>
        <DialogPanel className="quick-guide">
          <div className="flex items-center justify-between">
            <DialogTitle>Quick guide</DialogTitle>
            <CloseButton variant="ghost" size="icon" aria-label="Close guide">
              <CloseLinear size={20} />
            </CloseButton>
          </div>
          <section>
            <VideoFramePlayHorizontalLinear />
            <div>
              <h3>Start with a recording</h3>
              <p>
                Import a video or open Live camera. Kinesis prepares a coaching report on your device.
                You can turn automatic analysis off in Settings.
              </p>
            </div>
          </section>
          <section>
            <TrackingSignal />
            <div>
              <h3>Check a moment</h3>
              <p>
                Drag the timeline to seek. Toggle layers to isolate movement or speech, then use Add note to
                record what you see. Focus hides the panels until you press Escape.
              </p>
            </div>
          </section>
          <section>
            <ReviewSignal />
            <div>
              <h3>Review and save</h3>
              <p>
                Open Session review for a coaching tip and the full findings. Save a PDF or HTML copy.
                Private goals and transcript drafts stay here. Keep your original videos separately.
              </p>
            </div>
          </section>
          <p>
            Tracking is experimental. Movement and speech measurements cannot establish emotion, intent, or
            truthfulness.
          </p>
          <a href="/docs/" target="_blank" rel="noopener" className="text-sm font-semibold underline underline-offset-4">
            Open illustrated guides in a new tab
          </a>
        </DialogPanel>
      </Dialog>
    </div>
  );
}

const toggles = [...previewLayers, ['frame', 'Frame', FrameSignal]] as const;
export function LayerStrip({
  layers,
  change,
  audio,
  onAudio,
  children,
  available = true,
  hidden = false,
}: {
  layers: Layers;
  change: (layers: Layers) => void;
  audio?: boolean;
  onAudio?: () => void;
  children?: ReactNode;
  available?: boolean;
  hidden?: boolean;
}) {
  return (
    <div className={available || onAudio ? "layer-strip frost" : "layer-strip manual-layers"} role="group" aria-label="Overlay controls">
      {available && toggles.map(([key, label, Icon]) => (
        <button
          key={key}
          aria-label={label}
          title={label}
          aria-pressed={!hidden && layers[key]}
          onClick={() =>
            change(
              hidden
                ? { face: false, body: false, hands: false, frame: false, [key]: true }
                : { ...layers, [key]: !layers[key] },
            )
          }
        >
          <Icon />
          <span>{label}</span>
        </button>
      ))}
      {onAudio && (
        <button
          aria-label="Voice"
          title="Show voice readings and waveform"
          aria-pressed={audio}
          onClick={onAudio}
        >
          <VoiceSignal />
          <span>Voice</span>
        </button>
      )}
      {children}
    </div>
  );
}
