import type { User } from '../types/app';
import { BUILT_SOURCE_SEARCH_LIMIT, findBuiltSourceCommit, sha256Hex, type BuildProvenance } from './buildProvenance';
import { showWorkspaceFileComparisonModal } from './modal';
import { WorkspaceApi } from './workspaces';

/** Newest history entries offered in the comparison (the recorded commit is added when older). */
const HISTORY_LIMIT = 100;

/**
 * Hashes a saved workspace file: null when `exists` says it is not in the workspace, rejects when it
 * could not be read. Shares one request per path for as long as the returned function is used.
 */
export function workspaceFileHasher(
  workspaceId: number,
  user: User | null,
  exists: (path: string) => boolean,
): (path: string) => Promise<string | null> {
  const pending = new Map<string, Promise<string | null>>();
  return path => {
    if (!exists(path)) {
      return Promise.resolve(null);
    }
    let hash = pending.get(path);
    if (!hash) {
      hash = WorkspaceApi.getFileContentBlob(workspaceId, path, user).then(async blob => {
        if (!blob) {
          throw new Error(`${path} could not be read`);
        }
        return sha256Hex(await blob.arrayBuffer());
      });
      pending.set(path, hash);
    }
    return hash;
  };
}

/**
 * Opens the source as it was built (its revision, recorded commit, or the saved version with the
 * recorded content hash) against the saved source now. Returns a note when it can't be found.
 */
export async function compareSourceWithBuild(
  provenance: BuildProvenance,
  workspaceId: number,
  user: User | null,
): Promise<string | null> {
  const history = await WorkspaceApi.getFileHistory(workspaceId, provenance.source, user, undefined, HISTORY_LIMIT);
  const { commit, found, searched, unreadable } = await findBuiltSourceCommit(provenance, history, c =>
    WorkspaceApi.getFileAtCommit(workspaceId, provenance.source, c, user),
  );
  if (!found) {
    const where = provenance.sourceCommit
      ? `Its recorded saved version (${provenance.sourceCommit.slice(0, 8)}) does not have the built content, and it is not`
      : 'It is not';
    return (
      `The built source could not be found. ${where} among the ${searched} newest saved versions of ${provenance.source}` +
      `${searched === BUILT_SOURCE_SEARCH_LIMIT ? ' searched' : ''} (it may have been saved under another path).` +
      (unreadable ? ` ${unreadable} saved version(s) could not be read.` : '')
    );
  }
  const offered =
    commit && !history.some(entry => entry.commit === commit)
      ? [
          ...history,
          { at: provenance.builtAt, author: 'built version', commit, contentChanged: true, message: '', revisions: [] },
        ]
      : history;
  showWorkspaceFileComparisonModal({
    history: offered,
    leftCommit: commit,
    leftFilePath: provenance.source,
    leftRevisionName: provenance.sourceRevision,
    rightFilePath: provenance.source,
    type: null,
    user,
    workspaceId,
  });
  return null;
}
