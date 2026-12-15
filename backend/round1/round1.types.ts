export interface ClueResourceConfig {
  id: string;
  filename: string;
  mimeType: string;
  text?: string;
  base64?: string;
  filePath?: string;
}

export interface ClueConfig {
  index: number;
  id: string;
  title: string;
  prompt: string;
  acceptedAnswers: string[];
  archiveFilePath?: string;
  resources: ClueResourceConfig[];
}

export interface TeamConfig {
  id: string;
  name: string;
  code: string;
}

export interface Round1Config {
  teams: TeamConfig[];
  clues: ClueConfig[];
  resourcesBaseDir?: string;
}

export interface PublicClueResource {
  id: string;
  filename: string;
  mimeType: string;
  url: string;
}

export interface PublicClue {
  id: string;
  index: number;
  title: string;
  prompt: string;
  resources: PublicClueResource[];
  resourcesZipUrl: string | null;
}
