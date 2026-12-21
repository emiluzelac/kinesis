import { Radio, RadioGroup } from './ui/radio-group';
import { useTheme, type Theme } from '../theme';
import { FaceSignal, BodySignal } from './SignalIcons';
import { useEffect, useState, type FormEvent } from 'react';
import {
  Sun2Linear, MoonLinear, MonitorLinear, CpuBoltLinear,
  CheckCircleLinear,
  LockKeyholeLinear,
  ShieldCheckLinear,
  TrashBinTrashLinear,
} from '@emiluzelac/icona';
import { ADAPTER_REGISTRY, OBSERVATION_DICTIONARY } from '../domain/evidenceRules';
import { isAuEndpointAuthorized, isLocalAuUrl, parseAuEndpoint } from '../services/localAuthorization';
import type { AuProviderConfig, ProjectSettings } from '../domain/schema';
import { testAuWorkerConnection, validateAuProviderAuthorization } from '../services/auProvider';
import {
  Summary,
  Button,
  Checkbox,
  DataList,
  DataListCell,
  DataListColumn,
  DataListHeader,
  DataListRow,
  Field,
  Input,
  Label,
  Switch,
  Textarea,
} from './ui';

interface AdaptersGatesWorkspaceProps {
  settings: ProjectSettings;
  autoTrack: boolean;
  onAutoTrack: (enabled: boolean) => void;
  everyFrame: boolean;
  onEveryFrame: (enabled: boolean) => void;
  autoWords: boolean;
  onAutoWords: (enabled: boolean) => void;

  onUpdateAuProvider: (config: AuProviderConfig) => Promise<boolean>;
  onClearLocalWorkspace: () => void;
}

const capabilities = [
  ['Recordings', 'Kinesis checks each original with SHA-256 and saves notes, review decisions, and report versions in this browser.'],
  ['Movement tracking', 'Local MediaPipe models follow the face, body, and hands. Compare detected movements with human observations in Validation.'],
  ['Live camera', 'Record a session or preview tracking. When people cross paths, Kinesis flags uncertain matches for review.'],
  ['Comparison', 'Align two views of an event or compare recordings of the same person. Facial action units require a separately licensed service.'],
];

