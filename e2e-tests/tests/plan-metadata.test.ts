import test, { expect, type Page } from '@playwright/test';
import { adjectives, animals, colors, uniqueNamesGenerator } from 'unique-names-generator';
import { getRoleDisplayName } from '../../src/utilities/roles.js';
import { getIntervalFromDoyRange } from '../../src/utilities/time.js';
import { Constraints } from '../fixtures/Constraints.js';
import { Models } from '../fixtures/Models.js';
import { PanelNames, Plan } from '../fixtures/Plan.js';
import { Plans } from '../fixtures/Plans.js';
import { SchedulingConditions } from '../fixtures/SchedulingConditions.js';
import { SchedulingGoals } from '../fixtures/SchedulingGoals.js';
import { User } from '../fixtures/User.js';
import { AerieApi, getSharedTestData, setupTest, teardownTest, type BrowserSetupResult } from '../utilities/api.js';

// Separate browser contexts for each user
let setupA: BrowserSetupResult; // userA's browser context
let setupB: BrowserSetupResult; // userB's browser context

// API instance for userA to create resources
let apiA: AerieApi;
let modelId: number;
let migrationModelId: number;
let migrationModelName: string;
let planAId: number;
let planBId: number;

// Fixtures for userA's context
let constraintsA: Constraints;
let modelsA: Models;
let planA: Plan;
let planB: Plan;
let plansA: Plans;
let schedulingConditionsA: SchedulingConditions;
let schedulingGoalsA: SchedulingGoals;

// Fixtures for userB's context (only what we need)
let planAForUserB: Plan;
let plansB: Plans;

/**
 * Switches to the given role only if it is not already active (the role persists in a cookie across pages),
 * then asserts it, so tests cannot pass only because admin permissions bypass ownership checks.
 */
async function ensureRole(user: User, role: string) {
  const roleSelect = user.page.getByRole('navigation').getByRole('combobox');
  await expect(roleSelect).toBeVisible();
  if ((await roleSelect.textContent())?.trim() !== getRoleDisplayName(role)) {
    await user.switchRole(role);
  }
  await expect(roleSelect).toHaveText(getRoleDisplayName(role));
}

/** The "Change mission model" button in the plans page or plan metadata panel (not the modal's confirm button). */
function changeModelButton(page: Page) {
  return page.getByRole('button', { exact: true, name: 'Change mission model' });
}

/** The element that the permission handler disables around the "Change mission model" button. */
function changeModelPermissionWrapper(page: Page) {
  return changeModelButton(page).locator('xpath=..');
}

/** Selects a destination model in the open modal, waits for its compatibility check, and migrates. */
async function migrateToModel(plan: Plan, modelName: string) {
  const row = plan.changeMissionModelTableRows.getByRole('row', { name: modelName });
  await plan.changeMissionModelFilter.fill(modelName);
  await expect(row).toBeVisible({ timeout: 10000 });
  await row.click();
  await expect(plan.changeMissionModelModal).toContainText('No expected incompatibilities');
  await expect(plan.changeMissionModelMigrateButton).toBeEnabled();
  await plan.changeMissionModelMigrateButton.click();
  await plan.waitForToast('Model Migration Success');
  await expect(plan.changeMissionModelModal).not.toBeVisible();
}

