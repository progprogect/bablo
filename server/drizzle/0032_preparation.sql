CREATE TABLE "preparation" (
  "id" integer PRIMARY KEY CHECK ("id" = 1),
  "guide" jsonb NOT NULL,
  "draft" jsonb,
  "version" integer NOT NULL DEFAULT 0,
  "revision" integer NOT NULL DEFAULT 0,
  "checked_day" text
);
--> statement-breakpoint
INSERT INTO "preparation" ("id", "guide") VALUES (1, '{"common":[],"days":[[],[],[],[],[],[],[]]}');
--> statement-breakpoint
CREATE TABLE "preparation_images" (
  "id" text PRIMARY KEY,
  "jpeg" text NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now()
);
