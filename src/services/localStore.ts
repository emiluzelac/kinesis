import { validatePractice, type Practice } from '../domain/practice';
import type { Asset } from '../domain/schema';
import { packRevisions } from '../domain/revisionStorage';
import type {
  AnalysisCheckpoint,
  AssetGeometryTrack,
  WorkspaceState,
} from '../domain/schema';
import { validateAndMigrateWorkspace } from '../domain/workspaceValidation';

const DB_NAME = 'observable_evidence_workspace_v1';
const DB_VERSION = 3;
const STORE_PRACTICE = 'private_practice';
const STORE_WORKSPACE = 'workspace';
const STORE_MEDIA = 'media_blobs';
const STORE_GEOMETRY = 'geometry_tracks';
const STORE_CHECKPOINTS = 'analysis_checkpoints';
const WORKSPACE_KEY = 'primary';

export interface SaveTransactionResult {
  revision?: number;
  ok: boolean;
  saved_at_iso: string | null;
  error_code: string | null;
  error_message: string | null;
}

export interface StorageEstimateInfo {
  usage_bytes: number | null;
  quota_bytes: number | null;
  persisted: boolean | null;
}

export type WorkspaceLoadResult =
  | { status: 'loaded'; revision: number; workspace: WorkspaceState; warnings: string[] }
  | { status: 'missing' }
  | { status: 'error'; error_code: string; error_message: string; recoverable_json?: string };

export interface WorkspaceTransaction {
  workspace: WorkspaceState;
  mediaPuts?: Array<{ asset_id: string; blob: Blob }>;
  geometryPuts?: AssetGeometryTrack[];
  startPractice?: Practice;
  checkpointPuts?: AnalysisCheckpoint[];
  deleteAssetIds?: string[];
  deleteCheckpointIds?: string[];
  clearAll?: boolean;
  expectedRevision?: number;
  replaceWorkspace?: boolean;
}

const ALL_STORES = [STORE_PRACTICE, STORE_WORKSPACE, STORE_MEDIA, STORE_GEOMETRY, STORE_CHECKPOINTS];
let writeQueue: Promise<void> = Promise.resolve();
const transactionErrors = new WeakMap<IDBTransaction, Error>();

function abortWith(tx: IDBTransaction, error: unknown): void {
  transactionErrors.set(tx, error instanceof Error ? error : new Error('Storage operation failed.'));
  try { tx.abort(); } catch { /* already aborted or completed */ }
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable in this browser environment.'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_PRACTICE)) db.createObjectStore(STORE_PRACTICE);
      if (!db.objectStoreNames.contains(STORE_WORKSPACE)) {
        db.createObjectStore(STORE_WORKSPACE);
      }
      if (!db.objectStoreNames.contains(STORE_MEDIA)) {
        db.createObjectStore(STORE_MEDIA);
      }
      if (!db.objectStoreNames.contains(STORE_GEOMETRY)) {
        db.createObjectStore(STORE_GEOMETRY);
      }
      if (!db.objectStoreNames.contains(STORE_CHECKPOINTS)) {
        db.createObjectStore(STORE_CHECKPOINTS);
      }
    };
    let rejected = false;
    req.onblocked = () => {
      rejected = true;
      reject(new Error('The evidence database upgrade is blocked by another tab. Close the other tab and retry.'));
    };
    req.onsuccess = () => {
      if (rejected) { req.result.close(); return; }
      req.result.onversionchange = () => req.result.close();
      resolve(req.result);
    };
    req.onerror = () => {
      rejected = true;
      reject(req.error ?? new Error('Failed to open local IndexedDB evidence store.'));
    };
  });
}

function storageError(error: unknown): { error_code: string; error_message: string } {
  const error_code = error instanceof Error && error.name ? error.name : 'StorageError';
  const error_message = error_code === 'QuotaExceededError'
    ? 'Local browser storage quota exceeded. Export a backup or remove unused source media.'
    : error instanceof Error ? error.message : 'Failed to complete a local storage transaction.';
  return { error_code, error_message };
}

function transactionComplete(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = (event) => {
      const cause = (event.target as IDBRequest)?.error;
      if (cause && !transactionErrors.has(tx)) transactionErrors.set(tx, cause);
    };
    tx.onabort = () => reject(transactionErrors.get(tx) ?? tx.error ?? new DOMException('Local storage transaction aborted.', 'AbortError'));
  });
}

