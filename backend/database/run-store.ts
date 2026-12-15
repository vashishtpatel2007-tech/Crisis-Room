import { relative } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { TeamRun } from '../../shared/leaderboard-contract';
import type { ClueConfig, ClueResourceConfig } from '../round1/round1.types';

type Row = {
  team_id: string;
  team_name: string;
  solved_clues: number;
  total_clues: number;
  started_at: number | null;
  completed_at: number | null;
};

type ClueRow = {
  id: string;
  order: number;
  title: string;
  questionText: string;
  acceptedAnswers: string;
  resourceFilePath: string | null;
  archiveFilePath: string | null;
  resourcesJson: string | null;
};

export interface StoredClue {
  id: string;
  order: number;
  title: string;
  questionText: string;
  acceptedAnswers: string[];
  resourceFilePath: string | null;
  archiveFilePath: string | null;
  resources: ClueResourceConfig[];
}

export class RunConflict extends Error {}
export class ConfigConflict extends Error {}

function normalizeStoredPath(filePath: string, resourcesBaseDir?: string): string {
  if (!resourcesBaseDir) return filePath.replace(/\\/g, '/');
  return relative(resourcesBaseDir, filePath).replace(/\\/g, '/');
}

function serializeClueResourceFilePath(clue: ClueConfig, resourcesBaseDir?: string): string | null {
  if (typeof clue.archiveFilePath === 'string' && clue.archiveFilePath.length > 0) {
    return normalizeStoredPath(clue.archiveFilePath, resourcesBaseDir);
  }
  const paths = (clue.resources ?? [])
    .filter((resource) => typeof resource.filePath === 'string' && resource.filePath.length > 0)
    .map((resource) => normalizeStoredPath(resource.filePath as string, resourcesBaseDir));

  if (paths.length === 0) return null;
  if (paths.length === 1) return paths[0];
  return JSON.stringify(paths);
}

function serializeClueResources(
  resources: readonly ClueResourceConfig[] | undefined,
  resourcesBaseDir?: string
): string {
  const normalized = (resources ?? []).map((resource) => ({
    id: resource.id,
    filename: resource.filename,
    mimeType: resource.mimeType,
    ...(resource.text !== undefined ? { text: resource.text } : {}),
    ...(resource.base64 !== undefined ? { base64: resource.base64 } : {}),
    ...(resource.filePath !== undefined
      ? { filePath: normalizeStoredPath(resource.filePath, resourcesBaseDir) }
      : {}),
  }));
  return JSON.stringify(normalized);
}

export class RunStore {
  private db: DatabaseSync;

