/**
 * E2E Test API Utility
 *
 * Provides direct GraphQL/API access for test setup and teardown,
 * bypassing UI interactions for faster and more reliable tests.
 *
 * Reuses existing GQL queries from src/utilities/gql.ts to avoid duplication.
 */

import type { Browser, BrowserContext, Page } from '@playwright/test';
import fs from 'fs';
import nodePath from 'path';
import { adjectives, animals, colors, uniqueNamesGenerator } from 'unique-names-generator';
import url from 'url';
import { STORAGE_STATE, USER_STORAGE_STATES } from '../../playwright.config.js';
import { SchedulingDefinitionType } from '../../src/enums/scheduling.js';
import { ActivityDirectiveInsertInput } from '../../src/types/activity.js';
import type { ReqAuthResponse } from '../../src/types/auth';
import { ConstraintDefinitionInsertInput } from '../../src/types/constraint.js';
import { ModelInsertInput } from '../../src/types/model.js';
import { PlanInsertInput, PlanTransfer, PlanTransferResponse } from '../../src/types/plan.js';
import { SchedulingGoalDefinitionInsertInput, SchedulingGoalInsertInput } from '../../src/types/scheduling.js';
import { convertToQuery } from '../../src/utilities/generic.js';
import gql from '../../src/utilities/gql.js';
import { getIntervalFromDoyRange } from '../../src/utilities/time.js';
import { Constraints } from '../fixtures/Constraints.js';
import { Models } from '../fixtures/Models.js';
import { Plan } from '../fixtures/Plan.js';
import { Plans } from '../fixtures/Plans.js';
import { SchedulingConditions } from '../fixtures/SchedulingConditions.js';
import { SchedulingGoals } from '../fixtures/SchedulingGoals.js';
import { View } from '../fixtures/View.js';

// Default URLs from environment variables, with fallbacks for local development
const DEFAULT_HASURA_URL = process.env.PUBLIC_HASURA_CLIENT_URL ?? 'http://localhost:8080/v1/graphql';
const DEFAULT_GATEWAY_URL = process.env.PUBLIC_GATEWAY_CLIENT_URL ?? 'http://localhost:9000';
const DEFAULT_WORKSPACE_URL = process.env.PUBLIC_WORKSPACE_CLIENT_URL ?? 'http://localhost:28000';

export interface ApiUser {
  id: string;
  token: string;
}

/**
 * Shared test data written during global setup and read by tests.
 */
export interface SharedTestData {
  definitionFileId: number;
}

/**
 * API client for direct Hasura/Gateway access in e2e tests.
 * Bypasses the UI for faster test setup and teardown.
 */
export class AerieApi {
  private gatewayUrl: string;
  private hasuraUrl: string;
  private user: ApiUser | null = null;
  private workspaceUrl: string;

  constructor(
    hasuraUrl: string = DEFAULT_HASURA_URL,
    gatewayUrl: string = DEFAULT_GATEWAY_URL,
    workspaceUrl: string = DEFAULT_WORKSPACE_URL,
  ) {
    this.hasuraUrl = hasuraUrl;
    this.gatewayUrl = gatewayUrl;
    this.workspaceUrl = workspaceUrl;
  }

  async createActivityDirective(activityDirective: ActivityDirectiveInsertInput): Promise<{ id: number }> {
    const data = await this.gqlQuery<{ insert_activity_directive_one: { id: number } }>(gql.CREATE_ACTIVITY_DIRECTIVE, {
      activityDirectiveInsertInput: activityDirective,
    });
    return { id: data.insert_activity_directive_one.id };
  }

  async createConstraint(constraint: ConstraintDefinitionInsertInput): Promise<{ id: number }> {
    // Create metadata first using CREATE_CONSTRAINT
    const metadatadata = await this.gqlQuery<{ constraint: { id: number } }>(gql.CREATE_CONSTRAINT, { constraint });
    const constraintId = metadatadata.constraint.id;

    // Then create definition
    await this.gqlQuery(gql.CREATE_CONSTRAINT_DEFINITION, {
      constraintDefinition: {
        constraint_id: constraintId,
        definition: constraint.definition,
      },
    });

    return { id: constraintId };
  }

