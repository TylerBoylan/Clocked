export function backupToRecords(backup: unknown): { records: Array<{
  collection: string;
  id: string;
  body: Record<string, unknown>;
  updatedAt: string;
  deleted: boolean;
}> } | null;
