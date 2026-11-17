import type { DatabaseSync } from 'node:sqlite';

export class DesktopTaskDefinitionRevisionError extends Error {
  readonly code = 'task_not_found';
  readonly status = 404;
  constructor() { super('Task not found in this local office.'); this.name = 'DesktopTaskDefinitionRevisionError'; }
}

/** Local execution fence. Runtime status updates never restore or advance consent. */
export function createDesktopTaskDefinitionRevisions({ sqlite, ownerId }: { sqlite: DatabaseSync; ownerId: string }) {
  if (!ownerId || ownerId.length > 255) throw new Error('A local task-definition owner is required.');
  sqlite.exec('SAVEPOINT desktop_task_definition_revision_setup');
  try {
    sqlite.exec(`
      CREATE TABLE IF NOT EXISTS desktop_project_definition_revisions (
        project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        owner_id TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 0 CHECK(revision BETWEEN 0 AND 9007199254740991)
      );
      CREATE TRIGGER IF NOT EXISTS desktop_project_definition_revision_insert
        AFTER INSERT ON projects BEGIN
          INSERT INTO desktop_project_definition_revisions(project_id,owner_id,revision)
          VALUES(NEW.id,NEW.owner_id,0);
        END;
      CREATE TRIGGER IF NOT EXISTS desktop_project_definition_revision_update
        AFTER UPDATE OF goal ON projects WHEN OLD.goal IS NOT NEW.goal BEGIN
          INSERT INTO desktop_project_definition_revisions(project_id,owner_id,revision)
          VALUES(NEW.id,NEW.owner_id,1)
          ON CONFLICT(project_id) DO UPDATE SET revision=desktop_project_definition_revisions.revision+1;
        END;
      CREATE TRIGGER IF NOT EXISTS desktop_project_definition_revision_delete
        AFTER DELETE ON projects BEGIN
          DELETE FROM desktop_project_definition_revisions WHERE project_id=OLD.id;
        END;
      INSERT OR IGNORE INTO desktop_project_definition_revisions(project_id,owner_id,revision)
        SELECT id,owner_id,0 FROM projects;
      CREATE TABLE IF NOT EXISTS desktop_task_definition_revisions (
        task_id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 0 CHECK(revision BETWEEN 0 AND 9007199254740991),
        FOREIGN KEY(project_id,task_id) REFERENCES tasks(project_id,id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS desktop_task_definition_revisions_owner_project
        ON desktop_task_definition_revisions(owner_id,project_id);
      CREATE TRIGGER IF NOT EXISTS desktop_task_definition_revision_insert
        AFTER INSERT ON tasks BEGIN
          INSERT INTO desktop_task_definition_revisions(task_id,project_id,owner_id,revision)
          SELECT NEW.id,NEW.project_id,p.owner_id,0 FROM projects p WHERE p.id=NEW.project_id;
        END;
      CREATE TRIGGER IF NOT EXISTS desktop_task_definition_revision_update
        AFTER UPDATE OF title,description,worker_id,requires_approval ON tasks
        WHEN OLD.title IS NOT NEW.title OR OLD.description IS NOT NEW.description
          OR OLD.worker_id IS NOT NEW.worker_id OR OLD.requires_approval IS NOT NEW.requires_approval
        BEGIN
          INSERT INTO desktop_task_definition_revisions(task_id,project_id,owner_id,revision)
          SELECT NEW.id,NEW.project_id,p.owner_id,1 FROM projects p WHERE p.id=NEW.project_id
          ON CONFLICT(task_id) DO UPDATE SET revision=desktop_task_definition_revisions.revision+1;
        END;
      CREATE TRIGGER IF NOT EXISTS desktop_task_definition_revision_delete
        AFTER DELETE ON tasks BEGIN
          DELETE FROM desktop_task_definition_revisions WHERE task_id=OLD.id AND project_id=OLD.project_id;
        END;
      INSERT OR IGNORE INTO desktop_task_definition_revisions(task_id,project_id,owner_id,revision)
        SELECT t.id,t.project_id,p.owner_id,0 FROM tasks t JOIN projects p ON p.id=t.project_id;
    `);
    sqlite.exec('RELEASE desktop_task_definition_revision_setup');
  } catch (error) {
    sqlite.exec('ROLLBACK TO desktop_task_definition_revision_setup; RELEASE desktop_task_definition_revision_setup');
    throw error;
  }
  return {
    getProject(projectId: string): number {
      const row = sqlite.prepare(`SELECT d.revision FROM desktop_project_definition_revisions d
        JOIN projects p ON p.id=d.project_id AND p.owner_id=d.owner_id
        WHERE d.project_id=? AND d.owner_id=?`).get(projectId, ownerId);
      if (!row) throw new DesktopTaskDefinitionRevisionError();
      const revision = Number(row.revision);
      if (!Number.isSafeInteger(revision) || revision < 0) throw new Error('The local project-definition revision is invalid.');
      return revision;
    },
    get(projectId: string, taskId: string): number {
      const row = sqlite.prepare(`SELECT d.revision FROM desktop_task_definition_revisions d
        JOIN tasks t ON t.id=d.task_id AND t.project_id=d.project_id
        JOIN projects p ON p.id=t.project_id AND p.owner_id=d.owner_id
        WHERE d.project_id=? AND d.task_id=? AND d.owner_id=?`).get(projectId, taskId, ownerId);
      if (!row) throw new DesktopTaskDefinitionRevisionError();
      const revision = Number(row.revision);
      if (!Number.isSafeInteger(revision) || revision < 0) throw new Error('The local task-definition revision is invalid.');
      return revision;
    },
  };
}
