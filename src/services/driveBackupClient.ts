import {
  DRIVE_BACKUP_FILE_PREFIX,
  DRIVE_BACKUP_MAX_KEEP,
  buildDriveBackupFileName,
  sanitizeBackupForDrive,
  selectDriveBackupsToPrune,
} from '../lib/driveBackup';
import type { CadenceBackupPayload, DriveBackupFileMeta } from '../types/cadence';

const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';

export class DriveBackupError extends Error {
  status: number;
  constructor(message: string, status = 500) {
    super(message);
    this.name = 'DriveBackupError';
    this.status = status;
  }
}

async function driveFetch(token: string, url: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.headers ?? {}),
    },
  });
  if (res.status === 401 || res.status === 403) {
    throw new DriveBackupError(
      'Google Drive permission missing or expired. Reconnect Google to grant Drive app-file access.',
      res.status
    );
  }
  if (!res.ok) {
    throw new DriveBackupError(`Google Drive request failed (HTTP ${res.status}).`, res.status);
  }
  return res;
}

/**
 * Lists up to 50 Cadence backup JSON files created by this app (`drive.file` scope only).
 */
export async function listDriveBackups(token: string): Promise<DriveBackupFileMeta[]> {
  const q = encodeURIComponent(
    `name contains '${DRIVE_BACKUP_FILE_PREFIX}' and mimeType='application/json' and trashed=false`
  );
  const fields = encodeURIComponent('files(id,name,createdTime,size)');
  const url = `${DRIVE_API_BASE}/files?q=${q}&orderBy=createdTime%20desc&pageSize=50&fields=${fields}`;
  const res = await driveFetch(token, url);
  const data = (await res.json()) as {
    files?: Array<{ id?: string; name?: string; createdTime?: string; size?: string }>;
  };
  return (data.files ?? [])
    .filter((f): f is { id: string; name: string; createdTime: string; size?: string } =>
      Boolean(f.id && f.name && f.createdTime)
    )
    .map((f) => ({
      fileId: f.id,
      name: f.name,
      createdTime: f.createdTime,
      ...(f.size ? { sizeBytes: Number(f.size) } : {}),
    }));
}

/**
 * Uploads a sanitized Cadence JSON backup to Google Drive (`drive.file` scope)
 * and prunes backups beyond the newest 14.
 */
export async function uploadDriveBackup(
  token: string,
  payload: CadenceBackupPayload,
  opts: { includeWhiteboardImages?: boolean; now?: Date } = {}
): Promise<{
  uploaded: DriveBackupFileMeta;
  allBackups: DriveBackupFileMeta[];
  prunedCount: number;
}> {
  const now = opts.now ?? new Date();
  const sanitized = sanitizeBackupForDrive(payload, {
    includeWhiteboardImages: opts.includeWhiteboardImages,
  });
  const fileName = buildDriveBackupFileName(now);
  const metadata = {
    name: fileName,
    mimeType: 'application/json',
    appProperties: { app: 'cadence-backup', schemaVersion: String(sanitized.schemaVersion) },
  };
  const boundary = `cadence_boundary_${Date.now().toString(36)}`;
  const body = [
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    JSON.stringify(metadata),
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    JSON.stringify(sanitized),
    `--${boundary}--`,
  ].join('\r\n');

  const res = await driveFetch(
    token,
    `${DRIVE_UPLOAD_BASE}/files?uploadType=multipart&fields=id,name,createdTime,size`,
    {
      method: 'POST',
      headers: {
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body,
    }
  );
  const created = (await res.json()) as {
    id: string;
    name: string;
    createdTime?: string;
    size?: string;
  };
  const uploaded: DriveBackupFileMeta = {
    fileId: created.id,
    name: created.name || fileName,
    createdTime: created.createdTime || now.toISOString(),
    ...(created.size ? { sizeBytes: Number(created.size) } : {}),
  };

  // List & prune anything beyond the last 14 backups
  const existing = await listDriveBackups(token);
  const mergedList = [
    uploaded,
    ...existing.filter((f) => f.fileId !== uploaded.fileId),
  ];
  const toPrune = selectDriveBackupsToPrune(mergedList, DRIVE_BACKUP_MAX_KEEP);
  let prunedCount = 0;
  for (const old of toPrune) {
    try {
      await driveFetch(token, `${DRIVE_API_BASE}/files/${encodeURIComponent(old.fileId)}`, {
        method: 'DELETE',
      });
      prunedCount += 1;
    } catch {
      // Best-effort pruning; never fail the successful upload
    }
  }
  const prunedIds = new Set(toPrune.map((p) => p.fileId));
  const kept = mergedList.filter((f) => !prunedIds.has(f.fileId)).slice(0, DRIVE_BACKUP_MAX_KEEP);
  return { uploaded, allBackups: kept, prunedCount };
}

/**
 * Downloads a Cadence backup JSON file by Drive fileId (`drive.file` scope).
 */
export async function downloadDriveBackup(
  token: string,
  fileId: string
): Promise<CadenceBackupPayload> {
  const res = await driveFetch(
    token,
    `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?alt=media`
  );
  return (await res.json()) as CadenceBackupPayload;
}
