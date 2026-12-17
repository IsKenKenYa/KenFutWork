export type CanvasErrorCode =
  | "INVALID_COMMAND"
  | "NODE_NOT_FOUND"
  | "DUPLICATE_NODE_ID"
  | "EDGE_NOT_FOUND"
  | "DUPLICATE_EDGE"
  | "SELF_LOOP"
  | "CYCLE_DETECTED"
  | "PORT_NOT_FOUND"
  | "TYPE_MISMATCH"
  | "SINGLE_INPUT_OCCUPIED"
  | "GROUP_NOT_FOUND"
  | "INVALID_GROUP"
  | "HISTORY_NOT_FOUND"
  | "TOOL_NOT_FOUND"
  | "INVALID_TOOL_ARGS";

export class CanvasCommandError extends Error {
  readonly code: CanvasErrorCode;

  constructor(code: CanvasErrorCode, message: string) {
    super(message);
    this.name = "CanvasCommandError";
    this.code = code;
  }
}