async function readRecord<T>(storeName: string, key: IDBValidKey, revision?: { value: number }): Promise<T | undefined> {
  // A read invoked after a write must see that write's committed result.
  await writeQueue;
  const db = await openDatabase();
  try {
    const tx = db.transaction(storeName, 'readonly');
    const completed = transactionComplete(tx);
    let result: T | undefined;
    try {
      if (revision) {
        const version = tx.objectStore(STORE_WORKSPACE).get('revision');
        version.onsuccess = () => { revision.value = version.result ?? 0; };
      }
      const request = tx.objectStore(storeName).get(key);
      request.onsuccess = () => { result = request.result as T | undefined; };
    } catch (error) {
      try { tx.abort(); } catch { /* transaction already ended */ }
      await completed.catch(() => undefined);
      throw error;
    }
    await completed;
    return result;
  } finally {
    db.close();
  }
}

function writeTransaction(stores: string[], enqueue: (tx: IDBTransaction) => void): Promise<void> {
  const operation = writeQueue.then(async () => {
    const db = await openDatabase();
    try {
      const tx = db.transaction(stores, 'readwrite');
      const completed = transactionComplete(tx);
      try {
        enqueue(tx);
      } catch (error) {
        try { tx.abort(); } catch { /* transaction already ended */ }
        await completed.catch(() => undefined);
        throw error;
      }
      await completed;
    } finally {
      db.close();
    }
  });
  // A failed write must not poison all subsequent recovery attempts.
  writeQueue = operation.catch(() => undefined);
  return operation;
}

async function resultOf(operation: Promise<void>): Promise<SaveTransactionResult> {
  try {
    await operation;
    return { ok: true, saved_at_iso: new Date().toISOString(), error_code: null, error_message: null };
  } catch (error) {
    return { ok: false, saved_at_iso: null, ...storageError(error) };
  }
}

export async function loadWorkspaceFromIndexedDB(): Promise<WorkspaceLoadResult> {
  try {
    const revision = { value: 0 };
    const raw = await readRecord<unknown>(STORE_WORKSPACE, WORKSPACE_KEY, revision);
    if (raw === undefined) return { status: 'missing' };
    const validated = validateAndMigrateWorkspace(raw, { source: 'storage' });
    if (!validated.ok) {
      let recoverable_json: string | undefined;
      try { recoverable_json = JSON.stringify(raw, null, 2); } catch { /* Non-JSON corruption cannot be exported as JSON faithfully. */ }
      return { status: 'error', error_code: 'WorkspaceValidationError', error_message: validated.error, ...(recoverable_json === undefined ? {} : { recoverable_json }) };
    }
    return { status: 'loaded', revision: revision.value, workspace: validated.workspace, warnings: validated.warnings };
  } catch (error) {
    return { status: 'error', ...storageError(error) };
  }
}

function withRevision(tx: IDBTransaction, expected: number | undefined, apply: (revision: number) => void) {
  const request = tx.objectStore(STORE_WORKSPACE).get('revision');
  request.onsuccess = () => {
    try {
      const current = request.result ?? 0;
      if (expected !== undefined && expected !== current) {
        throw new DOMException('Another tab changed this workspace. Save your draft separately and reload before editing.', 'WorkspaceConflict');
      }
      apply(current);
    } catch (error) { abortWith(tx, error); }
  };
}

