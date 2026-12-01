import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Errors from '../stores/console';
import { mockUser } from '../tests/mocks/user/mockUser';
import type { DerivationGroupInsertInput } from '../types/external-source';
import type { Model } from '../types/model';
import type { ArgumentsMap, ParametersMap } from '../types/parameter';
import type { User } from '../types/app';
import type { ModelWithOwner } from '../types/permissions';
import type { Plan, PlanSlim } from '../types/plan';
import type { SequenceTemplate } from '../types/sequence-template';
import type { ActivityLayerFilter } from '../types/timeline';
import effects, { replacePaths } from './effects';
import gql from './gql';
import * as Modals from './modal';
import * as Requests from './requests';

const mockPlanStore = await vi.hoisted(() => import('../stores/__mocks__/plan.mock'));

vi.mock('$env/dynamic/public', () => import.meta.env); // https://github.com/sveltejs/kit/issues/8180

vi.mock('./toast', () => ({
  showFailureToast: vi.fn(),
  showSuccessToast: vi.fn(),
}));

const catchErrorSpy = vi.fn();

describe('Handle modal and requests in effects', () => {
  beforeAll(() => {
    vi.mock('../stores/plan', () => ({
      ...mockPlanStore,
    }));
  });

  beforeEach(() => {
    vi.resetAllMocks();
    catchErrorSpy.mockReset();
  });

  describe('plan description', () => {
    it.each(['First line\nSecond line', ''])('persists a new plan description: %j', async description => {
      const request = vi.spyOn(Requests, 'reqHasura').mockResolvedValue({
        createPlan: { description, id: 42 },
      });
      vi.spyOn(effects, 'initialSimulationUpdate').mockResolvedValue(true);

      const result = await effects.createPlan(
        '2024-002T00:00:00',
        1,
        'Test plan',
        '2024-001T00:00:00',
        null,
        mockUser,
        description,
      );

      expect(request).toHaveBeenCalledWith(
        gql.CREATE_PLAN,
        { plan: expect.objectContaining({ description }) },
        mockUser,
      );
      expect(result?.description).toBe(description);
    });

    it('can clear an existing description', async () => {
      const request = vi.spyOn(Requests, 'reqHasura').mockResolvedValue({ updatePlan: { id: 42 } });
      const plan = {
        collaborators: [],
        description: 'Existing description',
        id: 42,
        name: 'Test plan',
        owner: mockUser.id,
      } as unknown as Plan;

      expect(await effects.updatePlan(plan, { description: '' }, mockUser)).toBe(true);
      expect(request).toHaveBeenCalledWith(gql.UPDATE_PLAN, { plan: { description: '' }, plan_id: 42 }, mockUser);
    });
  });

  describe('updatePlanMissionModel', () => {
    const planOwner: User = {
      activeRole: 'user',
      allowedRoles: ['user'],
      defaultRole: 'user',
      id: 'plan_owner',
      permissibleQueries: { create_snapshot: true, migrate_plan_to_model: true, update_plan_by_pk: true },
      rolePermissions: { create_snapshot: 'PLAN_OWNER_COLLABORATOR', migrate_plan_to_model: 'PLAN_OWNER_COLLABORATOR' },
      token: '',
    };
    const plan: PlanSlim = {
      collaborators: [],
      created_at: '2024-001T00:00:00',
      description: null,
      duration: '24:00:00',
      end_time_doy: '2024-002T00:00:00',
      id: 1,
      is_locked: false,
      is_read_only: false,
      model_id: 10,
      name: 'Test plan',
      owner: 'plan_owner',
      revision: 0,
      start_time: '2024-01-01T00:00:00+00:00',
      start_time_doy: '2024-001T00:00:00',
      tags: [],
      updated_at: '2024-001T00:00:00',
      updated_by: 'plan_owner',
    };
    const currentModel: ModelWithOwner = { id: 10, owner: 'model_owner' };

    it('migrates the plan for a non-admin plan owner', async () => {
      const modal = vi
        .spyOn(Modals, 'showUpdatePlanMissionModelModal')
        .mockResolvedValue({ confirm: true, value: { id: 20 } });
      const request = vi
        .spyOn(Requests, 'reqHasura')
        .mockResolvedValue({ migrate_plan_to_model: { result: 'success' } });

      expect(await effects.updatePlanMissionModel(plan, currentModel, planOwner)).toBe(true);
      expect(modal).toHaveBeenCalledWith(plan, planOwner);
      expect(request).toHaveBeenCalledOnce();
      expect(request).toHaveBeenCalledWith(gql.MIGRATE_PLAN_TO_MODEL, { new_model_id: 20, plan_id: 1 }, planOwner);
    });

    it('allows a plan owner to recover a plan whose mission model is unavailable', async () => {
      vi.spyOn(Modals, 'showUpdatePlanMissionModelModal').mockResolvedValue({ confirm: true, value: { id: 20 } });
      const request = vi
        .spyOn(Requests, 'reqHasura')
        .mockResolvedValue({ migrate_plan_to_model: { result: 'success' } });

      expect(await effects.updatePlanMissionModel({ ...plan, model_id: null }, null, planOwner)).toBe(true);
      expect(request).toHaveBeenCalledWith(gql.MIGRATE_PLAN_TO_MODEL, { new_model_id: 20, plan_id: 1 }, planOwner);
    });

    it('does not migrate when the modal is cancelled', async () => {
      vi.spyOn(Modals, 'showUpdatePlanMissionModelModal').mockResolvedValue({ confirm: false });
      const request = vi.spyOn(Requests, 'reqHasura');

      expect(await effects.updatePlanMissionModel(plan, currentModel, planOwner)).toBe(false);
      expect(request).not.toHaveBeenCalled();
    });

    it.each<[string, User, ModelWithOwner]>([
      ['a non-owner', { ...planOwner, id: 'someone_else' }, currentModel],
      [
        'a plan owner without migration permission',
        { ...planOwner, permissibleQueries: { create_snapshot: true, update_plan_by_pk: true } },
        currentModel,
      ],
      [
        'a plan owner who does not own the current model under MISSION_MODEL_OWNER',
        {
          ...planOwner,
          rolePermissions: { ...planOwner.rolePermissions, migrate_plan_to_model: 'MISSION_MODEL_OWNER' },
        },
        currentModel,
      ],
    ])('rejects %s without opening the modal or migrating', async (_, user, model) => {
      vi.spyOn(Errors, 'catchError').mockImplementationOnce(catchErrorSpy);
      const modal = vi.spyOn(Modals, 'showUpdatePlanMissionModelModal');
      const request = vi.spyOn(Requests, 'reqHasura');

      expect(await effects.updatePlanMissionModel(plan, model, user)).toBe(false);
      expect(modal).not.toHaveBeenCalled();
      expect(request).not.toHaveBeenCalled();
      expect(catchErrorSpy).toHaveBeenCalledOnce();
    });
  });

  describe('applyPresetToActivity', () => {
    it('should correctly handle null responses', async () => {
      vi.spyOn(Requests, 'reqHasura').mockResolvedValue({
        apply_preset_to_activity: null,
      });

      vi.spyOn(Modals, 'showConfirmModal').mockResolvedValueOnce({ confirm: true });
      vi.spyOn(Errors, 'catchError').mockImplementationOnce(catchErrorSpy);

      await effects.applyPresetToActivity(
        {
          arguments: {},
          associated_activity_type: 'foo',
          id: 1,
          model_id: 1,
          name: 'Foo preset',
          owner: 'test',
        },
        2,
        {
          collaborators: [
            {
              collaborator: 'test',
            },
          ],
          id: 3,
          model: {
            id: 1,
            owner: 'test',
          } as Model,
          owner: 'test',
        } as Plan,
        4,
        mockUser,
      );

      expect(catchErrorSpy).toHaveBeenCalledWith(
        'log',
        'Preset Unable To Be Applied To Activity',
        Error('Unable to apply preset with ID: "1" to directive with ID: "2"'),
      );
    });
  });

  describe('applyTemplateToSimulation', () => {
    it('should correctly handle null responses', async () => {
      vi.spyOn(Requests, 'reqHasura').mockResolvedValue({
        updateSimulation: null,
      });

      vi.spyOn(Modals, 'showConfirmModal').mockResolvedValueOnce({ confirm: true });
      vi.spyOn(Errors, 'catchError').mockImplementationOnce(catchErrorSpy);

      await effects.applyTemplateToSimulation(
        {
          arguments: {},
          description: '',
          id: 1,
          owner: 'test',
        },
        {
          arguments: {},
          id: 1,
          revision: 1,
          simulation_end_time: '',
          simulation_start_time: '',
          template: null,
        },
        {
          id: 1,
          owner: 'test',
        } as Plan,
        3,
        mockUser,
      );

      expect(catchErrorSpy).toHaveBeenCalledWith(
        'log',
        'Simulation Update Failed',
        Error('Unable to update simulation with ID: "1"'),
      );
    });
  });

  describe('checkConstraints', () => {
    it('should correctly handle null responses', async () => {
      vi.spyOn(Requests, 'reqHasura').mockResolvedValue({
        checkConstraintsResponse: null,
      });

      vi.spyOn(Modals, 'showConfirmModal').mockResolvedValueOnce({ confirm: true });
      vi.spyOn(Errors, 'catchError').mockImplementationOnce(catchErrorSpy);

      await effects.checkConstraints(
        {
          id: 1,
          owner: 'test',
        } as Plan,
        mockUser,
        false,
      );

      expect(catchErrorSpy).toHaveBeenCalledWith(
        'constraint',
        'Check Constraints Failed',
        Error('Unable to check constraints for plan with ID: "1"'),
      );
    });
  });

  describe('insertDerivationGroupForPlan', () => {
    it('should correctly handle null responses', async () => {
      vi.spyOn(Requests, 'reqHasura').mockResolvedValue({
        planExternalSourceLink: null,
      });
      vi.spyOn(Errors, 'catchError').mockImplementationOnce(catchErrorSpy);

      await effects.insertDerivationGroupForPlan(
        'Default',
        {
          id: 1,
          owner: 'test',
        } as Plan,
        mockUser,
      );

      expect(catchErrorSpy).not.toHaveBeenCalled();
    });
  });

  describe('deleteDerivationGroupForPlan', () => {
    it('should correctly handle null responses', async () => {
      vi.spyOn(Requests, 'reqHasura').mockResolvedValue({
        id: 1,
      });
      vi.spyOn(Errors, 'catchError').mockImplementationOnce(catchErrorSpy);

      await effects.deleteDerivationGroupForPlan(
        'Default',
        {
          id: 1,
          owner: 'test',
        } as Plan,
        mockUser,
      );

      expect(catchErrorSpy).not.toHaveBeenCalled();
    });
  });

  describe('createDerivationGroup', () => {
    it('should correctly handle null responses', async () => {
      vi.spyOn(Requests, 'reqHasura').mockResolvedValue({
        createDerivationGroup: null,
      });
      vi.spyOn(Errors, 'catchError').mockImplementationOnce(catchErrorSpy);

      await effects.createDerivationGroup(
        {
          name: 'test',
          source_type_name: 'Example Source',
        } as DerivationGroupInsertInput,
        mockUser,
      );

      expect(catchErrorSpy).toHaveBeenCalledWith(
        'log',
        'Derivation Group Create Failed',
        Error('Unable to create derivation group'),
      );
    });
  });

  describe('getExternalEvents', () => {
    it('should correctly handle null responses', async () => {
      vi.spyOn(Requests, 'reqHasura').mockResolvedValue({
        external_event: null,
      });
      vi.spyOn(Errors, 'catchError').mockImplementationOnce(catchErrorSpy);

      await effects.getExternalEvents('test', 'test', mockUser);

      expect(catchErrorSpy).toHaveBeenCalledWith(
        'log',
        'Failed to retrieve external events.',
        Error("Unable to get external events for external source 'test' (derivation group: 'test')."),
      );
    });
  });

  describe('getExternalEventTypesBySource', () => {
    it('should correctly handle null responses', async () => {
      vi.spyOn(Requests, 'reqHasura').mockResolvedValue({
        external_event_type_ids: null,
      });
      vi.spyOn(Errors, 'catchError').mockImplementationOnce(catchErrorSpy);

      await effects.getExternalEventTypesBySource('test', 'test', mockUser);

      expect(catchErrorSpy).toHaveBeenCalledWith(
        'log',
        'Failed to retrieve external event types for source',
        Error('Unable to retrieve external event types for source'),
      );
    });
  });

  describe('getExternalEventTypes', () => {
    it('should correctly handle null responses', async () => {
      vi.spyOn(Requests, 'reqHasura').mockResolvedValue({
        plan_derivation_group: null,
      });
      vi.spyOn(Errors, 'catchError').mockImplementationOnce(catchErrorSpy);

      await effects.getExternalEventTypes(1, mockUser);

      expect(catchErrorSpy).toHaveBeenCalledWith(
        'log',
        'Failed to retrieve external event types',
        Error('Unable to gather all external event types for the source'),
      );
    });
  });

  // TODO: 'Metadata' will be included for external sources in the future
  // describe('getExternalSourceMetadata', () => {
  //   it('should correctly handle null responses', async () => {
  //     vi.spyOn(Requests, 'reqHasura').mockResolvedValue({
  //       external_source: null,
  //     });
  //     vi.spyOn(Errors, 'catchError').mockImplementationOnce(catchErrorSpy);

  //     await effects.getExternalSourceMetadata('test', 'test', mockUser);

  //     expect(catchErrorSpy).toHaveBeenCalledWith(
  //       Error(
  //         "Unable to get external source metadata for external source 'test' (derivation group: 'test'). Source may not exist.",
  //       ),
  //     );
  //   });
  // });

  describe('createActivityDirective', () => {
    it('should correctly handle null responses', async () => {
      vi.spyOn(Requests, 'reqHasura').mockResolvedValue({
        insert_activity_directive_one: null,
      });

      vi.spyOn(Errors, 'catchError').mockImplementationOnce(catchErrorSpy);

      await effects.createActivityDirective(
        {},
        '2020-100T00:00:00',
        '',
        'foo',
        {},
        {
          id: 1,
          owner: 'test',
        } as Plan,
        mockUser,
      );

      expect(catchErrorSpy).toHaveBeenCalledWith(
        'log',
        'Activity Directive Create Failed',
        Error('Unable to create activity directive "foo" on plan with ID 1'),
      );
    });
  });

  describe('createActivityDirectiveTags', () => {
    it('should correctly handle null responses', async () => {
      vi.spyOn(Requests, 'reqHasura').mockResolvedValue({
        insert_activity_directive_tags: null,
      });

      vi.spyOn(Errors, 'catchError').mockImplementationOnce(catchErrorSpy);

      await effects.createActivityDirectiveTags([], mockUser);

      expect(catchErrorSpy).toHaveBeenCalledWith(
        'log',
        'Create Activity Directive Tags Failed',
        Error('Unable to create activity directive tags'),
      );
    });

    it('should correctly handle empty array responses', async () => {
      vi.spyOn(Requests, 'reqHasura').mockResolvedValue({
        insert_activity_directive_tags: {
          affected_rows: 0,
        },
      });

      vi.spyOn(Errors, 'catchError').mockImplementationOnce(catchErrorSpy);

      await effects.createActivityDirectiveTags(
        [
          {
            directive_id: 1,
            plan_id: 0,
            tag_id: 1,
          },
        ],
        mockUser,
      );

      expect(catchErrorSpy).toHaveBeenCalledOnce();
      expect(catchErrorSpy).toHaveBeenCalledWith(
        'log',
        'Create Activity Directive Tags Failed',
        Error('Some activity directive tags were not successfully created'),
      );
    });
  });

  describe('createSequenceTemplate', () => {
    it('should correctly handle null responses', async () => {
      vi.spyOn(Requests, 'reqHasura').mockResolvedValue({
        insert_sequence_template_one: null,
      });

      vi.spyOn(Errors, 'catchError').mockImplementationOnce(catchErrorSpy);

      await effects.createSequenceTemplate('', '', 0, '', 0, '', mockUser);

      expect(catchErrorSpy).toHaveBeenCalledWith(
        'log',
        'Create Sequence Template Failed',
        Error('Create Sequence Template Failed'),
      );
    });
  });

  describe('deleteSequenceTemplate', () => {
    it('should correctly handle null responses', async () => {
      vi.spyOn(Requests, 'reqHasura').mockResolvedValue({
        delete_sequence_template_by_pk: null,
      });

      vi.spyOn(Errors, 'catchError').mockImplementationOnce(catchErrorSpy);
      vi.spyOn(Modals, 'showConfirmModal').mockResolvedValueOnce({ confirm: true });

      await effects.deleteSequenceTemplate(
        {
          activity_type: 'Example',
          id: 0,
          language: '',
          model_id: 0,
          name: 'Example Sequence',
          owner: 'user',
          parcel_id: 0,
          template_definition: 'definition',
        } as SequenceTemplate,
        mockUser,
      );

      expect(catchErrorSpy).toHaveBeenCalledWith(
        'log',
        'Sequence Template Deletion Failed',
        Error('Unable to delete sequence template with ID: "0"'),
      );
    });
  });

  describe('createSequenceFilter', () => {
    it('should correctly handle null responses', async () => {
      vi.spyOn(Requests, 'reqHasura').mockResolvedValue({
        createSequenceFilter: null,
      });

      vi.spyOn(Errors, 'catchError').mockImplementationOnce(catchErrorSpy);

      await effects.createSequenceFilter({} as ActivityLayerFilter, '', 0, mockUser);

      expect(catchErrorSpy).toHaveBeenCalledWith(
        'log',
        'Create Sequence Filter Failed',
        Error('Create Sequence Filter Failed'),
      );
    });
  });

  describe('deleteSequenceFilters', () => {
    it('should correctly handle null responses', async () => {
      vi.spyOn(Requests, 'reqHasura').mockResolvedValue({
        delete_sequence_filter: null,
      });

      vi.spyOn(Errors, 'catchError').mockImplementationOnce(catchErrorSpy);
      vi.spyOn(Modals, 'showConfirmModal').mockResolvedValueOnce({ confirm: true });

      await effects.deleteSequenceFilters([1, 2, 3], mockUser);

      expect(catchErrorSpy).toHaveBeenCalledWith(
        'log',
        'Sequence Filter Delete Failed',
        Error('Unable to delete sequence filters with IDs: "1,2,3"'),
      );
    });
  });

  describe('expandTemplates', () => {
    it('should correctly handle null responses', async () => {
      vi.spyOn(Requests, 'reqHasura').mockResolvedValue({
        expandAllTemplates: null,
      });

      vi.spyOn(Errors, 'catchError').mockImplementationOnce(catchErrorSpy);

      await effects.expandTemplates(
        [],
        0,
        {
          id: 3,
          model: {
            id: 1,
            owner: 'test',
          } as Model,
          owner: 'test',
        } as Plan,
        mockUser,
      );

      expect(catchErrorSpy).toHaveBeenCalledWith(
        'log',
        'Sequence Templating Failed',
        Error('Sequence Templating Failed'),
      );
    });
  });

  describe('replacePaths', () => {
    it('should find and replace all matching paths in sim config', async () => {
      const modelParameters: ParametersMap = {
        parameter0: { order: 0, schema: { type: 'int' } },
        parameter1: { order: 1, schema: { type: 'path' } },
        parameter2: { order: 2, schema: { items: { x: { type: 'boolean' }, y: { type: 'path' } }, type: 'struct' } },
        parameter3: {
          order: 3,
          schema: { items: { type: 'variant', variants: [{ key: 'A', label: 'A' }] }, type: 'series' },
        },
        parameter4: { order: 4, schema: { items: { type: 'path' }, type: 'series' } },
      };
      const simArgs: ArgumentsMap = {
        parameter0: 1,
        parameter1: 'abcdefg',
        parameter2: {
          x: true,
          y: 'hijklmnop',
        },
        parameter3: ['A'],
        parameter4: ['qrstuvwxyz', 'zyxwvut'],
      };
      const filenames = {
        abcdefg: 'path1',
        hijklmnop: 'path2',
        qrstuvwxyz: 'path3',
        zyxwvut: 'path4',
      };

      const res = replacePaths(modelParameters, simArgs, filenames);

      expect(res).toEqual({
        parameter0: 1,
        parameter1: 'path1',
        parameter2: {
          x: true,
          y: 'path2',
        },
        parameter3: ['A'],
        parameter4: ['path3', 'path4'],
      });
    });
  });
});
