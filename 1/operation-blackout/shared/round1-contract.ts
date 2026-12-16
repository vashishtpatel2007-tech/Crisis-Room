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