  /**
   * Create external source & event types via the Gateway, bypassing the UI schema-upload flow.
   * `sourceTypes` / `eventTypes` are the JSON Schema objects keyed by type name (as in the
   * Schema_*.json fixtures' `source_types` / `event_types`).
   */
  async createExternalSourceEventTypes(
    sourceTypes: Record<string, object>,
    eventTypes: Record<string, object>,
  ): Promise<void> {
    const body = JSON.stringify({
      event_types: JSON.stringify(eventTypes),
      source_types: JSON.stringify(sourceTypes),
    });
    await this.gatewayJsonRequest('/uploadExternalSourceEventTypes', 'POST', body, 'createExternalEventTypes');
  }

  /** Revision the file's current saved state; returns the server-assigned revision name. */
  async createFileRevision(workspaceId: number, path: string, message: string): Promise<string> {
    const response = await this.gatewayRequest(
      `/versioning/${workspaceId}/${path}`,
      'POST',
      JSON.stringify({ message }),
      {
        headers: { 'If-Match': '*' },
        workspace: true,
      },
    );
    return response.text();
  }

  async createModel(model: ModelInsertInput): Promise<{ id: number }> {
    const data = await this.gqlQuery<{ createModel: { id: number } }>(gql.CREATE_MODEL, { model });
    return data.createModel;
  }

  async createPlan(plan: PlanInsertInput): Promise<{ id: number }> {
    const data = await this.gqlQuery<{ createPlan: { id: number } }>(gql.CREATE_PLAN, { plan });
    return data.createPlan;
  }

  /** Link a derivation group to a plan, bypassing the UI. Linking an already-linked group is a no-op. */
  async createPlanDerivationGroup(planId: number, derivationGroupName: string): Promise<void> {
    await this.gqlQuery(gql.CREATE_PLAN_DERIVATION_GROUP, {
      source: { derivation_group_name: derivationGroupName, plan_id: planId },
    });
  }

  async createPlanSnapshot(planId: number, name: string, description = ''): Promise<{ snapshot_id: number }> {
    const data = await this.gqlQuery<{ createSnapshot: { snapshot_id: number } }>(gql.CREATE_PLAN_SNAPSHOT, {
      description,
      plan_id: planId,
      snapshot_name: name,
    });
    return data.createSnapshot;
  }

  async createSchedulingGoal(goal: SchedulingGoalInsertInput): Promise<{ id: number }> {
    const metadatadata = await this.gqlQuery<{ createSchedulingGoal: { id: number } }>(gql.CREATE_SCHEDULING_GOAL, {
      description: goal.description ?? '',
      name: goal.name,
      public: goal.public,
    });
    const goalId = metadatadata.createSchedulingGoal.id;

    const goalDefinitionInsertInput: SchedulingGoalDefinitionInsertInput = {
      ...goal,
      definition: null,
      goal_id: goalId,
      type: SchedulingDefinitionType.EDSL,
      uploaded_jar_id: null,
    };
    await this.gqlQuery(gql.CREATE_SCHEDULING_GOAL_DEFINITION, { goalDefinition: goalDefinitionInsertInput });

    return { id: goalId };
  }

  async createTag(name: string, color: string = '#000000'): Promise<{ id: number }> {
    // CREATE_TAG returns directly from INSERT_TAG without an alias
    const data = await this.gqlQuery<{ insert_tags_one: { id: number } }>(gql.CREATE_TAG, {
      tag: { color, name },
    });
    return data.insert_tags_one;
  }

  /**
   * Create a file (with content) or folder (omit content) in a workspace via the Workspace Service,
   * bypassing the UI. The UI creation path is covered by dedicated tests; this is for fast seeding.
   */
  async createWorkspaceItem(workspaceId: number, path: string, content?: string, overwrite = false): Promise<void> {
    const isFolder = content === undefined;

    let body: FormData | undefined;
    if (!isFolder) {
      const fileName = path.split('/').at(-1) ?? path;
      body = new FormData();
      body.append('file', new Blob([content]), fileName);
    }

    const query = isFolder ? 'type=directory' : `type=file&overwrite=${overwrite}`;
    await this.gatewayRequest(`/ws/${workspaceId}/${path}?${query}`, 'PUT', body, {
      workspace: true,
    });
  }

  async deleteActivityDirectives(planId: number, activityIds: number[]): Promise<void> {
    await this.gqlQuery(gql.DELETE_ACTIVITY_DIRECTIVES, {
      activity_ids: activityIds,
      plan_id: planId,
    });
  }

