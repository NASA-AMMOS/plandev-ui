import type { WorkspaceFileHistoryEntry } from '../types/workspace';

/**
 * What a producer recorded on an artifact it wrote: what went in, with content hashes, and what came
 * out. The artifact owns it; sources find their artifacts by reading it, never by name matching.
 *
 * Read from `user.build` (the generic key) or `user.fprimeBuild` (written by the F Prime compile
 * Action before the generic key existed; normalized here, not migrated).
 */
export type BuildProvenance = {
  /** The parcel's sequence adaptation that generated an adaptation output (absent on older artifacts). */
  adaptation?: { id: number; updatedAt: string } | null;
  builtAt: string;
  /** Artifact size in bytes; absent on artifacts built before it was recorded. */
  bytes?: number;
  /**
   * The parcel command dictionary used. `id` + `updatedAt` identify the upload (re-uploading a mission
   * and version updates its row in place); both are absent on older artifacts.
   */
  dictionary?: { id?: number; mission: string; sha256?: string; updatedAt?: string | null; version: string } | null;
  /** Files the artifact was built from, relative to the project folder (see `projectFolder`). */
  inputs: { path: string; sha256: string }[];
  producer: BuildProducer;
  /** SHA-256 of the artifact bytes as written. */
  sha256: string;
  source: string;
  /** The workspace history commit of the saved source that was built (working-copy builds). */
  sourceCommit?: string | null;
  /** The named revision that was built, when the producer was given one. */
  sourceRevision: string | null;
  sourceSha256: string;
  toolchain?: (Record<string, unknown> & { patches?: { name: string; sha256: string }[] }) | null;
  verify?: { ok: boolean; totalBytes: number | null } | null;
};

export type BuildProducer =
  /** A workspace Action run (remote/toolchain build); failed attempts stay in its run history. */
  | { kind: 'action'; name: string; runId?: number | null }
  /** An adaptation's output format, saved explicitly from the editor. */
  | { kind: 'adaptation-output'; name: string };

export const BUILD_PROVENANCE_KEY = 'build';
const LEGACY_FPRIME_KEY = 'fprimeBuild';

export function getBuildProvenance(user: Record<string, unknown> | null | undefined): BuildProvenance | null {
  const generic = user?.[BUILD_PROVENANCE_KEY] as Partial<BuildProvenance> | undefined;
  const legacy = user?.[LEGACY_FPRIME_KEY] as Partial<BuildProvenance> | undefined;
  const value = isProvenance(generic) ? generic : isProvenance(legacy) ? legacy : null;
  if (!value) {
    return null;
  }
  return {
    ...value,
    producer: value.producer ?? { kind: 'action', name: 'F Prime compile' },
    sourceRevision: value.sourceRevision ?? null,
  } as BuildProvenance;
}

function isProvenance(value: Partial<BuildProvenance> | undefined): value is Partial<BuildProvenance> {
  return (
    !!value &&
    typeof value.source === 'string' &&
    typeof value.sha256 === 'string' &&
    typeof value.sourceSha256 === 'string' &&
    Array.isArray(value.inputs)
  );
}

export type BuildArtifact = { path: string; provenance: BuildProvenance };

/** Artifacts whose recorded provenance names this source, newest build first. */
export function findBuildArtifacts(
  files: { fullPath: string; metadata?: { user?: Record<string, unknown> } | null }[],
  sourcePath: string,
): BuildArtifact[] {
  return files
    .flatMap(file => {
      const provenance = getBuildProvenance(file.metadata?.user);
      return provenance?.source === sourcePath ? [{ path: file.fullPath, provenance }] : [];
    })
    .sort((a, b) => b.provenance.builtAt.localeCompare(a.provenance.builtAt));
}

/**
 * The workspace folder the inputs are relative to: the source's path minus the input naming it
 * (`rust/src/bin/a.rs` with input `src/bin/a.rs` → `rust/`), or null if no input names it.
 */
export function projectFolder(provenance: Pick<BuildProvenance, 'inputs' | 'source'>): string | null {
  const { source } = provenance;
  const own = provenance.inputs.find(({ path }) => source === path || source.endsWith(`/${path}`));
  return own ? source.slice(0, source.length - own.path.length) : null;
}

export type FileCheck = 'unchanged' | 'changed' | 'missing' | 'unreadable';

export type Freshness = {
  /** The artifact's bytes against its recorded hash. */
  artifact: 'matches' | 'differs' | 'missing' | 'unreadable';
  /** Recorded inputs other than the source (paths relative to the project folder), by what was found. */
  changed: string[];
  missing: string[];
  /** The saved source against what was built; `missing`: not at its recorded path (deleted, moved or renamed). */
  source: FileCheck;
  /** Inputs that could not be checked: unreadable, or not locatable (the provenance names no project folder). */
  unreadable: string[];
};

