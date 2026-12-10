import {
  ElementSnapshot,
  SnapshotComparisonResult,
  StyleDifference,
} from './types/index.js';

export interface ISnapshotDiffEngine {
  recordSnapshot(snapshot: ElementSnapshot): void;
  getSnapshot(id: string): ElementSnapshot | undefined;
  compareSnapshots(beforeId: string, afterId: string): SnapshotComparisonResult | null;
  getLatestPair(): { before?: ElementSnapshot; after?: ElementSnapshot };
}

export class SnapshotDiffEngine implements ISnapshotDiffEngine {
  private snapshots: Map<string, ElementSnapshot> = new Map();
  private latestBeforeId?: string;
  private latestAfterId?: string;

  public recordSnapshot(snapshot: ElementSnapshot): void {
    this.snapshots.set(snapshot.id, snapshot);
    if (snapshot.label === 'before') {
      this.latestBeforeId = snapshot.id;
    } else if (snapshot.label === 'after') {
      this.latestAfterId = snapshot.id;
    }
  }

  public getSnapshot(id: string): ElementSnapshot | undefined {
    return this.snapshots.get(id);
  }

  public getLatestPair(): { before?: ElementSnapshot; after?: ElementSnapshot } {
    return {
      before: this.latestBeforeId ? this.snapshots.get(this.latestBeforeId) : undefined,
      after: this.latestAfterId ? this.snapshots.get(this.latestAfterId) : undefined,
    };
  }

  public compareSnapshots(beforeId: string, afterId: string): SnapshotComparisonResult | null {
    const before = this.snapshots.get(beforeId);
    const after = this.snapshots.get(afterId);

    if (!before || !after) {
      return null;
    }

    const beforeStyles = before.styles || (before as any).computedStyles || {};
    const afterStyles = after.styles || (after as any).computedStyles || {};

    const styleDifferences: StyleDifference[] = [];
    const allKeys = new Set([
      ...Object.keys(beforeStyles),
      ...Object.keys(afterStyles),
    ]);

    for (const key of allKeys) {
      const valBefore = beforeStyles[key] || '';
      const valAfter = afterStyles[key] || '';

      if (valBefore !== valAfter) {
        styleDifferences.push({
          property: key,
          before: valBefore,
          after: valAfter,
        });
      }
    }

    const beforeLayout = before.layout || (before as any).dimensions || { width: 0, height: 0 };
    const afterLayout = after.layout || (after as any).dimensions || { width: 0, height: 0 };

    const widthDelta = (afterLayout.width ?? 0) - (beforeLayout.width ?? 0);
    const heightDelta = (afterLayout.height ?? 0) - (beforeLayout.height ?? 0);

    const hasChanges = styleDifferences.length > 0 || widthDelta !== 0 || heightDelta !== 0;

    return {
      beforeId,
      afterId,
      selector: after.selector || before.selector,
      styleDifferences,
      dimensionDifferences: {
        widthDelta,
        heightDelta,
      },
      hasChanges,
      comparedAt: Date.now(),
    };
  }
}

export const snapshotDiffEngine = new SnapshotDiffEngine();