  async deleteConstraint(id: number): Promise<void> {
    await this.gqlQuery(gql.DELETE_CONSTRAINT_METADATA, { id });
  }

  async deleteDerivationGroups(derivationGroupNames: string[]): Promise<void> {
    await this.gqlQuery(gql.DELETE_DERIVATION_GROUPS, { derivationGroupNames });
  }

  async deleteExpansionSequence(seqId: string, simulationDatasetId: number): Promise<void> {
    await this.gqlQuery(gql.DELETE_EXPANSION_SEQUENCE, { seqId, simulationDatasetId });
  }

  async deleteExternalEventTypes(names: string[]): Promise<void> {
    await this.gqlQuery(gql.DELETE_EXTERNAL_EVENT_TYPE, { names });
  }

  async deleteExternalSourceTypes(names: string[]): Promise<void> {
    await this.gqlQuery(gql.DELETE_EXTERNAL_SOURCE_TYPE, { names });
  }

  async deleteExternalSources(derivationGroupName: string, sourceKeys: string[]): Promise<void> {
    await this.gqlQuery(gql.DELETE_EXTERNAL_SOURCES, { derivationGroupName, sourceKeys });
  }

  async deleteModel(id: number): Promise<void> {
    await this.gqlQuery(gql.DELETE_MODEL, { id });
  }

  async deletePlan(id: number): Promise<void> {
    await this.gqlQuery(gql.DELETE_PLAN, { id });
  }

  async deleteSchedulingGoal(id: number): Promise<void> {
    await this.gqlQuery(gql.DELETE_SCHEDULING_GOAL_METADATA, { id });
  }

  async deleteSequenceTemplate(sequenceTemplateId: number): Promise<void> {
    await this.gqlQuery(gql.DELETE_SEQUENCE_TEMPLATE, { sequenceTemplateId });
  }

  async deleteTag(id: number): Promise<void> {
    await this.gqlQuery(gql.DELETE_TAG, { id });
  }

  async duplicatePlan(planId: number, newPlanName: string): Promise<{ id: number }> {
    const data = await this.gqlQuery<{ duplicate_plan: { new_plan_id: number } }>(gql.DUPLICATE_PLAN, {
      new_plan_name: newPlanName,
      plan_id: planId,
    });
    return { id: data.duplicate_plan.new_plan_id };
  }

  /**
   * Gateway request for the external-source endpoints, which report failures as `{ errors }` with
   * HTTP 200. Returns the parsed body once it is known to hold `successKey`; throws otherwise.
   */
  private async gatewayJsonRequest(
    path: string,
    method: string,
    body: FormData | string,
    successKey: string,
  ): Promise<Record<string, unknown>> {
    const json = await (await this.gatewayRequest(path, method, body)).json();
    if (json?.errors) {
      throw new Error(`Request to ${path} returned errors: ${JSON.stringify(json.errors)}`);
    }
    if (typeof json !== 'object' || json === null || !(successKey in json)) {
      throw new Error(`Request to ${path} returned an unexpected body: ${JSON.stringify(json)}`);
    }
    return json;
  }

  /**
   * Make an authenticated request to the Gateway (or the Workspace service when `workspace` is
   * true) and return the raw Response. Auth headers are attached automatically; Content-Type is
   * set only for string bodies (FormData supplies its own multipart boundary). Throws on non-2xx.
   */
  private async gatewayRequest(
    path: string,
    method: string,
    body?: FormData | string,
    { headers: extraHeaders = {}, workspace = false }: { headers?: Record<string, string>; workspace?: boolean } = {},
  ): Promise<Response> {
    const user = this.requireUser();
    const headers: Record<string, string> = {
      ...extraHeaders,
      Authorization: `Bearer ${user.token}`,
      'x-hasura-role': 'aerie_admin',
      'x-hasura-user-id': user.id,
    };
    if (typeof body === 'string') {
      headers['Content-Type'] = 'application/json';
    }

    const response = await fetch(`${workspace ? this.workspaceUrl : this.gatewayUrl}${path}`, {
      body,
      headers,
      method,
    });

    if (!response.ok) {
      throw new Error(`Request to ${path} failed: ${response.statusText} - ${await response.text()}`);
    }

    return response;
  }

