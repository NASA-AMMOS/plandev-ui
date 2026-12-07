import { describe, expect, it } from 'vitest';
import type { WorkspaceFileHistoryEntry } from '../types/workspace';
import {
  buildContext,
  checkFreshness,
  findBuildArtifacts,
  findBuiltSourceCommit,
  getBuildProvenance,
  projectFolder,
  sha256Hex,
  summarizeFreshness,
  type BuildProvenance,
} from './buildProvenance';

const provenance = (overrides: Partial<BuildProvenance> = {}): BuildProvenance => ({
  builtAt: '2026-11-19T10:00:00Z',
  inputs: [
    { path: 'Cargo.toml', sha256: 'cargo' },
    { path: 'src/helpers.rs', sha256: 'helpers' },
    { path: 'src/bin/a.rs', sha256: 'a' },
  ],
  producer: { kind: 'action', name: 'F Prime compile', runId: 7 },
  sha256: 'artifact',
  source: 'rust/src/bin/a.rs',
  sourceRevision: null,
  sourceSha256: 'a',
  ...overrides,
});

const entry = (commit: string, contentChanged = true): WorkspaceFileHistoryEntry =>
  ({ at: '', author: '', commit, contentChanged, message: '', revisions: [] }) as WorkspaceFileHistoryEntry;

