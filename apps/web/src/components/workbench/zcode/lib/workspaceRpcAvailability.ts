import { isLocalWorkspaceTarget } from "@zcode/shared";

export function shouldEnableWorkspaceRpc(target: Parameters<typeof isLocalWorkspaceTarget>[0]): boolean {
  return isLocalWorkspaceTarget(target) || Boolean(target.remoteSessionId?.trim());
}