  /** Names of every external source record in the backend, for asserting what a fixture left behind. */
  async getExternalSourceInventory(): Promise<{
    derivationGroups: string[];
    eventTypes: string[];
    sourceKeys: string[];
    sourceTypes: string[];
  }> {
    const names = async (subscription: string, field: string, key: string) =>
      (await this.gqlQuery<Record<string, Record<string, string>[]>>(convertToQuery(subscription)))[field].map(
        row => row[key],
      );
    return {
      derivationGroups: await names(gql.SUB_DERIVATION_GROUPS, 'derivationGroups', 'name'),
      eventTypes: await names(gql.SUB_EXTERNAL_EVENT_TYPES, 'models', 'name'),
      sourceKeys: await names(gql.SUB_EXTERNAL_SOURCES, 'models', 'key'),
      sourceTypes: await names(gql.SUB_EXTERNAL_SOURCE_TYPES, 'models', 'name'),
    };
  }

  async getPlan(id: number): Promise<unknown> {
    const data = await this.gqlQuery<{ plan: unknown }>(gql.GET_PLAN, { id });
    return data.plan;
  }

  async getPlanSnapshots(
    planId: number,
  ): Promise<{ model_id: number | null; snapshot_name: string | null; taken_by: string | null }[]> {
    const data = await this.gqlQuery<{
      plan_snapshots: { model_id: number | null; snapshot_name: string | null; taken_by: string | null }[];
    }>(convertToQuery(gql.SUB_PLAN_SNAPSHOTS), { planId });
    return data.plan_snapshots;
  }

  async getSimulation(
    planId: number,
  ): Promise<{ simulation_end_time: string | null; simulation_start_time: string | null }> {
    const data = await this.gqlQuery<{
      simulation: { simulation_end_time: string | null; simulation_start_time: string | null }[];
    }>(convertToQuery(gql.SUB_SIMULATION), { planId });
    return data.simulation[0];
  }

  async getSimulationDataset(id: number): Promise<{ reason: string | null; status: string }> {
    const data = await this.gqlQuery<{
      simulation_dataset_by_pk: { reason: string | null; status: string };
    }>(convertToQuery(gql.SUB_SIMULATION_DATASET), { simulationDatasetId: id });
    return data.simulation_dataset_by_pk;
  }

  getUser(): ApiUser | null {
    return this.user;
  }

  async getUsers(): Promise<Array<{ username: string }>> {
    const data = await this.gqlQuery<{ users: Array<{ username: string }> }>(convertToQuery(gql.SUB_USERS));
    return data.users;
  }

  /**
   * Execute a GraphQL query/mutation against Hasura.
   */
  private async gqlQuery<T>(
    queryString: string,
    variables: Record<string, unknown> = {},
    role: string = 'aerie_admin',
  ): Promise<T> {
    const user = this.requireUser();

    const response = await fetch(this.hasuraUrl, {
      body: JSON.stringify({ query: queryString, variables }),
      headers: {
        Authorization: `Bearer ${user.token}`,
        'Content-Type': 'application/json',
        'x-hasura-role': role,
        'x-hasura-user-id': user.id,
      },
      method: 'POST',
    });

    if (!response.ok) {
      throw new Error(`GraphQL request failed: ${response.statusText}`);
    }

    const json = await response.json();

    if (json.errors) {
      throw new Error(`GraphQL errors: ${JSON.stringify(json.errors, null, 2)}`);
    }

    return json.data;
  }

  /**
   * Import plan from JSON file
   */
  async importPlan(planJsonFilePath: string, planName: string): Promise<number> {
    return (await this.importPlanTransfer(planJsonFilePath, planName)).plan_id;
  }

  /** Starts an import and returns the Gateway's response; the import itself finishes in the background. */
  async importPlanTransfer(planJsonFilePath: string, planName: string): Promise<PlanTransferResponse> {
    const planJsonFile = fs.readFileSync(planJsonFilePath);

    const planJson = JSON.parse(planJsonFile.toString()) as PlanTransfer;
    const startTime = planJson.start_time;
    const duration = planJson.duration;
    const formData = new FormData();
    formData.append('name', `${planName}`);
    formData.append('model_id', '-1');
    formData.append('start_time', startTime);
    formData.append('duration', duration);
    formData.append('tags', JSON.stringify([]));
    formData.append('plan_file', new Blob([JSON.stringify(planJson)]), planName);

    const response = await this.gatewayRequest('/importPlan', 'POST', formData);

    if (!response.ok) {
      throw new Error(`Import plan failed: ${response.statusText}`);
    }
    return (await response.json()) as PlanTransferResponse;
  }

