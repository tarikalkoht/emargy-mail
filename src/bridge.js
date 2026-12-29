/**
 * Bridge between the React UI and Tauri 2.
 *
 * When running inside Electron, preload.cjs already provides `window.emargy`.
 * When running inside Tauri 2, this module populates the exact same `window.emargy`
 * surface synchronously on startup before any UI component reads it.
 */
import { invoke as tauriInvoke } from '@tauri-apps/api/core';
import { listen as tauriListen } from '@tauri-apps/api/event';

function printHtmlInFrame(html) {
  return new Promise((resolve) => {
    const frame = document.createElement('iframe');
    frame.style.position = 'fixed';
    frame.style.width = '0';
    frame.style.height = '0';
    frame.style.border = '0';
    frame.style.opacity = '0';
    frame.setAttribute('aria-hidden', 'true');
    const cleanup = () => { try { frame.remove(); } catch { /* already gone */ } resolve(true); };
    frame.onload = () => {
      try {
        frame.contentWindow?.focus();
        frame.contentWindow?.print();
      } catch {
        // Ignore print dialog cancellation
      }
      setTimeout(cleanup, 1000);
    };
    frame.srcdoc = String(html || '');
    document.body.appendChild(frame);
  });
}

if (typeof window !== 'undefined' && !window.emargy && window.__TAURI_INTERNALS__) {
  const call = (channel) => (...args) => tauriInvoke('rpc', { channel, args });

  const subscribe = (channel) => (callback) => {
    let active = true;
    let unlisten = null;
    tauriListen(channel, (event) => {
      if (active) callback(event.payload);
    }).then((fn) => {
      if (active) unlisten = fn;
      else fn();
    }).catch(() => {});
    return () => {
      active = false;
      if (unlisten) unlisten();
    };
  };

  window.emargy = {
    getState: call('state:get'),
    setLanguage: call('settings:language'),
    updateSettings: call('settings:update'),
    aiStatus: call('ai:status'),
    aiConfig: call('ai:configGet'),
    saveAiConfig: call('ai:configSave'),
    aiRun: call('ai:run'),
    aiCancel: call('ai:cancel'),
    copyText: call('clipboard:write'),
    sceneImage: call('scene:get'),
    setSceneImage: call('scene:set'),
    setBadge: call('badge:set'),
    openHelp: call('help:open'),
    importanceStatus: call('importance:status'),
    runImportance: call('importance:run'),
    updateStatus: call('update:status'),
    checkForUpdate: call('update:check'),
    installUpdate: call('update:install'),
    createProject: call('project:create'),
    updateProject: call('project:update'),
    deleteProject: call('project:delete'),
    detectServers: call('account:detect'),
    addAccount: call('account:add'),
    updateAccount: call('account:update'),
    deleteAccount: call('account:delete'),
    reorderAccounts: call('account:reorder'),
    reorderProjects: call('project:reorder'),
    storage: call('storage:get'),
    freeSpace: call('storage:free'),
    sendNow: call('send:now'),
    unsubscribe: call('message:unsubscribe'),
    printMessage: (html) => printHtmlInFrame(html),
    snooze: call('snooze:set'),
    remindIfNoReply: call('reminder:followup'),
    postponeReminder: call('reminder:postpone'),
    dismissReminder: call('reminder:dismiss'),
    addMicrosoftAccount: call('account:microsoft'),
    renewMicrosoft: call('account:microsoftRenew'),
    microsoftAvailable: call('microsoft:available'),
    syncAccount: call('account:sync'),
    syncFolder: call('folder:sync'),
    syncAll: call('sync:all'),
    listMessages: call('messages:list'),
    openThread: call('thread:open'),
    threadIds: call('thread:ids'),
    markRead: call('messages:read'),
    markAllRead: call('messages:allRead'),
    loadOlder: call('messages:older'),
    searchServer: call('messages:searchServer'),
    setFlagged: call('messages:flag'),
    archive: call('messages:archive'),
    trash: call('messages:trash'),
    moveTo: call('messages:move'),
    markNotSpam: call('messages:notSpam'),
    markSpam: call('messages:spam'),
    setCategory: call('messages:category'),
    appInfo: call('app:info'),
    setWindowTheme: call('window:theme'),
    quitApp: call('app:quit'),
    trustImages: call('images:trust'),
    searchContacts: call('contacts:search'),
    listContacts: call('contacts:list'),
    saveContact: call('contacts:save'),
    deleteContact: call('contacts:delete'),
    importContacts: call('contacts:import'),
    exportContacts: call('contacts:export'),
    parseContactsFile: call('contacts:parseFile'),
    sendBulk: call('bulk:send'),
    forwardAttachments: call('attachments:forward'),
    saveSignature: call('signature:save'),
    deleteSignature: call('signature:delete'),
    saveTemplate: call('template:save'),
    deleteTemplate: call('template:delete'),
    saveRule: call('rule:save'),
    deleteRule: call('rule:delete'),
    applyRules: call('rule:apply'),
    respondInvite: call('invite:respond'),
    exportBackup: call('backup:export'),
    importBackup: call('backup:import'),
    mcpStatus: call('mcp:status'),
    mcpRotateToken: call('mcp:rotateToken'),
    phonesStatus: call('phones:status'),
    pairPhone: call('phones:pair'),
    confirmPhone: call('phones:confirm'),
    cancelPairing: call('phones:cancel'),
    unlinkPhone: call('phones:unlink'),
    openExternalUrl: call('link:open'),
    saveDraft: call('draft:save'),
    getDraft: call('draft:get'),
    deleteDraft: call('draft:delete'),
    send: call('draft:send'),
    undoSend: call('send:undo'),
    retryOutbox: call('outbox:retry'),
    removeOutbox: call('outbox:remove'),
    listAudit: call('audit:list'),
    saveAttachment: call('attachment:save'),
    saveMessage: call('message:save'),
    previewAttachment: call('attachment:preview'),
    pickFiles: call('compose:pickFiles'),
    pickImage: call('compose:pickImage'),
    onComposeNew: subscribe('compose:new'),
    onOpenUpdate: subscribe('open:update'),
    onSyncStatus: subscribe('sync:status'),
    onMailChanged: subscribe('mail:changed'),
    onPhonesChanged: subscribe('phones:changed'),
    onOutboxChanged: subscribe('outbox:changed'),
    onUpdateStatus: subscribe('update:status'),
    onOpenMessage: subscribe('open:message'),
    onOpenScope: subscribe('open:scope'),
    onOpenView: subscribe('open:view'),
  };
}
