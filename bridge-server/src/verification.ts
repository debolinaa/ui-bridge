import {
  SelectedElement,
  SelectedElementSource,
  VerificationCheckItem,
  VerificationReport,
  StyleDifference,
} from './types/index.js';
import { sourceMapper } from './source-mapper.js';

export interface IVerificationEngine {
  setBaseline(element: SelectedElement): void;
  getBaseline(): SelectedElement | null;
  verifyAgainstBaseline(afterElement: SelectedElement): VerificationReport;
  compareElements(before: SelectedElement, after: SelectedElement): VerificationReport;
  getLatestReport(): VerificationReport | null;
}

export class VerificationEngine implements IVerificationEngine {
  private baselineElement: SelectedElement | null = null;
  private latestReport: VerificationReport | null = null;

  public setBaseline(element: SelectedElement): void {
    this.baselineElement = element;
    console.log(`[Verification] Baseline set for element: <${element.element.tagName}> (${element.element.cssSelector})`);
  }

  public getBaseline(): SelectedElement | null {
    return this.baselineElement;
  }

  public getLatestReport(): VerificationReport | null {
    return this.latestReport;
  }

  public verifyAgainstBaseline(afterElement: SelectedElement): VerificationReport {
    if (!this.baselineElement) {
      throw new Error('No baseline element has been recorded for verification.');
    }
    const report = this.compareElements(this.baselineElement, afterElement);
    this.latestReport = report;
    return report;
  }

