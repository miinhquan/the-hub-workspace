CREATE TABLE `workspace_sync` (
	`owner` text PRIMARY KEY NOT NULL,
	`revision` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `events_owner_time` ON `events` (`owner`,`at`);--> statement-breakpoint
CREATE INDEX `events_owner_head` ON `events` (`owner`,`record_id`);
--> statement-breakpoint
CREATE TRIGGER records_sync_insert AFTER INSERT ON records
BEGIN
  INSERT INTO workspace_sync(owner, revision) VALUES (NEW.owner, 1)
  ON CONFLICT(owner) DO UPDATE SET revision=revision+1;
END;

--> statement-breakpoint
CREATE TRIGGER records_sync_update AFTER UPDATE ON records
BEGIN
  INSERT INTO workspace_sync(owner, revision) VALUES (NEW.owner, 1)
  ON CONFLICT(owner) DO UPDATE SET revision=revision+1;
  INSERT INTO workspace_sync(owner, revision) SELECT OLD.owner, 1 WHERE OLD.owner<>NEW.owner
  ON CONFLICT(owner) DO UPDATE SET revision=revision+1;
END;

--> statement-breakpoint
CREATE TRIGGER records_sync_delete AFTER DELETE ON records
BEGIN
  INSERT INTO workspace_sync(owner, revision) VALUES (OLD.owner, 1)
  ON CONFLICT(owner) DO UPDATE SET revision=revision+1;
END;

--> statement-breakpoint
CREATE TRIGGER events_sync_insert AFTER INSERT ON events
BEGIN
  INSERT INTO workspace_sync(owner, revision) VALUES (NEW.owner, 1)
  ON CONFLICT(owner) DO UPDATE SET revision=revision+1;
END;

--> statement-breakpoint
CREATE TRIGGER events_sync_update AFTER UPDATE ON events
BEGIN
  INSERT INTO workspace_sync(owner, revision) VALUES (NEW.owner, 1)
  ON CONFLICT(owner) DO UPDATE SET revision=revision+1;
  INSERT INTO workspace_sync(owner, revision) SELECT OLD.owner, 1 WHERE OLD.owner<>NEW.owner
  ON CONFLICT(owner) DO UPDATE SET revision=revision+1;
END;

--> statement-breakpoint
CREATE TRIGGER events_sync_delete AFTER DELETE ON events
BEGIN
  INSERT INTO workspace_sync(owner, revision) VALUES (OLD.owner, 1)
  ON CONFLICT(owner) DO UPDATE SET revision=revision+1;
END;
