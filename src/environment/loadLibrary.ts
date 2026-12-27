import { parse } from 'acorn';
import type { Kernel } from '../kernel/Kernel';
import { Permissions } from '../kernel/constants';

type LibraryLoadResult = {
  success: boolean;
  data?: unknown;
  error?: string;
};

function libraryScript(code: string): { code: string } | { error: string; data?: string } {
  try {
    parse(code, { ecmaVersion: 'latest', sourceType: 'script' });
    return { code };
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }

  let module;
  try {
    module = parse(code, { ecmaVersion: 'latest', sourceType: 'module' });
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return { error: 'InvalidLibrarySyntax', data: error.message };
  }

  const removals: Array<{ start: number; end: number }> = [];
  for (const statement of module.body) {
    if (statement.type === 'ImportDeclaration' || statement.type === 'ExportDefaultDeclaration' || statement.type === 'ExportAllDeclaration') {
      return { error: 'UnsupportedModuleSyntax' };
    }
    if (statement.type === 'ExportNamedDeclaration') {
      if (statement.source) return { error: 'UnsupportedModuleSyntax' };
      if (statement.specifiers.some(specifier =>
        specifier.local.type !== 'Identifier'
        || specifier.exported.type !== 'Identifier'
        || specifier.local.name !== specifier.exported.name
      )) return { error: 'UnsupportedModuleSyntax' };
      removals.push({ start: statement.start, end: statement.declaration?.start ?? statement.end });
    }
  }
  for (const { start, end } of removals.reverse()) {
    code = code.slice(0, start) + code.slice(end);
  }
  return { code };
}

export function loadLibraryIntoRuntime(
  kernel: Kernel,
  pid: number,
  permissionAppId: string,
  appDefId: string,
  libraryId: string,
): LibraryLoadResult {
  const permissions = kernel.resolve('permissions');
  if (!permissions.has(permissionAppId, Permissions.ENV_LOAD_LIBRARY)) {
    return { success: false, error: 'PermissionDenied' };
  }

  const runtimeRegistry = kernel.resolve('runtimeRegistry');
  const environmentManager = kernel.resolve('environmentManager');
  const engine = runtimeRegistry.getEngineForPid(pid);
  const code = environmentManager.getLibraryCode(libraryId, engine);
  if (code === undefined) {
    return { success: false, error: environmentManager.hasLibrary(libraryId) ? 'LibraryNotSupportedForRuntime' : 'LibraryNotFound' };
  }

  const catalogApps = kernel.get('catalogApps');
  const currentApp = catalogApps.find(app => app.appId === appDefId);
  if (currentApp?.verifiedCoreSource !== undefined) {
    const trustedLibrary = catalogApps.find(app =>
      app.runtimeType === 'Library' && `${app.packageName}/${app.name}` === libraryId
      && app.verifiedCoreSource !== undefined && app.verifiedCoreSource === code);
    if (!trustedLibrary) return { success: false, error: 'LibraryNotTrustedForCore' };
  }

  const runtime = runtimeRegistry.getForPid(pid);
  if (engine !== 'quickjs') return runtime.evaluateInContext(pid, code);
  const source = libraryScript(code);
  if ('error' in source) return { success: false, ...source };
  return runtime.evaluateInContext(pid, source.code);
}
