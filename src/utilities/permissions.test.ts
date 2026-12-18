import { describe, expect, test } from 'vitest';
import type { User } from '../types/app';
import type { ModelWithOwner, PermissibleQueriesMap, PlanWithOwners, RolePermission } from '../types/permissions';
import {
  featurePermissions,
  hasNoAuthorization,
  isAdminRole,
  isPlanCollaborator,
  isPlanOwner,
  isUserAdmin,
  isUserOwner,
} from './permissions';
import { ADMIN_ROLE } from './roles';

describe('hasNoAuthorization', () => {
  test('Should return whether or not the user has authorization', () => {
    expect(hasNoAuthorization(null)).toEqual(true);
    expect(
      hasNoAuthorization({
        activeRole: 'user',
        allowedRoles: [ADMIN_ROLE, 'user'],
        defaultRole: 'user',
        id: 'foo',
        permissibleQueries: {},
        rolePermissions: {},
        token: '',
      }),
    ).toEqual(true);

    expect(
      hasNoAuthorization({
        activeRole: 'user',
        allowedRoles: [ADMIN_ROLE, 'user'],
        defaultRole: 'user',
        id: 'foo',
        permissibleQueries: {
          constraint: true,
        },
        rolePermissions: {},
        token: '',
      }),
    ).toEqual(false);
  });
});

describe('Check roles', () => {
  test('Should return whether or not the provided role an "admin" role', () => {
    expect(isAdminRole('user')).toEqual(false);
    expect(isAdminRole('viewer')).toEqual(false);
    expect(isAdminRole('foo')).toEqual(false);
    expect(isAdminRole('admin')).toEqual(false);

    expect(isAdminRole(ADMIN_ROLE)).toEqual(true);
  });

  test('Should return whether or not the current role of the user is "admin"', () => {
    expect(
      isUserAdmin({
        activeRole: 'user',
        allowedRoles: [ADMIN_ROLE, 'user'],
        defaultRole: 'user',
        id: 'foo',
        permissibleQueries: {
          constraint: true,
        },
        rolePermissions: {},
        token: '',
      }),
    ).toEqual(false);

    expect(
      isUserAdmin({
        activeRole: ADMIN_ROLE,
        allowedRoles: [ADMIN_ROLE, 'user'],
        defaultRole: 'user',
        id: 'foo',
        permissibleQueries: {},
        rolePermissions: {},
        token: '',
      }),
    ).toEqual(true);
  });

  test('Should return whether or not the user is the owner of an asset', () => {
    expect(
      isUserOwner(
        {
          activeRole: 'user',
          allowedRoles: [ADMIN_ROLE, 'user'],
          defaultRole: 'user',
          id: 'foo',
          permissibleQueries: {
            constraint: true,
          },
          rolePermissions: {},
          token: '',
        },
        {
          owner: 'bar',
        },
      ),
    ).toEqual(false);

    expect(
      isUserOwner(
        {
          activeRole: ADMIN_ROLE,
          allowedRoles: [ADMIN_ROLE, 'user'],
          defaultRole: 'user',
          id: 'foo',
          permissibleQueries: {},
          rolePermissions: {},
          token: '',
        },
        {
          owner: 'foo',
        },
      ),
    ).toEqual(true);
  });

  test('Should return whether or not the user is the owner of a plan', () => {
    expect(
      isPlanOwner(
        {
          activeRole: 'user',
          allowedRoles: [ADMIN_ROLE, 'user'],
          defaultRole: 'user',
          id: 'foo',
          permissibleQueries: {
            constraint: true,
          },
          rolePermissions: {},
          token: '',
        },
        {
          collaborators: [],
          id: 1,
          owner: 'bar',
        },
      ),
    ).toEqual(false);

    expect(
      isPlanOwner(
        {
          activeRole: ADMIN_ROLE,
          allowedRoles: [ADMIN_ROLE, 'user'],
          defaultRole: 'user',
          id: 'foo',
          permissibleQueries: {},
          rolePermissions: {},
          token: '',
        },
        {
          collaborators: [],
          id: 1,
          owner: 'foo',
        },
      ),
    ).toEqual(true);
  });

  test('Should return whether or not the user is a collaborator of a plan', () => {
    expect(
      isPlanCollaborator(
        {
          activeRole: 'user',
          allowedRoles: [ADMIN_ROLE, 'user'],
          defaultRole: 'user',
          id: 'baz',
          permissibleQueries: {
            constraint: true,
          },
          rolePermissions: {},
          token: '',
        },
        {
          collaborators: [{ collaborator: 'foo' }],
          id: 1,
          model_id: 1,
          owner: 'bar',
        },
      ),
    ).toEqual(false);

    expect(
      isPlanCollaborator(
        {
          activeRole: ADMIN_ROLE,
          allowedRoles: [ADMIN_ROLE, 'user'],
          defaultRole: 'user',
          id: 'foo',
          permissibleQueries: {},
          rolePermissions: {},
          token: '',
        },
        {
          collaborators: [{ collaborator: 'foo' }],
          id: 1,
          model_id: 1,
          owner: 'bar',
        },
      ),
    ).toEqual(true);
  });
});