/**
 * Compares the recorded content hashes with the saved files now. `hashOf` resolves to null for a
 * file that is not in the workspace and rejects when one could not be read; each path is hashed once.
 * A missing input whose hash is the recorded dictionary's is the parcel dictionary sent with a `.seq`
 * build, not a workspace file: the dictionary is compared separately (see {@link buildContext}).
 */
export async function checkFreshness(
  provenance: BuildProvenance,
  artifactPath: string,
  hashOf: (path: string) => Promise<string | null>,
): Promise<Freshness> {
  const check = async (path: string, sha256: string): Promise<FileCheck> => {
    try {
      const hash = await hashOf(path);
      return hash === null ? 'missing' : hash === sha256 ? 'unchanged' : 'changed';
    } catch {
      return 'unreadable';
    }
  };
  const folder = projectFolder(provenance);
  const others = provenance.inputs.filter(input => folder === null || `${folder}${input.path}` !== provenance.source);
  const [artifact, source, ...inputs] = await Promise.all([
    check(artifactPath, provenance.sha256),
    check(provenance.source, provenance.sourceSha256),
    ...others.map(input => (folder === null ? 'unreadable' : check(`${folder}${input.path}`, input.sha256))),
  ]);
  const paths = (state: FileCheck) => others.filter((_, i) => inputs[i] === state).map(input => input.path);
  const dictionarySha = provenance.dictionary?.sha256;
  return {
    artifact: artifact === 'unchanged' ? 'matches' : artifact === 'changed' ? 'differs' : artifact,
    changed: paths('changed'),
    missing: others
      .filter((input, i) => inputs[i] === 'missing' && input.sha256 !== dictionarySha)
      .map(input => input.path),
    source,
    unreadable: paths('unreadable'),
  };
}

/**
 * What else the output depended on, compared with the workspace's parcel now: `same` when the same
 * dictionary row / adaptation version is in use, `different` when another is, `unknown` when that
 * cannot be established (not recorded, recorded only by mission and version, or no parcel).
 */
export type BuildContextCheck = { dictionary: 'same' | 'different' | 'unknown' | 'none'; note: string | null };

export function buildContext(
  provenance: BuildProvenance,
  parcelDictionary: { id: number; mission: string; updated_at?: string; version: string } | null,
  parcelAdaptation: { id: number; updated_at: string } | null,
): BuildContextCheck & { adaptation: 'same' | 'different' | 'unknown' | 'none' } {
  const recorded = provenance.dictionary;
  let dictionary: BuildContextCheck['dictionary'] = 'none';
  let note: string | null = null;
  if (recorded) {
    if (!parcelDictionary) {
      dictionary = 'unknown';
      note = 'The workspace has no parcel dictionary to compare with.';
    } else if (recorded.id !== undefined && recorded.id !== parcelDictionary.id) {
      dictionary = 'different';
    } else if (recorded.id !== undefined && recorded.updatedAt && parcelDictionary.updated_at) {
      dictionary = Date.parse(recorded.updatedAt) === Date.parse(parcelDictionary.updated_at) ? 'same' : 'different';
    } else if (recorded.mission === parcelDictionary.mission && recorded.version === parcelDictionary.version) {
      dictionary = 'unknown';
      note = `Built with ${recorded.mission} ${recorded.version}, the parcel dictionary's mission and version; the build did not record which upload, so the content is not compared.`;
    } else {
      dictionary = 'different';
    }
    if (dictionary === 'different' && parcelDictionary) {
      note = `Built with ${recorded.mission} ${recorded.version}; the parcel now uses ${parcelDictionary.mission} ${parcelDictionary.version}${
        recorded.mission === parcelDictionary.mission && recorded.version === parcelDictionary.version
          ? ' (another upload)'
          : ''
      }.`;
    }
  }
  let adaptation: 'same' | 'different' | 'unknown' | 'none' = 'none';
  if (provenance.producer.kind === 'adaptation-output') {
    const built = provenance.adaptation;
    adaptation =
      !built || !parcelAdaptation
        ? 'unknown'
        : built.id === parcelAdaptation.id && built.updatedAt === parcelAdaptation.updated_at
          ? 'same'
          : 'different';
  }
  return { adaptation, dictionary, note };
}

export type FreshnessSummary = {
  /**
   * `current`: saved files and the recorded context are what was built from. `unchanged`: saved files
   * are, but the context could not be compared. `stale`: something differs (the artifact is still the
   * record of its build). `unknown`: files could not be read. `altered`: the artifact is not what was written.
   */
  level: 'altered' | 'current' | 'stale' | 'unchanged' | 'unknown';
  lines: string[];
};

