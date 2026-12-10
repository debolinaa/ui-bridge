import {
  AIDiagnosis,
  SelectedElement,
  SourceContextExcerpt,
  StructuredAIPrompt,
} from './types/index.js';
import { config } from './config.js';

export interface IAIEngine {
  generateCodingPrompt(
    elementData: SelectedElement | any,
    sourceContext: SourceContextExcerpt | null,
    userProblemDescription: string
  ): Promise<StructuredAIPrompt>;
}

export class AIEngine implements IAIEngine {
  /**
   * Generates both the 7-part diagnostic analysis and the 8-section coding agent prompt
   */
  public async generateCodingPrompt(
    elementData: SelectedElement | any,
    sourceContext: SourceContextExcerpt | null,
    userProblemDescription: string
  ): Promise<StructuredAIPrompt> {
    const apiKey = config.openaiApiKey?.trim();

    if (apiKey) {
      try {
        return await this.generateWithOpenAI(elementData, sourceContext, userProblemDescription, apiKey);
      } catch (error) {
        console.warn('[AIEngine] OpenAI generation failed, falling back to heuristic engine:', error);
        return this.generateWithHeuristic(elementData, sourceContext, userProblemDescription);
      }
    }

    return this.generateWithHeuristic(elementData, sourceContext, userProblemDescription);
  }

