import type { WorkspaceState } from './schema';

// Each distinct immutable sentence or dependency version is persisted once.
// Keep small workspaces readable. The runtime model and single-report exports stay unchanged.
export function packRevisions(state: WorkspaceState) {
  if (!Array.isArray(state.report_revisions) || state.report_revisions.length < 3) return state;
  const versions: unknown[] = [];
  const ids = new Map<string, number>();
  const shared = new WeakMap<object, number>();
  const intern = (row: object) => {
    const seen = shared.get(row);
    if (seen !== undefined) return seen;
    const key = JSON.stringify(row);
    const existing = ids.get(key);
    if (existing !== undefined) { shared.set(row, existing); return existing; }
    const id = versions.push(row) - 1;
    shared.set(row, id);
    ids.set(key, id);
    return id;
  };
  const report_revisions = state.report_revisions.map(({ sentences, dependency_snapshot, ...report }) => ({
    ...report, sentences: sentences.map(intern),
    ...(dependency_snapshot && { dependency_snapshot: Object.fromEntries(Object.entries(dependency_snapshot)
      .map(([field, rows]) => [field, Array.isArray(rows) ? rows.map(intern) : rows])) }),
  }));
  return { ...state, report_revisions, revision_rows_v1: versions };
}

/** Expand references before normal schema and cross-reference validation. */
export function unpackRevisions(raw: Record<string,unknown>) {
  if (!Object.hasOwn(raw,'revision_rows_v1')) return raw;
  const { revision_rows_v1: rows, ...state } = raw;
  if (!Array.isArray(rows) || !Array.isArray(state.report_revisions)) throw new Error('Invalid report version table.');
  const resolve = (index: number) => {
    if (!Number.isSafeInteger(index) || index < 0 || index >= rows.length) throw new Error('Invalid report version reference.');
    return rows[index];
  };
  state.report_revisions = state.report_revisions.map(report => {
    if (!Array.isArray(report?.sentences)) throw new Error('Invalid report sentences.');
    const result = { ...report, sentences: report.sentences.map(resolve) };
    if (report.dependency_snapshot) {
      result.dependency_snapshot = Object.fromEntries(Object.entries(report.dependency_snapshot)
        .map(([field, list]) => [field, Array.isArray(list) ? list.map(resolve) : list]));
    }
    return result;
  });
  return state;
}