/** Compare the loaded revision inside the same transaction that owns every write. */
export async function saveWorkspaceTransaction(change: WorkspaceTransaction): Promise<SaveTransactionResult> {
  let revision = 0;
  const result = await resultOf(writeTransaction(ALL_STORES, tx => withRevision(tx, change.expectedRevision, current => {
    revision = current + 1;
    if (change.clearAll) for (const store of ALL_STORES) tx.objectStore(store).clear();
    const practices = tx.objectStore(STORE_PRACTICE);
    if (change.startPractice) {
      const p = change.startPractice;
      validatePractice(p, change.workspace.assets.find(a => a.asset_id === p.assetId)!);
      practices.add(p, p.assetId);
    }
    for (const key of change.deleteAssetIds ?? []) {
      if (!change.workspace.assets.some(asset => asset.asset_id === key)) {
        practices.delete(key);
        continue;
      }
      const read = practices.get(key);
      read.onsuccess = () => {
        if (read.result) practices.put({ ...read.result, audio: undefined, revision: read.result.revision + 1 }, key);
      };
    }
    if (change.replaceWorkspace) {
      // Practice is private to this installation. Never attach it to an unrelated restored source.
      const saved = practices.openCursor();
      saved.onsuccess = () => {
        const current = saved.result;
        if (!current) return;
        const asset = change.workspace.assets.find(a => a.asset_id === current.key && a.content_hash === current.value.hash);
        if (!asset) current.delete();
        else if (asset.retention_status !== 'retained') current.update({ ...current.value, audio: undefined, revision: current.value.revision + 1 });
        current.continue();
      };
      const keep = new Set(change.workspace.assets.filter(a => a.hash_verified && a.retention_status === 'retained').map(a => a.asset_id));
      const runs = new Map(change.workspace.analysis_runs.map(r => [r.analysis_run_id, r.asset_id]));
      tx.objectStore(STORE_CHECKPOINTS).clear();
      for (const name of [STORE_MEDIA, STORE_GEOMETRY]) {
        const store = tx.objectStore(name);
        const cursor = store.openKeyCursor();
        cursor.onsuccess = () => {
          const entry = cursor.result;
          if (!entry) return;
          const key = entry.primaryKey;
          const [id, run] = Array.isArray(key) ? key : [key];
          if (!keep.has(String(id)) || (name === STORE_GEOMETRY && runs.get(String(run)) !== id)) store.delete(key);
          entry.continue();
        };
      }
    }
    deleteAssetRecords(tx, change.deleteAssetIds ?? [], () => {
      for (const id of change.deleteCheckpointIds ?? []) tx.objectStore(STORE_CHECKPOINTS).delete(id);
      for (const entry of change.mediaPuts ?? []) tx.objectStore(STORE_MEDIA).put(entry.blob, entry.asset_id);
      for (const track of change.geometryPuts ?? []) putGeometry(tx, track);
      for (const checkpoint of change.checkpointPuts ?? []) tx.objectStore(STORE_CHECKPOINTS).put(checkpoint, checkpoint.asset_id);
      tx.objectStore(STORE_WORKSPACE).put(packRevisions(change.workspace), WORKSPACE_KEY);
      tx.objectStore(STORE_WORKSPACE).put(revision, 'revision');
    });
  })));
  return result.ok ? { ...result, revision } : result;
}

function putGeometry(tx: IDBTransaction, track: AssetGeometryTrack): void {
  const store = tx.objectStore(STORE_GEOMETRY);
  const exact = store.get([track.asset_id, track.analysis_run_id]);
  exact.onsuccess = () => {
    try {
      if (exact.result !== undefined) throw new Error('Geometry for this analysis run is immutable. Save a new run instead of overwriting it.');
      const prior = store.get(track.asset_id);
      prior.onsuccess = () => {
        try {
          const legacy = prior.result as AssetGeometryTrack | undefined;
          if (legacy?.analysis_run_id === track.analysis_run_id) throw new Error('Legacy geometry for this analysis run is immutable. Start a new analysis run.');
          if (legacy?.analysis_run_id) store.put(legacy, [track.asset_id, legacy.analysis_run_id]);
          store.put(track, [track.asset_id, track.analysis_run_id]);
          // The asset-keyed latest record supports old callers; exact-run reads
          // never use it unless its analysis_run_id is the requested one.
          store.put(track.analysis_run_id, track.asset_id);
        } catch (error) { abortWith(tx, error); }
      };
    } catch (error) { abortWith(tx, error); }
  };
}

function deleteAssetRecords(tx: IDBTransaction, assetIds: string[], after: () => void): void {
  if (assetIds.length === 0) { after(); return; }
  const ids = new Set(assetIds);
  for (const id of ids) {
    tx.objectStore(STORE_MEDIA).delete(id);
    tx.objectStore(STORE_CHECKPOINTS).delete(id);
  }
  const cursor = tx.objectStore(STORE_GEOMETRY).openKeyCursor();
  cursor.onsuccess = () => {
    try {
      const entry = cursor.result;
      if (!entry) { after(); return; }
      const key = entry.primaryKey;
      if ((typeof key === 'string' && ids.has(key)) || (Array.isArray(key) && typeof key[0] === 'string' && ids.has(key[0]))) {
        tx.objectStore(STORE_GEOMETRY).delete(key);
      }
      entry.continue();
    } catch (error) { abortWith(tx, error); }
  };
}

