export interface CuaHelperBundleDescriptor {
  bundleName: string;
  displayName: string;
  bundleId: string;
  executableName: string;
}

export interface BuiltCuaHelperApp extends CuaHelperBundleDescriptor {
  appPath: string;
  executablePath: string;
}

export function resolveCuaHelperBundleDescriptor(options?: {
  dev?: boolean;
}): CuaHelperBundleDescriptor;

export function renderCuaHelperInfoPlist(
  descriptor: CuaHelperBundleDescriptor,
): string;

export function parseSingleAppleDevelopmentIdentity(output: string): string;

export function resolveDevCuaSignIdentity(security?: string): string;

export function computeCuaDriverInputHash(options?: {
  repoRoot?: string;
  signIdentity?: string;
  iconPath?: string;
}): string;

export function buildCuaHelperApp(options: {
  binaryPath: string;
  outDir: string;
  dev?: boolean;
  iconPath?: string;
  sign?: boolean;
  codesign?: string;
  signIdentity?: string;
  verifyBundle?: (appPath: string) => boolean;
}): BuiltCuaHelperApp;

export function verifyCuaHelperBundle(
  appPath: string,
  codesign?: string,
): boolean;

export function ensureDevCuaHelperApp(options: {
  stateRoot: string;
  repoRoot?: string;
  iconPath?: string;
  codesign?: string;
  runCommand: (program: string, args: string[]) => unknown;
  buildHelper?: typeof buildCuaHelperApp;
  resolveSignIdentity?: () => string;
  verifyBundle?: (appPath: string) => boolean;
  beforeReplace?: (executablePath: string) => Promise<void> | void;
}): Promise<{
  rebuilt: boolean;
  signIdentity: string;
  appPath: string;
  executablePath: string;
}>;
