export const PROJECT_PREFIX = 'user:sentryos-studio/projects/';
export const PROJECT_FORMAT = 'sentryos-studio-project';

export function validFilePath(path) {
  if (typeof path !== 'string' || path.length === 0 || path.length > 256 || path.includes('\\')) return false;
  return path.split('/').every(part => part.length > 0 && part !== '.' && part !== '..'
    && !/[<>:"|?*\x00-\x1f]/.test(part) && !/[. ]$/.test(part)
    && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part));
}

export function upgradeProject(project) {
  if (!project || typeof project !== 'object' || Array.isArray(project)
      || project.format !== PROJECT_FORMAT || !validId(project.id)) {
    throw new Error('無效的 Studio 專案格式');
  }
  if (project.version === 2 || project.version === 3) return project;
  if (project.version !== 1 || typeof project.manifestText !== 'string' || typeof project.source !== 'string') {
    throw new Error('無效的 Studio 專案格式');
  }
  const { manifestText, source, ...rest } = project;
  return { ...rest, version: 2, files: { 'manifest.json': manifestText, 'main.js': source } };
}

export function validId(id) {
  return typeof id === 'string' && /^[a-z][a-z0-9-]{0,47}$/.test(id);
}

export function projectPath(id) {
  if (!validId(id)) throw new Error('專案 ID 只能使用小寫英數及連字號，並以字母開頭（最多 48 字元）');
  return PROJECT_PREFIX + id + '.json';
}

export function createProject(id) {
  projectPath(id);
  const manifest = {
    name: id,
    version: '1.0.0',
    apps: [{ id, name: id, main: 'main.js', type: 'Window', engine: 'quickjs', permissions: ['window.create'] }],
  };
  return {
    format: PROJECT_FORMAT,
    version: 2,
    id,
    files: {
      'manifest.json': JSON.stringify(manifest, null, 2),
      'main.js': "var win = OS.ui.createWindow({ title: 'Hello SentryOS', width: 480, height: 320 });\nif (!win.success) throw new Error(win.error);\nOS.ui.initialize(win.data, [OS.ui.label('Hello, SentryOS!')]);\n",
    },
  };
}

export function fileStructureError(files, directories) {
  if (!files || typeof files !== 'object' || Array.isArray(files)) {
    return '無效的專案檔案';
  }
  const paths = Object.keys(files);
  if (paths.length > 256 || !paths.every(path => validFilePath(path) && typeof files[path] === 'string')) {
    return '專案檔案路徑或內容無效';
  }
  if (paths.some((path, index) => paths.some((other, otherIndex) => {
    if (index === otherIndex) return false;
    const left = path.toLowerCase(), right = other.toLowerCase();
    return left === right || right.startsWith(left + '/');
  }))) {
    return '檔案與資料夾路徑衝突';
  }
  if (directories !== undefined) {
    if (!Array.isArray(directories) || directories.length > 256 || !directories.every(validFilePath)) {
      return '專案資料夾路徑無效';
    }
    if (directories.some((directory, index) => {
      const lower = directory.toLowerCase();
      return directories.some((other, otherIndex) => index !== otherIndex && other.toLowerCase() === lower) ||
        paths.some(path => lower === path.toLowerCase() || lower.startsWith(path.toLowerCase() + '/'));
    })) return '檔案與資料夾路徑衝突';
  }
  if (!Object.prototype.hasOwnProperty.call(files, 'manifest.json')) return '缺少 manifest.json';
  return '';
}

export function validateProject(project) {
  const errors = [];
  try {
    project = upgradeProject(project);
  } catch {
    return ['無效的 Studio 專案格式'];
  }
  const structureError = fileStructureError(project.files, project.version === 3 ? project.directories : undefined);
  if (project.version === 3 && !Array.isArray(project.directories)) return ['無效的專案資料夾'];
  if (structureError) return [structureError];
  let manifest;
  try {
    manifest = JSON.parse(project.files['manifest.json']);
  } catch {
    return ['manifest.json 不是有效的 JSON'];
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)
      || typeof manifest.name !== 'string' || !manifest.name.trim()
      || !Array.isArray(manifest.apps) || manifest.apps.length !== 1) {
    return ['manifest 必須包含套件名稱及一個 App'];
  }
  const app = manifest.apps[0];
  if (!app || typeof app !== 'object' || Array.isArray(app)) return ['App 定義無效'];
  if (typeof app.id !== 'string' || !app.id.trim()) errors.push('App ID 不可為空');
  if (typeof app.name !== 'string' || !app.name.trim()) errors.push('App 名稱不可為空');
  if (app.main !== 'main.js' || !Object.prototype.hasOwnProperty.call(project.files, 'main.js')
      || !project.files['main.js'].trim()) {
    errors.push('入口必須是專案中非空的 main.js');
  }
  if (app.engine !== undefined && app.engine !== 'quickjs') errors.push('此版本只支援 QuickJS');
  if (app.entryFormat !== undefined && app.entryFormat !== 'text') errors.push('入口必須是文字格式');
  if (app.type !== undefined && !['Window', 'Console', 'Service'].includes(app.type)) errors.push('App 類型必須是 Window、Console 或 Service');
  for (const field of ['permissions', 'optionalPermissions']) {
    if (app[field] !== undefined && (!Array.isArray(app[field])
        || !app[field].every(value => typeof value === 'string' && value.length > 0))) {
      errors.push(field + ' 必須是字串陣列');
    }
    if (Array.isArray(app.optionalPermissions) && (app.optionalPermissions.length > 64
        || !app.optionalPermissions.every(value => typeof value === 'string' && value.length <= 200
          && /^[a-z][a-z0-9-]*(?:\.[A-Za-z0-9_-]+)+$/.test(value)))) {
      errors.push('optionalPermissions 格式無效或包含萬用字元');
    }
  }
  return errors;
}

export function readProject(id) {
  const result = OS.storage.readFile(projectPath(id));
  if (!result.success) throw new Error('讀取失敗：' + result.error);
  const project = result.data.data;
  if (!project || project.id !== id) {
    throw new Error('專案資料格式錯誤');
  }
  const upgraded = upgradeProject(project);
  const structureError = fileStructureError(upgraded.files, upgraded.version === 3 ? upgraded.directories : undefined);
  if (upgraded.version === 3 && !Array.isArray(upgraded.directories)) {
    throw new Error('專案資料格式錯誤：無效的專案資料夾');
  }
  if (structureError) throw new Error('專案資料格式錯誤：' + structureError);
  return upgraded;
}

export function createStoredProject(id) {
  const project = createProject(id);
  const result = OS.storage.writeFile(projectPath(id), project, { overwrite: false });
  if (!result.success) throw new Error('建立失敗：' + result.error);
  return project;
}

export function listProjects() {
  const result = OS.storage.listFiles(PROJECT_PREFIX);
  if (!result.success) throw new Error('列出失敗：' + result.error);
  return (result.data || []).map(entry => entry.key)
    .filter(key => key.startsWith(PROJECT_PREFIX.slice(5)) && key.endsWith('.json'))
    .map(key => key.slice(PROJECT_PREFIX.length - 5, -5))
    .filter(validId).sort();
}

export function exportProject(project) {
  const errors = validateProject(project);
  if (errors.length) throw new Error(errors.join('；'));
  return JSON.stringify(upgradeProject(project), null, 2);
}
