import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import type { ClueConfig, Round1Config, TeamConfig } from './round1.types';
import { SAMPLE_CLUES, SAMPLE_TEAMS } from './sample-round1-config';

export interface LoadRound1Options {
  demo: boolean;
  env?: NodeJS.ProcessEnv;
}

function validateLocalFilePath(rawPath: unknown, label: string, baseDir?: string): string {
  if (!baseDir) {
    throw new Error(`${label} uses filePath without a resourcesBaseDir.`);
  }
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    throw new Error(`${label} has an empty file path.`);
  }
  const resolved = resolve(baseDir, rawPath);
  const rel = relative(baseDir, resolved);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`${label} path escapes configured resources directory.`);
  }
  if (!existsSync(baseDir) || !statSync(baseDir).isDirectory()) {
    throw new Error(`Configured resources directory does not exist: ${baseDir}`);
  }
  if (!existsSync(resolved)) {
    throw new Error(`${label} file does not exist: ${resolved}`);
  }
  const baseReal = realpathSync(baseDir);
  const fileReal = realpathSync(resolved);
  const realRel = relative(baseReal, fileReal);
  if (!realRel || realRel.startsWith('..') || isAbsolute(realRel)) {
    throw new Error(`${label} path escapes configured resources directory.`);
  }
  if (!statSync(fileReal).isFile()) {
    throw new Error(`${label} is not a regular file: ${resolved}`);
  }
  return resolved;
}