test.beforeAll(async ({ browser }) => {
  // Create separate browser contexts for each user using pre-authenticated storage states
  // This eliminates the need for login/logout and avoids race conditions
  setupA = await setupTest(browser, { model: false, user: 'userA' });
  setupB = await setupTest(browser, { model: false, user: 'userB' });

  // Create API instance for userA to create resources owned by userA
  // Note: All test users use 'test' as the password
  apiA = new AerieApi();
  await apiA.login('userA', 'test');

  // Use pre-uploaded JAR from global setup
  const { definitionFileId } = getSharedTestData();

  // Create model via API (much faster and more reliable than UI)
  const modelName = uniqueNamesGenerator({ dictionaries: [adjectives, colors, animals] });
  const model = await apiA.createModel({
    definition_file_id: definitionFileId,
    mission: 'test',
    name: modelName,
    version: '1.0.0',
  });
  modelId = model.id;

  // Second model owned by userA that plans can be migrated to
  migrationModelName = uniqueNamesGenerator({ dictionaries: [adjectives, colors, animals] });
  const migrationModel = await apiA.createModel({
    definition_file_id: definitionFileId,
    mission: 'test',
    name: migrationModelName,
    version: '1.0.0',
  });
  migrationModelId = migrationModel.id;

  // Generate plan names
  const planAName = uniqueNamesGenerator({ dictionaries: [adjectives, colors, animals] });
  const planBName = uniqueNamesGenerator({ dictionaries: [adjectives, colors, animals] });

  // Create plans via API as userA (so userA owns them for permission testing)
  const planStartTime = '2022-001T00:00:00';
  const planEndTime = '2022-006T00:00:00';

  const planAResult = await apiA.createPlan({
    duration: getIntervalFromDoyRange(planStartTime, planEndTime),
    model_id: modelId,
    name: planAName,
    start_time: planStartTime,
  });
  planAId = planAResult.id;

  const planBResult = await apiA.createPlan({
    duration: getIntervalFromDoyRange(planStartTime, planEndTime),
    model_id: modelId,
    name: planBName,
    start_time: planStartTime,
  });
  planBId = planBResult.id;

  // Initialize fixtures for userA's context
  modelsA = new Models(setupA.page);
  modelsA.modelId = String(modelId);
  modelsA.modelName = modelName;

  plansA = new Plans(setupA.page, modelsA);
  plansA.planId = String(planAId);
  plansA.planName = planAName;

  constraintsA = new Constraints(setupA.page);
  schedulingConditionsA = new SchedulingConditions(setupA.page);
  schedulingGoalsA = new SchedulingGoals(setupA.page);
  planA = new Plan(setupA.page, plansA, constraintsA, schedulingGoalsA, schedulingConditionsA, planAName);
  planB = new Plan(setupA.page, plansA, constraintsA, schedulingGoalsA, schedulingConditionsA, planBName);

  // Initialize fixtures for userB's context (shares the same plan names)
  const modelsB = new Models(setupB.page);
  plansB = new Plans(setupB.page, modelsB);
  const constraintsB = new Constraints(setupB.page);
  const schedulingConditionsB = new SchedulingConditions(setupB.page);
  const schedulingGoalsB = new SchedulingGoals(setupB.page);
  planAForUserB = new Plan(
    setupB.page,
    plansB,
    constraintsB,
    schedulingGoalsB,
    schedulingConditionsB,
    planA.planName, // Same plan name as planA
  );

  // Navigate to plan page
  await planA.goto(String(planAId));
});

test.afterAll(async () => {
  // Clean up via API (much faster and more reliable than UI)
  try {
    if (planAId) {
      await apiA.deletePlan(planAId);
    }
  } catch {
    // Plan may not have been created or already deleted
  }
  try {
    if (planBId) {
      await apiA.deletePlan(planBId);
    }
  } catch {
    // Plan may not have been created or already deleted
  }
  for (const id of [modelId, migrationModelId]) {
    try {
      if (id) {
        await apiA.deleteModel(id);
      }
    } catch {
      // Model may not have been created or already deleted
    }
  }

  // Close both browser contexts
  await teardownTest(setupA);
  await teardownTest(setupB);
});

