import { ContainerModule } from '@theia/core/shared/inversify';
import { Disposable, Emitter, Event } from '@theia/core';
import { FrontendApplicationContribution } from '@theia/core/lib/browser';
import { CommandRegistry } from '@theia/core/lib/common/command';
import { MessageService } from '@theia/core/lib/common/message-service';
import URI from '@theia/core/lib/common/uri';
import { FileService, FileServiceContribution } from '@theia/filesystem/lib/browser/file-service';
import {
  FilePermission,
  FileSystemProviderCapabilities,
  FileSystemProviderErrorCode,
  FileType,
  createFileSystemProviderError,
} from '@theia/filesystem/lib/common/files';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';

const scheme = 'sentryos-project';
const messageType = 'sentryos-workbench-project-v1';

function validSnapshot(project) {
  if (!project || typeof project.id !== 'string' || !/^[a-z][a-z0-9-]{0,47}$/.test(project.id) ||
      !project.files || typeof project.files !== 'object' || Array.isArray(project.files)) return false;
  const paths = Object.keys(project.files);
  if (paths.length > 256 || !Object.prototype.hasOwnProperty.call(project.files, 'manifest.json') ||
      paths.some(path => path.length > 256 || path.includes('\\') ||
        path.split('/').some(part => !part || part === '.' || part === '..' ||
          /[<>:"|?*\x00-\x1f]/.test(part) || /[. ]$/.test(part) ||
          /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)) ||
        typeof project.files[path] !== 'string') ||
      paths.some((path, i) => paths.some((other, j) => i !== j &&
        (path.toLowerCase() === other.toLowerCase() || other.toLowerCase().startsWith(path.toLowerCase() + '/'))))) return false;
  if (project.directories !== undefined && (!Array.isArray(project.directories) || project.directories.length > 256 ||
      project.directories.some(directory => typeof directory !== 'string' || directory.length > 256 || directory.includes('\\') ||
        directory.split('/').some(part => !part || part === '.' || part === '..' ||
          /[<>:"|?*\x00-\x1f]/.test(part) || /[. ]$/.test(part) ||
          /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) ||
      project.directories.some((directory, i) => {
        const lower = directory.toLowerCase();
        return project.directories.some((other, j) => i !== j && other.toLowerCase() === lower) ||
          paths.some(path => lower === path.toLowerCase() || lower.startsWith(path.toLowerCase() + '/'));
      }))) return false;
  return new TextEncoder().encode(JSON.stringify({
    id: project.id, files: project.files, ...(project.directories ? { directories: project.directories } : {}),
  })).length <= 5 * 1024 * 1024;
}

function receiveProject(onChanged) {
  const parentOrigin = new URLSearchParams(location.search).get('sentryParentOrigin');
  if (!parentOrigin || window.parent === window) return Promise.resolve(undefined);
  try {
    if (new URL(parentOrigin).origin !== parentOrigin || !/^https?:/.test(parentOrigin)) {
      throw new Error('Invalid parent origin');
    }
  } catch {
    return Promise.reject(new Error('Invalid workbench parent origin'));
  }
  return new Promise((resolve, reject) => {
    let received = false;
    const timer = setTimeout(() => {
      window.removeEventListener('message', receive);
      reject(new Error('Timed out waiting for the selected Studio project'));
    }, 15000);
    function receive(event) {
      if (event.source !== window.parent || event.origin !== parentOrigin ||
          event.data?.type !== messageType || !['snapshot', 'error', 'changed'].includes(event.data?.action)) return;
      if (event.data.action === 'changed') {
        if (received) onChanged(event.data.reason === 'external' ? 'external' : 'local');
        return;
      }
      if (received) return;
      clearTimeout(timer);
      if (event.data.action === 'error') {
        window.removeEventListener('message', receive);
        reject(new Error(typeof event.data.error === 'string' ? event.data.error : 'Project sharing failed'));
        return;
      }
      const project = event.data.project;
      if (!validSnapshot(project)) {
        window.removeEventListener('message', receive);
        reject(new Error('Invalid Studio project snapshot'));
        return;
      }
      received = true;
      resolve(project);
    }
    window.addEventListener('message', receive);
    window.parent.postMessage({ type: messageType, action: 'ready' }, parentOrigin);
  });
}

class ProjectProvider {
  capabilities = FileSystemProviderCapabilities.FileReadWrite | FileSystemProviderCapabilities.Readonly |
    FileSystemProviderCapabilities.PathCaseSensitive;
  onDidChangeCapabilities = Event.None;
  onDidChangeFile = Event.None;
  onFileWatchError = Event.None;
  authority = crypto.randomUUID();
  staleReason = undefined;
  staleEmitter = new Emitter();
  onStale = this.staleEmitter.event;
  project = receiveProject(reason => {
    this.staleReason = reason;
    this.staleEmitter.fire(reason);
  });

  watch() { return Disposable.NULL; }

  async entry(resource) {
    const project = await this.project;
    if (!project || resource.scheme !== scheme || resource.authority !== this.authority) return undefined;
    const path = resource.path.toString();
    const root = '/' + project.id;
    if (path === root || path === root + '/') return { type: FileType.Directory, size: 0 };
    if (!path.startsWith(root + '/')) return undefined;
    const name = path.slice(root.length + 1);
    if (Object.prototype.hasOwnProperty.call(project.files, name)) {
      const content = project.files[name];
      return { type: FileType.File, size: new TextEncoder().encode(content).length, content };
    }
    if (Object.keys(project.files).some(file => file.startsWith(name + '/')) ||
        (project.directories ?? []).some(directory => directory === name || directory.startsWith(name + '/'))) {
      return { type: FileType.Directory, size: 0 };
    }
    return undefined;
  }

  async stat(resource) {
    const entry = await this.entry(resource);
    if (!entry) throw createFileSystemProviderError('File not found', FileSystemProviderErrorCode.FileNotFound);
    return { type: entry.type, size: entry.size, ctime: 0, mtime: 0, permissions: FilePermission.Readonly };
  }

  async readdir(resource) {
    const entry = await this.entry(resource);
    if (!entry || entry.type !== FileType.Directory) {
      throw createFileSystemProviderError('Directory not found', FileSystemProviderErrorCode.FileNotFound);
    }
    const project = await this.project;
    const base = resource.path.toString().replace(/\/$/, '') + '/';
    const children = new Map();
    for (const file of Object.keys(project.files)) {
      const full = '/' + project.id + '/' + file;
      if (!full.startsWith(base)) continue;
      const parts = full.slice(base.length).split('/');
      children.set(parts[0], parts.length === 1 ? FileType.File : FileType.Directory);
    }
    for (const directory of project.directories ?? []) {
      const full = '/' + project.id + '/' + directory;
      if (!full.startsWith(base)) continue;
      children.set(full.slice(base.length).split('/')[0], FileType.Directory);
    }
    return [...children];
  }

  async readFile(resource) {
    const entry = await this.entry(resource);
    if (!entry || entry.type !== FileType.File) {
      throw createFileSystemProviderError('File not found', FileSystemProviderErrorCode.FileNotFound);
    }
    return new TextEncoder().encode(entry.content);
  }

  async writeFile() { throw createFileSystemProviderError('Project snapshot is read-only', FileSystemProviderErrorCode.NoPermissions); }
  async mkdir() { throw createFileSystemProviderError('Project snapshot is read-only', FileSystemProviderErrorCode.NoPermissions); }
  async rename() { throw createFileSystemProviderError('Project snapshot is read-only', FileSystemProviderErrorCode.NoPermissions); }
  async delete() { throw createFileSystemProviderError('Project snapshot is read-only', FileSystemProviderErrorCode.NoPermissions); }
}

export default new ContainerModule(bind => {
  const provider = new ProjectProvider();
  bind(FileServiceContribution).toConstantValue({
    registerFileSystemProviders(service) { service.registerProvider(scheme, provider); },
  });
  bind(FrontendApplicationContribution).toDynamicValue(context => ({
    async onStart() {
      const messages = context.container.get(MessageService);
      let warned = false;
      const warn = reason => {
        if (warned) return;
        warned = true;
        messages.warn(reason === 'external'
          ? 'Another browser tab changed the project. This page is not synchronized; back up your work and resolve the conflict before continuing.'
          : 'The Studio project changed or is unavailable. This read-only snapshot is outdated; close it and share again.');
      };
      provider.onStale(warn);
      if (provider.staleReason) warn(provider.staleReason);
      try {
        const project = await provider.project;
        if (!project) return;
        const workspace = context.container.get(WorkspaceService);
        const files = context.container.get(FileService);
        const root = new URI(`${scheme}://${provider.authority}/${project.id}`);
        await workspace.ready;
        if (!workspace.workspace?.resource.isEqual(root)) {
          // The public openWorkspace API reloads using a file: URI and loses custom schemes.
          await workspace.setWorkspace(await files.resolve(root));
        }
      } catch (error) {
        console.error('[SentryOS project] Failed to open snapshot:', error);
        messages.error('Cannot open Studio project snapshot: ' + String(error));
      }
    },
    async onDidInitializeLayout() {
      try {
        if (await provider.project) {
          await context.container.get(CommandRegistry).executeCommand('workbench.files.action.focusFilesExplorer');
        }
      } catch (error) {
        console.error('[SentryOS project] Cannot open Explorer:', error);
        context.container.get(MessageService).error('Cannot open Studio project Explorer: ' + String(error));
      }
    },
  })).inSingletonScope();
});