/** Resolves success only after the transaction commits. Invocation order is preserved. */
export function saveWorkspaceToIndexedDB(state: WorkspaceState): Promise<SaveTransactionResult> {
  return saveWorkspaceTransaction({ workspace: state });
}

export function saveMediaBlobToIndexedDB(
  assetId: string,
  blob: Blob,
): Promise<SaveTransactionResult> {
  return resultOf(writeTransaction([STORE_MEDIA], (tx) => tx.objectStore(STORE_MEDIA).put(blob, assetId)));
}

export async function listOriginals(): Promise<string[]> {
  await writeQueue;
  const db = await openDatabase();
  try {
    const tx = db.transaction(STORE_MEDIA, 'readonly');
    const request = tx.objectStore(STORE_MEDIA).getAllKeys();
    await transactionComplete(tx);
    return request.result.map(String);
  } finally { db.close(); }
}

// Some temporary WebKit profiles accept ordinary values but reject all File/Blob writes.
// WebKit can reuse a deleted probe's backing file for the next write to the same
// database. Keep test bytes entirely separate from evidence and verify a committed read.
export async function checkMediaStorage(): Promise<void> {
  const name = 'kinesis-storage-test-' + crypto.randomUUID();
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('test');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
  try {
    const write = db.transaction('test', 'readwrite');
    write.objectStore('test').put(new Blob([name]), 'sample');
    await transactionComplete(write);
    const read = db.transaction('test');
    const request = read.objectStore('test').get('sample');
    await transactionComplete(read);
    if (await request.result?.text() !== name) throw new Error('Video storage could not preserve file content.');
  } finally {
    db.close();
    indexedDB.deleteDatabase(name);
  }
}

export async function loadMediaBlobFromIndexedDB(assetId: string): Promise<Blob | null> {
  return (await readRecord<Blob>(STORE_MEDIA, assetId)) ?? null;
}

export async function deleteMediaBlobFromIndexedDB(assetId: string, nextWorkspace?: WorkspaceState): Promise<void> {
  await writeTransaction(nextWorkspace ? ALL_STORES : [STORE_MEDIA, STORE_GEOMETRY, STORE_CHECKPOINTS], (tx) => {
    deleteAssetRecords(tx, [assetId], () => {
      if (nextWorkspace) tx.objectStore(STORE_WORKSPACE).put(nextWorkspace, WORKSPACE_KEY);
    });
  });
}

export function saveGeometryTrackToIndexedDB(
  track: AssetGeometryTrack,
): Promise<SaveTransactionResult> {
  return resultOf(writeTransaction([STORE_GEOMETRY], (tx) => putGeometry(tx, track)));
}

export async function loadGeometryTrackFromIndexedDB(
  assetId: string,
  analysisRunId?: string,
): Promise<AssetGeometryTrack | null> {
  if (analysisRunId) {
    const exact = await readRecord<AssetGeometryTrack>(STORE_GEOMETRY, [assetId, analysisRunId]);
    if (exact) return exact;
    const legacy = await readRecord<AssetGeometryTrack>(STORE_GEOMETRY, assetId);
    return legacy?.analysis_run_id === analysisRunId ? legacy : null;
  }
  const latest = await readRecord<AssetGeometryTrack | string>(STORE_GEOMETRY, assetId);
  return typeof latest === 'string' ? loadGeometryTrackFromIndexedDB(assetId, latest) : latest ?? null;
}

export async function saveAnalysisCheckpoint(checkpoint: AnalysisCheckpoint, expectedRevision?: number): Promise<void> {
  await writeTransaction([STORE_WORKSPACE, STORE_CHECKPOINTS], tx => withRevision(tx, expectedRevision, () => {
    tx.objectStore(STORE_CHECKPOINTS).put(checkpoint, checkpoint.asset_id);
  }));
}

