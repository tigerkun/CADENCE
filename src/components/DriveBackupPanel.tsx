import React, { useRef, useState } from 'react';
import { Cloud, CloudUpload, Download, FileJson, RefreshCw, RotateCcw, ShieldCheck, Upload } from 'lucide-react';
import {
  DRIVE_BACKUP_MAX_KEEP,
  buildDriveBackupFileName,
  buildDriveRestorePreview,
  sanitizeBackupForDrive,
  type DriveRestorePreview,
  type DriveRestoreStrategy,
} from '../lib/driveBackup';
import { getLoadedAccessToken } from '../services/firebaseLoader';
import { useCadence } from '../services/store';
import type { CadenceBackupPayload } from '../types/cadence';

function formatShortTime(iso?: string): string {
  if (!iso) return 'Never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export default function DriveBackupPanel() {
  const {
    user,
    hasGoogleToken,
    driveBackupMeta,
    updateDriveBackupMeta,
    runDriveBackupNow,
    exportJsonBackup,
    importJsonBackup,
    signInWithGoogle,
    showToast,
  } = useCadence();

  const [isBackingUp, setIsBackingUp] = useState(false);
  const [isRefreshingList, setIsRefreshingList] = useState(false);
  const [loadingFileId, setLoadingFileId] = useState<string | null>(null);
  const [pendingRestorePayload, setPendingRestorePayload] = useState<CadenceBackupPayload | null>(null);
  const [pendingRestoreLabel, setPendingRestoreLabel] = useState<string>('');
  const [restorePreview, setRestorePreview] = useState<DriveRestorePreview | null>(null);
  const [restoreStrategy, setRestoreStrategy] = useState<DriveRestoreStrategy>('keep_newer');
  const [isRestoring, setIsRestoring] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleBackupNow = async () => {
    setErrorMsg(null);
    setIsBackingUp(true);
    try {
      const res = await runDriveBackupNow();
      if (!res.ok && res.error) {
        setErrorMsg(res.error);
      }
    } finally {
      setIsBackingUp(false);
    }
  };

  const handleRefreshDriveList = async () => {
    setErrorMsg(null);
    const token = getLoadedAccessToken();
    if (!token) {
      setErrorMsg('Connect Google to list backups stored in Google Drive (drive.file scope).');
      return;
    }
    setIsRefreshingList(true);
    try {
      const { listDriveBackups } = await import('../services/driveBackupClient');
      const files = await listDriveBackups(token);
      await updateDriveBackupMeta({
        recentBackups: files.slice(0, DRIVE_BACKUP_MAX_KEEP),
      });
      showToast(`Found ${files.length} Drive backup${files.length === 1 ? '' : 's'}.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not list Drive backups.');
    } finally {
      setIsRefreshingList(false);
    }
  };

  const openPreviewForPayload = (raw: unknown, label: string) => {
    const current = exportJsonBackup({ includeWhiteboardImages: true });
    const preview = buildDriveRestorePreview(current, raw);
    setRestorePreview(preview);
    setPendingRestoreLabel(label);
    if (preview.valid) {
      setPendingRestorePayload(raw as CadenceBackupPayload);
      setErrorMsg(null);
    } else {
      setPendingRestorePayload(null);
      setErrorMsg(preview.error || 'Invalid backup file.');
    }
  };

  const handlePreviewDriveFile = async (fileId: string, name: string) => {
    setErrorMsg(null);
    const token = getLoadedAccessToken();
    if (!token) {
      setErrorMsg('Reconnect Google to download this backup from Drive.');
      return;
    }
    setLoadingFileId(fileId);
    try {
      const { downloadDriveBackup } = await import('../services/driveBackupClient');
      const payload = await downloadDriveBackup(token, fileId);
      openPreviewForPayload(payload, name);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load backup from Drive.');
    } finally {
      setLoadingFileId(null);
    }
  };

  const handleLocalFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || '{}'));
        openPreviewForPayload(parsed, file.name);
      } catch {
        setErrorMsg('Selected file is not valid JSON.');
      }
    };
    reader.readAsText(file);
  };

  const handleDownloadLocalJson = () => {
    const raw = exportJsonBackup({
      includeWhiteboardImages: driveBackupMeta.includeWhiteboardImagesInBackup,
    });
    const sanitized = sanitizeBackupForDrive(raw, {
      includeWhiteboardImages: driveBackupMeta.includeWhiteboardImagesInBackup,
    });
    const blob = new Blob([JSON.stringify(sanitized, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = buildDriveBackupFileName();
    a.click();
    URL.revokeObjectURL(url);
    showToast('Downloaded local JSON backup (no tokens or secrets).');
  };

  const handleConfirmRestore = async () => {
    if (!pendingRestorePayload) return;
    setIsRestoring(true);
    try {
      const res = await importJsonBackup(pendingRestorePayload, restoreStrategy);
      if (res.ok) {
        setPendingRestorePayload(null);
        setRestorePreview(null);
        setPendingRestoreLabel('');
      } else if (res.error) {
        setErrorMsg(res.error);
      }
    } finally {
      setIsRestoring(false);
    }
  };

  return (
    <section
      data-testid="drive-backup-panel"
      className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] p-4 sm:p-5 space-y-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="font-display font-bold text-sm flex items-center gap-2">
            <Cloud className="w-4 h-4 cadence-accent-text shrink-0" />
            <span>Google Drive Backup</span>
          </h3>
          <p className="text-xs text-[#6B7280] dark:text-[#94A3B8] mt-1">
            Uses <span className="font-mono">drive.file</span> (app-created files only). Keeps last {DRIVE_BACKUP_MAX_KEEP} JSON backups with schemaVersion and zero secrets/tokens.
          </p>
        </div>
        <span className="text-[11px] font-medium px-2.5 py-1 rounded-lg bg-[#F6F7FA] dark:bg-[#1E222E] text-[#4B5563] dark:text-[#CBD5E1]">
          Last: {formatShortTime(driveBackupMeta.lastBackupAtUtc)}
        </span>
      </div>

      <div className="space-y-2.5">
        <label className="flex items-start gap-3 min-h-[44px] py-1 cursor-pointer">
          <input
            type="checkbox"
            checked={driveBackupMeta.autoBackupEnabled}
            onChange={(e) => void updateDriveBackupMeta({ autoBackupEnabled: e.target.checked })}
            className="mt-1 h-4 w-4 rounded"
          />
          <span className="text-xs leading-relaxed">
            <span className="font-medium block">Auto-backup on app open (if &gt; 24h old)</span>
            <span className="text-[#6B7280] dark:text-[#94A3B8]">
              Quietly saves a new JSON snapshot to Drive when signed in and connected.
            </span>
          </span>
        </label>

        <label className="flex items-start gap-3 min-h-[44px] py-1 cursor-pointer">
          <input
            type="checkbox"
            data-testid="drive-include-images-toggle"
            checked={driveBackupMeta.includeWhiteboardImagesInBackup}
            onChange={(e) =>
              void updateDriveBackupMeta({ includeWhiteboardImagesInBackup: e.target.checked })
            }
            className="mt-1 h-4 w-4 rounded"
          />
          <span className="text-xs leading-relaxed">
            <span className="font-medium block">Include whiteboard photos in backups</span>
            <span className="text-[#6B7280] dark:text-[#94A3B8]">
              Off by default so backups stay tiny (metadata &amp; extracted text are always included).
            </span>
          </span>
        </label>
      </div>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          data-testid="drive-backup-now-btn"
          disabled={isBackingUp}
          onClick={() => void handleBackupNow()}
          className="min-h-[44px] px-4 rounded-xl cadence-accent-bg text-xs font-semibold inline-flex items-center gap-2 disabled:opacity-60"
        >
          <CloudUpload className="w-4 h-4 shrink-0" />
          <span>{isBackingUp ? 'Backing up…' : 'Back up now'}</span>
        </button>

        <button
          type="button"
          data-testid="drive-local-download-btn"
          onClick={handleDownloadLocalJson}
          className="min-h-[44px] px-3.5 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] text-xs font-medium inline-flex items-center gap-2 hover:bg-[#F6F7FA] dark:hover:bg-[#1E222E]"
        >
          <Download className="w-4 h-4 shrink-0" />
          <span>Download local JSON</span>
        </button>

        <button
          type="button"
          data-testid="drive-local-restore-btn"
          onClick={() => fileInputRef.current?.click()}
          className="min-h-[44px] px-3.5 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] text-xs font-medium inline-flex items-center gap-2 hover:bg-[#F6F7FA] dark:hover:bg-[#1E222E]"
        >
          <Upload className="w-4 h-4 shrink-0" />
          <span>Preview &amp; restore JSON</span>
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept="application/json,.json"
          data-testid="drive-local-restore-input"
          aria-label="Local backup JSON file"
          onChange={handleLocalFileChange}
          className="hidden"
        />
      </div>

      {(!user || !hasGoogleToken) && (
        <div className="rounded-xl bg-[#F6F7FA] dark:bg-[#1E222E] p-3 text-xs flex flex-wrap items-center justify-between gap-2">
          <span className="text-[#4B5563] dark:text-[#CBD5E1]">
            Connect Google to sync backups to Drive. Local JSON download &amp; preview-restore always work offline.
          </span>
          <button
            type="button"
            onClick={() => void signInWithGoogle()}
            className="min-h-[40px] px-3 rounded-lg border border-[#D1D5DB] dark:border-[#334155] font-medium"
          >
            Connect Google
          </button>
        </div>
      )}

      {errorMsg && (
        <p role="alert" className="text-xs text-[#B91C1C] dark:text-[#F87171] bg-[#FEF2F2] dark:bg-[#450A0A]/40 rounded-xl px-3 py-2">
          {errorMsg}
        </p>
      )}

      {/* Drive Backup History */}
      <div className="space-y-2 pt-1 border-t border-[#E4E7EF] dark:border-[#262B38]">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold">Recent Drive backups ({driveBackupMeta.recentBackups.length}/{DRIVE_BACKUP_MAX_KEEP})</span>
          <button
            type="button"
            disabled={isRefreshingList || !hasGoogleToken}
            onClick={() => void handleRefreshDriveList()}
            className="min-h-[40px] px-2.5 rounded-lg text-xs font-medium text-[#4B5563] dark:text-[#CBD5E1] hover:bg-[#F6F7FA] dark:hover:bg-[#1E222E] inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isRefreshingList ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>

        {driveBackupMeta.recentBackups.length === 0 ? (
          <p className="text-xs text-[#6B7280] dark:text-[#94A3B8]">
            No Drive snapshots recorded yet. Tap &ldquo;Back up now&rdquo; after connecting Google, or use Download local JSON anytime.
          </p>
        ) : (
          <ul className="space-y-1.5">
            {driveBackupMeta.recentBackups.map((item) => (
              <li
                key={item.fileId}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#F6F7FA] dark:bg-[#1E222E] px-3 py-2 text-xs"
              >
                <div className="min-w-0 flex-1">
                  <div className="font-mono text-[11px] truncate">{item.name}</div>
                  <div className="text-[11px] text-[#6B7280] dark:text-[#94A3B8]">
                    {formatShortTime(item.createdTime)}
                    {item.sizeBytes ? ` · ${formatSize(item.sizeBytes)}` : ''}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={loadingFileId === item.fileId}
                  onClick={() => void handlePreviewDriveFile(item.fileId, item.name)}
                  className="min-h-[40px] px-3 rounded-lg border border-[#D1D5DB] dark:border-[#334155] text-xs font-medium inline-flex items-center gap-1.5 shrink-0"
                >
                  <FileJson className="w-3.5 h-3.5" />
                  <span>{loadingFileId === item.fileId ? 'Loading…' : 'Preview'}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Preview-First Restore Confirmation Panel */}
      {restorePreview && restorePreview.valid && pendingRestorePayload && (
        <div
          data-testid="drive-restore-preview"
          className="rounded-2xl border-2 border-[#1D4ED8] dark:border-[#60A5FA] bg-[#EFF6FF]/60 dark:bg-[#1E293B]/70 p-4 space-y-3"
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <h4 className="font-display font-bold text-xs flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 cadence-accent-text" />
                <span>Restore Preview — {pendingRestoreLabel}</span>
              </h4>
              <p className="text-[11px] text-[#4B5563] dark:text-[#CBD5E1] mt-0.5">
                Schema v{restorePreview.schemaVersion} · Exported {formatShortTime(restorePreview.exportedAtUtc)} · {restorePreview.totalIncomingItems} items
              </p>
            </div>
          </div>

          <div className="max-h-48 overflow-y-auto rounded-xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] divide-y divide-[#E4E7EF] dark:divide-[#262B38] text-[11px]">
            {restorePreview.collections.map((c) => (
              <div key={c.collection} className="px-3 py-1.5 flex items-center justify-between gap-2">
                <span className="font-medium truncate">{c.label}</span>
                <span className="font-mono text-[#4B5563] dark:text-[#CBD5E1] shrink-0">
                  {c.currentCount} → {c.incomingCount} (+{c.willAdd} new, {c.willUpdateNewer} newer)
                </span>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <button
              type="button"
              data-testid="restore-strategy-keep-newer"
              onClick={() => setRestoreStrategy('keep_newer')}
              className={`min-h-[44px] px-3 py-2 rounded-xl border text-left text-xs transition-colors ${
                restoreStrategy === 'keep_newer'
                  ? 'border-[#1D4ED8] dark:border-[#60A5FA] bg-white dark:bg-[#161922] font-semibold'
                  : 'border-[#E4E7EF] dark:border-[#262B38] opacity-80'
              }`}
            >
              <div>Keep newer (merge by ID)</div>
              <div className="text-[11px] font-normal text-[#6B7280] dark:text-[#94A3B8]">
                Adds missing records &amp; keeps newest updates.
              </div>
            </button>
            <button
              type="button"
              data-testid="restore-strategy-replace"
              onClick={() => setRestoreStrategy('replace')}
              className={`min-h-[44px] px-3 py-2 rounded-xl border text-left text-xs transition-colors ${
                restoreStrategy === 'replace'
                  ? 'border-[#B91C1C] dark:border-[#F87171] bg-white dark:bg-[#161922] font-semibold'
                  : 'border-[#E4E7EF] dark:border-[#262B38] opacity-80'
              }`}
            >
              <div>Replace all</div>
              <div className="text-[11px] font-normal text-[#6B7280] dark:text-[#94A3B8]">
                Overwrites current collections with backup file.
              </div>
            </button>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              data-testid="confirm-drive-restore-btn"
              disabled={isRestoring}
              onClick={() => void handleConfirmRestore()}
              className="min-h-[44px] px-4 rounded-xl cadence-accent-bg text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>{isRestoring ? 'Restoring…' : 'Confirm Restore'}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setPendingRestorePayload(null);
                setRestorePreview(null);
              }}
              className="min-h-[44px] px-4 rounded-xl border border-[#D1D5DB] dark:border-[#334155] text-xs font-medium"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
