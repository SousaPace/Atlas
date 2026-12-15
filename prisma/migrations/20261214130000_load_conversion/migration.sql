-- BR-46 (2026-12-14): at the machining step a base part (e.g. 201-00724-001) is converted into
-- its variants (-M1, -M2…). Each variant is a new load linked to the base load by genealogy.
ALTER TYPE "LineageKind" ADD VALUE 'CONVERSION';
