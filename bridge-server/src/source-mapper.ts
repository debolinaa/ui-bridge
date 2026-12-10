import fs from 'fs';
import path from 'path';
import { SelectedElementSource } from './types/index.js';
import { config } from './config.js';

export interface ResolvedSourceMapping {
  componentName: string;
  originalFileName: string;
  resolvedAbsolutePath: string;
  lineNumber: number;
  columnNumber: number;
  fileExists: boolean;
}

export interface ISourceMapper {
  resolveSourceLocation(sourceInfo?: SelectedElementSource | any): ResolvedSourceMapping | null;
  normalizeViteFilePath(filePath: string): string;
}

export class ViteReactSourceMapper implements ISourceMapper {
  private baseSearchPaths: string[];

  constructor(searchPaths?: string[]) {
    this.baseSearchPaths = searchPaths || [
      config.demoAppPath,
      config.projectRoot,
      path.resolve(config.demoAppPath, 'src'),
    ];
  }

  /**
   * Normalizes paths received from Vite / Babel / SWC
   * Examples:
   *  - "/src/components/CtaButton.tsx" -> "src/components/CtaButton.tsx"
   *  - "/@fs/C:/Users/.../src/App.tsx" -> "C:/Users/.../src/App.tsx"
   *  - "C:\\Users\\...\\src\\App.tsx" -> "C:/Users/.../src/App.tsx"
   */
  public normalizeViteFilePath(rawPath: string): string {
    if (!rawPath) return '';

    let cleaned = rawPath.trim();

    // Strip Vite query params like ?t=12345 or ?import
    const queryIndex = cleaned.indexOf('?');
    if (queryIndex !== -1) {
      cleaned = cleaned.slice(0, queryIndex);
    }

    // Strip Vite /@fs/ prefix
    if (cleaned.startsWith('/@fs/')) {
      cleaned = cleaned.slice(5);
    }

    // Convert Windows backslashes to forward slashes
    cleaned = cleaned.replace(/\\/g, '/');

    // Strip leading slash for Windows drive paths (e.g. /C:/... -> C:/...)
    if (/^\/[a-zA-Z]:\//.test(cleaned)) {
      cleaned = cleaned.slice(1);
    } else if (cleaned.startsWith('/src/')) {
      // Strip leading slash for Vite project root relative paths
      cleaned = cleaned.slice(1);
    }

    return cleaned;
  }

  /**
   * Resolves a raw React source location to an actual absolute file path on disk
   */
  public resolveSourceLocation(sourceInfo?: SelectedElementSource | any): ResolvedSourceMapping | null {
    if (!sourceInfo) return null;

    // Handle SelectedElementSource, legacy ReactFiberMetadata, or element attributes
    let fileName = sourceInfo.fileName || sourceInfo.sourceLocation?.fileName;
    let lineNumber = sourceInfo.lineNumber || sourceInfo.sourceLocation?.lineNumber;
    let columnNumber = sourceInfo.columnNumber || sourceInfo.sourceLocation?.columnNumber || 1;
    let componentName = sourceInfo.componentName;

    // Fallback: check element attributes if passed
    if (!fileName && sourceInfo.attributes && sourceInfo.attributes['data-ui-source']) {
      const rawSource = sourceInfo.attributes['data-ui-source'];
      const match = rawSource.match(/^(.*?):(\d+)(?::(\d+))?$/);
      if (match) {
        fileName = match[1];
        lineNumber = parseInt(match[2], 10);
        if (match[3]) columnNumber = parseInt(match[3], 10);
      } else {
        fileName = rawSource;
      }
      if (!componentName && sourceInfo.attributes['data-ui-component']) {
        componentName = sourceInfo.attributes['data-ui-component'];
      }
    }

    // If fileName has trailing :line or :line:col (e.g. "src/components/CtaButton.tsx:12")
    if (fileName && fileName.includes(':')) {
      const match = fileName.match(/^(.*?):(\d+)(?::(\d+))?$/);
      if (match) {
        fileName = match[1];
        if (!lineNumber) lineNumber = parseInt(match[2], 10);
        if (match[3] && columnNumber === 1) columnNumber = parseInt(match[3], 10);
      }
    }

    if (!lineNumber) lineNumber = 1;

    // Infer component name if missing, unknown, or generic HTML tag
    if (
      (!componentName ||
        componentName === 'UnknownComponent' ||
        componentName === 'Component' ||
        componentName.toLowerCase() === 'button' ||
        componentName.toLowerCase() === 'div') &&
      fileName
    ) {
      const base = path.basename(fileName, path.extname(fileName));
      if (base && base[0] === base[0].toUpperCase()) {
        componentName = base;
      }
    }

    if (!componentName) componentName = 'UnknownComponent';

    if (!fileName) return null;

    const normalized = this.normalizeViteFilePath(fileName);

    let resolvedAbsolutePath = '';
    let fileExists = false;

    // Check if it's already an existing absolute path (e.g. C:/... or /Users/...)
    if (path.isAbsolute(normalized) && fs.existsSync(normalized)) {
      resolvedAbsolutePath = path.normalize(normalized);
      fileExists = true;
    } else {
      // Search in designated search paths
      for (const basePath of this.baseSearchPaths) {
        // Strip leading slash if resolving against basePath
        const relativeCandidate = normalized.startsWith('/') ? normalized.slice(1) : normalized;
        const candidate = path.resolve(basePath, relativeCandidate);

        if (fs.existsSync(candidate)) {
          resolvedAbsolutePath = path.normalize(candidate);
          fileExists = true;
          break;
        }
      }

      // Fallback: if not found, resolve against demoAppPath
      if (!fileExists) {
        const cleanRelative = normalized.startsWith('/') ? normalized.slice(1) : normalized;
        resolvedAbsolutePath = path.resolve(config.demoAppPath, cleanRelative);
        fileExists = fs.existsSync(resolvedAbsolutePath);
      }
    }

    return {
      componentName,
      originalFileName: fileName,
      resolvedAbsolutePath,
      lineNumber,
      columnNumber,
      fileExists,
    };
  }
}

export const sourceMapper = new ViteReactSourceMapper();
