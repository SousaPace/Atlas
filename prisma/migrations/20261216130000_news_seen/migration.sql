-- BR-57 (2026-12-16, owner's decision): "Noticias" for ADMIN/SUPERADMIN. The news are read from
-- the existing load events and audit log (no second source of truth); this only stores up to
-- when each user has read them.
CREATE TABLE "news_seen" (
  "user_id" UUID NOT NULL,
  "seen_until" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "news_seen_pkey" PRIMARY KEY ("user_id")
);