export function normalizeAnswer(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function validateRound1Config(config: Round1Config): Round1Config {
  if (!Array.isArray(config.teams) || config.teams.length === 0) {
    throw new Error('Round 1 configuration requires at least one team.');
  }
  if (!Array.isArray(config.clues) || config.clues.length === 0) {
    throw new Error('Round 1 configuration requires at least one clue.');
  }

  const teamIds = new Set<string>();
  const teamCodes = new Set<string>();
  const teams: TeamConfig[] = config.teams.map((team, idx) => {
    const id = typeof team?.id === 'string' ? team.id.trim() : '';
    const name = typeof team?.name === 'string' ? team.name.trim() : '';
    const code = typeof team?.code === 'string' ? team.code.trim() : '';
    if (!id || !name || !code) {
      throw new Error(`Invalid team configuration at index ${idx}.`);
    }
    if (teamIds.has(id)) throw new Error(`Duplicate team id: ${id}`);
    if (teamCodes.has(code)) throw new Error(`Duplicate team code for team ${id}`);
    teamIds.add(id);
    teamCodes.add(code);
    return { id, name, code };
  });

  const sortedClues = [...config.clues].sort((a, b) => a.index - b.index);
  const clueIds = new Set<string>();
  const baseDir = config.resourcesBaseDir ? resolve(config.resourcesBaseDir) : undefined;

  const clues: ClueConfig[] = sortedClues.map((clue, expectedIdx) => {
    if (!clue || clue.index !== expectedIdx) {
      throw new Error(`Clues must have contiguous 0-based indices (expected ${expectedIdx}).`);
    }
    const id = typeof clue.id === 'string' ? clue.id.trim() : '';
    const title = typeof clue.title === 'string' ? clue.title.trim() : '';
    const prompt = typeof clue.prompt === 'string' ? clue.prompt.trim() : '';
    if (!id || !title || !prompt) {
      throw new Error(`Invalid clue fields at index ${expectedIdx}.`);
    }
    if (clueIds.has(id)) throw new Error(`Duplicate clue id: ${id}`);
    clueIds.add(id);

    if (!Array.isArray(clue.acceptedAnswers) || clue.acceptedAnswers.length === 0) {
      throw new Error(`Clue ${id} must define at least one accepted answer.`);
    }
    const acceptedAnswers = clue.acceptedAnswers.map((ans) => {
      if (typeof ans !== 'string' || !normalizeAnswer(ans)) {
        throw new Error(`Clue ${id} contains an empty accepted answer.`);
      }
      return ans;
    });

    const archiveFilePath =
      clue.archiveFilePath !== undefined
        ? validateLocalFilePath(clue.archiveFilePath, `Archive for clue ${id}`, baseDir)
        : undefined;

    const resourceIds = new Set<string>();
    const resources = (clue.resources ?? []).map((res) => {
      const resId = typeof res?.id === 'string' ? res.id.trim() : '';
      const filename = typeof res?.filename === 'string' ? res.filename.trim() : '';
      const mimeType = typeof res?.mimeType === 'string' ? res.mimeType.trim() : '';
      if (!resId || !filename || !mimeType) {
        throw new Error(`Invalid resource metadata on clue ${id}.`);
      }
      if (resourceIds.has(resId)) throw new Error(`Duplicate resource id ${resId} on clue ${id}.`);
      resourceIds.add(resId);

      const sources = [res.text !== undefined, res.base64 !== undefined, res.filePath !== undefined].filter(Boolean);
      if (sources.length !== 1) {
        throw new Error(`Resource ${resId} on clue ${id} must specify exactly one of text, base64, or filePath.`);
      }

      if (res.filePath !== undefined) {
        const resolved = validateLocalFilePath(
          res.filePath,
          `Resource ${resId} on clue ${id}`,
          baseDir
        );
        return { id: resId, filename, mimeType, filePath: resolved };
      }

      return {
        id: resId,
        filename,
        mimeType,
        ...(res.text !== undefined ? { text: res.text } : {}),
        ...(res.base64 !== undefined ? { base64: res.base64 } : {}),
      };
    });

    return {
      index: expectedIdx,
      id,
      title,
      prompt,
      acceptedAnswers,
      ...(archiveFilePath !== undefined ? { archiveFilePath } : {}),
      resources,
    };
  });

  return { teams, clues, resourcesBaseDir: baseDir };
}

export function loadRound1Config({ demo, env = process.env }: LoadRound1Options): Round1Config {
  const configPath = env.ROUND1_CONFIG_PATH?.trim();
  const configJson = env.ROUND1_CONFIG_JSON?.trim();
  const teamsJson = env.ROUND1_TEAMS_JSON?.trim();
  const cluesJson = env.ROUND1_CLUES_JSON?.trim();
  const resourcesDirEnv = env.ROUND1_RESOURCES_DIR?.trim();

  let fileConfig: Partial<Round1Config> | undefined;
  let resourcesBaseDir = resourcesDirEnv ? resolve(resourcesDirEnv) : undefined;

  if (configPath) {
    const resolvedPath = resolve(configPath);
    fileConfig = JSON.parse(readFileSync(resolvedPath, 'utf8')) as Partial<Round1Config>;
    if (!resourcesBaseDir) {
      resourcesBaseDir = dirname(resolvedPath);
    }
  } else if (configJson) {
    fileConfig = JSON.parse(configJson) as Partial<Round1Config>;
  }

  const parsedTeams = teamsJson ? (JSON.parse(teamsJson) as TeamConfig[]) : fileConfig?.teams;
  const parsedClues = cluesJson ? (JSON.parse(cluesJson) as ClueConfig[]) : fileConfig?.clues;

  if (!demo) {
    if (!parsedTeams) {
      throw new Error('Production requires explicit team configuration via ROUND1_CONFIG_PATH, ROUND1_CONFIG_JSON, or ROUND1_TEAMS_JSON.');
    }
    if (!parsedClues) {
      throw new Error('Production requires explicit clue configuration via ROUND1_CONFIG_PATH, ROUND1_CONFIG_JSON, or ROUND1_CLUES_JSON.');
    }
  }

  return validateRound1Config({
    teams: parsedTeams ?? SAMPLE_TEAMS,
    clues: parsedClues ?? SAMPLE_CLUES,
    resourcesBaseDir,
  });
}

export function assertProductionCredentials(demo: boolean, env: NodeJS.ProcessEnv = process.env): {
  organizerKey: string;
  sessionSecret: string;
} {
  const organizerKey = env.ORGANIZER_KEY?.trim() || '';
  const sessionSecret = env.SESSION_SECRET?.trim() || '';

  if (!demo) {
    if (!organizerKey || organizerKey === 'local-demo-only') {
      throw new Error('Set explicit ORGANIZER_KEY in production (local-demo-only is disallowed).');
    }
    if (!sessionSecret || sessionSecret.length < 16) {
      throw new Error('Set explicit SESSION_SECRET (at least 16 characters) in production.');
    }
    return { organizerKey, sessionSecret };
  }

  return {
    organizerKey: organizerKey || 'local-demo-only',
    sessionSecret: sessionSecret || 'local-demo-session-secret-only',
  };
}
