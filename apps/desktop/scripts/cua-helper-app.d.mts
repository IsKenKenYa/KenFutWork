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

export function buildCuaHelperApp(options: {
  binaryPath: string;
  outDir: string;
  dev?: boolean;
  iconPath?: string;
  sign?: boolean;
  codesign?: string;
  signIdentity?: string;
}): BuiltCuaHelperApp;
