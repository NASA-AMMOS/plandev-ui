<svelte:options immutable={true} />

<script lang="ts">
  import { browser } from '$app/environment';
  import { beforeNavigate, goto, pushState, replaceState } from '$app/navigation';
  import { base } from '$app/paths';
  import { page } from '$app/stores';
  import { env } from '$env/dynamic/public';
  import type { Extension } from '@codemirror/state';
  import type { ChannelDictionary, CommandDictionary, ParameterDictionary } from '@nasa-jpl/plandev-ampcs';
  import type {
    CommandInfoMapper,
    LibrarySequenceSignature,
    PhoenixContext,
    UserSequence,
  } from '@nasa-jpl/plandev-sequence-languages';
  import { getInputLanguage, type InputLanguage } from '@nasa-jpl/plandev-sequence-languages';
  import { Button, Checkbox, Resizable, Select } from '@nasa-jpl/stellar-svelte';
  import type { EditorView } from 'codemirror';
  import { capitalize, startCase } from 'lodash-es';
  import { Folder, ListX, LoaderCircle, TriangleAlert } from 'lucide-svelte';
  import type { PaneAPI } from 'paneforge';
  import { onDestroy, onMount, tick } from 'svelte';
  import PageTitle from '../../../components/app/PageTitle.svelte';
  import Console from '../../../components/console/Console.svelte';
  import ConsoleTab from '../../../components/console/ConsoleTab.svelte';
  import ConsoleLogs from '../../../components/console/views/ConsoleLogs.svelte';
  import WorkspaceLogMessage from '../../../components/console/views/WorkspaceLogMessage.svelte';
  import ActionDetailView from '../../../components/sequencing/actions/ActionDetailView.svelte';
  import ActionRunDetailView from '../../../components/sequencing/actions/ActionRunDetailView.svelte';
  import ActionRunsListView from '../../../components/sequencing/actions/ActionRunsListView.svelte';
  import SequenceEditor from '../../../components/sequencing/SequenceEditor.svelte';
  import TextEditor from '../../../components/ui/TextEditor.svelte';
  import WorkspaceLeftIconRail from '../../../components/workspace/WorkspaceLeftIconRail.svelte';
  import WorkspaceRightIconRail from '../../../components/workspace/WorkspaceRightIconRail.svelte';
  import WorkspaceRightPanel from '../../../components/workspace/WorkspaceRightPanel.svelte';
  import WorkspaceSidebar from '../../../components/workspace/WorkspaceSidebar.svelte';
  import { SearchParameters } from '../../../enums/searchParameters';
  import { Status } from '../../../enums/status';
  import { WorkspaceContentMode, WorkspaceContentType, WorkspaceRightPanelTab } from '../../../enums/workspace';
  import { actionDefinitionsByWorkspace, actionRuns, actionRunsByWorkspace } from '../../../stores/actions';
  import {
    activeDocument,
    activeDocumentIsDirty,
    activeDocumentIsLoading,
    activeDocumentPath,
  } from '../../../stores/activeDocument';
  import { allLogs, catchError, clearLogs, errorLogs, logMessage } from '../../../stores/console';
  import { sequenceAdaptation, setSequenceLanguages } from '../../../stores/sequence-adaptation';
  import {
    channelDictionaries,
    commandDictionaries,
    getParsedChannelDictionary,
    getParsedCommandDictionary,
    getParsedParameterDictionary,
    parameterDictionaries as parameterDictionariesStore,
    parcelToParameterDictionaries,
  } from '../../../stores/sequencing';
  import { getUserStore, initialUsersLoading, users } from '../../../stores/user';
  import {
    addWorkspaceAdaptationError,
    addWorkspaceAdaptationLog,
    clearWorkspaceAdaptationMessages,
    clearWorkspaceLintErrors,
    resetWorkspaceErrorStores,
    setWorkspaceLintErrors,
    userInitiatedActionRunIds,
    workspaceActionErrors,
    workspaceActionRunMessages,
    workspaceAdaptationErrors,
    workspaceAdaptationMessages,
    workspaceLintErrors,
  } from '../../../stores/workspaceErrors';
  import {
    parcel,
    parcelSequenceAdaptationVersion,
    parcels,
    selectedActionDefinitionId,
    selectedActionRunId,
    workspace,
    workspaceContentMode,
    workspaceId,
    workspaces,
  } from '../../../stores/workspaces';
  import type { ActionDefinition, ActionRunSlim } from '../../../types/actions';
  import type { UserStore } from '../../../types/app';
  import type { LintDiagnostic, LogLevel } from '../../../types/console';
  import type { ArgumentsMap } from '../../../types/parameter';
  import type {
    ChannelDictionaryMetadata,
    CommandDictionaryMetadata,
    ParameterDictionaryMetadata,
  } from '../../../types/sequencing';
  import type {
    ActionParameterPair,
    Workspace,
    WorkspaceCollaborator,
    WorkspaceFileRevision,
    WorkspaceMetadata,
    WorkspaceNodeEvent,
    WorkspaceNodeRunActionEvent,
    WorkspaceNodesEvent,
    WorkspaceRevisionName,
  } from '../../../types/workspace';
  import type {
    WorkspaceFileMetadata,
    WorkspaceSearchMatch,
    WorkspaceTreeMap,
    WorkspaceTreeNode,
    WorkspaceTreeNodeWithFullPath,
  } from '../../../types/workspace-tree-view';
  import { getFileArgumentForPaths, getStatusForActionRun } from '../../../utilities/actions';
  import { findBuildArtifacts } from '../../../utilities/buildProvenance';
  import { setClipboardContent } from '../../../utilities/clipboard';
  import effects from '../../../utilities/effects';
  import { ErrorTypes } from '../../../utilities/errors';
  import { downloadBlob, filterEmpty } from '../../../utilities/generic';
  import { isSaveEvent } from '../../../utilities/keyboardEvents';
  import {
    showConfirmModal,
    showRunActionResultsModal,
    showUnsavedChangesModal,
    showWorkspaceFileComparisonModal,
    showWorkspaceRevisionPreviewModal,
    showWorkspaceSaveConflictModal,
  } from '../../../utilities/modal';
  import { featurePermissions } from '../../../utilities/permissions';
  import { WorkspaceSaveConflictError } from '../../../utilities/requests';
  import { getWorkspacesUrl } from '../../../utilities/routes';
  import { phoenixResources } from '../../../utilities/sequence-editor/adaptation-resources';
  import * as adaptationUtils from '../../../utilities/sequence-editor/adaptation-utils';
  import { pluralize } from '../../../utilities/text';
  import { showFailureToast, showSuccessToast } from '../../../utilities/toast';
  import {
    computeMovedFilePath,
    doesFilenameMatchExtension,
    downloadWorkspaceNodesAsZip,
    findNodeAffectingPath,
    flattenWorkspaceTreeWithPaths,
    getAvailableActionsForNodes,
    getVersionedFileName,
    isPathInBreadcrumb,
    mapWorkspaceTreePaths,
    parseUrlState,
    removeRedundantNodes,
    resolveDownloadRevisionName,
    separateFilenameFromPath,
    WorkspaceApi,
  } from '../../../utilities/workspaces';
  import type { PageData } from './$types';

  export let data: PageData;

  type WorkspaceConsoleTab = 'actions' | 'adaptation' | 'linting' | 'logs';

  // Initialize state from URL before first render to avoid flash
  const initialUrlState = parseUrlState($page.url);
  $workspaceContentMode = initialUrlState.mode;
  $selectedActionRunId = initialUrlState.actionRunId;
  $selectedActionDefinitionId = initialUrlState.actionId;

  const { initialWorkspace } = data;
  const actionRunsLoading = actionRuns.loading;
  const user: UserStore = getUserStore();
  const defaultLogLevels: LogLevel[] = ['error', 'warn', 'info'];
  const PANEL_DEFAULT_SIZE = 25;
  const PANEL_MIN_SIZE = 10;
  const resizableHandleClass =
    'w-[3px] hover:after:bg-neutral-300 hover:after:transition-all hover:after:delay-[400ms] data-[active]:after:bg-neutral-300 data-[active]:after:transition-all';

  let activeEditorView: EditorView | null = null;
  let activeFileIsInputSequence: boolean = false;
  let activeInputLanguage: InputLanguage | null = null;
  let activeFileIsSequence: boolean = false;
  let activeFileMetadata: WorkspaceFileMetadata | null = null;
  let allActionsForWorkspace: ActionDefinition[] = [];
  let availableActionsForActiveFile: ActionParameterPair[] = [];
  let channelDictionary: ChannelDictionary | null = null;
  let commandDictionary: CommandDictionary | null = null;
  let commandInfoMapper: CommandInfoMapper | null = null;
  let consolePaneApi: PaneAPI;
  // Counters of adaptation and dictionary loads: only the newest load's result is applied.
  let adaptationLoads: number = 0;
  let dictionaryLoads: number = 0;
  let doesWorkingCopyMatchLatestRevision: boolean = false;
  let hasCreateRevisionPermission: boolean = false;
  let hasEditFilePermission: boolean = false;
  let hasEditWorkspaceCollaboratorsPermission: boolean = false;
  let hasEditWorkspacePermission: boolean = false;
  let hasRestoreRevisionPermission: boolean = false;
  let hasRunActionPermission: boolean = false;
  let isConsoleExpanded: boolean = false;
  let isFileReadOnly: boolean = false;
  let isHandlingPopstate: boolean = false;
  let isRevisionsLoading: boolean = false;
  let isWorkspaceLoading: boolean = false;
  let lastKnownUrl: string = '';
  // Go to Definition history, for "Back": where the cursor was before each jump.
  let definitionBackStack: { anchor: number; path: string }[] = [];
  let definitionNavigationToken: number = 0;
  let pendingCrossFileJumpPath: string | null = null;
  let leftPaneApi: PaneAPI;
  let leftPanelActiveTab: string = initialUrlState.sidebarTab;
  let librarySequences: LibrarySequenceSignature[] = [];
  // The adaptation last evaluated. Re-running the bundle on every parcel/dictionary update would
  // discard its module state (e.g. language-server connections); it is re-run only when the parcel
  // names another adaptation or the adaptation is updated in place (same id, newer updated_at).
  let loadedSequenceAdaptation: { id: number | null; updatedAt: string | null } | undefined = undefined;
  let loadingSpinnerTimeout: ReturnType<typeof setTimeout> | null = null;
  let logLevelLabel: string = 'Default levels';
  let logLevels: LogLevel[] = defaultLogLevels;
  let matchingRevisionName: WorkspaceRevisionName | null = null;
  let panelsReady: boolean = false;
  let parameterDictionaries: ParameterDictionary[] = [];
  let phoenixContext: PhoenixContext;
  let preserveAdaptationLog: boolean = false;
  let previousTerminalActionRunCount: number = -1;
  let refreshInterval: NodeJS.Timeout | null = null;
  let revisionList: WorkspaceFileRevision[] = [];
  let revisionLoadingAbortController: AbortController | null = null;
  let rightPaneApi: PaneAPI;
  let rightPanelActiveTab: WorkspaceRightPanelTab = WorkspaceRightPanelTab.METADATA;
  let rightPanelCommandTabLabel: string = 'Selected Command';
  let rightPanelOpen: boolean = true;
  let selectedConsoleTab: WorkspaceConsoleTab = 'actions';
  let selectedFilePath: string | null = null;
  let workspaceSearchQuery: string = '';
  let selectedSequenceOutput: string | undefined = undefined;
  let sequenceEditorRef: SequenceEditor;
  let showLoadingSpinner: boolean = false;
  let sidebarBreadcrumbPath: string = '';
  let sidebarPanelOpen: boolean = true;
  let textEditorRef: TextEditor;
  let workspaceFileList: WorkspaceTreeNodeWithFullPath[] = [];
  let workspaceSequences: UserSequence[] = [];
  let workspaceTree: WorkspaceTreeNode | null = null;
  let workspaceTreeMap: WorkspaceTreeMap = {};

  // Programmatic collapse/expand of left sidebar content pane
  $: if (leftPaneApi) {
    if (sidebarPanelOpen) {
      leftPaneApi.expand();
    } else {
      leftPaneApi.collapse();
    }
  }

  // Programmatic collapse/expand of right panel content pane
  $: if (rightPaneApi) {
    if (rightPanelOpen) {
      rightPaneApi.expand();
    } else {
      rightPaneApi.collapse();
    }
  }

  // Workaround for PaneForge bug: when a pane is expanded for the first time (no saved
  // pre-collapse size), it opens at minSize instead of defaultSize. This callback detects
  // that case and resizes the pane to defaultSize.
  function ensurePaneDefaultSize(paneApi: PaneAPI) {
    const size = paneApi.getSize();
    if (size <= PANEL_MIN_SIZE) {
      paneApi.resize(PANEL_DEFAULT_SIZE);
    }
  }

  // Show loading spinner after a delay to avoid flashing for fast loads
  $: if ($activeDocumentIsLoading) {
    loadingSpinnerTimeout = setTimeout(() => {
      showLoadingSpinner = true;
    }, 200);
  } else {
    if (loadingSpinnerTimeout) {
      clearTimeout(loadingSpinnerTimeout);
      loadingSpinnerTimeout = null;
    }
    showLoadingSpinner = false;
  }

  $: logLevelLabel =
    logLevels.length === defaultLogLevels.length
      ? 'Default levels'
      : logLevels.length === 0
        ? 'None'
        : logLevels.map(l => capitalize(l)).join(', ');

  $: if (initialWorkspace) {
    $workspaceId = initialWorkspace.id;
    allActionsForWorkspace = Object.values($actionDefinitionsByWorkspace[$workspaceId] || {});
  }

  // Refresh the workspace file listing whenever any action run for this workspace finishes
  // (regardless of which user started it), since actions can create or modify files. Gated on
  // the subscription's first response so pre-existing completed runs don't trigger a refresh.
  $: refreshWorkspaceOnActionCompletion($actionRunsLoading, $actionRunsByWorkspace[$workspaceId] ?? []);

  // Re-compute permissions when user, workspace, or active document changes
  $: if ($user && (initialWorkspace || $workspace)) {
    const ws: Workspace = $workspace ?? (initialWorkspace as Workspace);

    hasEditWorkspacePermission = featurePermissions.workspace.canUpdate($user, ws);
    hasEditWorkspaceCollaboratorsPermission = featurePermissions.workspaceCollaborators.canCreate($user, ws);
    if ($activeDocumentPath && workspaceTreeMap[$activeDocumentPath]) {
      hasEditFilePermission = featurePermissions.workspace.canUpdate($user, ws, workspaceTreeMap[$activeDocumentPath]);
      hasCreateRevisionPermission = featurePermissions.workspace.canCreate($user, ws);
      hasRestoreRevisionPermission = featurePermissions.workspace.canUpdate(
        $user,
        ws,
        workspaceTreeMap[$activeDocumentPath],
      );
      availableActionsForActiveFile = getAvailableActionsForNodes(allActionsForWorkspace, [
        workspaceTreeMap[$activeDocumentPath],
      ]);
    } else {
      hasEditFilePermission = featurePermissions.workspace.canUpdate($user, ws);
      hasCreateRevisionPermission = false;
      hasRestoreRevisionPermission = false;
      availableActionsForActiveFile = [];
    }
    hasRunActionPermission = featurePermissions.actionRun.canCreate($user, ws);
  }

  $: activeFileMetadata = ($activeDocumentPath && workspaceTreeMap[$activeDocumentPath]?.metadata) || null;
  $: fileExists = (path: string) => !!workspaceTreeMap[path];
  $: activeBuildArtifacts = $activeDocumentPath ? findBuildArtifacts(workspaceFileList, $activeDocumentPath) : [];

  $: activeFileIsSequence =
    $activeDocumentPath === null ||
    ($activeDocument.type !== null && $activeDocument.type === WorkspaceContentType.Sequence);
  // An adaptation may author several languages (e.g. F Prime `.seq` and `.rs`); pick by extension.
  $: activeInputLanguage = $activeDocument.fileName
    ? getInputLanguage($sequenceAdaptation, $activeDocument.fileName)
    : $sequenceAdaptation.input;
  $: activeFileIsInputSequence = activeFileIsSequence && activeInputLanguage !== null;
  $: commandInfoMapper = (activeInputLanguage ?? $sequenceAdaptation.input).commandInfoMapper;
  $: isFileReadOnly = activeFileMetadata?.readOnly ?? false;

  // Auto-switch the right-panel tab only when the editor crosses between sequence mode and
  // non-sequence mode. Switching between two sequence files (or between blank and a sequence
  // file) preserves whatever tab the user last chose.
  let previousActiveFileIsInputSequence: boolean = activeFileIsInputSequence;
  $: if (activeFileIsInputSequence !== previousActiveFileIsInputSequence) {
    previousActiveFileIsInputSequence = activeFileIsInputSequence;
    if (rightPanelActiveTab === WorkspaceRightPanelTab.REVISIONS) {
      // Revisions apply to any file; keep the tab while browsing.
    } else if (!activeFileIsInputSequence) {
      rightPanelActiveTab = WorkspaceRightPanelTab.METADATA;
    } else {
      rightPanelActiveTab = WorkspaceRightPanelTab.COMMAND;
    }
  }

  $: if (
    !selectedFilePath ||
    (workspaceTreeMap[selectedFilePath] && workspaceTreeMap[selectedFilePath]?.type !== WorkspaceContentType.Directory)
  ) {
    loadRevisions(selectedFilePath);
  }

  // No parcel (removed from the workspace) resets to the default adaptation and no dictionaries.
  $: syncSequenceAdaptation($parcel?.sequence_adaptation_id ?? null, $parcelSequenceAdaptationVersion);

  $: if (!$parcel) {
    dictionaryLoads++;
    commandDictionary = null;
    channelDictionary = null;
    parameterDictionaries = [];
  } else {
    const unparsedChannelDictionary = $channelDictionaries.find(
      channelDictionaryMetadata => channelDictionaryMetadata.id === $parcel.channel_dictionary_id,
    );
    const unparsedCommandDictionary = $commandDictionaries.find(
      commandDictionaryMetadata => commandDictionaryMetadata.id === $parcel.command_dictionary_id,
    );
    const unparsedParameterDictionaries = $parameterDictionariesStore.filter(parameterDictionaryMetadata => {
      const parameterDictionary = $parcelToParameterDictionaries.find(
        parcelToParameterDictionary =>
          parcelToParameterDictionary.parameter_dictionary_id === parameterDictionaryMetadata.id &&
          parcelToParameterDictionary.parcel_id === $parcel.id,
      );

      return parameterDictionary != null;
    });

    loadDictionaries(unparsedCommandDictionary, unparsedChannelDictionary, unparsedParameterDictionaries);
  }

  $: phoenixContext = {
    channelDictionary,
    commandDictionary,
    librarySequences,
    openWorkspaceFile: openFileForDefinition,
    parameterDictionaries,
    sequenceFile:
      $workspaceId && $activeDocumentPath ? { path: $activeDocumentPath, workspaceId: $workspaceId } : undefined,
  };

  $: if (!isWorkspaceLoading && selectedFilePath !== $activeDocumentPath) {
    // the UI's selected file doesn't match our actively loaded file, try to navigate to selected
    maybeNavigate(selectedFilePath);
  }

  $: if (!commandDictionary) {
    commandDictionary = null;
    channelDictionary = null;
    parameterDictionaries = [];
  }

  // Prevent in-app navigation to other routes when there are unsaved changes.
  // Browser back/forward inside the workspace is handled by the window popstate
  // listener in onMount; this hook only fires for cross-route navigations and
  // intra-route shallow pushState (which is initiated by our own click handlers
  // that already prompt themselves).
  beforeNavigate(({ cancel, to }) => {
    if (!$activeDocumentIsDirty) {
      return;
    }
    // Skip for external navigation (tab close, refresh) - handled by beforeunload
    if (to === null) {
      return;
    }
    // Allow navigation within the same workspace page (file selection is handled by confirmAndNavigate)
    if (to.route.id === $page.route.id) {
      return;
    }
    // Cancel navigation first, then show async modal and navigate if confirmed
    cancel();
    resolveUnsavedChanges(
      'There are unsaved changes. What would you like to do before leaving this page?',
      'Save and Leave',
      'Discard and Leave',
      'Stay on Page',
    ).then(decision => {
      if (decision === 'stay' || !to?.url) {
        return;
      }
      // Reset content to allow navigation without re-triggering the modal
      activeDocument.markClean();
      goto(to.url);
    });
  });

  // Centralize URL mutation so the lastKnownUrl bookkeeping (used by the popstate
  // rollback path) can't get out of sync with the pushed URL.
  function pushUrl(url: string): void {
    pushState(url, {});
    lastKnownUrl = window.location.href;
  }
  function replaceUrl(url: string): void {
    replaceState(url, {});
    lastKnownUrl = window.location.href;
  }

  // Prompts the user about unsaved file changes before navigating. Offers Save, Discard, or
  // Keep Editing. Resolves true if navigation should proceed (the doc was saved or discarded
  // and marked clean); false if the user kept editing or the save failed/was cancelled.
  async function confirmNavigateAway(): Promise<boolean> {
    if (!$activeDocumentIsDirty) {
      return true;
    }
    const decision = await resolveUnsavedChangesBeforeFileSwitch();
    if (decision === 'stay') {
      return false;
    }
    if (decision === 'proceed-discarded') {
      // Discard: mark clean so navigation proceeds without re-prompting.
      activeDocument.markClean();
    }
    return true;
  }

  function syncStateFromUrl(url: URL) {
    const { actionId, actionRunId, filePath, mode, sidebarTab } = parseUrlState(url);

    // Reset the flag defensively in case the previous popstate set it but the
    // selectedFilePath reactive never fired to consume it (e.g., the workspace
    // was reloading at that moment, or the file path already matched). Without
    // this, a stale flag would suppress the next user-initiated pushUrl.
    isHandlingPopstate = false;

    $workspaceContentMode = mode;
    $selectedActionRunId = actionRunId;
    $selectedActionDefinitionId = actionId;
    leftPanelActiveTab = sidebarTab;

    // Only touch the active file when we're in File mode. Other modes preserve the
    // previously-loaded file so switching back to File mode shows it again.
    if (mode === WorkspaceContentMode.File && filePath !== selectedFilePath) {
      if (filePath === null) {
        // URL no longer references a file; unload directly to avoid maybeNavigate's
        // null-path revert behavior.
        activeDocument.close();
        selectedFilePath = null;
      } else {
        // Flag tells confirmAndNavigate to skip its pushState (URL is already correct).
        isHandlingPopstate = true;
        selectedFilePath = filePath;

        // If the new path lives above or outside the current breadcrumb view,
        // the file browser would filter it out (it only renders descendants of
        // currentBreadcrumbPath). Pull the breadcrumb up to the file's parent
        // so the row is visible. Paths *below* the current view are fine — the
        // tree auto-expands to them via expandToPath in the file browser.
        if (!isPathInBreadcrumb(filePath, sidebarBreadcrumbPath)) {
          sidebarBreadcrumbPath = separateFilenameFromPath(filePath).path ?? '';
        }
      }
    }
  }

  async function maybeNavigate(nextPath: string | null) {
    // treat `null` as a navigable path so we can intentionally unload the editor file rather than skipping
    if (nextPath === null) {
      // wait a tick then revert selected UI to the existing active path
      await tick();
      selectedFilePath = $activeDocumentPath;
      return;
    }
    // Switch back to file mode
    $workspaceContentMode = WorkspaceContentMode.File;
    $selectedActionDefinitionId = null;

    // If the target isn't in the tree (typo'd URL, deleted, etc.), replace the
    // current entry directly. Going through confirmAndNavigate would pushUrl
    // first and then replace on top — leaving a stale "non-existent file" entry
    // on top of whatever the browser already added (e.g., a typed URL), which
    // would intercept the next back-press and make it feel like history is lost.
    if (!workspaceTreeMap[nextPath]) {
      activeDocument.close();
      showFailureToast('The selected file does not exist in the workspace.');
      selectedFilePath = null;
      replaceUrl(getWorkspacesUrl(base, $workspaceId, null));
      // Consume the popstate flag explicitly since we skipped confirmAndNavigate.
      isHandlingPopstate = false;
      return;
    }

    const didNavigate = await confirmAndNavigate(nextPath);
    if (!didNavigate) {
      // user decided not to navigate away due to unsaved changes, set selected UI back to active file
      selectedFilePath = $activeDocumentPath;
      return;
    }

    // Clear lint errors for the previous file when switching files
    if ($activeDocumentPath && $activeDocumentPath !== nextPath) {
      clearWorkspaceLintErrors($activeDocumentPath);
    }

    // successfully navigated, start loading the file contents
    selectedSequenceOutput = undefined;
    const { filename } = separateFilenameFromPath(nextPath);
    const fileType = workspaceTreeMap[nextPath]?.type ?? null;
    activeDocument.startLoad(nextPath, filename ?? null, fileType);
    await getSelectedFileContent(nextPath);
  }

  function resetRefreshInterval() {
    if (refreshInterval !== null) {
      clearInterval(refreshInterval);
    }
    refreshInterval = setInterval(refreshWorkspaceContents, 300000);
  }

  async function getWorkspaceContents(workspace: Workspace | null) {
    if (workspace) {
      isWorkspaceLoading = true;
      const workspaceContents = await effects.getWorkspaceContents(workspace.id, '', $user, true);
      if (workspaceContents) {
        workspaceTree = {
          contents: workspaceContents,
          name: workspace.name,
          type: WorkspaceContentType.Workspace,
        };
      }
      workspaceTreeMap = mapWorkspaceTreePaths(workspaceTree?.contents ?? []);
      workspaceFileList = flattenWorkspaceTreeWithPaths(workspaceContents ?? []);

      const librarySequencesEnabled = env.PUBLIC_LIBRARY_SEQUENCES_ENABLED === 'true';
      workspaceSequences = await effects.getWorkspaceSequences(
        workspace.id,
        workspaceTreeMap,
        librarySequencesEnabled,
        $user,
      );

      if (librarySequencesEnabled) {
        librarySequences = workspaceSequences
          .flatMap(sequence =>
            (getInputLanguage($sequenceAdaptation, sequence.name)?.getLibrarySequences ?? (() => []))(sequence),
          )
          .filter(({ name }) => name !== '');
      }

      isWorkspaceLoading = false;
      resetRefreshInterval();
    }
  }

  function refreshWorkspaceContents() {
    return getWorkspaceContents(initialWorkspace);
  }

  function isTerminalActionRunStatus(status: Status): boolean {
    return status === Status.Complete || status === Status.Failed || status === Status.Canceled;
  }

  function refreshWorkspaceOnActionCompletion(loading: boolean, actionRuns: ActionRunSlim[]) {
    if (loading) {
      return;
    }

    const terminalActionRunCount = actionRuns.filter(actionRun =>
      isTerminalActionRunStatus(getStatusForActionRun(actionRun)),
    ).length;

    // The count of finished runs only grows when a run completes, so an increase means at least
    // one run finished since the last update. The first post-load value just sets the baseline.
    if (previousTerminalActionRunCount >= 0 && terminalActionRunCount > previousTerminalActionRunCount) {
      refreshWorkspaceContents();
    }

    previousTerminalActionRunCount = terminalActionRunCount;
  }

  /**
   * Force Svelte reactivity for the workspace tree by creating a new contents array reference.
   */
  function invalidateWorkspaceTree() {
    if (workspaceTree?.contents) {
      workspaceTree = { ...workspaceTree, contents: [...workspaceTree.contents] };
    }
  }

  function isTextFile(fileType: WorkspaceContentType) {
    return (
      fileType === WorkspaceContentType.Sequence ||
      fileType === WorkspaceContentType.Json ||
      fileType === WorkspaceContentType.Text ||
      fileType === WorkspaceContentType.Metadata ||
      fileType === WorkspaceContentType.Unknown
    );
  }

  async function getSelectedFileContent(filePath: string) {
    let content: string | null = '';
    let etag: string | null = null;

    if ($user) {
      const node = workspaceTreeMap[filePath];
      if (node?.type !== WorkspaceContentType.Directory) {
        const result = await effects.getWorkspaceFileContent($workspaceId, filePath, $user);
        content = result.content;
        etag = result.etag;
      }
    }

    if (content === null) {
      // File may have been deleted or renamed — refresh tree so the UI self-corrects.
      // Also clear selectedFilePath + the stale URL inline (same reason as the
      // "doesn't exist in tree" branch in maybeNavigate): otherwise the
      // selectedFilePath reactive re-fires after close() sets $activeDocumentPath
      // to null, which would push a duplicate entry and clobber the forward stack.
      activeDocument.close();
      selectedFilePath = null;
      replaceUrl(getWorkspacesUrl(base, $workspaceId, null));
      refreshWorkspaceContents();
      return;
    }

    // open() does the stale check and stores the ETag as baseEtag for the next save.
    activeDocument.open(filePath, content, etag);

    // Fetch fresh metadata so readOnly/user fields are current when the user opens the file
    const fileNode = workspaceTreeMap[filePath];
    if ($workspaceId && $user && fileNode?.type !== WorkspaceContentType.Directory) {
      WorkspaceApi.getFileMetadata($workspaceId, filePath, $user)
        .then(metadata => {
          if (metadata) {
            const treeNode = workspaceTreeMap[filePath];
            if (treeNode) {
              treeNode.metadata = metadata;
              workspaceTreeMap = { ...workspaceTreeMap };
              invalidateWorkspaceTree();
            }
          }
        })
        .catch(() => {});
    }
  }

  function syncSequenceAdaptation(id: number | null, version: { id: number; updated_at: string } | null) {
    const updatedAt = version && version.id === id ? version.updated_at : null;
    if (loadedSequenceAdaptation?.id !== id) {
      loadedSequenceAdaptation = { id, updatedAt };
      loadSequenceAdaptation(id);
    } else if (updatedAt && loadedSequenceAdaptation.updatedAt !== updatedAt) {
      // The first update time seen for an adaptation only records what was loaded.
      const changed = loadedSequenceAdaptation.updatedAt !== null;
      loadedSequenceAdaptation = { id, updatedAt };
      if (changed) {
        loadSequenceAdaptation(id);
      }
    }
  }

  async function loadSequenceAdaptation(id: number | null | undefined) {
    // load a user sequencing adaptation from the DB, and execute it in the page's JS context.
    // adaptation is a user-provided JS module w/ functions that hook into editor functionality to provide linting, etc.

    // Only the newest load applies: an older, slower one must not replace the current parcel's adaptation.
    const load = ++adaptationLoads;
    if (!id) {
      // not passing an ID means we want to intentionally reset to the default adaptation
      resetSequenceAdaptation();
      return;
    }

    try {
      const startTime = performance.now();
      const { adaptation, metadata } = await adaptationUtils.loadSequenceAdaptation(id, $user, log => {
        // Forward adaptation console output to the workspace log
        addWorkspaceAdaptationLog(log.level as LogLevel, log.args);
      });
      if (load !== adaptationLoads) {
        return;
      }
      setSequenceLanguages(adaptation);
      logMessage('log', `Loaded adaptation "${metadata.name}" (ID=${id}).`, {
        duration: performance.now() - startTime,
      });
    } catch (e) {
      console.error(e);
      showFailureToast('Invalid sequence adaptation');
      addWorkspaceAdaptationError({
        cause: (e as Error).message,
        message: `Failed to load sequence adaptation (ID: ${id})`,
        timestamp: new Date().toISOString(),
        trace: (e as Error).stack,
        type: ErrorTypes.WORKSPACE_ADAPTATION_ERROR,
      });
    }
  }

  /**
   * Loads the parcel's dictionaries. Only the newest call applies its results: after rapid parcel
   * switches a slower, older load cannot replace the current parcel's dictionaries.
   */
  async function loadDictionaries(
    command: CommandDictionaryMetadata | undefined,
    channel: ChannelDictionaryMetadata | undefined,
    parameters: ParameterDictionaryMetadata[],
  ) {
    const load = ++dictionaryLoads;
    const [parsedCommand, parsedChannel, parsedParameters] = await Promise.all([
      command ? getParsedCommandDictionary(command, $user) : null,
      channel ? getParsedChannelDictionary(channel, $user) : null,
      Promise.all(parameters.map(p => getParsedParameterDictionary(p, $user))),
    ]);
    if (load !== dictionaryLoads) {
      return;
    }
    commandDictionary = parsedCommand ?? null;
    channelDictionary = parsedChannel ?? null;
    parameterDictionaries = parsedParameters.filter(filterEmpty);
  }

  async function loadRevisions(path: string | null) {
    if (path !== selectedFilePath || !path) {
      revisionList = [];
      matchingRevisionName = null;
      doesWorkingCopyMatchLatestRevision = false;
    }
    if (!path) {
      return;
    }
    if (revisionLoadingAbortController) {
      // abort any pending request to avoid race conditions
      revisionLoadingAbortController.abort();
    }
    revisionLoadingAbortController = new AbortController();
    isRevisionsLoading = true;
    try {
      const { matchingRevision, revisions } = await WorkspaceApi.getFileRevisionList(
        $workspaceId,
        path,
        $user,
        revisionLoadingAbortController.signal,
      );
      revisionList = revisions;
      matchingRevisionName = matchingRevision;
      doesWorkingCopyMatchLatestRevision = matchingRevision != null && matchingRevision === revisionList[0]?.name;
    } catch (e) {
      catchError('log', 'Failed to load revisions', e as Error);
    } finally {
      isRevisionsLoading = false;
    }
  }

  function resetSequenceAdaptation(): void {
    setSequenceLanguages(undefined);
  }

  /**
   * Saves the active document, handling both existing files and brand-new drafts (which
   * have no path yet and are routed through the new-sequence flow, prompting for a name).
   * Returns true only if the save actually persisted; marks the document clean on success.
   */
  async function saveActiveDocument(): Promise<boolean> {
    const content = $activeDocument.currentContent;
    if ($activeDocumentPath) {
      const path = $activeDocumentPath;
      const ifMatch = $activeDocument.baseEtag ?? '*';
      try {
        const { etag } = await effects.saveWorkspaceFile($workspaceId, path, content, $user, ifMatch);
        activeDocument.markClean(content, etag);
        return true;
      } catch (e) {
        if (e instanceof WorkspaceSaveConflictError) {
          // Proceed only if the conflict resolution actually saved.
          return await resolveSaveConflict(e, path, content);
        }
        // Any other failure was already toasted by the effect — just don't proceed.
        return false;
      }
    }
    if ($workspace && workspaceTree && content) {
      const newFilePath = await effects.newWorkspaceSequence($workspace, workspaceTree, '', content, $user);
      if (newFilePath !== null) {
        const { filename } = separateFilenameFromPath(newFilePath);
        // Re-associate the buffer with the newly created file. Without this the document
        // keeps its null path, so returning to the editor shows the content as a path-less
        // "blank" draft instead of the saved file. (The URL is kept in sync separately by
        // the caller — updateContentModeUrl on File mode, or confirmAndNavigate's replaceState.)
        activeDocument.updatePath(newFilePath, filename ?? undefined, WorkspaceContentType.Sequence);
        activeDocument.markClean(content);
        refreshWorkspaceContents();
        return true;
      }
    }
    return false;
  }

  /** Shared core for the unsaved-changes prompt; prefer the context-specific wrappers below. */
  async function resolveUnsavedChanges(
    message: string,
    confirmSaveLabel: string,
    confirmDiscardLabel: string,
    cancelLabel: string,
  ): Promise<'stay' | 'proceed-saved' | 'proceed-discarded'> {
    const { confirm, value } = await showUnsavedChangesModal(
      message,
      'Unsaved Changes',
      confirmSaveLabel,
      confirmDiscardLabel,
      cancelLabel,
    );
    if (!confirm) {
      return 'stay';
    }
    if (value?.shouldSave) {
      // Save failed or was cancelled — stay so edits aren't lost.
      return (await saveActiveDocument()) ? 'proceed-saved' : 'stay';
    }
    return 'proceed-discarded';
  }

  /** Unsaved-changes prompt for navigating away from the current file (in-page file/mode switch). */
  function resolveUnsavedChangesBeforeFileSwitch() {
    return resolveUnsavedChanges(
      'There are unsaved changes. What would you like to do before navigating away from the current file?',
      'Save and Navigate',
      'Discard and Navigate',
      'Keep Editing',
    );
  }

  async function confirmAndNavigate(filePath: string | null) {
    if (!(await confirmNavigateAway())) {
      return false;
    }
    if (isHandlingPopstate) {
      // URL was already updated by browser back/forward; don't push a duplicate entry
      isHandlingPopstate = false;
    } else {
      pushUrl(getWorkspacesUrl(base, $workspaceId, filePath));
    }
    return true;
  }

  function updateActiveFilePath(newFilePath: string) {
    // Clear lint errors for the old path before updating to new path
    if ($activeDocumentPath) {
      clearWorkspaceLintErrors($activeDocumentPath);
    }
    const { filename } = separateFilenameFromPath(newFilePath);
    const newType = workspaceTreeMap[newFilePath]?.type ?? null;
    activeDocument.updatePath(newFilePath, filename ?? undefined, newType);
    selectedFilePath = newFilePath;
    // Manually update URL since reactive statement won't trigger (selectedFilePath === $activeDocumentPath)
    replaceUrl(getWorkspacesUrl(base, $workspaceId, newFilePath));
  }

  async function saveBeforeOperation(
    operation: 'moving' | 'renaming' | 'downloading' | 'running action' | 'generating output',
  ): Promise<boolean> {
    const operationVerb =
      operation === 'moving'
        ? 'Move'
        : operation === 'renaming'
          ? 'Rename'
          : operation === 'downloading'
            ? 'Download'
            : operation === 'generating output'
              ? 'Generate'
              : 'Run';
    const subject =
      operation === 'running action'
        ? 'you are running this action on'
        : operation === 'generating output'
          ? 'you are generating output from'
          : `you are ${operation}`;
    const { confirm } = await showConfirmModal(
      `Save before ${startCase(operation)}`,
      `The file ${subject} has unsaved changes. Would you like to save them before ${operation === 'running action' ? 'running the action' : operation}?`,
      `Save and ${operationVerb}`,
      true,
      `Cancel ${operationVerb === 'Run' ? '' : operationVerb}`,
    );

    if (!confirm) {
      return false;
    }

    // Save the file before the operation
    const path = $activeDocumentPath!;
    const content = $activeDocument.currentContent;
    const ifMatch = $activeDocument.baseEtag ?? '*';

    try {
      const { etag } = await effects.saveWorkspaceFile($workspaceId, path, content, $user, ifMatch);
      activeDocument.markClean(content, etag);
    } catch (e) {
      if (!(e instanceof WorkspaceSaveConflictError)) {
        return false;
      }
      if (!(await resolveSaveConflict(e, path, content))) {
        return false;
      }
    }

    await loadRevisions(path);
    return true;
  }

  async function onAddCollaborator(event: CustomEvent<WorkspaceCollaborator[]>) {
    if ($workspace) {
      effects.createWorkspaceCollaborators($workspace, event.detail, $user);
    }
  }

  async function onDeleteCollaborator(event: CustomEvent<string>) {
    if ($workspace) {
      effects.deleteWorkspaceCollaborator($workspace, event.detail, $user);
    }
  }

  async function onUpdateWorkspaceMetadata(event: CustomEvent<Partial<WorkspaceMetadata>>) {
    if ($workspace) {
      effects.updateWorkspace($workspace, event.detail, $user);
    }
  }

  async function onNewFolder(event: CustomEvent<string>) {
    if ($workspace && workspaceTree && $user) {
      const { detail: startingPath } = event;
      const newFolderPath = await effects.newWorkspaceFolder($workspace, workspaceTree, startingPath, $user);
      if (newFolderPath !== null) {
        // select & navigate to the new file
        selectedFilePath = newFolderPath;
        refreshWorkspaceContents();
      }
    }
  }

  async function onNewFile(event: CustomEvent<string>) {
    if ($workspace != null && workspaceTree && $user) {
      const { detail: startingPath } = event;
      const newFilePath = await effects.newWorkspaceSequence(
        $workspace,
        workspaceTree,
        startingPath,
        '',
        $user,
        $sequenceAdaptation.fileStarters ?? [],
        allActionsForWorkspace,
        busy => (showLoadingSpinner = busy),
      );

      if (newFilePath !== null) {
        // select & navigate to the new file
        selectedFilePath = newFilePath;
        refreshWorkspaceContents();
      }
    }
  }

  async function onDownloadFile(filePath: string, withRevision: boolean = true) {
    if ($workspace && $user) {
      const blob = await effects.getWorkspaceFileContentBlob($workspace, filePath, $user);
      if (blob !== null) {
        const revisionName = withRevision ? await resolveDownloadRevisionName($workspace.id, filePath, $user) : null;
        downloadBlob(blob, getVersionedFileName(filePath || 'download', revisionName));
      }
    }
  }

  async function onOpenFolder(filePath: string) {
    if ($workspace && $user) {
      sidebarBreadcrumbPath = filePath;
      leftPanelActiveTab = 'files';
      sidebarPanelOpen = true;
    }
  }

  function downloadFileContent(content: string, filename: string) {
    const blob = new Blob([content], { type: 'text/plain' });
    downloadBlob(blob, filename);
  }

  async function onImportFile(event: CustomEvent<string>) {
    if ($workspace != null && workspaceTree && $user) {
      const { detail: startingPath } = event;
      const targetPath = await effects.importWorkspaceFile(
        $workspace,
        workspaceTree,
        startingPath,
        $sequenceAdaptation,
        phoenixContext,
        $user,
      );
      refreshWorkspaceContents();

      if (targetPath) {
        selectedFilePath = targetPath;
        refreshWorkspaceContents();
      }
    }
  }

  async function onDeleteNodes({ detail: { treeNodes } }: CustomEvent<WorkspaceNodesEvent>) {
    if ($workspace) {
      const affectedNode = findNodeAffectingPath(treeNodes, $activeDocumentPath);

      const didDelete = await effects.deleteWorkspaceItems($workspace, treeNodes, $user);
      await refreshWorkspaceContents();

      if (didDelete && affectedNode) {
        activeDocument.close();
        selectedFilePath = null;
        confirmAndNavigate(null);
      }
    }
  }

  async function onDownloadNodes({ detail: { treeNodes, withRevision = true } }: CustomEvent<WorkspaceNodesEvent>) {
    // Prompt user to save their active file if it is found within treeNodes
    const containsActiveNode = findNodeAffectingPath(treeNodes, $activeDocumentPath);

    // Prompt to save unsaved changes before moving
    if (containsActiveNode && $activeDocumentIsDirty) {
      if (!(await saveBeforeOperation('downloading'))) {
        return;
      }
    }

    // Download if just a single file
    if (treeNodes.length === 1 && treeNodes[0].type !== WorkspaceContentType.Directory) {
      onDownloadFile(treeNodes[0].fullPath, withRevision);
      return;
    }

    await downloadWorkspaceNodesAsZip({
      allFiles: workspaceFileList,
      nodes: treeNodes,
      onError: showFailureToast,
      user: $user,
      withRevision,
      workspaceId: $workspaceId,
      workspaceName: $workspace?.name,
    });
  }

  async function onCompareRevisions({ detail: { treeNode, treeNodePath: path } }: CustomEvent<WorkspaceNodeEvent>) {
    if (!$workspace) {
      return;
    }
    try {
      const { revisions } = await WorkspaceApi.getFileRevisionList($workspace.id, path, $user);
      if (revisions.length === 0) {
        showFailureToast('This file has no revisions yet.');
        return;
      }
      const { content, etag } = await WorkspaceApi.getFileContent($workspace.id, path, $user);
      if (etag) {
        await showWorkspaceRevisionPreviewModal({
          currentContent: content,
          filePath: path,
          revision: revisions[0],
          type: treeNode.type,
          user: $user,
          workspaceId: $workspace.id,
        });
      }
    } catch (e) {
      catchError('log', 'Failed to load revisions', e as Error);
      showFailureToast('Failed to load revisions');
    }
  }

  async function onCompareFiles({ detail: { treeNodes } }: CustomEvent<WorkspaceNodesEvent>) {
    if (!$workspace || treeNodes.length !== 2) {
      return;
    }
    await showWorkspaceFileComparisonModal({
      leftFilePath: treeNodes[0].fullPath,
      rightFilePath: treeNodes[1].fullPath,
      type: treeNodes[0].type,
      user: $user,
      workspaceId: $workspace.id,
    });
  }

  async function onMoveNodes({ detail: { hasReadOnlyNodes = false, treeNodes } }: CustomEvent<WorkspaceNodesEvent>) {
    if ($workspace && workspaceTree) {
      const movedActiveNode = findNodeAffectingPath(treeNodes, $activeDocumentPath);

      // Prompt to save unsaved changes before moving
      if (movedActiveNode && $activeDocumentIsDirty) {
        if (!(await saveBeforeOperation('moving'))) {
          return;
        }
      }

      // Remove redundant nodes that would already be moved by a selected parent node
      const minimalNodes = removeRedundantNodes(treeNodes);

      const result = await effects.moveWorkspaceItems($workspace, workspaceTree, minimalNodes, hasReadOnlyNodes, $user);
      await refreshWorkspaceContents();

      if (movedActiveNode && result) {
        const { renamedFiles, skippedFiles, targetPath } = result;
        // Don't update selection if the file was skipped
        if (!skippedFiles.has($activeDocumentPath!)) {
          const newFilePath = computeMovedFilePath($activeDocumentPath!, minimalNodes, targetPath, renamedFiles);
          // Wait for tree to render before updating selection (ensures parent folders can expand)
          await tick();
          updateActiveFilePath(newFilePath);
        }
      }
    }
  }

  async function onRenameNode({ detail: { treeNode, treeNodePath } }: CustomEvent<WorkspaceNodeEvent>) {
    if ($workspace) {
      const shouldUpdateSelectedNode = treeNodePath === $activeDocumentPath;

      // Prompt to save unsaved changes before renaming
      if (shouldUpdateSelectedNode && $activeDocumentIsDirty) {
        if (!(await saveBeforeOperation('renaming'))) {
          return;
        }
      }

      const targetPath = await effects.renameWorkspaceItem($workspace, treeNode, treeNodePath, $user);
      await refreshWorkspaceContents();

      if (shouldUpdateSelectedNode && typeof targetPath === 'string') {
        // Wait for tree to render before updating selection (ensures parent folders can expand)
        await tick();
        updateActiveFilePath(targetPath);
      }
    }
  }

  function onWorkspaceInputFileUpdated({
    detail: { filePath, input },
  }: CustomEvent<{ filePath: string; input: string }>) {
    // Ignore stale events from a file that is no longer active
    // Note: editors receive ($activeDocumentPath ?? '') so we normalize the comparison
    if (filePath !== ($activeDocumentPath ?? '')) {
      return;
    }

    activeDocument.updateContent(input);
  }

  function onWorkspaceOutputFileUpdated({
    detail: { filePath, output },
  }: CustomEvent<{ filePath: string; output?: string }>) {
    // Ignore stale events from a file that is no longer active
    // Note: editors receive ($activeDocumentPath ?? '') so we normalize the comparison
    if (filePath !== ($activeDocumentPath ?? '')) {
      return;
    }

    if (output) {
      selectedSequenceOutput = output;
    }
  }

  async function saveCurrentFile(content: string) {
    if ($activeDocumentPath) {
      const path = $activeDocumentPath;
      // baseEtag runs the concurrency check; '*' forces (when no etag was captured).
      const ifMatch = $activeDocument.baseEtag ?? '*';
      try {
        const { etag } = await effects.saveWorkspaceFile($workspaceId, path, content, $user, ifMatch);
        activeDocument.markClean(content, etag);
        refreshWorkspaceContents();
      } catch (e) {
        if (e instanceof WorkspaceSaveConflictError) {
          await resolveSaveConflict(e, path, content);
        }
      }
    } else if ($workspace && workspaceTree && content) {
      const newFilePath = await effects.newWorkspaceSequence($workspace, workspaceTree, '', content, $user);
      if (newFilePath !== null) {
        selectedFilePath = newFilePath;
        activeDocument.markClean(content);
        refreshWorkspaceContents();
      }
    }
  }

  /**
   * Shows the conflict modal and applies the user's choice. Returns whether the file was
   * saved (so save-before-an-operation callers know it's safe to proceed).
   */
  async function resolveSaveConflict(
    error: WorkspaceSaveConflictError,
    path: string,
    content: string,
  ): Promise<boolean> {
    const node = workspaceTreeMap[path];
    const { confirm, value } = await showWorkspaceSaveConflictModal({
      fileName: separateFilenameFromPath(path).filename,
      languageExtension: getActiveFileLanguageExtension(path),
      lastEditedAt: error.lastEditedAt,
      lastEditedBy: error.lastEditedBy,
      mineContent: content,
      path,
      reason: error.reason,
      type: $activeDocument.type ?? node?.type ?? null,
      user: $user,
      workspaceId: $workspaceId,
    });

    // Cancel: leave the doc dirty with its stale token so the next save re-checks.
    if (!confirm || !value) {
      return false;
    }

    if (value.action === 'take-theirs') {
      // Push the rebase INTO the editor's undo history (before replaceWithServer updates
      // originalContent, so the non-undoable prop-sync then no-ops) so the user can Cmd-Z back to
      // the edits they discarded.
      const editorRef = activeFileIsSequence ? sequenceEditorRef : textEditorRef;
      editorRef?.rebaseContent(value.content);
      activeDocument.replaceWithServer(path, value.content, value.etag);
      showSuccessToast('Loaded the latest version of the file');
      return true;
    }

    if (value.action === 'take-mine') {
      // Save against the version shown; '*' forces if no token. A re-conflict reopens the diff.
      return persistMine(path, value.content, value.etag ?? '*');
    }

    if (value.action === 'recreate') {
      // File was deleted underneath — force-create it.
      return persistMine(path, content, '*');
    }

    if (value.action === 'discard') {
      if ($activeDocumentPath === path) {
        activeDocument.close();
        selectedFilePath = null;
        confirmAndNavigate(null);
        refreshWorkspaceContents();
      }
      return false;
    }

    return false;
  }

  /**
   * Saves with the given `If-Match` and rebases the editor on success. If it still conflicts
   * (file moved again), reopens the modal instead of overwriting. Returns whether it saved.
   */
  async function persistMine(path: string, content: string, ifMatch: string): Promise<boolean> {
    try {
      const { etag } = await effects.saveWorkspaceFile($workspaceId, path, content, $user, ifMatch);
      // Rebase the editor on the saved content (no-ops if the user navigated away).
      activeDocument.replaceWithServer(path, content, etag);
      refreshWorkspaceContents();
      return true;
    } catch (e) {
      if (e instanceof WorkspaceSaveConflictError) {
        return resolveSaveConflict(e, path, content);
      }
      return false;
    }
  }

  /**
   * The active file's language extension (same one the sequence editor uses) so the diff
   * highlights consistently. Null when there's no adaptation or it isn't a sequence.
   */
  function getActiveFileLanguageExtension(path: string): Extension | null {
    const adaptation = $sequenceAdaptation;
    if (!phoenixContext || !adaptation || path !== $activeDocumentPath) {
      return null;
    }
    const sequenceName = $activeDocument.fileName ?? '';
    if (activeFileIsInputSequence && activeInputLanguage?.getEditorExtension) {
      return activeInputLanguage.getEditorExtension(phoenixContext, phoenixResources);
    }
    if (adaptation.outputs.length > 0) {
      const matchingOutput = adaptation.outputs.find(output =>
        doesFilenameMatchExtension(output.fileExtension, sequenceName),
      );
      return matchingOutput?.getEditorExtension?.(phoenixContext, phoenixResources) ?? null;
    }
    return null;
  }

  async function onReadOnlyChange(readOnly: boolean) {
    if (!$activeDocumentPath || !$workspaceId) {
      return;
    }
    try {
      await WorkspaceApi.setFileMetadata($workspaceId, $activeDocumentPath, { readOnly }, $user);
      // Update local metadata optimistically
      const node = workspaceTreeMap[$activeDocumentPath];
      if (node) {
        node.metadata = { ...node.metadata, readOnly };
        workspaceTreeMap = { ...workspaceTreeMap };
        invalidateWorkspaceTree();
      }
      showSuccessToast(`File marked as ${readOnly ? 'read only' : 'editable'}`);
    } catch (e) {
      catchError('log', 'Failed to update read-only status', e as Error);
      showFailureToast('Failed to update read-only status');
    }
  }

  /** After a revision restore (or a stale one), load the server's working copy into the clean editor. */
  async function onRevisionWorkingCopyChanged() {
    const path = $activeDocumentPath;
    if (!path || $activeDocumentIsDirty) {
      return;
    }
    try {
      const { content, etag } = await WorkspaceApi.getFileContent($workspaceId, path, $user);
      const editorRef = activeFileIsSequence ? sequenceEditorRef : textEditorRef;
      editorRef?.rebaseContent(content);
      activeDocument.replaceWithServer(path, content, etag);
      // Restore also replaces versioned metadata (e.g. user fields); runtime state such as readOnly stays current.
      refreshWorkspaceContents();
    } catch (e) {
      catchError('log', 'Failed to reload the file', e as Error);
      showFailureToast('Failed to reload the file');
    }
  }

  async function onUpdateUserMetadata(event: CustomEvent<Record<string, unknown>>) {
    if (!$activeDocumentPath || !$workspaceId) {
      return;
    }
    try {
      await WorkspaceApi.setFileMetadata($workspaceId, $activeDocumentPath, { user: event.detail }, $user);
      const node = workspaceTreeMap[$activeDocumentPath];
      if (node) {
        node.metadata = { ...node.metadata, user: event.detail };
        workspaceTreeMap = { ...workspaceTreeMap };
        invalidateWorkspaceTree();
      }
      showSuccessToast('User metadata updated');
    } catch (e) {
      catchError('log', 'Failed to update user metadata', e as Error);
      showFailureToast('Failed to update user metadata');
    }
  }

  function onSaveWorkspaceFile(event: CustomEvent<string>) {
    saveCurrentFile(event.detail);
  }

  function onCopyFileLocation({ detail: copyPath }: CustomEvent<string>) {
    const WORKSPACE_URL = browser ? env.PUBLIC_WORKSPACE_CLIENT_URL : env.PUBLIC_WORKSPACE_SERVER_URL;
    setClipboardContent(`${WORKSPACE_URL}/ws/${$workspaceId}/${copyPath}`);
  }

  function onCopyFullPath({ detail: copyPath }: CustomEvent<string>) {
    setClipboardContent(copyPath);
  }

  async function onMoveNodesToWorkspace({
    detail: { hasReadOnlyNodes = false, treeNodes },
  }: CustomEvent<WorkspaceNodesEvent>) {
    if (initialWorkspace) {
      const movedActiveNode = findNodeAffectingPath(treeNodes, $activeDocumentPath);

      // Prompt to save unsaved changes before moving
      if (movedActiveNode && $activeDocumentIsDirty) {
        if (!(await saveBeforeOperation('moving'))) {
          return;
        }
      }

      await effects.moveWorkspaceItemsToWorkspace(initialWorkspace, treeNodes, hasReadOnlyNodes, $user);
      refreshWorkspaceContents();
    }
  }

  async function switchToContentMode(
    mode: WorkspaceContentMode,
    options?: { actionId?: number | null; runId?: number | null },
  ) {
    // Guard against switching away from dirty file
    if ($workspaceContentMode === WorkspaceContentMode.File && $activeDocumentIsDirty) {
      const decision = await resolveUnsavedChangesBeforeFileSwitch();
      if (decision === 'stay') {
        return;
      }
      if (decision === 'proceed-discarded') {
        // Discard: revert content to last-saved state and mark clean
        activeDocument.updateContent($activeDocument.originalContent);
        activeDocument.markClean();
      }
    }

    $workspaceContentMode = mode;
    if (options?.actionId !== undefined) {
      $selectedActionDefinitionId = options.actionId ?? null;
    } else if (mode === WorkspaceContentMode.ActionRunsList) {
      $selectedActionDefinitionId = null;
    }
    if (options?.runId !== undefined) {
      $selectedActionRunId = options.runId ?? null;
    }

    // Sync sidebar tab with content mode
    if (mode === WorkspaceContentMode.File) {
      leftPanelActiveTab = 'files';
    } else {
      leftPanelActiveTab = 'actions';
    }

    // Update URL to reflect current content mode for deep linking
    updateContentModeUrl(mode, options);
  }

  function updateContentModeUrl(
    mode: WorkspaceContentMode,
    options?: { actionId?: number | null; runId?: number | null },
  ) {
    const baseUrl = getWorkspacesUrl(base, $workspaceId);
    const params = new URLSearchParams();

    if (mode === WorkspaceContentMode.ActionRunDetail && options?.runId != null) {
      params.set(SearchParameters.ACTION_RUN_ID, String(options.runId));
      if ($selectedActionDefinitionId != null) {
        params.set(SearchParameters.ACTION_ID, String($selectedActionDefinitionId));
      }
    } else if (mode === WorkspaceContentMode.ActionDetail && $selectedActionDefinitionId != null) {
      params.set(SearchParameters.ACTION_ID, String($selectedActionDefinitionId));
    } else if (mode === WorkspaceContentMode.ActionRunsList) {
      params.set(SearchParameters.SIDEBAR_TAB, 'actions');
    } else if (mode === WorkspaceContentMode.File && $activeDocumentPath) {
      // Preserve the currently-open file in the URL so a reload (or browser
      // back to this entry) still shows it.
      params.set(SearchParameters.SEQUENCE_ID, $activeDocumentPath);
    }

    const query = params.toString();
    pushUrl(query ? `${baseUrl}?${query}` : baseUrl);
  }

  function onSelectAction(event: CustomEvent<{ id: number }>) {
    switchToContentMode(WorkspaceContentMode.ActionDetail, { actionId: event.detail.id });
  }

  function onSelectAllRuns() {
    switchToContentMode(WorkspaceContentMode.ActionRunsList);
  }

  async function onTabChange(event: CustomEvent<string>) {
    const tab = event.detail;
    if (tab === 'actions') {
      await switchToContentMode(WorkspaceContentMode.ActionRunsList);
    } else if (tab === 'settings' || tab === 'search') {
      leftPanelActiveTab = tab; // no content mode of their own, so just update the active tab
    } else {
      await switchToContentMode(WorkspaceContentMode.File);
    }
    // Ensure panel is open after switching tabs
    sidebarPanelOpen = true;
  }

  function onViewActionRun(event: CustomEvent<{ runId: number }>) {
    switchToContentMode(WorkspaceContentMode.ActionRunDetail, { runId: event.detail.runId });
  }

  function onActionRunBack() {
    // Navigate back to the previous action view. We intentionally use
    // switchToContentMode (which pushes a forward history entry) rather than
    // history.back(). The action-run-detail → action-detail transition is a
    // forward action conceptually, not a reversal of a browser navigation, so
    // pushing keeps the back stack consistent across users who arrived here
    // via a deep link vs. a click.
    if ($selectedActionDefinitionId !== null) {
      switchToContentMode(WorkspaceContentMode.ActionDetail, { actionId: $selectedActionDefinitionId });
    } else {
      switchToContentMode(WorkspaceContentMode.ActionRunsList);
    }
  }

  function handleActionRunResult(runId: number | null) {
    if (runId !== null) {
      userInitiatedActionRunIds.update(ids => new Set(ids).add(runId));
      switchToContentMode(WorkspaceContentMode.ActionRunDetail, { runId });
    }
  }

  async function handleActionRunResultFromEditor(runId: number | null) {
    if (runId === null) {
      return;
    }
    userInitiatedActionRunIds.update(ids => new Set(ids).add(runId));
    const { confirm } = await showRunActionResultsModal(runId);
    if (confirm) {
      switchToContentMode(WorkspaceContentMode.ActionRunDetail, { runId });
    }
  }

  async function onRerunAction(
    event: CustomEvent<{
      actionDefinitionId: number;
      parameters: ArgumentsMap;
      revision: number;
      settings: ArgumentsMap;
    }>,
  ) {
    const { actionDefinitionId, parameters, revision, settings } = event.detail;
    const defs = $actionDefinitionsByWorkspace[$workspaceId] || {};
    const actionDef = defs[actionDefinitionId];
    if (actionDef && $workspace) {
      handleActionRunResult(
        await effects.runAction(actionDef, $workspace, workspaceFileList, $user, parameters, revision, true, settings),
      );
    }
  }

  async function onRunActionFromSidebar(event: CustomEvent<ActionDefinition>) {
    const action = event.detail;
    if ($workspace) {
      handleActionRunResult(await effects.runAction(action, $workspace, workspaceFileList, $user));
    }
  }

  async function onRunActionFromDetailView(event: CustomEvent<ActionDefinition>) {
    const action = event.detail;
    if ($workspace) {
      handleActionRunResult(await effects.runAction(action, $workspace, workspaceFileList, $user));
    }
  }

  async function onRunActionOnActiveFile(event: CustomEvent<{ action: ActionDefinition; parameter: string }>) {
    const {
      detail: { action, parameter: primaryParameter },
    } = event;

    // Prompt to save unsaved changes before running action
    if ($activeDocumentIsDirty) {
      if (!(await saveBeforeOperation('running action'))) {
        return;
      }
    }

    let parameters: ArgumentsMap = {};
    const latestParamSchema = action.versions[0]?.parameter_schema ?? {};
    // the event will tell us which of the action's parameter is the primary, to be pre-filled with the file's path
    if (primaryParameter in latestParamSchema) {
      parameters[primaryParameter] = getFileArgumentForPaths(
        latestParamSchema[primaryParameter],
        $activeDocumentPath ? [$activeDocumentPath] : [],
      );
    } else {
      // no primary parameter - show modal anyway, just don't pre-fill parameter
      console.warn(`Invalid parameter ${primaryParameter} in onRunActionOnActiveFile`);
    }

    if ($workspace) {
      handleActionRunResultFromEditor(
        await effects.runAction(action, $workspace, workspaceFileList, $user, parameters),
      );
    }
  }

  async function onRunActionOnRevision(
    event: CustomEvent<{ action: ActionDefinition; parameter: string; revision: WorkspaceFileRevision }>,
  ) {
    const { action, parameter, revision } = event.detail;
    const schema = action.versions[0]?.parameter_schema[parameter];
    if (!$workspace || !$activeDocumentPath || !schema) {
      return;
    }
    // The revision name is a number under the numeric naming convention, but a FileRef's revision is a string
    const fileRef = { path: $activeDocumentPath, revision: String(revision.name) };
    handleActionRunResultFromEditor(
      await effects.runAction(action, $workspace, workspaceFileList, $user, {
        [parameter]: schema.type.endsWith('List') ? [fileRef] : fileRef,
      }),
    );
  }

  async function onRunActionOnFileSelection(event: CustomEvent<WorkspaceNodeRunActionEvent>) {
    const {
      detail: { actionParameterPair, treeNodes },
    } = event;

    // Check if the active file is in the selection and has unsaved changes
    const containsActiveNode = findNodeAffectingPath(treeNodes, $activeDocumentPath);

    if (containsActiveNode && $activeDocumentIsDirty) {
      if (!(await saveBeforeOperation('running action'))) {
        return;
      }
    }

    const treeNodePaths: string[] = treeNodes.map(({ fullPath }) => fullPath);
    const { action, parameter: primaryParameter } = actionParameterPair;

    let parameters: ArgumentsMap = {};
    const latestParamSchema = action.versions[0]?.parameter_schema ?? {};
    // the event will tell us which of the action's parameter is the primary, to be pre-filled with the file's path
    if (primaryParameter in latestParamSchema) {
      parameters[primaryParameter] = getFileArgumentForPaths(latestParamSchema[primaryParameter], treeNodePaths);
    } else {
      // no primary parameter - show modal anyway, just don't pre-fill parameter
      console.warn(`Invalid parameter ${primaryParameter} in onRunActionOnActiveFile`);
    }

    if ($workspace) {
      handleActionRunResultFromEditor(
        await effects.runAction(action, $workspace, workspaceFileList, $user, parameters),
      );
    }
  }

  function onCreatedFileRevision() {
    // Refresh the revision list
    loadRevisions(selectedFilePath);
  }

  function onOpenInNewTab({ detail: treeNodePath }: CustomEvent<string>) {
    window.open(`${base}/workspaces/${$workspaceId}?sequenceId=${encodeURIComponent(treeNodePath)}`, '_blank');
  }

  // `filename` is set when the caller already offered a plain/revision-versioned choice (the sequence
  // editor's download dropdown); callers without one (e.g. the plain text editor) fall back to resolving it.
  async function onDownloadInput(event: CustomEvent<{ filePath: string; filename?: string }>) {
    const { filePath, filename } = event.detail;

    // Check if downloading the active file with unsaved changes
    if (filePath === $activeDocumentPath && $activeDocumentIsDirty) {
      if (!(await saveBeforeOperation('downloading'))) {
        return;
      }
    }

    if ($workspace && $user) {
      const blob = await effects.getWorkspaceFileContentBlob($workspace, filePath, $user);
      if (blob !== null) {
        if (filename) {
          downloadBlob(blob, filename);
        } else {
          const revisionName = await resolveDownloadRevisionName($workspace.id, filePath, $user);
          downloadBlob(blob, getVersionedFileName(filePath || 'download', revisionName));
        }
      }
    }
  }

  // `filename` was already chosen (plain or revision-versioned) in the editor's download dropdown.
  async function onDownloadOutput(event: CustomEvent<{ content: string; filePath: string; filename: string }>) {
    const { content, filePath, filename } = event.detail;

    // Check if downloading output for the active file with unsaved changes
    if (filePath === $activeDocumentPath && $activeDocumentIsDirty) {
      if (!(await saveBeforeOperation('downloading'))) {
        return;
      }
    }

    downloadFileContent(content, filename);
  }

  /** The output must come from the saved source: unsaved edits are saved first (or the save is abandoned). */
  async function onSaveOutput(
    event: CustomEvent<{ filePath: string; formatName: string; input: string; output: string; outputPath: string }>,
  ) {
    const { filePath, formatName, input, output, outputPath } = event.detail;
    if (
      filePath === $activeDocumentPath &&
      $activeDocumentIsDirty &&
      !(await saveBeforeOperation('generating output'))
    ) {
      return;
    }
    if (filePath !== $activeDocumentPath || $activeDocument.originalContent !== input) {
      showFailureToast('The source changed while saving; save the output again');
      return;
    }
    const dictionary = $commandDictionaries.find(d => d.id === $parcel?.command_dictionary_id) ?? null;
    const saved = await effects.saveSequenceOutputToWorkspace(
      $workspaceId,
      { path: filePath, text: input },
      { formatName, path: outputPath, text: output },
      !!workspaceTreeMap[outputPath],
      {
        adaptation: $parcelSequenceAdaptationVersion
          ? { id: $parcelSequenceAdaptationVersion.id, updatedAt: $parcelSequenceAdaptationVersion.updated_at }
          : null,
        dictionary: dictionary
          ? {
              id: dictionary.id,
              mission: dictionary.mission,
              updatedAt: dictionary.updated_at,
              version: dictionary.version,
            }
          : null,
      },
      $user,
    );
    if (saved) {
      await refreshWorkspaceContents();
    }
  }

  function onGlobalKeydown(event: KeyboardEvent) {
    if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'f') {
      event.preventDefault();
      leftPanelActiveTab = 'search';
      sidebarPanelOpen = true;
      tick().then(() => document.querySelector<HTMLInputElement>('input[aria-label="Find in workspace"]')?.focus());
      return;
    }
    if (isSaveEvent(event)) {
      event.preventDefault();
      // Don't save while a modal is open — Ctrl/Cmd+S would stack another save under it.
      if (browser && document.querySelector('#svelte-modal')?.childElementCount) {
        return;
      }
      if (hasEditFilePermission && $activeDocumentIsDirty) {
        saveCurrentFile($activeDocument.currentContent);
      }
    }
  }

  // Console handlers
  function onConsoleToggle(event: CustomEvent<boolean>) {
    isConsoleExpanded = event.detail;
    if (isConsoleExpanded) {
      consolePaneApi?.expand();
    } else {
      consolePaneApi?.collapse();
    }
  }

  function onSelectConsoleTab(event: CustomEvent<{ expand: boolean; tab: string }>) {
    selectedConsoleTab = event.detail.tab as WorkspaceConsoleTab;
    isConsoleExpanded = true;
    consolePaneApi?.expand();
  }

  function onClearConsole() {
    if (selectedConsoleTab === 'logs') {
      clearLogs();
    } else if (selectedConsoleTab === 'adaptation') {
      clearWorkspaceAdaptationMessages();
    }
  }

  function onLintChange(event: CustomEvent<{ diagnostics: LintDiagnostic[]; filePath: string }>) {
    const { diagnostics, filePath } = event.detail;
    setWorkspaceLintErrors(filePath, diagnostics);
  }

  function onAdaptationError(event: CustomEvent<{ error: Error; filePath: string }>) {
    const { error, filePath } = event.detail;
    addWorkspaceAdaptationError({
      cause: error.message,
      message: `Adaptation error while processing "${filePath}"`,
      timestamp: new Date().toISOString(),
      trace: error.stack,
      type: ErrorTypes.WORKSPACE_ADAPTATION_ERROR,
    });
  }

  /**
   * Go to Definition into another workspace file: open it through the usual navigation (unsaved
   * changes prompt, permissions) and hand the language the editor once it holds the file. A later
   * navigation supersedes an earlier one still loading.
   */
  /** Opens a file linked from provenance (artifact ↔ source) with this right-panel tab showing. */
  async function openKeepingPanel(path: string, tab: WorkspaceRightPanelTab) {
    if (path !== $activeDocumentPath) {
      // Resolves null for files without a text editor (artifacts) too, so check what opened.
      await openFileForDefinition(path, false);
      if ($activeDocumentPath !== path) {
        return;
      }
    }
    await tick();
    rightPanelActiveTab = tab;
  }

  async function openFileForDefinition(path: string, recordJump: boolean = true): Promise<EditorView | null> {
    if (!workspaceTreeMap[path]) {
      showFailureToast(`The definition is in ${path}, which is not in this workspace`);
      return null;
    }
    const token = ++definitionNavigationToken;
    const from = { anchor: activeEditorView?.state.selection.main.head ?? 0, path: $activeDocumentPath };
    selectedFilePath = path;
    // ponytail: polls until the file is loaded or the navigation was declined/superseded; an event
    // from maybeNavigate would avoid the 50 ms steps.
    for (const started = Date.now(); Date.now() - started < 20000; ) {
      await new Promise(resolve => setTimeout(resolve, 50));
      if (token !== definitionNavigationToken || selectedFilePath !== path) {
        return null;
      }
      if ($activeDocumentPath === path && !$activeDocumentIsLoading) {
        await tick();
        if (from.path && recordJump) {
          definitionBackStack = [...definitionBackStack.slice(-49), { anchor: from.anchor, path: from.path }];
          pendingCrossFileJumpPath = path;
        }
        return activeEditorView;
      }
    }
    return null;
  }

  function onDefinitionJump(event: CustomEvent<{ anchor: number; filePath: string }>) {
    const { anchor, filePath } = event.detail;
    if (pendingCrossFileJumpPath === filePath) {
      pendingCrossFileJumpPath = null; // recorded when the file was opened
    } else if (filePath) {
      definitionBackStack = [...definitionBackStack.slice(-49), { anchor, path: filePath }];
    }
  }

  async function navigateBack() {
    const entry = definitionBackStack.at(-1);
    if (!entry) {
      return;
    }
    let view: EditorView | null = activeEditorView;
    if (entry.path !== $activeDocumentPath) {
      // Going back is not a new jump to come back from.
      view = await openFileForDefinition(entry.path, false);
      if (!view) {
        return; // the user stayed (unsaved changes) or another navigation won: keep the entry
      }
    }
    // Only now, once there: by identity, as other jumps may have been recorded meanwhile.
    definitionBackStack = definitionBackStack.filter(e => e !== entry);
    view?.dispatch({ scrollIntoView: true, selection: { anchor: Math.min(entry.anchor, view.state.doc.length) } });
    view?.focus();
  }

  /** Find uses of a dictionary name: a text search of the workspace, shown in the Find in workspace panel. */
  function onFindUses(event: CustomEvent<string>) {
    workspaceSearchQuery = event.detail;
    leftPanelActiveTab = 'search';
    sidebarPanelOpen = true;
  }

  /** A "Find in workspace" result: open its file (asking about unsaved edits as any navigation does), then its line. */
  async function onOpenSearchMatch(event: CustomEvent<WorkspaceSearchMatch>) {
    const { column, line, path } = event.detail;
    const view = path === $activeDocumentPath ? activeEditorView : await openFileForDefinition(path, false);
    if (!view) {
      return;
    }
    const target = view.state.doc.line(Math.min(line, view.state.doc.lines));
    view.dispatch({ scrollIntoView: true, selection: { anchor: Math.min(target.from + column - 1, target.to) } });
    view.focus();
  }

  function onGotoLine(event: CustomEvent<{ column: number; line: number }>) {
    const { column, line } = event.detail;
    if (sequenceEditorRef) {
      sequenceEditorRef.gotoLine(line, column);
    }
  }

  onMount(() => {
    lastKnownUrl = window.location.href;

    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if ($activeDocumentIsDirty) {
        event.preventDefault(); // Triggers the native browser confirmation
        event.returnValue = ''; // Required for some older browser compatibility
      }
    };

    // Browser back/forward inside the workspace. SvelteKit's lifecycle hooks don't
    // fire reliably for shallow pushState entries, so we handle these directly.
    // Cross-route popstates (back/forward out of this workspace) are handled by
    // beforeNavigate above — we early-return here to avoid stacking two modals.
    const handlePopstate = () => {
      const newUrl = window.location.href;
      const expectedPathname = `${base}/workspaces/${$workspaceId}`;
      if (new URL(newUrl).pathname !== expectedPathname) {
        return;
      }
      const previousUrl = lastKnownUrl;

      confirmNavigateAway().then(confirmed => {
        if (confirmed) {
          syncStateFromUrl(new URL(newUrl));
          lastKnownUrl = newUrl;
        } else {
          // Roll back the URL change so the user stays on the dirty page.
          window.history.pushState({}, '', previousUrl);
          lastKnownUrl = previousUrl;
        }
      });
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    window.addEventListener('popstate', handlePopstate);

    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      window.removeEventListener('popstate', handlePopstate);
    };
  });

  onMount(async () => {
    if (initialWorkspace) {
      $workspaceId = initialWorkspace.id;
      selectedFilePath = initialUrlState.filePath;
      getWorkspaceContents(initialWorkspace);
    }
    // Wait a tick for paneforge to restore saved sizes from localStorage before showing panels
    await tick();
    panelsReady = true;
  });

  onDestroy(() => {
    resetSequenceAdaptation();
    activeDocument.reset();
    resetWorkspaceErrorStores();
    $workspaceContentMode = WorkspaceContentMode.File;
    $selectedActionDefinitionId = null;
    $selectedActionRunId = null;

    if (refreshInterval !== null) {
      clearInterval(refreshInterval);
    }

    if (loadingSpinnerTimeout !== null) {
      clearTimeout(loadingSpinnerTimeout);
    }
  });