test.describe.serial('Plan Metadata', () => {
  test('Description can be edited, read on both pages, and cleared', async () => {
    await planA.showPanel(PanelNames.PLAN_METADATA, true);
    const description = planA.panelPlanMetadata.getByLabel('Description', { exact: true });
    const value = 'Plan purpose\nSecond line <plain text>';
    await description.fill(value);
    await description.press('Tab');
    await expect(setupA.page.getByText('Plan Updated Successfully', { exact: true })).toBeVisible();
    await setupA.page.reload();
    await planA.showPanel(PanelNames.PLAN_METADATA, true);
    await expect(description).toHaveValue(value);

    await plansA.goto();
    await plansA.filterTable(planA.planName);
    await plansA.tableRow(planA.planName).click();
    const selectedDescription = setupA.page.getByLabel('Description', { exact: true });
    await expect(selectedDescription).toHaveValue(value);
    await expect(selectedDescription).toHaveAttribute('readonly', '');

    await planA.goto(String(planAId));
    await planA.showPanel(PanelNames.PLAN_METADATA, true);
    await description.fill('');
    await description.press('Tab');
    await expect(setupA.page.getByText('Plan Updated Successfully', { exact: true })).toBeVisible();
    await setupA.page.reload();
    await planA.showPanel(PanelNames.PLAN_METADATA, true);
    await expect(description).toHaveValue('');
  });

  test('Plan should be re-nameable', async () => {
    await planA.showPanel(PanelNames.PLAN_METADATA, true);
    await planA.renamePlan(planA.planName + '_renamed');

    // Give the input form a moment to react before immediately performing another rename
    await expect(planA.planNameInput).toHaveValue(planA.planName + '_renamed');
    await planA.renamePlan(planA.planName);
  });

  test('Plan name uniqueness validation enforced', async () => {
    await planA.showPanel(PanelNames.PLAN_METADATA, true);
    await planA.fillPlanName(planB.planName);
    await expect(setupA.page.locator('.error:has-text("Plan name already exists")')).toBeDefined();
  });

  test('Plan owner should be userA', async () => {
    await planA.showPanel(PanelNames.PLAN_METADATA, true);
    await expect(planA.panelPlanMetadata.locator('input[name="owner"]')).toHaveValue('userA');
  });

  test('userA can be added as a plan collaborator to their own plan', async () => {
    await planA.addPlanCollaborator('userA');
  });

  test('userA can be removed as a plan collaborator', async () => {
    await planA.removePlanCollaborator('userA');
  });

  test(`Non-collaborator userB as role user should not be able to edit userA's plan collaborators or metadata`, async () => {
    // Use userB's separate browser context - no login/logout needed!
    const userB = new User(setupB.page, 'userB');
    await userB.gotoWithRetry('/plans');
    await userB.switchRole('user');

    await userB.gotoWithRetry(`/plans/${planAId}`);
    await planAForUserB.showPanel(PanelNames.PLAN_METADATA, true);
    await planAForUserB.waitForPlanCollaboratorLoad();
    await expect(planAForUserB.planCollaboratorInputContainer).toHaveAttribute('readonly');
    const description = planAForUserB.panelPlanMetadata.getByLabel('Description', { exact: true });
    await expect(description).toHaveAttribute('readonly');
    await expect(description).toBeEnabled();
  });

  test(`Non-collaborator userB as role user should not be able to change the mission model of userA's plan`, async () => {
    const userB = new User(setupB.page, 'userB');
    await userB.gotoWithRetry('/plans');
    await ensureRole(userB, 'user');

    await plansB.filterTable(planA.planName);
    await plansB.tableRow(planA.planName).click();
    await expect(changeModelPermissionWrapper(setupB.page)).toHaveClass(/permission-disabled/);

    await userB.gotoWithRetry(`/plans/${planAId}`);
    await planAForUserB.showPanel(PanelNames.PLAN_METADATA, true);
    await expect(changeModelPermissionWrapper(setupB.page)).toHaveClass(/permission-disabled/);
  });

  test(`userB can be added as a plan collaborator to userA's plan`, async () => {
    // Switch back to userA's context for this test
    // Reload the page to ensure fresh WebSocket subscriptions (users list)
    await setupA.page.reload({ waitUntil: 'networkidle' });
    await planA.addPlanCollaborator('userB');
  });

  test(`Collaborator userB in "user" role should be able to edit userA's plan collaborators`, async () => {
    // Use userB's separate browser context - no login/logout needed!
    const userB = new User(setupB.page, 'userB');
    await userB.gotoWithRetry('/plans');
    await userB.switchRole('user');

    await userB.gotoWithRetry(`/plans/${planAId}`);

    await planAForUserB.showPanel(PanelNames.PLAN_METADATA, true);
    await planAForUserB.addPlanCollaborator('userA');
  });

  test(`Sets of collaborators can be added from other plans`, async () => {
    // Use userA's context - navigate to planB
    await planB.goto(String(planBId));

    await planB.showPanel(PanelNames.PLAN_METADATA, true);

    // Wait for plan to be an option in the input (via socket update)
    await planB.waitForPlanCollaboratorLoad();
    await planB.planCollaboratorInput.click();
    await expect(setupA.page.getByRole('option', { name: planA.planName })).toBeVisible({ timeout: 5000 });
    await setupA.page.keyboard.press('Escape');
    await planB.addPlanCollaborator(planA.planName, false);
    await expect(
      planB.planCollaboratorInputContainer
        .getByTestId('tags-input-selected-items')
        .getByRole('option', { exact: true, name: 'userA' }),
    ).toBeDefined();
    await expect(
      planB.planCollaboratorInputContainer
        .getByTestId('tags-input-selected-items')
        .getByRole('option', { exact: true, name: 'userB' }),
    ).toBeDefined();
  });

  test(`Collaborator userB as role user should not be able to change the mission model of userA's plan`, async () => {
    // Collaborators are allowed to migrate by the backend, but the UI also requires plan update permission (owner only).
    const userB = new User(setupB.page, 'userB');
    await userB.gotoWithRetry(`/plans/${planAId}`);
    await ensureRole(userB, 'user');
    await planAForUserB.showPanel(PanelNames.PLAN_METADATA, true);
    await expect(changeModelPermissionWrapper(setupB.page)).toHaveClass(/permission-disabled/);
  });

  test('Plan owner userA as role user can open and cancel the mission model change from plan metadata', async () => {
    const userA = new User(setupA.page, 'userA');
    await userA.gotoWithRetry(`/plans/${planAId}`);
    await ensureRole(userA, 'user');

    await planA.showPanel(PanelNames.PLAN_METADATA, true);
    await expect(changeModelPermissionWrapper(setupA.page)).not.toHaveClass(/permission-disabled/);
    await planA.showChangeModelModal();
    await planA.changeMissionModelModal.getByRole('button', { exact: true, name: 'Cancel' }).click();
    await expect(planA.changeMissionModelModal).not.toBeVisible();
    expect(await apiA.getPlan(planAId)).toMatchObject({ model_id: modelId });
    expect(await apiA.getPlanSnapshots(planAId)).toHaveLength(0);
  });

  test('Plan owner userA as role user can migrate the mission model from the plans page', async () => {
    const userA = new User(setupA.page, 'userA');
    await plansA.goto();
    await ensureRole(userA, 'user');
    await plansA.filterTable(planA.planName);
    await plansA.tableRow(planA.planName).click();
    await expect(changeModelPermissionWrapper(setupA.page)).not.toHaveClass(/permission-disabled/);
    await changeModelButton(setupA.page).click();

    await migrateToModel(planA, migrationModelName);
    expect(await apiA.getPlan(planAId)).toMatchObject({ model_id: migrationModelId });

    // The automatic snapshot captures the plan as it was before migration
    const snapshots = await apiA.getPlanSnapshots(planAId);
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]).toMatchObject({ model_id: modelId, taken_by: 'userA' });
    expect(snapshots[0].snapshot_name).toContain(
      `(id ${modelId}) to model ${migrationModelName} (id ${migrationModelId})`,
    );
  });

  test('Plan owner userA as role user can migrate the mission model from plan metadata', async () => {
    const userA = new User(setupA.page, 'userA');
    await userA.gotoWithRetry(`/plans/${planAId}`);
    await ensureRole(userA, 'user');

    await planA.showChangeModelModal();
    await migrateToModel(planA, modelsA.modelName);
    expect(await apiA.getPlan(planAId)).toMatchObject({ model_id: modelId });

    const snapshots = await apiA.getPlanSnapshots(planAId);
    expect(snapshots).toHaveLength(2);
    // Snapshots are ordered newest first
    expect(snapshots[0]).toMatchObject({ model_id: migrationModelId, taken_by: 'userA' });
    const snapshotName = snapshots[0].snapshot_name ?? '';
    expect(snapshotName).toContain(`(id ${migrationModelId}) to model ${modelsA.modelName} (id ${modelId})`);
    await expect(planA.panelPlanMetadata.getByText(snapshotName).first()).toBeVisible();
  });
});