  constructor(path: string, private clock = Date.now) {
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS runs (
        team_id TEXT PRIMARY KEY, team_name TEXT NOT NULL,
        solved_clues INTEGER NOT NULL DEFAULT 0, total_clues INTEGER NOT NULL CHECK(total_clues>0),
        started_at INTEGER, completed_at INTEGER,
        CHECK(solved_clues BETWEEN 0 AND total_clues),
        CHECK(started_at IS NOT NULL OR solved_clues=0),
        CHECK((completed_at IS NULL AND solved_clues<total_clues) OR
          (completed_at IS NOT NULL AND started_at IS NOT NULL AND completed_at>=started_at AND solved_clues=total_clues))
      );
      CREATE TABLE IF NOT EXISTS clues (
        id TEXT PRIMARY KEY,
        "order" INTEGER NOT NULL UNIQUE CHECK("order">=0),
        title TEXT NOT NULL,
        questionText TEXT NOT NULL,
        acceptedAnswers TEXT NOT NULL,
        resourceFilePath TEXT,
        archiveFilePath TEXT,
        resourcesJson TEXT
      );
      CREATE TABLE IF NOT EXISTS round_state (
        id INTEGER PRIMARY KEY CHECK(id=1),
        is_open INTEGER NOT NULL DEFAULT 0 CHECK(is_open IN (0,1)),
        updated_at INTEGER
      );`);
    const clueCols = this.db.prepare('PRAGMA table_info(clues)').all() as Array<{ name: string }>;
    const clueColNames = new Set(clueCols.map((col) => col.name));
    if (!clueColNames.has('archiveFilePath')) {
      this.db.exec('ALTER TABLE clues ADD COLUMN archiveFilePath TEXT');
    }
    if (!clueColNames.has('resourcesJson')) {
      this.db.exec('ALTER TABLE clues ADD COLUMN resourcesJson TEXT');
    }
  }

  hasStartedRuns(): boolean {
    const row = this.db
      .prepare('SELECT 1 AS found FROM runs WHERE started_at IS NOT NULL LIMIT 1')
      .get() as { found: number } | undefined;
    return Boolean(row);
  }

  seed(teams: ReadonlyArray<{ id: string; name: string; totalClues: number }>) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.syncTeamsInTx(teams);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  seedClues(clues: ReadonlyArray<ClueConfig>, resourcesBaseDir?: string): void {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.syncCluesInTx(clues, resourcesBaseDir);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  seedCompetition(
    teams: ReadonlyArray<{ id: string; name: string; totalClues: number }>,
    clues: ReadonlyArray<ClueConfig>,
    resourcesBaseDir?: string
  ): void {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.syncTeamsInTx(teams);
      this.syncCluesInTx(clues, resourcesBaseDir);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  private syncTeamsInTx(teams: ReadonlyArray<{ id: string; name: string; totalClues: number }>) {
    const existingRows = this.db.prepare('SELECT * FROM runs').all() as Row[];
    const incomingById = new Map(teams.map((t) => [t.id, t]));
    const anyStarted = existingRows.some((r) => r.started_at !== null);

    if (anyStarted) {
      for (const row of existingRows) {
        const incoming = incomingById.get(row.team_id);
        if (row.started_at !== null) {
          if (!incoming) {
            throw new ConfigConflict(
              `Conflicting team configuration rejected after run started: missing started team ${row.team_id}.`
            );
          }
          if (incoming.totalClues !== row.total_clues) {
            throw new ConfigConflict(
              `Conflicting clue count rejected after run started: team ${row.team_id} expects ${row.total_clues} clues, received ${incoming.totalClues}.`
            );
          }
          if (incoming.name !== row.team_name) {
            throw new ConfigConflict(
              `Conflicting team name change rejected after run started for team ${row.team_id}.`
            );
          }
        } else if (incoming && incoming.totalClues !== row.total_clues) {
          throw new ConfigConflict(
            `Conflicting clue count rejected after run started for team ${row.team_id}.`
          );
        }
      }
    }

    const insert = this.db.prepare(
      'INSERT OR IGNORE INTO runs(team_id,team_name,total_clues) VALUES(?,?,?)'
    );
    const updateUnstarted = this.db.prepare(
      'UPDATE runs SET team_name=?, total_clues=? WHERE team_id=? AND started_at IS NULL'
    );

    if (!anyStarted && existingRows.length > 0) {
      const deleteRemoved = this.db.prepare(
        'DELETE FROM runs WHERE team_id=? AND started_at IS NULL'
      );
      for (const row of existingRows) {
        if (!incomingById.has(row.team_id)) {
          deleteRemoved.run(row.team_id);
        }
      }
    }

    for (const team of teams) {
      insert.run(team.id, team.name, team.totalClues);
      updateUnstarted.run(team.name, team.totalClues, team.id);
    }
  }

  private syncCluesInTx(clues: ReadonlyArray<ClueConfig>, resourcesBaseDir?: string) {
    const existingRows = this.db
      .prepare(
        'SELECT id, "order", title, questionText, acceptedAnswers, resourceFilePath, archiveFilePath, resourcesJson FROM clues ORDER BY "order"'
      )
      .all() as ClueRow[];
    const anyStarted = this.hasStartedRuns();

    const desiredRows: ClueRow[] = clues.map((clue) => ({
      id: clue.id,
      order: clue.index,
      title: clue.title,
      questionText: clue.prompt,
      acceptedAnswers: JSON.stringify(clue.acceptedAnswers),
      resourceFilePath: serializeClueResourceFilePath(clue, resourcesBaseDir),
      archiveFilePath:
        typeof clue.archiveFilePath === 'string' && clue.archiveFilePath.length > 0
          ? normalizeStoredPath(clue.archiveFilePath, resourcesBaseDir)
          : null,
      resourcesJson: serializeClueResources(clue.resources, resourcesBaseDir),
    }));

    if (anyStarted) {
      const startedRunMismatch = this.db
        .prepare('SELECT team_id, total_clues FROM runs WHERE started_at IS NOT NULL AND total_clues != ? LIMIT 1')
        .get(desiredRows.length) as { team_id: string; total_clues: number } | undefined;
      if (startedRunMismatch) {
        throw new ConfigConflict(
          `Conflicting clue count rejected after run started: team ${startedRunMismatch.team_id} expects ${startedRunMismatch.total_clues} clues, received ${desiredRows.length}.`
        );
      }

      if (existingRows.length > 0) {
        if (existingRows.length !== desiredRows.length) {
          throw new ConfigConflict(
            `Conflicting clue count rejected after run started: database has ${existingRows.length} clues, configuration has ${desiredRows.length}.`
          );
        }
        for (let i = 0; i < existingRows.length; i++) {
          const cur = existingRows[i];
          const next = desiredRows[i];
          if (
            cur.id !== next.id ||
            cur.order !== next.order ||
            cur.title !== next.title ||
            cur.questionText !== next.questionText ||
            cur.acceptedAnswers !== next.acceptedAnswers ||
            cur.resourceFilePath !== next.resourceFilePath ||
            cur.archiveFilePath !== next.archiveFilePath ||
            cur.resourcesJson !== next.resourcesJson
          ) {
            throw new ConfigConflict(
              `Conflicting clue configuration rejected after run started at clue index ${i} (${cur.id}).`
            );
          }
        }
        return;
      }
    }

    this.db.exec('DELETE FROM clues');
    const insertClue = this.db.prepare(
      'INSERT INTO clues(id, "order", title, questionText, acceptedAnswers, resourceFilePath, archiveFilePath, resourcesJson) VALUES(?,?,?,?,?,?,?,?)'
    );
    for (const row of desiredRows) {
      insertClue.run(
        row.id,
        row.order,
        row.title,
        row.questionText,
        row.acceptedAnswers,
        row.resourceFilePath,
        row.archiveFilePath,
        row.resourcesJson
      );
    }
  }

  private mapClue(row: ClueRow): StoredClue {
    return {
      id: row.id,
      order: row.order,
      title: row.title,
      questionText: row.questionText,
      acceptedAnswers: JSON.parse(row.acceptedAnswers) as string[],
      resourceFilePath: row.resourceFilePath,
      archiveFilePath: row.archiveFilePath,
      resources: row.resourcesJson ? (JSON.parse(row.resourcesJson) as ClueResourceConfig[]) : [],
    };
  }

  readClues(): StoredClue[] {
    const rows = this.db
      .prepare(
        'SELECT id, "order", title, questionText, acceptedAnswers, resourceFilePath, archiveFilePath, resourcesJson FROM clues ORDER BY "order"'
      )
      .all() as ClueRow[];
    return rows.map((row) => this.mapClue(row));
  }

  getClueByOrder(order: number): StoredClue | null {
    const row = this.db
      .prepare(
        'SELECT id, "order", title, questionText, acceptedAnswers, resourceFilePath, archiveFilePath, resourcesJson FROM clues WHERE "order"=?'
      )
      .get(order) as ClueRow | undefined;
    return row ? this.mapClue(row) : null;
  }

  getClueById(id: string): StoredClue | null {
    const row = this.db
      .prepare(
        'SELECT id, "order", title, questionText, acceptedAnswers, resourceFilePath, archiveFilePath, resourcesJson FROM clues WHERE id=?'
      )
      .get(id) as ClueRow | undefined;
    return row ? this.mapClue(row) : null;
  }

  readRuns(): TeamRun[] {
    const rows = this.db.prepare('SELECT * FROM runs ORDER BY team_id').all() as Row[];
    return rows.map(this.map);
  }

  get(id: string): TeamRun {
    const row = this.db.prepare('SELECT * FROM runs WHERE team_id=?').get(id) as Row | undefined;
    if (!row) throw new RunConflict('Unknown team');
    return this.map(row);
  }

  // IIC-81 calls once when the first clue is served. Reloads are idempotent.
  start(id: string): TeamRun {
    this.get(id);
    this.db
      .prepare('UPDATE runs SET started_at=? WHERE team_id=? AND started_at IS NULL')
      .run(this.clock(), id);
    return this.get(id);
  }

  // Called only AFTER a correct answer is validated by IIC-81.
  // expectedSolved is the progress before the validated answer (zero-based).
  // A single guarded UPDATE advances progress and stamps completion atomically.
  advance(id: string, expectedSolved: number): TeamRun {
    if (!Number.isInteger(expectedSolved) || expectedSolved < 0) {
      throw new RunConflict('Invalid expected progress');
    }
    const result = this.db
      .prepare(
        `UPDATE runs SET solved_clues=solved_clues+1,
      completed_at=CASE WHEN solved_clues+1=total_clues THEN MAX(started_at,?) ELSE NULL END
      WHERE team_id=? AND started_at IS NOT NULL AND completed_at IS NULL AND solved_clues=?`
      )
      .run(this.clock(), id, expectedSolved);
    if (Number(result.changes) !== 1) {
      throw new RunConflict('Run not started, already finished, or stale submission');
    }
    return this.get(id);
  }

  getRoundState(): { open: boolean; updatedAt: string | null } {
    const row = this.db
      .prepare('SELECT is_open, updated_at FROM round_state WHERE id=1')
      .get() as { is_open: number; updated_at: number | null } | undefined;
    if (!row) return { open: false, updatedAt: null };
    return {
      open: row.is_open === 1,
      updatedAt: row.updated_at === null ? null : new Date(row.updated_at).toISOString(),
    };
  }

  setRoundOpen(open: boolean): { open: boolean; updatedAt: string } {
    const now = this.clock();
    this.db
      .prepare(
        `INSERT INTO round_state(id,is_open,updated_at) VALUES(1,?,?)
         ON CONFLICT(id) DO UPDATE SET is_open=excluded.is_open, updated_at=excluded.updated_at`
      )
      .run(open ? 1 : 0, now);
    return { open, updatedAt: new Date(now).toISOString() };
  }

  close() {
    this.db.close();
  }

  private map(row: Row): TeamRun {
    const iso = (n: number | null) => (n === null ? null : new Date(n).toISOString());
    return {
      teamId: row.team_id,
      teamName: row.team_name,
      solvedClues: row.solved_clues,
      totalClues: row.total_clues,
      startedAt: iso(row.started_at),
      completedAt: iso(row.completed_at),
    };
  }
}
