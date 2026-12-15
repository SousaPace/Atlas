/** BR-45: days a load stays in the trash before it is purged for good. */
export const TRASH_RETENTION_DAYS = 7;

export function purgeDateOf(trashedAt: Date): Date {
  return new Date(trashedAt.getTime() + TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000);
}
