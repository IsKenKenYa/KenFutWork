import { nodeHash } from "./content-storage.js";

export type MessageSequence = Readonly<{
  hash: string;
  count: number;
  height: number;
  left?: MessageSequence;
  right?: MessageSequence;
}>;

export function messageLeaf(hash: string): MessageSequence {
  return Object.freeze({ hash, count: 1, height: 1 });
}

export function sequencePayload(tree: MessageSequence): Buffer {
  return Buffer.from(
    JSON.stringify({
      count: tree.count,
      height: tree.height,
      children:
        tree.left && tree.right ? [tree.left.hash, tree.right.hash] : [],
    }),
  );
}

function pair(left: MessageSequence, right: MessageSequence): MessageSequence {
  const tree = {
    hash: "",
    left,
    right,
    count: left.count + right.count,
    height: Math.max(left.height, right.height) + 1,
  };
  return Object.freeze({
    ...tree,
    hash: nodeHash("seq", sequencePayload(tree)),
  });
}

function balance(
  left: MessageSequence,
  right: MessageSequence,
): MessageSequence {
  if (left.height > right.height + 1 && left.left && left.right) {
    if (
      left.right.height > left.left.height &&
      left.right.left &&
      left.right.right
    )
      return pair(
        pair(left.left, left.right.left),
        pair(left.right.right, right),
      );
    return pair(left.left, pair(left.right, right));
  }
  if (right.height > left.height + 1 && right.left && right.right) {
    if (
      right.left.height > right.right.height &&
      right.left.left &&
      right.left.right
    )
      return pair(
        pair(left, right.left.left),
        pair(right.left.right, right.right),
      );
    return pair(pair(left, right.left), right.right);
  }
  return pair(left, right);
}

export function concat(
  left: MessageSequence | null,
  right: MessageSequence | null,
): MessageSequence | null {
  if (!left || !right) return left ?? right;
  if (left.height > right.height + 1 && left.left && left.right)
    return balance(left.left, concat(left.right, right) as MessageSequence);
  if (right.height > left.height + 1 && right.left && right.right)
    return balance(concat(left, right.left) as MessageSequence, right.right);
  return pair(left, right);
}

export function split(
  tree: MessageSequence | null,
  index: number,
): [MessageSequence | null, MessageSequence | null] {
  if (!tree || index < 0 || index > tree.count) {
    if (!tree && index === 0) return [null, null];
    throw new RangeError("消息序列区间无效。");
  }
  if (index === 0) return [null, tree];
  if (index === tree.count) return [tree, null];
  if (!tree.left || !tree.right) throw new RangeError("消息序列位置无效。");
  if (index < tree.left.count) {
    const [before, after] = split(tree.left, index);
    return [before, concat(after, tree.right)];
  }
  const [before, after] = split(tree.right, index - tree.left.count);
  return [concat(tree.left, before), after];
}

export function replaceRange(
  tree: MessageSequence | null,
  start: number,
  count: number,
  replacement: MessageSequence | null,
): MessageSequence | null {
  const [before, rest] = split(tree, start);
  const [, after] = split(rest, count);
  return concat(concat(before, replacement), after);
}

export function* messageLeaves(
  tree: MessageSequence | null,
): Generator<MessageSequence> {
  if (!tree) return;
  if (tree.left && tree.right) {
    yield* messageLeaves(tree.left);
    yield* messageLeaves(tree.right);
  } else yield tree;
}

export function buildMessageSequence(
  hashes: readonly string[],
  start = 0,
  end = hashes.length,
): MessageSequence | null {
  if (start === end) return null;
  if (end - start === 1) {
    const hash = hashes[start];
    if (hash === undefined) throw new RangeError("消息版本位置无效。");
    return messageLeaf(hash);
  }
  const middle = start + Math.floor((end - start) / 2);
  return concat(
    buildMessageSequence(hashes, start, middle),
    buildMessageSequence(hashes, middle, end),
  );
}

/** 使用版本摘要定位连续未变更区间，消息 ID 不参与内容等价判定。 */
export function updateMessageSequence(
  previous: MessageSequence | null,
  hashes: readonly string[],
): MessageSequence | null {
  if (!previous) return buildMessageSequence(hashes);
  const old = Array.from(messageLeaves(previous), (leaf) => leaf.hash);
  let prefix = 0;
  while (
    prefix < old.length &&
    prefix < hashes.length &&
    old[prefix] === hashes[prefix]
  )
    prefix++;
  if (prefix === old.length && prefix === hashes.length) return previous;
  let suffix = 0;
  while (
    suffix < old.length - prefix &&
    suffix < hashes.length - prefix &&
    old[old.length - 1 - suffix] === hashes[hashes.length - 1 - suffix]
  )
    suffix++;
  const oldEnd = old.length - suffix;
  const nextEnd = hashes.length - suffix;
  if (prefix === oldEnd || prefix === nextEnd)
    return replaceRange(
      previous,
      prefix,
      oldEnd - prefix,
      buildMessageSequence(hashes, prefix, nextEnd),
    );

  const positions = new Map<string, number>();
  for (let index = prefix; index < oldEnd; index++) {
    const hash = old[index];
    if (hash !== undefined && !positions.has(hash)) positions.set(hash, index);
  }
  let replacement: MessageSequence | null = null;
  let index = prefix;
  while (index < nextEnd) {
    const hash = hashes[index];
    const position =
      index < oldEnd && old[index] === hash
        ? index
        : hash === undefined
          ? undefined
          : positions.get(hash);
    if (position === undefined) {
      let end = index + 1;
      while (end < nextEnd && !positions.has(hashes[end] ?? "")) end++;
      replacement = concat(
        replacement,
        buildMessageSequence(hashes, index, end),
      );
      index = end;
      continue;
    }
    let length = 1;
    while (
      index + length < nextEnd &&
      position + length < oldEnd &&
      hashes[index + length] === old[position + length]
    )
      length++;
    const [, rest] = split(previous, position);
    const [shared] = split(rest, length);
    replacement = concat(replacement, shared);
    index += length;
  }
  return replaceRange(previous, prefix, oldEnd - prefix, replacement);
}