export function AdaptersGatesWorkspace({
  settings,
  autoTrack,
  onAutoTrack,
  everyFrame,
  onEveryFrame,
  autoWords,
  onAutoWords,
  onUpdateAuProvider,
  onClearLocalWorkspace,
}: AdaptersGatesWorkspaceProps) {
  const { theme, setTheme } = useTheme();
  const sessionDraft = () => ({
    ...settings.au_provider,
    allow_non_localhost:
      settings.au_provider.allow_non_localhost && isAuEndpointAuthorized(settings.au_provider.endpoint_url),
  });
  const [auDraft, setAuDraft] = useState<AuProviderConfig>(sessionDraft);
  const [auStatusMsg, setAuStatusMsg] = useState<string | null>(null);
  const [testingAu, setTestingAu] = useState(false);

  const authCheck = validateAuProviderAuthorization(auDraft);

  useEffect(() => {
    setAuDraft(sessionDraft());
  }, [settings.au_provider]);

  const handleSaveAuConfig = async (e: FormEvent) => {
    e.preventDefault();
    if (auDraft.enabled) {
      try {
        const endpoint = parseAuEndpoint(auDraft.endpoint_url);
        if (!isLocalAuUrl(endpoint) && !auDraft.allow_non_localhost)
          throw new Error('Select explicit remote authorization for this destination before enabling it.');
        if (
          !auDraft.provider_name.trim() ||
          !auDraft.provider_version.trim() ||
          auDraft.license_attestation.trim().length < 12
        )
          throw new Error(
            'Record the provider identity, version and license attestation before enabling it.',
          );
      } catch (error) {
        setAuStatusMsg(error instanceof Error ? error.message : String(error));
        return;
      }
    }
    const saved = await onUpdateAuProvider(auDraft);
    if (!saved) setAuDraft((current) => ({ ...current, allow_non_localhost: false }));
    setAuStatusMsg(
      saved
        ? auDraft.enabled
          ? `Saved and authorized this session's AU destination: ${auDraft.endpoint_url}. Face crops may be sent there during analysis.`
          : 'Saved disabled AU adapter configuration.'
        : 'The configuration was not saved. No endpoint authorization remains.',
    );
  };

  const handleTestAu = async () => {
    setTestingAu(true);
    setAuStatusMsg(null);
    const res = await testAuWorkerConnection(auDraft);
    setTestingAu(false);
    if (res.ok) {
      setAuStatusMsg(
        `Connected to ${res.provider_name} v${res.provider_version} (${res.supported_aus?.length ?? 0} supported AUs).`,
      );
    } else {
      setAuStatusMsg(res.error ?? 'Worker probe failed.');
    }
  };

  return (
    <div className="settings-page space-y-8">
      <div className="space-y-1">
        <h1 className="text-2xl font-bold tracking-tight text-foreground">Settings</h1>
        <p className="max-w-3xl text-sm text-muted-foreground">
          Choose how Kinesis looks, tracks movement, and stores your recordings.
        </p>
      </div>

      <div className="preferences glass-flat">
        <div>
          <h2>Appearance</h2>
          <RadioGroup<Theme> value={theme} onChange={setTheme} aria-label="Appearance" className="theme-options">
            <Radio value="light"><Sun2Linear size={17} />Light</Radio>
            <Radio value="dark"><MoonLinear size={17} />Dark</Radio>
            <Radio value="system"><MonitorLinear size={17} />System</Radio>
          </RadioGroup>
        </div>
        <label>
          <div>
            <h2>Automatic read</h2>
            <p>Check speech, pauses and movement on this device when you import or record a video. For uploads that open on one face in close-up, follow that person. Turn this off to choose manually.</p>
          </div>
          <Switch checked={autoTrack} onChange={onAutoTrack} size="default" aria-label="Automatic read" />
        </label>
        <label>
          <div>
            <h2>Automatic transcripts</h2>
            <p>Transcribe English recordings up to 15 minutes during analysis. The first run loads about 90 MB. Audio stays here. Timed words are saved with the report and included in workspace backups.</p>
          </div>
          <Switch checked={autoWords} onChange={onAutoWords} size="default" aria-label="Automatic transcripts" />
        </label>
        <label>
          <div>
            <h2>Analyze every frame</h2>
            <p>Recordings over two minutes are analyzed at 15 frames a second, which takes about a third less time. Turn this on to analyze every frame. It catches more quick blinks and takes longer.</p>
          </div>
          <Switch checked={everyFrame} onChange={onEveryFrame} size="default" aria-label="Analyze every frame" />
        </label>
      </div>
      <details className="research-settings frost">
        <Summary><CpuBoltLinear />Models and validation status</Summary>
        <p className="research-note">These tools support research. Independent validation is still required.</p>
        <section className="capabilities">
          {capabilities.map(([title, detail]) => (
            <div key={title}>
              <h2>{title}</h2>
              <p>{detail}</p>
            </div>
          ))}
        </section>

        <section className="space-y-3">
          <div className="flex items-center gap-2">
            <ShieldCheckLinear className="size-4 text-muted-foreground" aria-hidden="true" />
            <h2 className="text-base font-semibold text-foreground">Models and services</h2>
          </div>

          <DataList aria-label="Analysis adapters" columns="1.3fr 0.9fr 1.6fr 1.6fr">
            <DataListHeader>
              <DataListColumn>Component and version</DataListColumn>
              <DataListColumn>Status</DataListColumn>
              <DataListColumn>Measurements and license</DataListColumn>
              <DataListColumn>Limitations and model files</DataListColumn>
            </DataListHeader>
            {ADAPTER_REGISTRY.map((adapter) => {
              const isAuActive =
                adapter.role === 'au_estimation' &&
                validateAuProviderAuthorization(settings.au_provider).authorized;
              const isActive = adapter.status === 'active' || isAuActive;
              return (
                <DataListRow key={adapter.adapter_id} className="items-start">
                  <DataListCell>
                    <p className="font-semibold text-foreground">{adapter.name}</p>
                    <p className="font-mono text-xs text-muted-foreground">{adapter.adapter_id}</p>
                  </DataListCell>
                  <DataListCell>
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground">
                      {isActive ? (
                        <CheckCircleLinear
                          className="size-3.5 text-emerald-600 dark:text-emerald-400"
                          aria-hidden="true"
                        />
                      ) : (
                        <LockKeyholeLinear
                          className="size-3.5 text-amber-600 dark:text-amber-400"
                          aria-hidden="true"
                        />
                      )}
                      <span>
                        {adapter.role === 'au_estimation' && settings.au_provider.enabled && !isAuActive
                          ? 'Authorization required'
                          : isActive
                            ? 'Configured'
                            : 'License required'}
                      </span>
                    </span>
                  </DataListCell>
                  <DataListCell className="space-y-1 text-xs">
                    <p className="text-foreground">{adapter.score_semantics}</p>
                    <p className="text-muted-foreground">{adapter.license_status}</p>
                  </DataListCell>
                  <DataListCell className="space-y-1.5 text-xs">
                    <p className="text-foreground">{adapter.failure_behavior}</p>
                    {adapter.pinned_assets && (
                      <ul className="space-y-0.5 font-mono text-[10px] text-muted-foreground">
                        {adapter.pinned_assets.map((pa) => (
                          <li key={pa.name} className="truncate" title={pa.sha256}>
                            {pa.name} · {pa.sha256.slice(0, 12)}…
                          </li>
                        ))}
                      </ul>
                    )}
                    {adapter.gate_reason && !isAuActive && (
                      <p className="text-amber-700 dark:text-amber-300">{adapter.gate_reason}</p>
                    )}
                  </DataListCell>
                </DataListRow>
              );
            })}
          </DataList>
        </section>
      </details>
      <details className="research-settings frost">
        <Summary>
          <FaceSignal />Optional facial analysis service · {auDraft.enabled ? 'Enabled in settings' : 'Off'}
        </Summary>
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <h2 className="text-base font-semibold text-foreground">Facial Action Coding System (FACS)</h2>
              <p className="text-xs text-muted-foreground max-w-2xl">
                For researchers with a separate service that measures facial movements called action units
                (AUs). When authorized, a manual analysis can send cropped face images to that service.
                Automatic tracking always skips this step.
              </p>
            </div>
            <label className="flex items-center gap-2 text-xs font-medium text-foreground cursor-pointer">
              <span>Enable facial analysis service</span>
              <Switch
                checked={auDraft.enabled}
                onChange={(v) => setAuDraft({ ...auDraft, enabled: v, allow_non_localhost: false })}
                aria-label="Enable facial analysis service"
              />
            </label>
          </div>

          <form onSubmit={handleSaveAuConfig} className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <Field>
                <Label htmlFor="au-endpoint">Service URL</Label>
                <Input
                  id="au-endpoint"
                  value={auDraft.endpoint_url}
                  onChange={(e) => {
                    setAuStatusMsg(null);
                    setAuDraft({ ...auDraft, endpoint_url: e.target.value, allow_non_localhost: false });
                  }}
                  placeholder="http://127.0.0.1:8765/v1/au-analyze"
                  className="font-mono text-xs"
                />
              </Field>
              <Field>
                <Label htmlFor="au-provider-name">Approved provider</Label>
                <Input
                  id="au-provider-name"
                  value={auDraft.provider_name}
                  onChange={(e) => setAuDraft({ ...auDraft, provider_name: e.target.value })}
                  placeholder="e.g., Internal Cleared FACS AU v2"
                />
              </Field>
              <Field>
                <Label htmlFor="au-provider-ver">Model and weights version</Label>
                <Input
                  id="au-provider-ver"
                  value={auDraft.provider_version}
                  onChange={(e) => setAuDraft({ ...auDraft, provider_version: e.target.value })}
                  placeholder="e.g., 2.1.0-sha256"
                />
              </Field>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <Field>
                <Label htmlFor="au-license">
                  License confirmation for software, model weights, and training data (required)
                </Label>
                <Textarea
                  id="au-license"
                  rows={2}
                  value={auDraft.license_attestation}
                  onChange={(e) => setAuDraft({ ...auDraft, license_attestation: e.target.value })}
                  placeholder="Document commercial clearance for code, pretrained weights, backbone, and training corpus..."
                />
              </Field>
              <Field>
                <Label htmlFor="au-val-ref">Independent validation study</Label>
                <Textarea
                  id="au-val-ref"
                  rows={2}
                  value={auDraft.validation_reference}
                  onChange={(e) => setAuDraft({ ...auDraft, validation_reference: e.target.value })}
                  placeholder="Reference to held-out FACS coder evaluation & calibration split..."
                />
              </Field>
            </div>

            <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
              <Checkbox
                aria-label="Allow this exact remote destination to receive face crops after saving"
                checked={auDraft.allow_non_localhost}
                onChange={(checked) => setAuDraft({ ...auDraft, allow_non_localhost: checked })}
              />
              <span>
                Allow this exact remote destination to receive face crops after I save this configuration.
                This authorization is limited to the current browser session.
              </span>
            </label>

            {auStatusMsg && (
              <p role="status" className="text-xs font-medium text-foreground">
                {auStatusMsg}
              </p>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={testingAu || !authCheck.authorized}
                onClick={handleTestAu}
              >
                <span>{testingAu ? 'Checking service…' : 'Test connection'}</span>
              </Button>
              <Button type="submit" variant="primary" size="sm">
                Save service settings
              </Button>
            </div>
          </form>
        </section>
      </details>

      <details className="research-settings frost">
        <Summary><BodySignal />How movements are counted</Summary>
        <DataList aria-label="Event definitions" columns="1.12fr 0.64fr 2fr 1.24fr">
          <DataListHeader>
            <DataListColumn>Definition</DataListColumn>
            <DataListColumn>Region</DataListColumn>
            <DataListColumn>How to measure it</DataListColumn>
            <DataListColumn>What it cannot tell you</DataListColumn>
          </DataListHeader>
          {OBSERVATION_DICTIONARY.map((entry) => (
            <DataListRow key={entry.event_definition_id} className="items-start">
              <DataListCell>
                <p className="font-semibold text-foreground">{entry.label}</p>
              </DataListCell>
              <DataListCell className="text-xs text-muted-foreground">
                {entry.required_region === 'audio_transcript'
                  ? 'Audio transcript'
                  : entry.required_region.charAt(0).toUpperCase() + entry.required_region.slice(1)}
              </DataListCell>
              <DataListCell className="space-y-1 text-xs">
                <p className="text-foreground">{entry.operational_meaning}</p>
                <p className="text-muted-foreground">{entry.coordinate_system}</p>
              </DataListCell>
              <DataListCell className="text-xs text-muted-foreground">
                {entry.disallowed_interpretations.join(', ')}
              </DataListCell>
            </DataListRow>
          ))}
        </DataList>
      </details>
      {/* Local Privacy, Retention & Clean Workspace Clear */}
      <section className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="rounded-2xl glass-flat p-5 space-y-3">
          <h2 className="flex items-center gap-2 text-base font-semibold text-foreground"><ShieldCheckLinear size={20} />Privacy and storage</h2>
          <p className="text-xs text-muted-foreground">
            By default, this browser processes the video and audio on your device. If you enable a separate
            facial analysis service, manual analysis can send face images to the address you approve. That
            permission ends with this browser session.
          </p>
          <p className="text-xs text-muted-foreground">
            Removing a video also removes its tracking overlays and saved progress. Your notes and previous
            reviews stay available. Keep a separate copy of each original for playback.
          </p>
        </div>

        <div className="rounded-2xl glass-flat p-5 space-y-3 flex flex-col justify-between">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-foreground">Clear this workspace</h2>
            <p className="text-xs text-muted-foreground">
              Permanently delete all videos, notes, reviews and settings saved in this browser. Save a backup
              and your original videos first.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="destructive" size="sm" onClick={onClearLocalWorkspace}>
              <TrashBinTrashLinear className="size-4" aria-hidden="true" />
              <span>Clear local data</span>
            </Button>
          </div>
        </div>
      </section>
    </div>
  );
}