  /**
   * Deterministic local heuristic engine (operates offline with zero hallucination)
   */
  public generateWithHeuristic(
    elementData: SelectedElement | any,
    sourceContext: SourceContextExcerpt | null,
    userProblemDescription: string
  ): StructuredAIPrompt {
    const tag = (elementData.element?.tagName || elementData.tagName || 'DIV').toLowerCase();
    const classList: string[] = elementData.element?.classList || elementData.classNames || [];
    const classes = classList.length > 0 ? `.${classList.join('.')}` : '';
    const selector = elementData.element?.cssSelector || `${tag}${classes}`;

    const source = elementData.source || elementData.reactMetadata;
    const compName = source?.componentName || tag.toUpperCase();

    // Source mapping status verification: NEVER invent source if missing
    const hasResolvedSource = !!(sourceContext?.filePath || source?.fileName);
    const mappingStatus: 'mapped' | 'fallback' | 'failed' = hasResolvedSource
      ? (sourceContext?.resolvedAbsolutePath ? 'mapped' : 'fallback')
      : 'failed';

    const rawFilePath = sourceContext?.filePath || source?.fileName;
    const filePath = rawFilePath || '[UNRESOLVED - Source mapping failed]';
    const line = sourceContext?.targetLine || source?.lineNumber;
    const col = source?.columnNumber;
    const locationStr = line ? `Line ${line}${col ? `, Column ${col}` : ''}` : '[UNRESOLVED - Line unavailable]';

    // Extract styles & layout safely across format versions
    const styles = elementData.styles || elementData.computedStyles || {};
    const layout = elementData.layout || elementData.dimensions || { width: 0, height: 0, x: 0, y: 0 };
    const fontDesc = styles.font
      ? `${styles.font.size} / ${styles.font.weight} (${styles.font.family})`
      : `${styles.fontSize || '14px'} / ${styles.fontWeight || '400'}`;
    const paddingDesc = styles.padding?.shorthand || styles.padding || '0px';
    const marginDesc = styles.margin?.shorthand || styles.margin || '0px';

    const keyStyles = [
      `Dimensions: ${Math.round(layout.width)}px × ${Math.round(layout.height)}px (at x: ${Math.round(layout.x)}, y: ${Math.round(layout.y)})`,
      `Color: ${styles.color}`,
      `Background: ${styles.backgroundColor}`,
      `Font: ${fontDesc}`,
      `Box Model: padding: ${paddingDesc}, margin: ${marginDesc}, border-radius: ${styles.borderRadius || '0px'}, border: ${styles.border || 'none'}`,
      `Display/Position: ${styles.display || 'block'} (${styles.position || 'static'})`,
      styles.zIndex && styles.zIndex !== 'auto' ? `Z-Index: ${styles.zIndex}` : null,
      styles.overflow ? `Overflow: ${styles.overflow}` : null,
    ]
      .filter(Boolean)
      .join('\n- ');

    const hierarchy = elementData.hierarchy || elementData.domHierarchy || [];
    const domPath = hierarchy
      .map((n: any) => n.tagName || n.tag)
      .concat(tag)
      .join(' > ');

    const textContent = elementData.element?.text || elementData.textContent || '';
    const viewport = elementData.viewport || { width: 1440, height: 900 };
    const pageUrl = elementData.page?.url || elementData.url || 'http://localhost:5173/';
    const pageRoute = elementData.page?.pathname || '/';

    // 1. Construct the 7-part AI Diagnostic Breakdown
    const diagnosis: AIDiagnosis = {
      problem: userProblemDescription.trim() || `Visual/styling defect observed on <${tag}> inside <${compName} />`,
      likelyCause: hasResolvedSource
        ? `Styling rules or inline CSS in ${filePath} around line ${line || 1} conflicting with required layout or theme criteria.`
        : `Unable to pinpoint exact source line. Inspect DOM selector "${selector}" in project workspace.`,
      affectedFile: filePath,
      affectedLocation: locationStr,
      recommendedChange: `Adjust CSS properties (dimensions, padding, margin, color, or alignment) in <${compName} /> to satisfy: "${userProblemDescription.trim()}"`,
      constraints: `Preserve component responsive behavior across viewport sizes, retain existing props, and avoid visual regressions on sibling components.`,
      verification: `Confirm Vite dev server updates without errors, re-inspect element in UI Bridge, and verify updated computed dimensions and styles.`,
    };

    // 2. Construct the 8-section Clean Coding Agent Prompt
    const target = [
      `Component: <${compName} />`,
      `DOM Element: ${selector}`,
      `Page: ${pageRoute}`,
      `File: ${filePath}`,
      `Line/Col: ${locationStr}`,
    ].join('\n');

    const sourceLocation = sourceContext
      ? [
          `File: ${sourceContext.resolvedAbsolutePath}`,
          `Target Line: ${sourceContext.targetLine}`,
          `Code Context:`,
          '```tsx',
          sourceContext.surroundingCode,
          '```',
        ].join('\n')
      : hasResolvedSource
      ? [
          `File: ${filePath} (${locationStr})`,
          `Component: <${compName} />`,
          `Note: Source file identified, but surrounding code could not be directly loaded from disk.`,
        ].join('\n')
      : [
          `[UNRESOLVED - Source mapping failed]`,
          `No React dev source metadata detected on this element.`,
          `Search workspace for component <${compName} /> or element selector: ${selector}.`,
        ].join('\n');

    const currentState = [
      `- Rendered Text: "${textContent.trim().slice(0, 100)}"`,
      `- Key Computed Styles:`,
      `  - ${keyStyles}`,
      `- DOM Hierarchy: ${domPath}`,
      `- Page: ${pageUrl}`,
      `- Viewport: ${viewport.width}px × ${viewport.height}px`,
    ].join('\n');

    const problem = [
      `User Reported Defect: ${userProblemDescription.trim() || 'Visual / layout defect observed on target element.'}`,
      `Observed State: Element rendered as <${tag}> with classes "${classList.join(' ')}" does not match design intent or usability criteria.`,
    ].join('\n');

    const requestedChange = [
      `Modify <${compName} /> in ${filePath} to resolve:`,
      `"${userProblemDescription.trim()}"`,
      `Ensure visual appearance, alignment, and interactive states match expectations without unintended regressions.`,
    ].join('\n');

    const guidance = [
      `1. Open [${filePath}] ${line ? `and inspect around line ${line}` : 'and locate the target JSX element'}.`,
      `2. Identify the JSX element <${tag}> and its corresponding styling (classes, CSS module, or inline styles).`,
      `3. Apply the requested visual adjustments directly in the component or relevant stylesheet.`,
      `4. Verify flex/grid alignment, contrast ratios, and element clipping if applicable.`,
    ].join('\n');

    const constraints = [
      `- Do NOT break responsive behavior across viewport sizes.`,
      `- Maintain semantic HTML structure and accessibility standards.`,
      `- Preserve existing component props and data-flow unless explicitly requested.`,
      `- Follow the project's existing CSS styling conventions.`,
    ].join('\n');

    const verificationRequirements = [
      `1. Save changes and ensure Vite dev server reloads without syntax or type errors.`,
      `2. Verify in Chrome that the visual defect is corrected on <${compName} />.`,
      `3. Re-run UI Bridge inspection to confirm updated computed styles (e.g. contrast, dimensions, alignment).`,
    ].join('\n');

    const fullPromptText = this.assembleFullPrompt({
      target,
      sourceLocation,
      currentState,
      problem,
      requestedChange,
      implementationGuidance: guidance,
      constraints,
      verificationRequirements,
      generatedAt: Date.now(),
      usedEngine: 'heuristic-local',
      diagnosis,
      sourceMappingStatus: mappingStatus,
    });

    return {
      target,
      sourceLocation,
      currentState,
      problem,
      requestedChange,
      implementationGuidance: guidance,
      constraints,
      verificationRequirements,
      fullPromptText,
      generatedAt: Date.now(),
      usedEngine: 'heuristic-local',
      diagnosis,
      sourceMappingStatus: mappingStatus,
    };
  }