  /**
   * Login via Gateway and store the token for subsequent requests.
   */
  async login(username: string, password: string): Promise<ApiUser> {
    const response = await fetch(`${this.gatewayUrl}/auth/login`, {
      body: JSON.stringify({ password, username }),
      headers: { 'Content-Type': 'application/json' },
      method: 'POST',
    });

    if (!response.ok) {
      throw new Error(`Login failed: ${response.statusText}`);
    }

    const data: ReqAuthResponse = await response.json();

    if (!data.success || !data.token) {
      throw new Error(`Login failed: ${data.message ?? 'Unknown error'}`);
    }

    this.user = { id: username, token: data.token };
    return this.user;
  }

  /**
   * Assert a user is logged in and return it. Used to guard all authenticated requests.
   */
  private requireUser(): ApiUser {
    if (!this.user) {
      throw new Error('Not logged in. Call login() first.');
    }
    return this.user;
  }

  async restorePlanSnapshot(planId: number, snapshotId: number): Promise<{ snapshot_id: number }> {
    const data = await this.gqlQuery<{ restore_from_snapshot: { snapshot_id: number } }>(gql.RESTORE_PLAN_SNAPSHOT, {
      plan_id: planId,
      snapshot_id: snapshotId,
    });
    return data.restore_from_snapshot;
  }

  /**
   * Set the user/token directly (e.g., from storage state).
   */
  setUser(user: ApiUser): void {
    this.user = user;
  }

  async simulate(planId: number, force: boolean = false): Promise<{ simulationDatasetId: number }> {
    const data = await this.gqlQuery<{ simulate: { simulationDatasetId: number } }>(gql.SIMULATE, {
      force,
      planId,
    });
    return data.simulate;
  }

  /**
   * Upload an external source via the Gateway, bypassing the UI. The referenced source/event types
   * must already exist (see createExternalSourceEventTypes); the derivation group is created if
   * needed. `sourceJson` is the parsed contents of an external-source fixture file.
   */
  async uploadExternalSource(derivationGroupName: string, sourceJson: object): Promise<void> {
    const formData = new FormData();
    formData.append('derivation_group_name', derivationGroupName);
    formData.append(
      'external_source_file',
      new Blob([JSON.stringify(sourceJson)], { type: 'application/json' }),
      'external_source.json',
    );
    await this.gatewayJsonRequest('/uploadExternalSource', 'POST', formData, 'createExternalSource');
  }

  /**
   * Upload a JAR file to the Gateway and return the uploaded file ID.
   */
  async uploadFile(filePath: string): Promise<number> {
    const fileBuffer = fs.readFileSync(filePath);
    const fileName = nodePath.basename(filePath);

    // Convert Buffer to ArrayBuffer for Blob compatibility
    const arrayBuffer = fileBuffer.buffer.slice(
      fileBuffer.byteOffset,
      fileBuffer.byteOffset + fileBuffer.byteLength,
    ) as ArrayBuffer;

    const formData = new FormData();
    formData.append('file', new Blob([arrayBuffer]), fileName);

    const response = await this.gatewayRequest('/file', 'POST', formData);
    const data = await response.json();
    return data.id;
  }

  /** Resolves once the plan's import is complete, so the plan can be opened with everything it imports in place. */
  async waitForPlanImport(planId: number, timeoutMs = 30000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const { importRequest } = await this.gqlQuery<{
        importRequest: { reason: { message?: string } | null; status: string }[];
      }>(convertToQuery(gql.SUB_PLAN_IMPORT_REQUEST), { planId });
      if (importRequest.length === 0) {
        return;
      }
      if (importRequest[0].status === 'failed') {
        throw new Error(`Plan import failed: ${importRequest[0].reason?.message ?? 'unknown reason'}`);
      }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    throw new Error(`Plan ${planId} import did not complete within ${timeoutMs}ms`);
  }

