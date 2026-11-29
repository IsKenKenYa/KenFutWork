/** Compatibility boundary for the legacy graph; removed after the default provider changes. */
import { AsyncLocalStorageProviderSingleton } from "@langchain/core/singletons";

export type { BackendRuntime } from "deepagents";
export {
  CompositeBackend,
  FilesystemBackend,
  LocalShellBackend,
  StoreBackend,
} from "deepagents";
export function runWithoutLegacyGraphContext<T>(
  execute: () => Promise<T>,
): Promise<T> {
  return AsyncLocalStorageProviderSingleton.runWithConfig({}, execute, true);
}