describe('featurePermissions.plan.canUpdateModel', () => {
  const owner = 'plan_owner';
  const plan: PlanWithOwners = { collaborators: [{ collaborator: 'collaborator' }], id: 1, model_id: 10, owner };
  const model: ModelWithOwner = { id: 10, owner: 'model_owner' };
  const allQueries: PermissibleQueriesMap = {
    create_snapshot: true,
    migrate_plan_to_model: true,
    update_plan_by_pk: true,
  };

  function makeUser(
    id: string,
    {
      activeRole = 'user',
      excludedQuery,
      migratePermission = 'PLAN_OWNER_COLLABORATOR',
    }: { activeRole?: string; excludedQuery?: string; migratePermission?: RolePermission } = {},
  ): User {
    const permissibleQueries: PermissibleQueriesMap = { ...allQueries };
    if (excludedQuery) {
      delete permissibleQueries[excludedQuery];
    }
    return {
      activeRole,
      allowedRoles: [activeRole],
      defaultRole: activeRole,
      id,
      permissibleQueries,
      rolePermissions: { create_snapshot: 'PLAN_OWNER_COLLABORATOR', migrate_plan_to_model: migratePermission },
      token: '',
    };
  }

  test('Should allow a non-admin plan owner with the required scoped permissions', () => {
    expect(featurePermissions.plan.canUpdateModel(makeUser(owner), plan, model)).toEqual(true);
  });

  test('Should allow an admin regardless of plan ownership', () => {
    const admin = makeUser('admin', { activeRole: ADMIN_ROLE });
    admin.permissibleQueries = {};
    expect(featurePermissions.plan.canUpdateModel(admin, plan, model)).toEqual(true);
  });

  test('Should deny unauthenticated users, non-owners and collaborators', () => {
    expect(featurePermissions.plan.canUpdateModel(null, plan, model)).toEqual(false);
    expect(featurePermissions.plan.canUpdateModel(makeUser('someone_else'), plan, model)).toEqual(false);
    // Plan updates are owner-only in the UI, so collaborators cannot change the model.
    expect(featurePermissions.plan.canUpdateModel(makeUser('collaborator'), plan, model)).toEqual(false);
  });

  test.each(['create_snapshot', 'migrate_plan_to_model', 'update_plan_by_pk'])(
    'Should deny a plan owner missing the "%s" query permission',
    excludedQuery => {
      expect(featurePermissions.plan.canUpdateModel(makeUser(owner, { excludedQuery }), plan, model)).toEqual(false);
    },
  );

  test('Should evaluate MISSION_MODEL_OWNER against the plan current mission model', () => {
    const migratePermission = 'MISSION_MODEL_OWNER';
    const ownedModel: ModelWithOwner = { id: 10, owner };
    expect(featurePermissions.plan.canUpdateModel(makeUser(owner, { migratePermission }), plan, ownedModel)).toEqual(
      true,
    );
    expect(featurePermissions.plan.canUpdateModel(makeUser(owner, { migratePermission }), plan, model)).toEqual(false);
    expect(featurePermissions.plan.canUpdateModel(makeUser(owner, { migratePermission }), plan, null)).toEqual(false);
  });

  test('Should allow a plan owner to recover a plan whose mission model is unavailable', () => {
    expect(featurePermissions.plan.canUpdateModel(makeUser(owner), { ...plan, model_id: null }, null)).toEqual(true);
  });
});
