/**
 * Standardized SelectedElement Object Contract for UI Bridge
 */

export interface ElementBoxSpacing {
  top: string;
  right: string;
  bottom: string;
  left: string;
  shorthand: string;
}

export interface ElementFontStyles {
  family: string;
  size: string;
  weight: string;
  lineHeight: string;
  style: string;
}

export interface SelectedElementStyles {
  color: string;
  backgroundColor: string;
  font: ElementFontStyles;
  borderRadius: string;
  border: string;
  position: string;
  display: string;
  boxSizing: string;
  padding: ElementBoxSpacing;
  margin: ElementBoxSpacing;
  zIndex: string;
  overflow: string;
  opacity: string;
  boxShadow: string;
  flexDirection?: string;
  justifyContent?: string;
  alignItems?: string;
  gap?: string;
  rawComputed: Record<string, string>;
}

export interface SelectedElementLayout {
  width: number;
  height: number;
  x: number;
  y: number;
  top: number;
  left: number;
  right: number;
  bottom: number;
}

export interface HierarchyNode {
  tagName: string;
  id?: string;
  classes: string[];
  role?: string;
}

export interface SelectedElementViewport {
  width: number;
  height: number;
  scrollX: number;
  scrollY: number;
  devicePixelRatio: number;
}

export interface SelectedElementPage {
  url: string;
  pathname: string;
  hash: string;
  search: string;
  title: string;
}

export interface SelectedElementSource {
  componentName: string;
  fileName?: string;
  lineNumber?: number;
  columnNumber?: number;
  componentHierarchy: string[];
}

export interface SelectedElement {
  id: string;
  timestamp: number;
  element: {
    tagName: string;
    id?: string;
    classList: string[];
    attributes: Record<string, string>;
    text: string;
    xpath?: string;
    cssSelector: string;
  };
  styles: SelectedElementStyles;
  layout: SelectedElementLayout;
  hierarchy: HierarchyNode[];
  viewport: SelectedElementViewport;
  page: SelectedElementPage;
  source?: SelectedElementSource;
  tabId?: number;
  pageSessionId?: string;
}

export interface SourceContextExcerpt {
  filePath: string;
  resolvedAbsolutePath: string;
  targetLine: number;
  startLine: number;
  endLine: number;
  surroundingCode: string;
  targetLineContent: string;
  componentName: string;
}

export interface ProblemReportRequest {
  elementData: SelectedElement;
  userProblemDescription: string;
}

export interface AIDiagnosis {
  problem: string;
  likelyCause: string;
  affectedFile: string;
  affectedLocation: string;
  recommendedChange: string;
  constraints: string;
  verification: string;
}

export interface StructuredAIPrompt {
  target: string;
  sourceLocation: string;
  currentState: string;
  problem: string;
  requestedChange: string;
  implementationGuidance: string;
  constraints: string;
  verificationRequirements: string;
  fullPromptText: string;
  generatedAt: number;
  usedEngine: 'openai' | 'heuristic-local';
  diagnosis?: AIDiagnosis;
  sourceMappingStatus?: 'mapped' | 'fallback' | 'failed';
  elementId?: string;
  pageSessionId?: string;
  tabId?: number;
}

export interface AnalysisResponse {
  success: boolean;
  diagnosis: AIDiagnosis;
  prompt: StructuredAIPrompt;
  sourceMappingStatus: 'mapped' | 'fallback' | 'failed';
  sourceMappingFailureReason?: string;
}

export interface ElementSnapshot {
  id: string;
  label: 'before' | 'after';
  timestamp: number;
  selector: string;
  tagName: string;
  elementData?: SelectedElement;
  layout: SelectedElementLayout;
  styles: Record<string, string>;
  htmlSnippet: string;
  source?: SelectedElementSource;
}

export interface StyleDifference {
  property: string;
  before: string;
  after: string;
  delta?: string | number;
}

export interface VerificationCheckItem {
  id: string;
  category: 'property_change' | 'source_mapping' | 'responsive_behavior' | 'layout' | 'typography' | 'color';
  label: string;
  status: 'passed' | 'warning' | 'failed';
  icon: '✓' | '⚠' | 'ℹ';
  message: string;
  details?: Record<string, any>;
}

