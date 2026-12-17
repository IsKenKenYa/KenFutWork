export const MEDIA_PROCESS_CONFIG = {
  envFfmpegPathKey: "KENFUTWORK_FFMPEG_PATH",
  envFfprobePathKey: "KENFUTWORK_FFPROBE_PATH",
  probeTimeoutMs: 5_000,
  defaultExecutionTimeoutMs: 120_000,
  maxExecutionTimeoutMs: 600_000,
  maxOutputBytes: 1024 * 1024,
  maxStderrBytes: 64 * 1024,
  defaultSceneThreshold: 0.3,
  minSceneThreshold: 0.01,
  maxSceneThreshold: 0.99,
  defaultMaxSceneFrames: 100,
  maxSceneFramesLimit: 500,
  lastFrameSeekOffsetSeconds: 0.1,
  minClipDurationSeconds: 0.01,
  maxClipsPerConcat: 50,
  sceneFilenamePrefix: "scene_",
  sceneFilenamePattern: "scene_%04d.png",
  supportedFrameModes: ["first", "last", "timestamp"] as const,
  supportedAudioFormats: ["mp3", "wav", "aac", "m4a", "flac", "ogg"] as const,
  audioCodecByFormat: {
    mp3: "libmp3lame",
    wav: "pcm_s16le",
    aac: "aac",
    m4a: "aac",
    flac: "flac",
    ogg: "libvorbis",
  } as const,
  defaultClipVideoCodec: "libx264",
  defaultClipAudioCodec: "aac",
  defaultClipPixelFormat: "yuv420p",
  installHint:
    "请先在系统安装 FFmpeg（macOS: brew install ffmpeg；Ubuntu/Debian: sudo apt install ffmpeg；Windows: winget install Gyan.FFmpeg），或通过环境变量 KENFUTWORK_FFMPEG_PATH / KENFUTWORK_FFPROBE_PATH 指定可执行文件路径。",
} as const;

export type MediaFrameMode =
  (typeof MEDIA_PROCESS_CONFIG.supportedFrameModes)[number];
export type MediaAudioFormat =
  (typeof MEDIA_PROCESS_CONFIG.supportedAudioFormats)[number];

export type MediaProcessErrorCode =
  | "ffmpeg_unavailable"
  | "ffprobe_unavailable"
  | "invalid_input"
  | "invalid_path"
  | "path_outside_root"
  | "file_not_found"
  | "file_conflict"
  | "execution_timeout"
  | "execution_aborted"
  | "execution_failed"
  | "scope_unavailable";

/** 媒体处理域统一错误：携带稳定错误码与 HTTP 状态码。 */
export class MediaProcessError extends Error {
  constructor(
    readonly code: MediaProcessErrorCode,
    message: string,
    readonly statusCode: number,
  ) {
    super(message);
    this.name = "MediaProcessError";
  }
}