  /**
   * Wait for simulation to complete with polling.
   */
  async waitForSimulation(
    simulationDatasetId: number,
    timeoutMs: number = 60000,
    pollIntervalMs: number = 1000,
  ): Promise<void> {
    const startTime = Date.now();

    while (Date.now() - startTime < timeoutMs) {
      const dataset = await this.gqlQuery<{
        simulation_dataset_by_pk: { reason: string | null; status: string };
      }>(convertToQuery(gql.SUB_SIMULATION_DATASET), { simulationDatasetId });

      if (dataset.simulation_dataset_by_pk.status === 'success') {
        return;
      }

      if (dataset.simulation_dataset_by_pk.status === 'failed') {
        throw new Error('Simulation failed');
      }

      await new Promise(resolve => setTimeout(resolve, pollIntervalMs));
    }

    throw new Error(`Simulation timed out after ${timeoutMs}ms`);
  }
}

/**
 * Create an AerieApi instance and login with the test user.
 * Convenience function for common test setup.
 */
export async function createAuthenticatedApi(
  username: string = 'test',
  password: string = 'test',
  hasuraUrl: string = DEFAULT_HASURA_URL,
  gatewayUrl: string = DEFAULT_GATEWAY_URL,
  workspaceUrl: string = DEFAULT_WORKSPACE_URL,
): Promise<AerieApi> {
  const api = new AerieApi(hasuraUrl, gatewayUrl, workspaceUrl);
  await api.login(username, password);
  return api;
}

/**
 * Read shared test data that was written during global setup.
 * This includes the pre-uploaded JAR ID for model creation.
 */
export function getSharedTestData(): SharedTestData {
  const __filename = url.fileURLToPath(import.meta.url);
  const __dirname = nodePath.dirname(__filename);
  const sharedDataPath = nodePath.join(__dirname, '../../.playwright/.shared/test-data.json');

  if (!fs.existsSync(sharedDataPath)) {
    throw new Error(
      `Shared test data not found at ${sharedDataPath}. ` +
        'Make sure global setup has run successfully before running tests.',
    );
  }

  const data = fs.readFileSync(sharedDataPath, 'utf-8');
  return JSON.parse(data) as SharedTestData;
}

/**
 * Available test users with pre-authenticated storage states.
 * Storage states are created during global setup.
 */
export type TestUser = 'test' | 'userA' | 'userB';

/**
 * Options for setting up a test.
 */
export interface SetupOptions {
  /** Create a model via API (default: true) */
  model?: boolean;
  modelName?: string;
  /** Create a plan via API (default: true, requires model) */
  plan?: boolean;
  planEndTime?: string;
  planName?: string;
  planStartTime?: string;
  /**
   * User to authenticate as (default: 'test').
   * Each user has a pre-authenticated storage state created during global setup.
   * Use different users to test permission scenarios without login/logout.
   */
  user?: TestUser;
}

/**
 * Base result with browser context (always present).
 */
export interface BrowserSetupResult {
  context: BrowserContext;
  page: Page;
}

/**
 * Result when model is created (extends browser).
 */
export interface ModelSetupResult extends BrowserSetupResult {
  api: AerieApi;
  modelId: number;
  modelName: string;
  models: Models;
  plans: Plans;
}

/**
 * Result when model + plan are created (extends model).
 */
export interface FullSetupResult extends ModelSetupResult {
  constraints: Constraints;
  plan: Plan;
  planId: number;
  planName: string;
  schedulingConditions: SchedulingConditions;
  schedulingGoals: SchedulingGoals;
  view: View;
}

/**
 * Union of all setup result types for teardown compatibility.
 */
export type SetupResult = BrowserSetupResult | ModelSetupResult | FullSetupResult;

/**
 * Set up a test environment with configurable model and plan creation.
 *
 * By default creates model + plan. Use options to customize:
 * - `{ model: false }` - browser only (for tags, dictionaries tests)
 * - `{ plan: false }` - model only (for plans.test.ts)
 * - `{}` or no options - full setup with model + plan
 *
 * Usage:
 * ```typescript
 * // Full setup (default) - returns FullSetupResult
 * let setup: FullSetupResult;
 * test.beforeAll(async ({ browser }) => {
 *   setup = await setupTest(browser);
 * });
 *
 * // Model only - returns ModelSetupResult
 * let setup: ModelSetupResult;
 * test.beforeAll(async ({ browser }) => {
 *   setup = await setupTest(browser, { plan: false });
 * });
 *
 * // Browser only - returns BrowserSetupResult
 * let setup: BrowserSetupResult;
 * test.beforeAll(async ({ browser }) => {
 *   setup = await setupTest(browser, { model: false });
 * });
 *
 * test.afterAll(async () => {
 *   await teardownTest(setup);
 * });
 * ```
 */