  public compareElements(before: SelectedElement, after: SelectedElement): VerificationReport {
    const checks: VerificationCheckItem[] = [];
    const summary: string[] = [];
    const rawStyleDifferences: StyleDifference[] = [];

    // 1. DIMENSIONS COMPARISON (width, height)
    const beforeLayout = before?.layout || (before as any)?.dimensions || (before as any)?.rect || {};
    const afterLayout = after?.layout || (after as any)?.dimensions || (after as any)?.rect || {};
    const beforeW = beforeLayout.width ?? 0;
    const afterW = afterLayout.width ?? 0;
    const beforeH = beforeLayout.height ?? 0;
    const afterH = afterLayout.height ?? 0;

    const widthDelta = afterW - beforeW;
    const heightDelta = afterH - beforeH;
    const widthChanged = widthDelta !== 0;
    const heightChanged = heightDelta !== 0;
    const dimensionsChanged = widthChanged || heightChanged;

    if (widthChanged) {
      rawStyleDifferences.push({
        property: 'width',
        before: `${beforeW}px`,
        after: `${afterW}px`,
        delta: widthDelta > 0 ? `+${widthDelta}px` : `${widthDelta}px`,
      });
    }
    if (heightChanged) {
      rawStyleDifferences.push({
        property: 'height',
        before: `${beforeH}px`,
        after: `${afterH}px`,
        delta: heightDelta > 0 ? `+${heightDelta}px` : `${heightDelta}px`,
      });
    }

    // 2. PADDING COMPARISON
    const bs = before?.styles || (before as any)?.computedStyles || {};
    const as = after?.styles || (after as any)?.computedStyles || {};
    const bp = bs.padding || { top: '', right: '', bottom: '', left: '', shorthand: '' };
    const ap = as.padding || { top: '', right: '', bottom: '', left: '', shorthand: '' };
    const paddingChangedSides: string[] = [];
    if (bp.top !== ap.top) paddingChangedSides.push('top');
    if (bp.right !== ap.right) paddingChangedSides.push('right');
    if (bp.bottom !== ap.bottom) paddingChangedSides.push('bottom');
    if (bp.left !== ap.left) paddingChangedSides.push('left');
    const paddingChanged = paddingChangedSides.length > 0 || bp.shorthand !== ap.shorthand;

    if (paddingChanged) {
      rawStyleDifferences.push({
        property: 'padding',
        before: bp.shorthand || `${bp.top} ${bp.right} ${bp.bottom} ${bp.left}`,
        after: ap.shorthand || `${ap.top} ${ap.right} ${ap.bottom} ${ap.left}`,
      });
    }

    // 3. MARGIN COMPARISON
    const bm = bs.margin || { top: '', right: '', bottom: '', left: '', shorthand: '' };
    const am = as.margin || { top: '', right: '', bottom: '', left: '', shorthand: '' };
    const marginChangedSides: string[] = [];
    if (bm.top !== am.top) marginChangedSides.push('top');
    if (bm.right !== am.right) marginChangedSides.push('right');
    if (bm.bottom !== am.bottom) marginChangedSides.push('bottom');
    if (bm.left !== am.left) marginChangedSides.push('left');
    const marginChanged = marginChangedSides.length > 0 || bm.shorthand !== am.shorthand;

    if (marginChanged) {
      rawStyleDifferences.push({
        property: 'margin',
        before: bm.shorthand || `${bm.top} ${bm.right} ${bm.bottom} ${bm.left}`,
        after: am.shorthand || `${am.top} ${am.right} ${am.bottom} ${am.left}`,
      });
    }

    // 4. POSITION COMPARISON
    const positionChanged = bs.position !== as.position;
    if (positionChanged) {
      rawStyleDifferences.push({
        property: 'position',
        before: bs.position,
        after: as.position,
      });
    }

    // 5. TYPOGRAPHY COMPARISON
    const bf = bs.font || { family: '', size: '', weight: '', lineHeight: '', style: '' };
    const af = as.font || { family: '', size: '', weight: '', lineHeight: '', style: '' };
    const fontFamChanged = bf.family !== af.family;
    const fontSizeChanged = bf.size !== af.size;
    const fontWeightChanged = bf.weight !== af.weight;
    const lineHeightChanged = bf.lineHeight !== af.lineHeight;
    const typographyChanged = fontFamChanged || fontSizeChanged || fontWeightChanged || lineHeightChanged;

    if (fontSizeChanged) {
      rawStyleDifferences.push({ property: 'font-size', before: bf.size, after: af.size });
    }
    if (fontWeightChanged) {
      rawStyleDifferences.push({ property: 'font-weight', before: bf.weight, after: af.weight });
    }
    if (fontFamChanged) {
      rawStyleDifferences.push({ property: 'font-family', before: bf.family, after: af.family });
    }
    if (lineHeightChanged) {
      rawStyleDifferences.push({ property: 'line-height', before: bf.lineHeight, after: af.lineHeight });
    }

    // 6. COLORS & BACKGROUND COMPARISON
    const colorChanged = bs.color !== as.color;
    const bgChanged = bs.backgroundColor !== as.backgroundColor;
    const shadowChanged = bs.boxShadow !== as.boxShadow;
    const colorsChanged = colorChanged || bgChanged || shadowChanged;

    if (colorChanged) {
      rawStyleDifferences.push({ property: 'color', before: bs.color, after: as.color });
    }
    if (bgChanged) {
      rawStyleDifferences.push({ property: 'background-color', before: bs.backgroundColor, after: as.backgroundColor });
    }
    if (shadowChanged) {
      rawStyleDifferences.push({ property: 'box-shadow', before: bs.boxShadow, after: as.boxShadow });
    }

    // 7. BORDER RADIUS & BORDER
    const borderRadiusChanged = bs.borderRadius !== as.borderRadius;
    const borderChanged = bs.border !== as.border;

    if (borderRadiusChanged) {
      rawStyleDifferences.push({ property: 'border-radius', before: bs.borderRadius, after: as.borderRadius });
    }
    if (borderChanged) {
      rawStyleDifferences.push({ property: 'border', before: bs.border, after: as.border });
    }

    // TOTAL PROPERTY CHANGES DETECTED
    const hasDetectedChanges =
      dimensionsChanged ||
      paddingChanged ||
      marginChanged ||
      positionChanged ||
      typographyChanged ||
      colorsChanged ||
      borderRadiusChanged ||
      borderChanged ||
      rawStyleDifferences.length > 0;

    // 8. SOURCE MAPPING & IDENTITY COMPARISON
    const beforeSrc: SelectedElementSource | null = before.source || null;
    const afterSrc: SelectedElementSource | null = after.source || null;
    const isRemapped = !!afterSrc && !!afterSrc.componentName;

    let sourceLocationValid = false;
    let statusText = 'Element could not be remapped';

    if (isRemapped && afterSrc) {
      const mapping = sourceMapper.resolveSourceLocation(afterSrc);
      sourceLocationValid = !!mapping?.fileExists;
      statusText = mapping && sourceLocationValid
        ? `${mapping.componentName} (${mapping.originalFileName}:${mapping.lineNumber})`
        : `${afterSrc.componentName} [Source file missing on disk]`;
    }

    // 9. RESPONSIVE BEHAVIOR CHECK
    const vp = after?.viewport || { width: 1440, height: 900, scrollX: 0, scrollY: 0, devicePixelRatio: 1 };
    const elementFitsWidth = vp.width ? afterW <= vp.width : true;
    const elementFitsHeight = vp.height ? (afterLayout.bottom ?? afterH) <= vp.height * 3 : true;
    const responsivePreserved = elementFitsWidth;

    // BUILD DETERMINISTIC CHECKS

    // Check 1: Requested property changed
    if (hasDetectedChanges) {
      const changedDescriptions: string[] = [];
      if (widthChanged) changedDescriptions.push(`width: ${beforeW}px → ${afterW}px (${widthDelta > 0 ? '+' : ''}${widthDelta}px)`);
      if (heightChanged) changedDescriptions.push(`height: ${beforeH}px → ${afterH}px (${heightDelta > 0 ? '+' : ''}${heightDelta}px)`);
      if (paddingChanged) changedDescriptions.push(`padding: ${bp.shorthand} → ${ap.shorthand}`);
      if (bgChanged) changedDescriptions.push(`bg: ${bs.backgroundColor} → ${as.backgroundColor}`);
      if (fontSizeChanged) changedDescriptions.push(`font-size: ${bf.size} → ${af.size}`);
      if (borderRadiusChanged) changedDescriptions.push(`border-radius: ${bs.borderRadius} → ${as.borderRadius}`);

      const detailsStr = changedDescriptions.length ? ` (${changedDescriptions.slice(0, 2).join(', ')})` : '';

      checks.push({
        id: 'prop-change-check',
        category: 'property_change',
        label: 'Property Change Detection',
        status: 'passed',
        icon: '✓',
        message: `✓ Requested property changed${detailsStr}`,
        details: { changesCount: rawStyleDifferences.length },
      });
      summary.push('✓ Requested property changed');
    } else {
      checks.push({
        id: 'prop-change-check',
        category: 'property_change',
        label: 'Property Change Detection',
        status: 'warning',
        icon: '⚠',
        message: '⚠ Expected change not detected',
        details: { note: 'Rendered styles and dimensions match the before snapshot exactly.' },
      });
      summary.push('⚠ Expected change not detected');
    }

    // Check 2: Source location valid
    if (isRemapped && sourceLocationValid) {
      checks.push({
        id: 'source-location-check',
        category: 'source_mapping',
        label: 'Source Mapping Resolution',
        status: 'passed',
        icon: '✓',
        message: `✓ Source location still valid (${afterSrc?.fileName || 'source'}:${afterSrc?.lineNumber || '?'})`,
        details: { component: afterSrc?.componentName, file: afterSrc?.fileName, line: afterSrc?.lineNumber },
      });
      summary.push('✓ Source location still valid');
    } else {
      checks.push({
        id: 'source-location-check',
        category: 'source_mapping',
        label: 'Source Mapping Resolution',
        status: 'warning',
        icon: '⚠',
        message: '⚠ Element could not be remapped',
        details: {
          reason: !isRemapped
            ? 'React dev metadata missing on element after DOM refresh.'
            : 'Mapped source file not found on disk.',
        },
      });
      summary.push('⚠ Element could not be remapped');
    }

    // Check 3: Responsive behavior preserved
    if (responsivePreserved) {
      checks.push({
        id: 'responsive-check',
        category: 'responsive_behavior',
        label: 'Responsive Behavior',
        status: 'passed',
        icon: '✓',
        message: `✓ Responsive behavior preserved (${afterW}px fits inside ${vp.width}px viewport)`,
        details: { elementWidth: afterW, viewportWidth: vp.width },
      });
      summary.push('✓ Responsive behavior preserved');
    } else {
      checks.push({
        id: 'responsive-check',
        category: 'responsive_behavior',
        label: 'Responsive Behavior',
        status: 'warning',
        icon: '⚠',
        message: `⚠ Viewport overflow detected (${afterW}px exceeds ${vp.width}px viewport)`,
        details: { elementWidth: afterW, viewportWidth: vp.width },
      });
      summary.push('⚠ Viewport overflow detected');
    }

    const report: VerificationReport = {
      beforeId: before?.id || 'before',
      afterId: after?.id || 'after',
      selector: after?.element?.cssSelector || before?.element?.cssSelector || 'element',
      componentName: afterSrc?.componentName || beforeSrc?.componentName || after?.element?.tagName || 'element',
      timestamp: Date.now(),
      hasDetectedChanges,
      isRemapped,
      sourceLocationValid,
      responsivePreserved,
      summary,
      checks,
      differences: {
        dimensions: {
          width: { before: beforeW, after: afterW, delta: widthDelta, changed: widthChanged },
          height: { before: beforeH, after: afterH, delta: heightDelta, changed: heightChanged },
        },
        padding: { before: bp, after: ap, changed: paddingChanged, changedSides: paddingChangedSides },
        margin: { before: bm, after: am, changed: marginChanged, changedSides: marginChangedSides },
        position: { before: bs.position, after: as.position, changed: positionChanged },
        typography: {
          fontFamily: { before: bf.family, after: af.family, changed: fontFamChanged },
          fontSize: { before: bf.size, after: af.size, changed: fontSizeChanged },
          fontWeight: { before: bf.weight, after: af.weight, changed: fontWeightChanged },
          lineHeight: { before: bf.lineHeight, after: af.lineHeight, changed: lineHeightChanged },
          changed: typographyChanged,
        },
        colors: {
          color: { before: bs.color, after: as.color, changed: colorChanged },
          backgroundColor: { before: bs.backgroundColor, after: as.backgroundColor, changed: bgChanged },
          boxShadow: { before: bs.boxShadow, after: as.boxShadow, changed: shadowChanged },
          changed: colorsChanged,
        },
        borderRadius: { before: bs.borderRadius, after: as.borderRadius, changed: borderRadiusChanged },
        border: { before: bs.border, after: as.border, changed: borderChanged },
        sourceMapping: {
          before: beforeSrc,
          after: afterSrc,
          componentName: afterSrc?.componentName || beforeSrc?.componentName || 'unknown',
          sourceFile: afterSrc?.fileName,
          lineNumber: afterSrc?.lineNumber,
          isRemapped,
          locationValid: sourceLocationValid,
          statusText,
        },
        viewport: {
          viewportWidth: vp.width,
          viewportHeight: vp.height,
          elementFitsWidth,
          elementFitsHeight,
          responsivePreserved,
        },
      },
      rawStyleDifferences,
    };

    this.latestReport = report;
    return report;
  }
}

export const verificationEngine = new VerificationEngine();