describe('build provenance', () => {
  it('finds the project folder from the input that is the source', () => {
    const inputs = [
      { path: 'Cargo.toml', sha256: '' },
      { path: 'src/bin/a.rs', sha256: '' },
    ];
    expect(projectFolder({ inputs, source: 'rust/src/bin/a.rs' })).toBe('rust/');
    expect(projectFolder({ inputs: [{ path: 'a.seq', sha256: '' }], source: 'a.seq' })).toBe('');
    expect(projectFolder({ inputs, source: 'rust/src/bin/xa.rs' })).toBeNull();
  });

  it('reads only well-formed provenance, generic key first, legacy F Prime key normalized', () => {
    expect(getBuildProvenance({ fprimeBuild: { source: 'a' } })).toBeNull();
    expect(getBuildProvenance(null)).toBeNull();
    const { producer: _, ...legacy } = provenance();
    expect(getBuildProvenance({ fprimeBuild: legacy })?.producer).toEqual({ kind: 'action', name: 'F Prime compile' });
    const generic = provenance({ producer: { kind: 'adaptation-output', name: 'SeqJSON' }, source: 'b.seqN.txt' });
    expect(getBuildProvenance({ build: generic, fprimeBuild: legacy })?.source).toBe('b.seqN.txt');
  });

  it('lists the artifacts that name a source, newest first, from their own metadata', () => {
    const files = [
      { fullPath: 'rust/out/a.wasm', metadata: { user: { fprimeBuild: provenance() } } },
      { fullPath: 'rust/out/old.wasm', metadata: { user: { build: provenance({ builtAt: '2026-11-01T00:00:00Z' }) } } },
      { fullPath: 'rust/out/b.wasm', metadata: { user: { build: provenance({ source: 'rust/src/bin/b.rs' }) } } },
      { fullPath: 'rust/src/bin/a.rs', metadata: { user: { generatedFrom: { planId: 1 } } } },
      { fullPath: 'notes.txt', metadata: null },
    ];
    expect(findBuildArtifacts(files, 'rust/src/bin/a.rs').map(a => a.path)).toEqual([
      'rust/out/a.wasm',
      'rust/out/old.wasm',
    ]);
    expect(findBuildArtifacts(files, 'rust/src/bin/c.rs')).toEqual([]);
  });

  it('reports freshness against the saved files: changed, missing and unreadable apart', async () => {
    const saved: Record<string, string | Error> = {
      'rust/Cargo.toml': 'cargo',
      'rust/out/a.wasm': 'artifact',
      'rust/src/bin/a.rs': 'a',
      'rust/src/helpers.rs': 'helpers',
    };
    const hashOf = async (path: string) => {
      const value = saved[path];
      if (value instanceof Error) {
        throw value;
      }
      return value ?? null;
    };
    const updatedAt = '2026-11-19T09:00:00.000Z';
    const parcel = { id: 1, mission: 'Math', updated_at: '2026-11-19T09:00:00.000123+00:00', version: '4.1.0' };
    const recorded = provenance({
      dictionary: { id: 1, mission: 'Math', sha256: 'dict', updatedAt, version: '4.1.0' },
    });
    const status = async (p: BuildProvenance = recorded) =>
      summarizeFreshness(await checkFreshness(p, 'rust/out/a.wasm', hashOf), buildContext(p, parcel, null));

    const fresh = await checkFreshness(recorded, 'rust/out/a.wasm', hashOf);
    expect(fresh).toEqual({ artifact: 'matches', changed: [], missing: [], source: 'unchanged', unreadable: [] });
    expect((await status()).level).toBe('current');

    // Same mission and version but no recorded upload: files unchanged, dictionary not established.
    expect((await status(provenance({ dictionary: { mission: 'Math', version: '4.1.0' } }))).level).toBe('unchanged');
    // Another dictionary in the parcel, or the same one re-uploaded in place: stale, every file unchanged.
    expect(summarizeFreshness(fresh, buildContext(recorded, { ...parcel, id: 2 }, null)).level).toBe('stale');
    const reuploaded = { ...parcel, updated_at: '2026-11-20T00:00:00Z' };
    expect(summarizeFreshness(fresh, buildContext(recorded, reuploaded, null)).level).toBe('stale');

    saved['rust/src/helpers.rs'] = 'helpers v2';
    const helperChanged = await checkFreshness(recorded, 'rust/out/a.wasm', hashOf);
    expect(helperChanged.changed).toEqual(['src/helpers.rs']);
    expect(helperChanged.source).toBe('unchanged');
    expect((await status()).level).toBe('stale');

    saved['rust/src/helpers.rs'] = 'helpers';
    delete saved['rust/Cargo.toml'];
    expect((await checkFreshness(recorded, 'rust/out/a.wasm', hashOf)).missing).toEqual(['Cargo.toml']);
    expect((await status()).level).toBe('stale');

    saved['rust/Cargo.toml'] = new Error('500');
    expect((await checkFreshness(recorded, 'rust/out/a.wasm', hashOf)).unreadable).toEqual(['Cargo.toml']);
    expect((await status()).level).toBe('unknown');

    saved['rust/Cargo.toml'] = 'cargo';
    saved['rust/out/a.wasm'] = new Error('500');
    expect((await checkFreshness(recorded, 'rust/out/a.wasm', hashOf)).artifact).toBe('unreadable');
    expect((await status()).level).toBe('unknown');
    saved['rust/out/a.wasm'] = 'edited';
    expect((await status()).level).toBe('altered');

    saved['rust/out/a.wasm'] = 'artifact';
    delete saved['rust/src/bin/a.rs'];
    expect((await checkFreshness(recorded, 'rust/out/a.wasm', hashOf)).source).toBe('missing');
    expect((await status()).level).toBe('stale');
  });

  it('treats a missing input with the dictionary hash as the parcel dictionary of a .seq build', async () => {
    const seq = provenance({
      dictionary: { id: 1, mission: 'Math', sha256: 'dict', updatedAt: '2026-11-19T09:00:00Z', version: '4.1.0' },
      inputs: [
        { path: 'dictionary.json', sha256: 'dict' },
        { path: 'startup.seq', sha256: 's' },
      ],
      sha256: 'bin',
      source: 'sequences/startup.seq',
      sourceSha256: 's',
    });
    const saved: Record<string, string> = { 'sequences/startup.bin': 'bin', 'sequences/startup.seq': 's' };
    const freshness = await checkFreshness(seq, 'sequences/startup.bin', async p => saved[p] ?? null);
    expect(freshness.missing).toEqual([]);
    const parcel = { id: 1, mission: 'Math', updated_at: '2026-11-19T09:00:00+00:00', version: '4.1.0' };
    expect(summarizeFreshness(freshness, buildContext(seq, parcel, null)).level).toBe('current');
  });

  it('compares an adaptation output with the parcel adaptation it was generated by', () => {
    const output = provenance({ producer: { kind: 'adaptation-output', name: 'SeqJSON' } });
    const adaptation = { id: 3, updated_at: '2026-12-01T00:00:00Z' };
    expect(buildContext(output, null, adaptation).adaptation).toBe('unknown');
    const recorded = provenance({ ...output, adaptation: { id: 3, updatedAt: '2026-12-01T00:00:00Z' } });
    expect(buildContext(recorded, null, adaptation).adaptation).toBe('same');
    const updated = { ...adaptation, updated_at: '2026-12-02T00:00:00Z' };
    expect(buildContext(recorded, null, updated).adaptation).toBe('different');
  });

  it('finds the built source: revision, recorded commit verified by hash, else a bounded search', async () => {
    const contents: Record<string, string> = { c1: 'new', c2: 'built', c3: 'older', old: 'built' };
    const contentAt = async (commit: string) => {
      if (!(commit in contents)) {
        throw new Error('gone');
      }
      return contents[commit];
    };
    const history = [entry('c1'), entry('m', false), entry('c2'), entry('c3')];
    const sourceSha256 = await sha256Hex('built');
    const find = (overrides: Partial<BuildProvenance>) =>
      findBuiltSourceCommit(provenance(overrides), history, contentAt);

    expect(await find({ sourceRevision: '3' })).toEqual({ commit: null, found: true, searched: 0, unreadable: 0 });
    // The recorded commit is used even when it is older than the history fetched.
    expect((await find({ sourceCommit: 'old', sourceSha256 })).commit).toBe('old');
    // A recorded commit whose content does not have the recorded hash is not trusted.
    expect((await find({ sourceCommit: 'c3', sourceSha256 })).commit).toBe('c2');
    expect((await find({ sourceSha256 })).commit).toBe('c2');
    expect(await find({ sourceCommit: 'lost', sourceSha256: 'nope' })).toEqual({
      commit: null,
      found: false,
      searched: 3,
      unreadable: 1,
    });

    const long = Array.from({ length: 200 }, (_, i) => entry(`x${i}`));
    let reads = 0;
    const counting = async () => {
      reads++;
      return 'other';
    };
    expect((await findBuiltSourceCommit(provenance({ sourceSha256 }), long, counting)).searched).toBe(50);
    expect(reads).toBe(50);
  });

  it('hashes like sha256sum', async () => {
    expect(await sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});