export async function loadAnalysisCheckpoint(
  assetId: string,
): Promise<AnalysisCheckpoint | null> {
  return (await readRecord<AnalysisCheckpoint>(STORE_CHECKPOINTS, assetId)) ?? null;
}

export async function clearAnalysisCheckpoint(assetId: string): Promise<void> {
  await writeTransaction([STORE_CHECKPOINTS], (tx) => tx.objectStore(STORE_CHECKPOINTS).delete(assetId));
}

export async function clearAllLocalStorage(nextWorkspace?: WorkspaceState): Promise<void> {
  await writeTransaction(ALL_STORES, (tx) => {
    for (const store of ALL_STORES) tx.objectStore(store).clear();
    if (nextWorkspace) tx.objectStore(STORE_WORKSPACE).put(nextWorkspace, WORKSPACE_KEY);
  });
}

export async function queryStorageEstimate(): Promise<StorageEstimateInfo> {
  try {
    const estimate = navigator.storage?.estimate ? await navigator.storage.estimate() : null;
    const persisted = navigator.storage?.persisted ? await navigator.storage.persisted() : null;
    return {
      usage_bytes: estimate?.usage ?? null,
      quota_bytes: estimate?.quota ?? null,
      persisted,
    };
  } catch {
    return { usage_bytes: null, quota_bytes: null, persisted: null };
  }
}

export function isFileSystemAccessSupported(): boolean {
  return typeof window !== 'undefined' && 'showDirectoryPicker' in window;
}

/**
 * Optional persistent folder export using W3C File System Access API where supported and authorized.
 */
export async function exportFilesToUserSelectedFolder(
  files: Array<{ filename: string; content: string }>,
): Promise<{ ok: true; folderName: string } | { ok: false; error: string }> {
  const written: string[] = [];
  try {
    const picker = (window as unknown as {
      showDirectoryPicker?: (opts?: { mode?: string }) => Promise<{
        name: string;
        getFileHandle: (name: string, opts: { create: boolean }) => Promise<{
          createWritable: () => Promise<{
            write: (data: string) => Promise<void>;
            close: () => Promise<void>;
          }>;
        }>;
      }>;
    }).showDirectoryPicker;

    if (!picker) {
      return {
        ok: false,
        error: 'Persistent folder picker (File System Access API) is not supported in this browser.',
      };
    }

    const dirHandle = await picker({ mode: 'readwrite' });
    for (const f of files) {
      const fileHandle = await dirHandle.getFileHandle(f.filename, { create: true });
      const writable = await fileHandle.createWritable();
      await writable.write(f.content);
      await writable.close();
      written.push(f.filename);
    }
    return { ok: true, folderName: dirHandle.name };
  } catch (err) {
    return {
      ok: false,
      error: `${err instanceof Error ? err.message : 'Folder write canceled.'} Completed files: ${written.join(', ') || 'none'}.`,
    };
  }
}

// Separate from workspace objects and every generic serializer. Compare revisions
// in the same transaction so another tab cannot overwrite a correction or deletion.
export async function loadPractice(asset: Asset) {
  const record = await readRecord<Practice>(STORE_PRACTICE, asset.asset_id);
  if (record) validatePractice(record, asset);
  return record;
}

export function savePractice(asset: Asset, before: Practice | undefined, after?: Practice) {
  if (after) validatePractice(after, asset);
  return writeTransaction([STORE_WORKSPACE, STORE_PRACTICE], tx => {
    const store = tx.objectStore(STORE_PRACTICE);
    const workspace = tx.objectStore(STORE_WORKSPACE).get(WORKSPACE_KEY);
    const request = store.get(asset.asset_id);
    request.onsuccess = () => {
      try {
        const source = workspace.result?.assets?.find((a: Asset) => a.asset_id === asset.asset_id && a.content_hash === asset.content_hash);
        const record = request.result as Practice | undefined;
        if (!source || record?.id !== before?.id || record?.revision !== before?.revision ||
          (after && (after.revision !== (before?.revision ?? 0) + 1 || (before && after.id !== before.id))) ||
          (after?.audio && source.retention_status !== 'retained')) {
          throw Error('Practice changed in another tab or the recording was removed. Reload before saving.');
        }
        if (after) store.put(after, asset.asset_id);
        else store.delete(asset.asset_id);
      } catch (error) { abortWith(tx, error); }
    };
  });
}