  /**
   * OpenAI API integration
   */
  private async generateWithOpenAI(
    elementData: SelectedElement | any,
    sourceContext: SourceContextExcerpt | null,
    userProblemDescription: string,
    apiKey: string
  ): Promise<StructuredAIPrompt> {
    const systemPrompt = `You are UI Bridge AI Engine, an expert frontend diagnostic and prompt engineering system.
You analyze rendered React UI elements, computed CSS, DOM hierarchy, and source code excerpts to create:
1. A structured 7-part technical diagnosis (problem, likelyCause, affectedFile, affectedLocation, recommendedChange, constraints, verification).
2. A separate, clean 8-section coding agent prompt (target, sourceLocation, currentState, problem, requestedChange, implementationGuidance, constraints, verificationRequirements).

CRITICAL RULE ON SOURCE LOCATIONS:
Do NOT invent or hallucinate source file paths or line numbers if reliable source information is unavailable.
If source mapping is missing or failed, explicitly state "[UNRESOLVED - Source mapping failed]" in affectedFile and sourceLocation.

You MUST respond strictly in valid JSON matching this schema:
{
  "diagnosis": {
    "problem": "string",
    "likelyCause": "string",
    "affectedFile": "string",
    "affectedLocation": "string",
    "recommendedChange": "string",
    "constraints": "string",
    "verification": "string"
  },
  "prompt": {
    "target": "string",
    "sourceLocation": "string",
    "currentState": "string",
    "problem": "string",
    "requestedChange": "string",
    "implementationGuidance": "string",
    "constraints": "string",
    "verificationRequirements": "string"
  }
}`;

    const tag = (elementData.element?.tagName || elementData.tagName || 'DIV').toLowerCase();
    const source = elementData.source || elementData.reactMetadata;
    const compName = source?.componentName || tag.toUpperCase();
    const hasResolvedSource = !!(sourceContext?.filePath || source?.fileName);

    const structuredContext = {
      userRequest: userProblemDescription,
      page: elementData.page?.pathname || elementData.page?.url || '/',
      component: compName,
      sourceFile: sourceContext?.filePath || source?.fileName || null,
      sourceLine: sourceContext?.targetLine || source?.lineNumber || null,
      sourceColumn: source?.columnNumber || null,
      element: {
        tagName: tag,
        id: elementData.element?.id,
        classList: elementData.element?.classList || elementData.classNames || [],
        text: (elementData.element?.text || elementData.textContent || '').trim().slice(0, 150),
        cssSelector: elementData.element?.cssSelector,
        attributes: elementData.element?.attributes || {},
      },
      computedStyles: {
        color: elementData.styles?.color,
        backgroundColor: elementData.styles?.backgroundColor,
        font: elementData.styles?.font,
        padding: elementData.styles?.padding?.shorthand || elementData.styles?.padding,
        margin: elementData.styles?.margin?.shorthand || elementData.styles?.margin,
        borderRadius: elementData.styles?.borderRadius,
        display: elementData.styles?.display,
        position: elementData.styles?.position,
      },
      layout: elementData.layout || elementData.dimensions,
      viewport: elementData.viewport,
      relevantSourceCode: sourceContext ? sourceContext.surroundingCode : null,
      sourceMappingAvailable: hasResolvedSource,
    };

    const response = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: config.openaiModel,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: JSON.stringify(structuredContext) },
        ],
        response_format: { type: 'json_object' },
        temperature: 0.2,
      }),
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`OpenAI API request failed (${response.status}): ${errText}`);
    }

    const data = (await response.json()) as any;
    const content = data.choices?.[0]?.message?.content;
    const parsed = JSON.parse(content);

    const diagnosis: AIDiagnosis = parsed.diagnosis || {
      problem: userProblemDescription,
      likelyCause: 'Computed style or layout conflict',
      affectedFile: sourceContext?.filePath || source?.fileName || '[UNRESOLVED]',
      affectedLocation: source?.lineNumber ? `Line ${source.lineNumber}` : '[UNRESOLVED]',
      recommendedChange: parsed.prompt?.requestedChange || 'Adjust CSS',
      constraints: 'Preserve layout integrity',
      verification: 'Re-inspect in UI Bridge',
    };

    const p = parsed.prompt || {};
    const fullPromptText = this.assembleFullPrompt({
      target: p.target || '',
      sourceLocation: p.sourceLocation || '',
      currentState: p.currentState || '',
      problem: p.problem || '',
      requestedChange: p.requestedChange || '',
      implementationGuidance: p.implementationGuidance || '',
      constraints: p.constraints || '',
      verificationRequirements: p.verificationRequirements || '',
      generatedAt: Date.now(),
      usedEngine: 'openai',
      diagnosis,
      sourceMappingStatus: hasResolvedSource ? 'mapped' : 'failed',
    });

    return {
      target: p.target,
      sourceLocation: p.sourceLocation,
      currentState: p.currentState,
      problem: p.problem,
      requestedChange: p.requestedChange,
      implementationGuidance: p.implementationGuidance,
      constraints: p.constraints,
      verificationRequirements: p.verificationRequirements,
      fullPromptText,
      generatedAt: Date.now(),
      usedEngine: 'openai',
      diagnosis,
      sourceMappingStatus: hasResolvedSource ? 'mapped' : 'failed',
    };
  }

  private assembleFullPrompt(sections: Omit<StructuredAIPrompt, 'fullPromptText'>): string {
    return [
      `### TARGET`,
      sections.target,
      ``,
      `### SOURCE LOCATION`,
      sections.sourceLocation,
      ``,
      `### CURRENT STATE`,
      sections.currentState,
      ``,
      `### PROBLEM`,
      sections.problem,
      ``,
      `### REQUESTED CHANGE`,
      sections.requestedChange,
      ``,
      `### IMPLEMENTATION GUIDANCE`,
      sections.implementationGuidance,
      ``,
      `### CONSTRAINTS`,
      sections.constraints,
      ``,
      `### VERIFICATION REQUIREMENTS`,
      sections.verificationRequirements,
    ].join('\n');
  }
}

export const aiEngine = new AIEngine();
