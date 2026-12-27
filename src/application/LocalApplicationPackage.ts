import type { AppType } from '../kernel/constants';
import { isOptionalPermission } from '../permissions/optionalPermissions';

export type LocalPackageError = 'InvalidProject' | 'InvalidFiles' | 'InvalidManifest' | 'UnsupportedApplication';

export interface LocalApplicationPackage {
  projectId: string;
  packageName: string;
  version: string;
  description?: string;
  author?: string;
  app: {
    id: string;
    name: string;
    type: AppType;
    permissions: string[];
    optionalPermissions: string[];
    maxInstances?: number;
  };
  files: Record<string, string>;
  directories?: string[];
}

type ParseResult = { success: true; data: LocalApplicationPackage } | { success: false; error: LocalPackageError };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validPath(path: string): boolean {
  return path.length > 0 && path.length <= 256 && !path.includes('\\') &&
    path.split('/').every(part => part.length > 0 && part !== '.' && part !== '..' &&
      !/[<>:"|?*\x00-\x1f]/.test(part) && !/[. ]$/.test(part) &&
      !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part));
}

function validPermissions(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 256 &&
    value.every(item => typeof item === 'string' && item.length > 0 && item.length <= 200);
}

function optionalText(value: unknown): value is string | undefined {
  return value === undefined || (typeof value === 'string' && value.length <= 512);
}

export function parseLocalApplicationPackage(value: unknown): ParseResult {
  if (!isRecord(value) || value.format !== 'sentryos-studio-project' ||
      typeof value.id !== 'string' || !/^[a-z][a-z0-9-]{0,47}$/.test(value.id)) {
    return { success: false, error: 'InvalidProject' };
  }

  let rawFiles: unknown;
  if (value.version === 1 && typeof value.manifestText === 'string' && typeof value.source === 'string') {
    rawFiles = { 'manifest.json': value.manifestText, 'main.js': value.source };
  } else if (value.version === 2 || value.version === 3) {
    rawFiles = value.files;
  } else {
    return { success: false, error: 'InvalidProject' };
  }
  if (!isRecord(rawFiles)) return { success: false, error: 'InvalidFiles' };
  const entries = Object.entries(rawFiles);
  if (entries.length > 256 || !entries.every(([path, text]) => validPath(path) && typeof text === 'string')) {
    return { success: false, error: 'InvalidFiles' };
  }
  const paths = entries.map(([path]) => path.toLowerCase());
  if (paths.some((path, index) => paths.some((other, otherIndex) =>
    index !== otherIndex && (path === other || other.startsWith(path + '/'))))) {
    return { success: false, error: 'InvalidFiles' };
  }
  let directories: string[] | undefined;
  if (value.version === 3) {
    if (!Array.isArray(value.directories) || value.directories.length > 256 ||
        !value.directories.every((directory): directory is string => typeof directory === 'string' && validPath(directory))) {
      return { success: false, error: 'InvalidFiles' };
    }
    const validatedDirectories: string[] = [...value.directories];
    if (validatedDirectories.some((directory, index) => {
      const lower = directory.toLowerCase();
      return validatedDirectories.some((other, otherIndex) => index !== otherIndex && other.toLowerCase() === lower) ||
        paths.some(path => lower === path || lower.startsWith(path + '/'));
    })) return { success: false, error: 'InvalidFiles' };
    directories = validatedDirectories;
  }
  const files = Object.fromEntries(entries) as Record<string, string>;
  if (!Object.prototype.hasOwnProperty.call(files, 'manifest.json') ||
      !Object.prototype.hasOwnProperty.call(files, 'main.js') || !files['main.js'].trim()) {
    return { success: false, error: 'InvalidFiles' };
  }

  let manifest: unknown;
  try {
    manifest = JSON.parse(files['manifest.json']);
  } catch {
    return { success: false, error: 'InvalidManifest' };
  }
  if (!isRecord(manifest) || typeof manifest.name !== 'string' || !manifest.name.trim() ||
      manifest.name.length > 512 || !optionalText(manifest.version) ||
      !optionalText(manifest.description) || !optionalText(manifest.author) ||
      !Array.isArray(manifest.apps) || manifest.apps.length !== 1 || !isRecord(manifest.apps[0])) {
    return { success: false, error: 'InvalidManifest' };
  }
  const app = manifest.apps[0];
  if (typeof app.id !== 'string' || !/^[a-z][a-z0-9-]{0,127}$/.test(app.id) ||
      typeof app.name !== 'string' || !app.name.trim() || app.name.length > 512 ||
      (app.permissions !== undefined && !validPermissions(app.permissions)) ||
      (app.optionalPermissions !== undefined && (!Array.isArray(app.optionalPermissions) ||
        app.optionalPermissions.length > 64 || !app.optionalPermissions.every(isOptionalPermission))) ||
      (app.maxInstances !== undefined && (!Number.isSafeInteger(app.maxInstances) || (app.maxInstances as number) < 0))) {
    return { success: false, error: 'InvalidManifest' };
  }
  if (app.main !== 'main.js' || (app.engine !== undefined && app.engine !== 'quickjs') ||
      (app.entryFormat !== undefined && app.entryFormat !== 'text') ||
      (app.type !== undefined && app.type !== 'Window' && app.type !== 'Console' && app.type !== 'Service') ||
      (app.autoStart !== undefined && app.autoStart !== false) ||
      (app.hidden !== undefined && app.hidden !== false) || app.osVersion !== undefined ||
      app.libraryVariants !== undefined || app.commands !== undefined || app.icon !== undefined) {
    return { success: false, error: 'UnsupportedApplication' };
  }

  return {
    success: true,
    data: {
      projectId: value.id,
      packageName: manifest.name,
      version: manifest.version || '1.0.0',
      description: manifest.description,
      author: manifest.author,
      app: {
        id: app.id,
        name: app.name,
        type: app.type ?? 'Window',
        permissions: [...(app.permissions ?? [])],
        optionalPermissions: [...(app.optionalPermissions ?? [])],
        maxInstances: app.maxInstances as number | undefined,
      },
      files,
      ...(directories ? { directories } : {}),
    },
  };
}