</script>

<svelte:window on:keydown={onGlobalKeydown} />

<PageTitle title="Workspace: {$workspace?.name}" />

<Resizable.PaneGroup direction="vertical" autoSaveId="workspace-console">
  <Resizable.Pane defaultSize={84}>
    <div class="flex h-full" class:invisible={!panelsReady}>
      <!-- Left icon rail (fixed 45px, always visible, outside Resizable) -->
      <WorkspaceLeftIconRail
        bind:activeTab={leftPanelActiveTab}
        bind:panelOpen={sidebarPanelOpen}
        on:tabChange={onTabChange}
      />

      <!-- All resizable panel content -->
      <Resizable.PaneGroup direction="horizontal" autoSaveId="workspace-panels">
        <!-- Left sidebar content (collapses to 0, icon rail is outside) -->
        <Resizable.Pane
          defaultSize={PANEL_DEFAULT_SIZE}
          minSize={PANEL_MIN_SIZE}
          collapsible
          collapsedSize={0}
          onCollapse={() => (sidebarPanelOpen = false)}
          onExpand={() => {
            sidebarPanelOpen = true;
            ensurePaneDefaultSize(leftPaneApi);
          }}
          bind:pane={leftPaneApi}
        >
          <WorkspaceSidebar
            bind:currentBreadcrumbPath={sidebarBreadcrumbPath}
            bind:searchQuery={workspaceSearchQuery}
            bind:selectedFilePath
            activeTab={leftPanelActiveTab}
            actions={allActionsForWorkspace}
            {workspaceTree}
            {isWorkspaceLoading}
            {hasEditWorkspacePermission}
            {hasEditWorkspaceCollaboratorsPermission}
            parcels={$parcels}
            user={$user}
            users={$users}
            usersLoading={$initialUsersLoading}
            workspace={$workspace}
            workspaces={$workspaces}
            on:addCollaborator={onAddCollaborator}
            on:deleteCollaborator={onDeleteCollaborator}
            on:download={onDownloadNodes}
            on:compareRevisions={onCompareRevisions}
            on:compareFiles={onCompareFiles}
            on:deleteNodes={onDeleteNodes}
            on:moveNodes={onMoveNodes}
            on:renameNode={onRenameNode}
            on:newFolder={onNewFolder}
            on:newFile={onNewFile}
            on:importFile={onImportFile}
            on:copyFileLocation={onCopyFileLocation}
            on:copyFullPath={onCopyFullPath}
            on:moveNodesToWorkspace={onMoveNodesToWorkspace}
            on:refreshWorkspace={refreshWorkspaceContents}
            on:updateWorkspaceMetadata={onUpdateWorkspaceMetadata}
            on:runAction={onRunActionOnFileSelection}
            on:runActionFromSidebar={onRunActionFromSidebar}
            on:selectAction={onSelectAction}
            on:selectAllRuns={onSelectAllRuns}
            on:openInNewTab={onOpenInNewTab}
            on:openMatch={onOpenSearchMatch}
          />
        </Resizable.Pane>

        <Resizable.Handle class={resizableHandleClass} />

        <!-- Content area -->
        <Resizable.Pane defaultSize={60} minSize={30} class="z-10">
          {#if $workspaceContentMode === WorkspaceContentMode.ActionDetail && $selectedActionDefinitionId !== null}
            <ActionDetailView
              actionDefinitionId={$selectedActionDefinitionId}
              user={$user}
              workspace={$workspace}
              workspaceFiles={workspaceFileList}
              on:close={() => switchToContentMode(WorkspaceContentMode.ActionRunsList)}
              on:runAction={onRunActionFromDetailView}
              on:viewRun={onViewActionRun}
            />
          {:else if $workspaceContentMode === WorkspaceContentMode.ActionRunDetail && $selectedActionRunId !== null}
            <ActionRunDetailView
              actionRunId={$selectedActionRunId}
              user={$user}
              hasRunPermission={$workspace != null && featurePermissions.actionRun.canCreate($user, $workspace)}
              on:back={onActionRunBack}
              on:rerun={onRerunAction}
              on:viewAction={e =>
                switchToContentMode(WorkspaceContentMode.ActionDetail, { actionId: e.detail.actionId })}
            />
          {:else if $workspaceContentMode === WorkspaceContentMode.ActionRunsList}
            <ActionRunsListView user={$user} on:viewRun={onViewActionRun} />
          {:else}
            {@const isTextOrEmpty =
              $activeDocumentPath === null || isTextFile(workspaceTreeMap[$activeDocumentPath]?.type)}
            <div class="relative grid h-full grid-cols-1 grid-rows-1">
              {#if showLoadingSpinner && isTextOrEmpty}
                <div
                  class="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-background/50"
                >
                  <LoaderCircle size={32} class="animate-spin text-muted-foreground" />
                </div>
              {/if}
              {#if isTextOrEmpty && activeFileIsSequence}
                <div class="flex h-full">
                  <SequenceEditor
                    bind:this={sequenceEditorRef}
                    {phoenixContext}
                    availableActions={availableActionsForActiveFile}
                    buildCount={activeBuildArtifacts.length}
                    fileMetadata={activeFileMetadata}
                    includeActions={hasRunActionPermission}
                    onShowBuilds={() => {
                      rightPanelActiveTab = WorkspaceRightPanelTab.METADATA;
                      rightPanelOpen = true;
                    }}
                    isLoading={$activeDocumentIsLoading}
                    isInputFile={activeFileIsInputSequence}
                    {doesWorkingCopyMatchLatestRevision}
                    onReadOnlyChange={readOnly => onReadOnlyChange(readOnly)}
                    {matchingRevisionName}
                    {preserveAdaptationLog}
                    previewOnly={!hasEditFilePermission}
                    readOnly={isFileReadOnly}
                    {revisionList}
                    sequenceAdaptation={$sequenceAdaptation}
                    sequenceDefinition={$activeDocument.originalContent}
                    sequenceName={$activeDocument.fileName ?? ''}
                    sequenceFilePath={$activeDocumentPath ?? ''}
                    sequenceOutput={selectedSequenceOutput}
                    shouldListenForKeyboardSave={false}
                    showCommandFormBuilder={false}
                    userSequenceEditorColumns="1fr"
                    userSequenceEditorColumnsWithFormBuilder="1fr"
                    navigateBackLabel={definitionBackStack.length
                      ? `Back to ${definitionBackStack[definitionBackStack.length - 1].path.split('/').pop()}`
                      : null}
                    onNavigateBack={navigateBack}
                    on:adaptationError={onAdaptationError}
                    on:definitionJump={onDefinitionJump}
                    on:editorViewChange={e => (activeEditorView = e.detail)}
                    on:lintChange={onLintChange}
                    on:runAction={onRunActionOnActiveFile}
                    on:save={onSaveWorkspaceFile}
                    on:downloadInput={onDownloadInput}
                    on:downloadOutput={onDownloadOutput}
                    on:saveOutput={onSaveOutput}
                    on:sequenceInputUpdate={onWorkspaceInputFileUpdated}
                    on:sequenceOutputUpdate={onWorkspaceOutputFileUpdated}
                  />
                </div>
              {:else if isTextOrEmpty}
                <div class="flex h-full">
                  <TextEditor
                    bind:this={textEditorRef}
                    availableActions={availableActionsForActiveFile}
                    fileMetadata={activeFileMetadata}
                    includeActions={true}
                    isJSON={$activeDocument.type === WorkspaceContentType.Json}
                    isLoading={$activeDocumentIsLoading}
                    {doesWorkingCopyMatchLatestRevision}
                    onReadOnlyChange={readOnly => onReadOnlyChange(readOnly)}
                    {matchingRevisionName}
                    previewOnly={!hasEditFilePermission}
                    readOnly={isFileReadOnly}
                    {revisionList}
                    shouldListenForKeyboardSave={false}
                    textFileName={$activeDocument.fileName ?? ''}
                    textFilePath={$activeDocumentPath ?? ''}
                    textFileContent={$activeDocument.originalContent}
                    on:lintChange={onLintChange}
                    on:runAction={onRunActionOnActiveFile}
                    on:save={onSaveWorkspaceFile}
                    on:download={onDownloadInput}
                    on:textContentUpdated={onWorkspaceInputFileUpdated}
                  />
                </div>
              {:else if $activeDocument.type === WorkspaceContentType.Directory && $activeDocumentPath}
                {@const folderNode = workspaceTreeMap[$activeDocumentPath]}
                {@const folderFiles =
                  (folderNode?.contents || []).filter(node => node.type !== WorkspaceContentType.Directory) ?? []}
                {@const folderSubfolders =
                  (folderNode?.contents || []).filter(node => node.type === WorkspaceContentType.Directory) ?? []}
                <div class="flex w-full flex-col items-center justify-center gap-8 pt-6">
                  <Folder size={70} class="text-muted-foreground" />
                  <p class="st-typography-body max-w-prose text-center text-sm text-muted-foreground">
                    The selected folder
                    <code class="font-bold">
                      {$activeDocumentPath}
                    </code>
                    {#if folderFiles.length === 0 && folderSubfolders.length === 0}
                      is empty.
                    {:else}
                      contains{folderFiles.length ? ` ${folderFiles.length} file${pluralize(folderFiles.length)}` : ''}
                      {`${folderFiles.length && folderSubfolders.length ? ' and' : ''}`}
                      {folderSubfolders.length
                        ? ` ${folderSubfolders.length} subfolder${pluralize(folderSubfolders.length)}`
                        : ''}.
                    {/if}
                  </p>
                  <Button variant="secondary" on:click={() => onOpenFolder($activeDocumentPath)}>Open Folder</Button>
                </div>
              {:else if !isTextOrEmpty}
                <div class="flex w-full flex-col items-center justify-center gap-8 pt-6">
                  <TriangleAlert size={70} class="text-muted-foreground" />
                  <p class="st-typography-body max-w-prose text-center text-sm text-muted-foreground">
                    The selected file
                    <code class="font-bold">
                      {$activeDocumentPath}
                    </code>
                    is not displayed in the editor because it is either binary or an unsupported extension.
                  </p>
                  <div>
                    <Button variant="secondary" on:click={() => onDownloadFile($activeDocumentPath)}>Download</Button>
                  </div>
                </div>
              {/if}
            </div>
          {/if}
        </Resizable.Pane>

        {#if $workspaceContentMode === WorkspaceContentMode.File}
          <Resizable.Handle class={resizableHandleClass} />

          <!-- Right panel content (collapses to 0, icon rail is outside) -->
          <Resizable.Pane
            defaultSize={PANEL_DEFAULT_SIZE}
            minSize={PANEL_MIN_SIZE}
            collapsible
            collapsedSize={0}
            onCollapse={() => (rightPanelOpen = false)}
            onExpand={() => {
              rightPanelOpen = true;
              ensurePaneDefaultSize(rightPaneApi);
            }}
            bind:pane={rightPaneApi}
          >
            <WorkspaceRightPanel
              bind:activeTab={rightPanelActiveTab}
              availableActions={availableActionsForActiveFile}
              buildArtifacts={activeBuildArtifacts}
              {fileExists}
              bind:commandTabLabel={rightPanelCommandTabLabel}
              {doesWorkingCopyMatchLatestRevision}
              editorSequenceView={activeEditorView}
              filePath={$activeDocumentPath}
              fileMetadata={activeFileMetadata}
              fileSize={$activeDocumentPath ? (workspaceTreeMap[$activeDocumentPath]?.size ?? null) : null}
              hasEditPermission={hasEditFilePermission}
              {hasCreateRevisionPermission}
              {hasRestoreRevisionPermission}
              {hasRunActionPermission}
              {isRevisionsLoading}
              isSequenceFile={activeFileIsInputSequence}
              {matchingRevisionName}
              {phoenixContext}
              {commandInfoMapper}
              {revisionList}
              savedVersion={$activeDocument.baseEtag}
              unsavedText={$activeDocumentIsDirty ? $activeDocument.currentContent : null}
              on:createdFileRevision={onCreatedFileRevision}
              on:findUses={onFindUses}
              on:openActionRun={e => switchToContentMode(WorkspaceContentMode.ActionRunDetail, { runId: e.detail })}
              on:openActionRuns={() => switchToContentMode(WorkspaceContentMode.ActionRunsList)}
              on:openArtifactHistory={e => openKeepingPanel(e.detail, WorkspaceRightPanelTab.REVISIONS)}
              on:openFile={e =>
                rightPanelActiveTab === WorkspaceRightPanelTab.METADATA
                  ? openKeepingPanel(e.detail, WorkspaceRightPanelTab.METADATA)
                  : openFileForDefinition(e.detail, false)}
              on:runAction={onRunActionOnRevision}
              on:updateUserMetadata={onUpdateUserMetadata}
              reloadWorkingCopy={onRevisionWorkingCopyChanged}
            />
          </Resizable.Pane>
        {/if}
      </Resizable.PaneGroup>

      <!-- Right icon rail (only visible in file mode) -->
      {#if $workspaceContentMode === WorkspaceContentMode.File}
        <WorkspaceRightIconRail
          bind:activeTab={rightPanelActiveTab}
          bind:panelOpen={rightPanelOpen}
          commandTabLabel={rightPanelCommandTabLabel}
          isSequenceFile={activeFileIsInputSequence}
        />
      {/if}
    </div>
  </Resizable.Pane>

  <Resizable.Handle class={resizableHandleClass} />

  <Resizable.Pane
    defaultSize={!isConsoleExpanded ? 0 : 24}
    minSize={16}
    collapsible
    collapsedSize={0}
    onCollapse={() => (isConsoleExpanded = false)}
    onExpand={() => (isConsoleExpanded = true)}
    bind:pane={consolePaneApi}
    class="h-full min-h-[36px]"
  >
    <div class="h-full min-h-6 overflow-hidden">
      <Console
        expanded={isConsoleExpanded}
        selectedTab={selectedConsoleTab}
        on:toggle={onConsoleToggle}
        on:selectTab={onSelectConsoleTab}
      >
        <svelte:fragment slot="console-actions">
          {#if isConsoleExpanded}
            <Select.Root
              multiple
              typeahead={false}
              selected={logLevels.map(l => ({ label: capitalize(l), value: l }))}
              onSelectedChange={values => {
                if (values) {
                  logLevels = values.map(v => v.value);
                }
              }}
            >
              <Select.Trigger size="xs" class="w-[120px] flex-shrink-0">{logLevelLabel}</Select.Trigger>
              <Select.Content size="xs">
                <Select.Item size="xs" value="info" label="Info">Info</Select.Item>
                <Select.Item size="xs" value="warn" label="Warning">Warning</Select.Item>
                <Select.Item size="xs" value="error" label="Error">Error</Select.Item>
              </Select.Content>
            </Select.Root>
          {/if}
          {#if isConsoleExpanded && selectedConsoleTab === 'adaptation'}
            <div class="mx-1.5 flex items-center gap-1.5 border-l border-r border-border px-2 text-xs">
              <Checkbox
                size="sm"
                name="preserveAdaptationLog"
                id="preserveAdaptationLog"
                bind:checked={preserveAdaptationLog}
              />
              <label class="select-none whitespace-nowrap text-muted-foreground" for="preserveAdaptationLog">
                Preserve logs
              </label>
            </div>
          {/if}
          {#if isConsoleExpanded && (selectedConsoleTab === 'logs' || selectedConsoleTab === 'adaptation')}
            <Button variant="ghost" size="icon" on:click={onClearConsole}>
              <ListX size={16} />
            </Button>
          {/if}
        </svelte:fragment>

        <svelte:fragment slot="console-tabs">
          <div class="flex items-center overflow-x-hidden py-0.5">
            <ConsoleTab value="actions" numberOfErrors={$workspaceActionErrors.length}>Actions</ConsoleTab>
            <ConsoleTab value="adaptation" numberOfErrors={$workspaceAdaptationErrors.length}>Adaptation</ConsoleTab>
            <ConsoleTab value="linting" numberOfErrors={$workspaceLintErrors.filter(e => e.level === 'error').length}>
              Linting
            </ConsoleTab>
            <div
              class="pointer-events-none mx-2 flex h-4 w-0 items-center justify-center border-r border-black border-opacity-20 px-0"
            />
            <ConsoleTab value="logs" numberOfErrors={$errorLogs.length}>
              Logs
              <svelte:fragment slot="badge">
                {#if $errorLogs.length}
                  <span class="flex items-center gap-0.5 px-0.5">
                    <TriangleAlert size={13} />
                    {$errorLogs.length}
                  </span>
                {/if}
              </svelte:fragment>
            </ConsoleTab>
          </div>
        </svelte:fragment>

        <ConsoleLogs
          value="actions"
          showTimestamp
          showType={false}
          logs={$workspaceActionRunMessages}
          autoScroll
          emptyStateMessage="No action runs"
        >
          <WorkspaceLogMessage slot="message" let:log {log} on:viewRun={onViewActionRun} />
        </ConsoleLogs>
        <ConsoleLogs
          value="adaptation"
          showTimestamp
          showType={false}
          logs={$workspaceAdaptationMessages}
          {logLevels}
          autoScroll
          emptyStateMessage="No adaptation errors"
        />
        <ConsoleLogs
          value="linting"
          showTimestamp={false}
          showType={false}
          logs={$workspaceLintErrors}
          {logLevels}
          emptyStateMessage="No linting errors"
        >
          <WorkspaceLogMessage slot="message" let:log {log} on:gotoLine={onGotoLine} />
        </ConsoleLogs>
        <ConsoleLogs
          value="logs"
          logs={$allLogs}
          {logLevels}
          emptyStateMessage="No logs"
          noMatchingResultsMessage="No matching logs"
          autoScroll
          showType={false}
        />
      </Console>
    </div>
  </Resizable.Pane>
</Resizable.PaneGroup>
