type MaybePromise<T> = T | Promise<T>;
export interface FileInfo {
  path: string;
  is_dir?: boolean;
  size?: number;
  modified_at?: string;
}
export interface GrepMatch {
  path: string;
  line: number;
  text: string;
}
export type FileData = { created_at: string; modified_at: string } & (
  | { content: string[] }
  | { content: string | Uint8Array; mimeType: string }
);
export interface ReadRawResult {
  error?: string;
  data?: FileData;
}
export interface WriteResult {
  error?: string;
  path?: string;
  filesUpdate?: Record<string, FileData> | null;
  metadata?: Record<string, unknown>;
}
export interface FileBackend {
  ls(path: string): MaybePromise<{ error?: string; files?: FileInfo[] }>;
  glob(
    pattern: string,
    path?: string,
  ): MaybePromise<{ error?: string; files?: FileInfo[]; truncated?: boolean }>;
  grep(
    pattern: string,
    path?: string | null,
    glob?: string | null,
    maxCount?: number | null,
  ): MaybePromise<{
    error?: string;
    matches?: GrepMatch[];
    truncated?: boolean;
  }>;
  read(
    path: string,
    offset?: number,
    limit?: number,
  ): MaybePromise<{
    error?: string;
    content?: string | Uint8Array;
    mimeType?: string;
    totalLines?: number;
    startLine?: number;
    endLine?: number;
    nextOffset?: number;
  }>;
  readRaw(path: string): MaybePromise<ReadRawResult>;
  write(path: string, content: string): MaybePromise<WriteResult>;
  edit(
    path: string,
    oldString: string,
    newString: string,
    replaceAll?: boolean,
  ): MaybePromise<WriteResult & { occurrences?: number }>;
}
export interface SandboxBackend extends FileBackend {
  id: string;
  execute(command: string): MaybePromise<{
    output: string;
    exitCode: number | null;
    truncated: boolean;
  }>;
}