export interface VerificationReport {
  beforeId: string;
  afterId: string;
  selector: string;
  componentName: string;
  timestamp: number;
  hasDetectedChanges: boolean;
  isRemapped: boolean;
  sourceLocationValid: boolean;
  responsivePreserved: boolean;
  summary: string[];
  checks: VerificationCheckItem[];
  differences: {
    dimensions: {
      width: { before: number; after: number; delta: number; changed: boolean };
      height: { before: number; after: number; delta: number; changed: boolean };
    };
    padding: { before: ElementBoxSpacing; after: ElementBoxSpacing; changed: boolean; changedSides: string[] };
    margin: { before: ElementBoxSpacing; after: ElementBoxSpacing; changed: boolean; changedSides: string[] };
    position: { before: string; after: string; changed: boolean };
    typography: {
      fontFamily: { before: string; after: string; changed: boolean };
      fontSize: { before: string; after: string; changed: boolean };
      fontWeight: { before: string; after: string; changed: boolean };
      lineHeight: { before: string; after: string; changed: boolean };
      changed: boolean;
    };
    colors: {
      color: { before: string; after: string; changed: boolean };
      backgroundColor: { before: string; after: string; changed: boolean };
      boxShadow: { before: string; after: string; changed: boolean };
      changed: boolean;
    };
    borderRadius: { before: string; after: string; changed: boolean };
    border: { before: string; after: string; changed: boolean };
    sourceMapping: {
      before: SelectedElementSource | null;
      after: SelectedElementSource | null;
      componentName: string;
      sourceFile?: string;
      lineNumber?: number;
      isRemapped: boolean;
      locationValid: boolean;
      statusText: string;
    };
    viewport: {
      viewportWidth: number;
      viewportHeight: number;
      elementFitsWidth: boolean;
      elementFitsHeight: boolean;
      responsivePreserved: boolean;
    };
  };
  rawStyleDifferences: StyleDifference[];
}

export interface SnapshotComparisonResult {
  beforeId: string;
  afterId: string;
  selector: string;
  styleDifferences: StyleDifference[];
  dimensionDifferences: {
    widthDelta: number;
    heightDelta: number;
  };
  hasChanges: boolean;
  comparedAt: number;
  verificationReport?: VerificationReport;
}

export type WebSocketMessageType =
  | 'AUTH'
  | 'AUTH_OK'
  | 'AUTH_ERROR'
  | 'ERROR'
  | 'CONNECTION_INIT'
  | 'CONNECTION_ACK'
  | 'HEARTBEAT'
  | 'HEARTBEAT_ACK'
  | 'INSPECT_MODE_TOGGLE'
  | 'INSPECT_MODE_STATUS'
  | 'ELEMENT_SELECTED'
  | 'ANALYSIS_REQUEST'
  | 'ANALYSIS_RESULT'
  | 'SNAPSHOT_RECORD'
  | 'SNAPSHOT_DIFF_REQUEST'
  | 'SNAPSHOT_DIFF_RESULT'
  | 'VERIFICATION_BASELINE_RECORD'
  | 'VERIFICATION_RUN'
  | 'VERIFICATION_RESULT'
  | 'VERIFICATION_ERROR'
  | 'SERVER_STATUS_UPDATE'
  | 'TASK_STAGED';

export interface WebSocketMessage<T = unknown> {
  type: WebSocketMessageType;
  clientId?: string;
  clientType?: 'extension' | 'panel' | 'ide-agent';
  payload: T;
  timestamp: number;
}

export interface StagedTask {
  taskId: string;
  elementId: string;
  selectedElement: SelectedElement;
  component: string;
  sourceFile: string;
  sourceLine: number;
  sourceColumn: number;
  pageUrl: string;
  pageSessionId: string;
  problemDescription: string;
  generatedAIPrompt: string;
  codeContext: string;
  constraints: string;
  verificationRequirements: string;
  stagedAt: number;

  // Key aliases matching prompt requirements for direct property access
  'selected element'?: SelectedElement;
  'source file'?: string;
  'source line/column'?: string;
  'page URL'?: string;
  'problem description'?: string;
  'generated AI prompt'?: string;
  'code context'?: string;
  'verification requirements'?: string;
}

export interface StageTaskRequest {
  element: SelectedElement;
  prompt: StructuredAIPrompt;
  userProblemDescription?: string;
  pageSessionId?: string;
  tabId?: number;
}

export interface StageTaskResponse {
  success: boolean;
  message: string;
  task?: StagedTask;
  error?: string;
}
