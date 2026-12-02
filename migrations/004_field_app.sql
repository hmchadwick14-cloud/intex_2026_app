-- PROPOSED: database-team review required. Never applied by app startup.
-- Based on website commit 698241658835b9d861741c533154b5d4b7419b78.
BEGIN;
ALTER TABLE field_entry ALTER COLUMN field_project_id DROP NOT NULL;
ALTER TABLE field_entry ADD COLUMN business_id integer REFERENCES business(business_id);
ALTER TABLE field_entry ADD CONSTRAINT field_entry_subject_check
  CHECK (num_nonnulls(field_project_id, business_id) = 1);
ALTER TABLE field_entry ADD COLUMN task_id integer UNIQUE REFERENCES task(taskid);
ALTER TABLE field_entry ADD COLUMN version integer NOT NULL DEFAULT 1 CHECK (version > 0);
ALTER TABLE field_entry ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE field_entry ADD COLUMN upload_complete boolean NOT NULL DEFAULT true;
-- Trigger also catches review changes made by the existing admin application.
CREATE FUNCTION field_entry_bump_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.version := OLD.version + 1;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER field_entry_version BEFORE UPDATE ON field_entry
  FOR EACH ROW EXECUTE FUNCTION field_entry_bump_version();
ALTER TABLE field_entry_photo ADD COLUMN client_photo_uuid uuid UNIQUE;
ALTER TABLE field_entry_photo ADD COLUMN content_hash char(64);
ALTER TABLE field_entry_photo ADD COLUMN image_data bytea;
ALTER TABLE field_entry_photo ADD COLUMN withdrawn boolean NOT NULL DEFAULT false;
-- Small compressed images in shared PostgreSQL avoid instance-local files.
-- Migrate to private object storage when volume warrants it; storagepath is retained.
ALTER TABLE field_entry_photo_consent ADD COLUMN giver_name varchar(255);
ALTER TABLE field_entry_photo_consent ADD COLUMN guardian boolean NOT NULL DEFAULT false;
ALTER TABLE field_entry_photo_consent ADD COLUMN is_child boolean NOT NULL DEFAULT false;
ALTER TABLE field_entry_photo_consent ADD COLUMN publication_allowed boolean NOT NULL DEFAULT false;
ALTER TABLE field_entry_photo_consent ADD COLUMN withdrawn boolean NOT NULL DEFAULT false;
ALTER TABLE field_entry_story_consent ADD COLUMN giver_name varchar(255);
ALTER TABLE field_entry_story_consent ADD COLUMN guardian boolean NOT NULL DEFAULT false;
ALTER TABLE field_entry_story_consent ADD COLUMN is_child boolean NOT NULL DEFAULT false;
ALTER TABLE field_entry_story_consent ADD COLUMN publication_allowed boolean NOT NULL DEFAULT false;
ALTER TABLE field_entry_story_consent ADD COLUMN withdrawn boolean NOT NULL DEFAULT false;
CREATE TABLE field_entry_expected_photo (
  entryid integer NOT NULL REFERENCES field_entry(entryid),
  client_photo_uuid uuid NOT NULL,
  metadata jsonb NOT NULL,
  PRIMARY KEY(entryid, client_photo_uuid)
);
-- Immutable operation receipts make lost-response retries safe, including edits.
CREATE TABLE field_sync_operation (
  operation_id uuid PRIMARY KEY,
  actor_id integer NOT NULL REFERENCES staff_user(userid),
  request_hash char(64) NOT NULL,
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Snapshots are historical evidence, not a second mutable source of entry data.
CREATE TABLE field_entry_revision (
  revision_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  entryid integer NOT NULL REFERENCES field_entry(entryid),
  actor_id integer NOT NULL REFERENCES staff_user(userid),
  snapshot jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE field_entry_conflict (
  conflict_id uuid PRIMARY KEY,
  entryid integer NOT NULL REFERENCES field_entry(entryid),
  actor_id integer NOT NULL REFERENCES staff_user(userid),
  mine jsonb NOT NULL,
  theirs jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  resolved_by integer REFERENCES staff_user(userid)
);
CREATE TABLE field_session (
  sid varchar PRIMARY KEY, sess json NOT NULL, expire timestamp(6) NOT NULL
);
CREATE INDEX field_session_expire ON field_session(expire);
CREATE TABLE field_login_attempt (
  bucket_hash char(64) PRIMARY KEY,
  window_start timestamptz NOT NULL,
  attempts integer NOT NULL
);
-- Shared safety gate: the existing admin must not approve incomplete uploads,
-- or republish content whose consent has been withdrawn.
CREATE FUNCTION field_entry_publication_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.reviewstatus = 'approved' AND NOT NEW.upload_complete THEN
    RAISE EXCEPTION 'Finish photo uploads before approving this report';
  END IF;
  IF NEW.is_public THEN
    IF NEW.reviewstatus <> 'approved' OR NOT NEW.upload_complete THEN
      RAISE EXCEPTION 'Only complete approved reports can be public';
    END IF;
        IF NEW.entrytype = 'story' AND NOT EXISTS (
      SELECT 1 FROM field_entry_story_consent WHERE entryid=NEW.entryid
    ) THEN RAISE EXCEPTION 'Story consent is required'; END IF;

    IF EXISTS (
      SELECT 1
      FROM field_entry_photo p
      WHERE p.entryid = NEW.entryid
        AND NOT p.withdrawn
        AND NOT EXISTS (
          SELECT 1
          FROM field_entry_photo_consent c
          WHERE c.photoid = p.photoid
        )
    ) THEN
      RAISE EXCEPTION 'Photo consent is required';
    END IF;
    IF EXISTS (SELECT 1 FROM field_entry_story_consent c WHERE c.entryid=NEW.entryid
      AND (NOT c.consentobtained OR NOT c.publication_allowed OR c.withdrawn OR (c.is_child AND NOT c.guardian)))
      OR EXISTS (SELECT 1 FROM field_entry_photo_consent c JOIN field_entry_photo p USING(photoid)
        WHERE p.entryid=NEW.entryid AND NOT p.withdrawn
        AND (NOT c.consentobtained OR NOT c.publication_allowed OR c.withdrawn OR (c.is_child AND NOT c.guardian))) THEN
      RAISE EXCEPTION 'Public consent is missing or withdrawn';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER field_entry_publication BEFORE INSERT OR UPDATE ON field_entry
  FOR EACH ROW EXECUTE FUNCTION field_entry_publication_guard();
COMMIT;
