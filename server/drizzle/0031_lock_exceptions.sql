CREATE TABLE "lock_exceptions" (
  "key" text PRIMARY KEY NOT NULL,
  "reason" text NOT NULL,
  "expires" timestamp with time zone NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