// Overloads for type-safe returns based on options
export function setupTest(browser: Browser): Promise<FullSetupResult>;
export function setupTest(browser: Browser, options: { model: false; user?: TestUser }): Promise<BrowserSetupResult>;
export function setupTest(
  browser: Browser,
  options: { model?: true; plan: false; user?: TestUser },
): Promise<ModelSetupResult>;
export function setupTest(browser: Browser, options: SetupOptions): Promise<SetupResult>;

// Implementation
export async function setupTest(browser: Browser, options: SetupOptions = {}): Promise<SetupResult> {
  const createModel = options.model !== false;
  const createPlan = createModel && options.plan !== false;
  const user = options.user ?? 'test';

  // Get storage state for the specified user
  const storageState = USER_STORAGE_STATES[user] ?? STORAGE_STATE;

  // Set up browser context WITH auth state for the specified user
  const context = await browser.newContext({ storageState });
  const page = await context.newPage();

  if (!createModel) {
    return { context, page } as BrowserSetupResult;
  }

  // Initialize API client and login with the same user as the browser context
  const api = new AerieApi();
  await api.login(user, 'test');

  // Use pre-uploaded JAR from global setup
  const { definitionFileId } = getSharedTestData();

  // Create model via API
  const modelName = options.modelName ?? uniqueNamesGenerator({ dictionaries: [adjectives, colors, animals] });
  const model = await api.createModel({
    definition_file_id: definitionFileId,
    mission: 'test',
    name: modelName,
    version: '1.0.0',
  });

  // Initialize model fixture
  const models = new Models(page);
  models.modelId = String(model.id);
  models.modelName = modelName;

  // Initialize plans fixture (always available when model exists)
  const plans = new Plans(page, models);

  if (!createPlan) {
    return {
      api,
      context,
      modelId: model.id,
      modelName,
      models,
      page,
      plans,
    } as ModelSetupResult;
  }

  // Create plan via API
  const planName = options.planName ?? uniqueNamesGenerator({ dictionaries: [adjectives, colors, animals] });
  const planStartTime = options.planStartTime ?? '2022-001T00:00:00';
  const planEndTime = options.planEndTime ?? '2022-006T00:00:00';
  const planResult = await api.createPlan({
    duration: getIntervalFromDoyRange(planStartTime, planEndTime),
    model_id: model.id,
    name: planName,
    start_time: planStartTime,
  });

  // Update plans fixture with created plan
  plans.planId = String(planResult.id);
  plans.planName = planName;

  // Initialize plan-related fixtures
  const constraints = new Constraints(page);
  const schedulingConditions = new SchedulingConditions(page);
  const schedulingGoals = new SchedulingGoals(page);
  const plan = new Plan(page, plans, constraints, schedulingGoals, schedulingConditions);
  const view = new View(page);

  return {
    api,
    constraints,
    context,
    modelId: model.id,
    modelName,
    models,
    page,
    plan,
    planId: planResult.id,
    planName,
    plans,
    schedulingConditions,
    schedulingGoals,
    view,
  } as FullSetupResult;
}

/**
 * Clean up API resources (plan, model) without closing browser.
 * Use this when you need to perform additional cleanup after plan deletion
 * but before closing the browser (e.g., deleting external source artifacts).
 */
export async function cleanupApiResources(setup: SetupResult): Promise<void> {
  // Clean up via API - much faster than UI navigation
  // Use 'in' checks to narrow union type
  if ('planId' in setup && 'api' in setup) {
    try {
      await setup.api.deletePlan(setup.planId);
    } catch {
      // Ignore cleanup errors
    }
  }
  if ('modelId' in setup && 'api' in setup) {
    try {
      await setup.api.deleteModel(setup.modelId);
    } catch {
      // Ignore cleanup errors
    }
  }
}

/**
 * Close browser resources (page and context).
 * Use after cleanupApiResources when you need split cleanup.
 */
export async function closeBrowserResources(setup: BrowserSetupResult): Promise<void> {
  await setup.page.close();
  await setup.context.close();
}

/**
 * Clean up test resources created by setupTest.
 * Automatically cleans up whatever was created based on what exists in the result.
 */
export async function teardownTest(setup: SetupResult): Promise<void> {
  await cleanupApiResources(setup);
  await closeBrowserResources(setup);
}
