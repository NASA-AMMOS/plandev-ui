import { get, writable } from 'svelte/store';
import { expect, test, vi } from 'vitest';
import gql from '../utilities/gql';
import './constraints';
import { simulationDatasetId } from './simulation';
import { gqlSubscribable } from './subscribable';

vi.mock('./plan', () => ({ planId: writable(1), planStartTimeMs: writable(0) }));
vi.mock('./simulation', () => ({ simulationDatasetId: writable(20), simulationDatasetLatestId: writable(20) }));
vi.mock('./subscribable', () => ({
  gqlSubscribable: vi.fn((_query, _variables, initial) => ({ ...writable(initial), loading: writable(false) })),
}));

test('constraint requests follow the selected simulation even when the latest dataset stays unchanged', () => {
  const request = vi.mocked(gqlSubscribable).mock.calls.find(([query]) => query === gql.SUB_CONSTRAINT_REQUESTS);
  const datasetId = request?.[1]?.simulationDatasetId;
  expect(get(datasetId)).toBe(20);
  simulationDatasetId.set(10);
  expect(get(datasetId)).toBe(10);
  simulationDatasetId.set(20);
  expect(get(datasetId)).toBe(20);
});
