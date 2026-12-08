-- Read-only administrator: sees every admin screen and export, performs no action
-- (docs/DESIGN.md §13). Authorization lives in src/domain/permissions.ts.
ALTER TYPE "Role" ADD VALUE 'ADMIN_READONLY' AFTER 'ADMIN';
