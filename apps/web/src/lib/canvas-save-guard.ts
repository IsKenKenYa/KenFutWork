/** 空节点列表可能来自尚未加载的编辑器；显式删除则由 deletedCount > 0 证明。 */
export function shouldRefuseEmptySave(input: {
  /** 本次要写入的节点数。 */
  incomingCount: number;
  deletedCount?: number;
}): boolean {
  return input.incomingCount === 0 && !input.deletedCount;
}