/** Plain-language status for an artifact; stale never means invalid, only "not from the current files". */
export function summarizeFreshness(freshness: Freshness, context: ReturnType<typeof buildContext>): FreshnessSummary {
  const lines: string[] = [];
  if (freshness.artifact === 'differs') {
    lines.push(
      "The artifact's content differs from what the build wrote: it was changed since, so this provenance does not describe it.",
    );
  } else if (freshness.artifact !== 'matches') {
    lines.push(
      `The artifact could not be ${freshness.artifact === 'missing' ? 'found' : 'read'} to check its content.`,
    );
  }
  lines.push(
    {
      changed: 'The saved source has changed since this build.',
      missing: 'The source is not at its recorded path (deleted, moved or renamed); it is not looked for elsewhere.',
      unchanged: 'Saved source unchanged.',
      unreadable: 'The saved source could not be read to compare.',
    }[freshness.source],
  );
  if (freshness.changed.length) {
    lines.push(`Changed inputs: ${freshness.changed.join(', ')}.`);
  }
  if (freshness.missing.length) {
    lines.push(`Inputs no longer in the workspace: ${freshness.missing.join(', ')}.`);
  }
  if (freshness.unreadable.length) {
    lines.push(`Inputs that could not be checked: ${freshness.unreadable.join(', ')}.`);
  }
  if (context.note) {
    lines.push(context.note);
  }
  if (context.adaptation === 'different') {
    lines.push('The parcel’s adaptation has changed since this output was generated.');
  } else if (context.adaptation === 'unknown') {
    lines.push('Which adaptation version generated this output was not recorded or cannot be compared.');
  }

  const filesUnchanged =
    freshness.source === 'unchanged' &&
    !freshness.changed.length &&
    !freshness.missing.length &&
    !freshness.unreadable.length;
  let level: FreshnessSummary['level'];
  if (freshness.artifact === 'differs') {
    level = 'altered';
  } else if (
    freshness.source === 'changed' ||
    freshness.source === 'missing' ||
    freshness.changed.length ||
    freshness.missing.length ||
    context.dictionary === 'different' ||
    context.adaptation === 'different'
  ) {
    level = 'stale';
  } else if (freshness.artifact !== 'matches' || !filesUnchanged) {
    level = 'unknown';
  } else if (context.dictionary === 'unknown' || context.adaptation === 'unknown') {
    level = 'unchanged';
  } else {
    level = 'current';
  }
  if (level === 'current') {
    return {
      level,
      lines: [
        `Up to date: the saved source, every recorded input${
          context.dictionary === 'same' ? ' and the parcel dictionary' : ''
        }${context.adaptation === 'same' ? ' and adaptation' : ''} are what this was built from.`,
      ],
    };
  }
  if (level === 'stale') {
    lines.push('Still the valid record of what that build produced; rebuild for an output from the current files.');
  }
  return { level, lines };
}

/** Saved versions read, at most, to find an older artifact's source by content hash. */
export const BUILT_SOURCE_SEARCH_LIMIT = 50;

/**
 * Where the built source is in its history, for a comparison: the recorded commit when its content
 * has the recorded hash; else (older artifacts, or a commit that does not match) the newest of the
 * last {@link BUILT_SOURCE_SEARCH_LIMIT} saved versions with that hash. Builds from a named revision
 * use the revision instead (`null` here). `unreadable`: saved versions whose content could not be read.
 */
export async function findBuiltSourceCommit(
  provenance: BuildProvenance,
  history: WorkspaceFileHistoryEntry[],
  contentAt: (commit: string) => Promise<string>,
): Promise<{ commit: string | null; found: boolean; searched: number; unreadable: number }> {
  if (provenance.sourceRevision) {
    return { commit: null, found: true, searched: 0, unreadable: 0 };
  }
  let unreadable = 0;
  const matches = async (commit: string) => {
    try {
      return (await sha256Hex(await contentAt(commit))) === provenance.sourceSha256;
    } catch {
      unreadable++;
      return false;
    }
  };
  // The recorded commit need not be among the (newest) history entries fetched: it is read directly.
  if (provenance.sourceCommit && (await matches(provenance.sourceCommit))) {
    return { commit: provenance.sourceCommit, found: true, searched: 1, unreadable };
  }
  const candidates = history
    .filter(entry => entry.contentChanged && entry.commit !== provenance.sourceCommit)
    .slice(0, BUILT_SOURCE_SEARCH_LIMIT);
  for (const entry of candidates) {
    if (await matches(entry.commit)) {
      return { commit: entry.commit, found: true, searched: candidates.length, unreadable };
    }
  }
  return { commit: null, found: false, searched: candidates.length, unreadable };
}

export async function sha256Hex(data: string | ArrayBuffer): Promise<string> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}
