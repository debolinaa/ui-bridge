import fs from 'fs';
import { SourceContextExcerpt } from './types/index.js';
import { ResolvedSourceMapping } from './source-mapper.js';

export interface ISourceAnalyzer {
  extractContext(mapping: ResolvedSourceMapping, windowSize?: number): SourceContextExcerpt | null;
}

export class SourceAnalyzer implements ISourceAnalyzer {
  /**
   * Reads the source file from disk and extracts an annotated code window around the target line.
   */
  public extractContext(mapping: ResolvedSourceMapping, windowSize: number = 20): SourceContextExcerpt | null {
    if (!mapping.resolvedAbsolutePath || !mapping.fileExists) {
      return null;
    }

    try {
      const fileContent = fs.readFileSync(mapping.resolvedAbsolutePath, 'utf-8');
      const lines = fileContent.split(/\r?\n/);

      const targetLine = Math.max(1, Math.min(mapping.lineNumber, lines.length));
      const startLine = Math.max(1, targetLine - windowSize);
      const endLine = Math.min(lines.length, targetLine + windowSize);

      // Build numbered excerpt
      const excerptLines: string[] = [];
      for (let i = startLine; i <= endLine; i++) {
        const lineIndex = i - 1;
        const lineText = lines[lineIndex] ?? '';
        const isTarget = i === targetLine;
        const prefix = isTarget ? '>> ' : '   ';
        const lineNumberPadded = i.toString().padStart(4, ' ');
        excerptLines.push(`${prefix}${lineNumberPadded} | ${lineText}`);
      }

      const targetLineContent = lines[targetLine - 1] ?? '';

      return {
        filePath: mapping.originalFileName,
        resolvedAbsolutePath: mapping.resolvedAbsolutePath,
        targetLine,
        startLine,
        endLine,
        surroundingCode: excerptLines.join('\n'),
        targetLineContent,
        componentName: mapping.componentName,
      };
    } catch (error) {
      console.error(`[SourceAnalyzer] Failed to read source file: ${mapping.resolvedAbsolutePath}`, error);
      return null;
    }
  }
}

export const sourceAnalyzer = new SourceAnalyzer();
