// ─── Skill Registry ───────────────────────────────────────────────

export interface SkillRegistry {
  schemaVersion: number;
  skills: SkillRecord[];
}

export interface SkillRecord {
  /** UUID, generated on first registration, permanent */
  id: string;
  /** From SKILL.md frontmatter */
  name: string;
  /** From frontmatter */
  description: string;
  /** Relative to project root (mutable metadata) */
  filePath: string;
  /** .claude/skills/ vs .claude/agents/ */
  type: 'skill' | 'agent';
  /** Increments on each accepted amendment */
  version: number;
  /** Domain tags for filtering and cohort analysis */
  tags: string[];
  /** File paths mentioned in the skill body */
  referencedFiles: string[];
  /** Tool names mentioned (Bash, Grep, etc.) */
  referencedTools: string[];
  /** Extracted from description/trigger conditions */
  triggerPatterns: string[];
  /** Files/tools that no longer exist (set by inspector) */
  brokenReferences: string[];
  /** ISO timestamp */
  lastModified: string;
  /** ISO timestamp of last staleness check */
  lastVerifiedAt: string;
  /** Where this skill came from: local (user-authored) or installed (from registry). Defaults to 'local'. */
  source?: SkillSource;
  /** Whether this skill was found in a global path (~/.claude/) vs project-local. Defaults to 'project'. */
  scope?: SkillScope;
}

export type SkillSource = 'local' | 'installed';
export type SkillScope = 'global' | 'project';

// ─── Run Log ──────────────────────────────────────────────────────

export interface SkillRun {
  /** UUID */
  id: string;
  /** Links to SkillRecord.id */
  skillId: string;
  /** Version of the skill at invocation time */
  skillVersion: number;
  /** ISO timestamp */
  timestamp: string;
  platform: Platform;
  /** User's intent, truncated to 200 chars */
  taskContext: string;
  /** Full input of a failed or partial run, kept locally for replay fixtures. Never synced. */
  input?: string;
  /** Earlier requests in the same session, oldest first. Failed runs only. */
  context?: string[];
  /** Git commit holding the files as they were at the request. Failed runs only. */
  snapshot?: string;
  /** Normalized labels for cohort analysis */
  taskTags: string[];
  outcome: RunOutcome;
  errorType?: ErrorType;
  /** Truncated error message */
  errorDetail?: string;
  userFeedback?: UserFeedback;
  /** Required. -1 if unmeasurable */
  durationMs: number;
  /** Set if running under an evaluation */
  amendmentId?: string;
  /** How this run was detected. Defaults to 'explicit' for backward compat. */
  /** Set when the agent reported the run itself, instead of a hook seeing it. */
  reportedBy?: 'agent';
  detectionMethod?: DetectionMethod;
  /** 0.0–1.0. Defaults to 1.0 for backward compat. */
  detectionConfidence?: number;
  /** All signals that contributed to detection. */
  detectionSignals?: DetectionSignal[];
}

export type Platform = 'claude' | 'codex' | 'gemini' | 'grok' | 'copilot' | 'cli';
export type RunOutcome = 'success' | 'failure' | 'partial' | 'unknown';
export type ErrorType = 'tool_not_found' | 'stale_reference' | 'wrong_routing' | 'runtime_error';
export type UserFeedback = 'positive' | 'negative' | 'correction';

// ─── Detection ────────────────────────────────────────────────────

export type DetectionMethod =
  | 'explicit'
  | 'read_skill_file'
  | 'tool_fingerprint'
  | 'file_overlap';

export interface DetectionSignal {
  method: DetectionMethod;
  confidence: number;
  skillId: string;
  evidence: string;
}

export interface DetectedSkillRun {
  signals: DetectionSignal[];
  primarySignal: DetectionSignal;
  compositeConfidence: number;
}

export interface DetectionSession {
  sessionId: string;
  skillId: string;
  skillVersion: number;
  openedAt: string;
  lastActivityAt: string;
  runId: string;
  startedAt: string;
  primaryMethod: DetectionMethod;
  compositeConfidence: number;
  taskContext: string;
  /** Full tool input, saved to the run only if it fails */
  input?: string;
  context?: string[];
  snapshot?: string;
  /** First tool error seen while the run was open */
  errorDetail?: string;
  signals: DetectionSignal[];
  platform?: Platform;
}

// ─── Runs Index (derived, rebuildable) ────────────────────────────

export interface RunsIndex {
  builtAt: string;
  entries: RunIndexEntry[];
}

export interface RunIndexEntry {
  id: string;
  skillId: string;
  skillVersion: number;
  timestamp: string;
  outcome: RunOutcome;
  platform: Platform;
}

// ─── Amendments ───────────────────────────────────────────────────

export interface Amendment {
  id: string;
  skillId: string;
  /** Version being amended */
  skillVersion: number;
  /** ISO timestamp */
  proposedAt: string;
  /** Human-readable explanation */
  reason: string;
  changeType: AmendmentChangeType;
  /** Unified diff of the SKILL.md change */
  diff: string;
  /** Run IDs that triggered this proposal */
  evidence: string[];
  evidenceSummary: EvidenceSummary;
  status: AmendmentStatus;
  /** 0-1, success rate on amended version */
  evaluationScore?: number;
  /** 0-1, success rate on original version */
  baselineScore?: number;
  /** How many runs in the evaluation */
  evaluationRunCount?: number;
  /** Exact skill bytes captured when the proposal was created. Older records are not replayable. */
  replaySnapshot?: {
    skillPath: string;
    baselineContent: string;
    candidateContent: string;
    baselineSha256: string;
    candidateSha256: string;
  };
  /** Immutable measured replay report; only set after a complete verdict. */
  evaluationReportPath?: string;
  evaluationReportSha256?: string;
  /** Git branch for the PR (branch mode only) */
  branchName?: string;
  /** Candidate commit created with the proposed branch; replay requires this exact revision. */
  branchCommit?: string;
  /** Path to backup of original file (in-place mode) */
  backupPath?: string;
  /** How this amendment was applied */
  applyMode?: 'in-place' | 'branch';
  /** ISO timestamp when accepted/merged */
  appliedAt?: string;
  /** skill-loop engine version that applied it */
  appliedByVersion?: string;
  /** Amendment ID if this is a rollback record */
  rollbackOf?: string;
  /** ISO timestamp of rollback */
  rollbackAt?: string;
}

export type AmendmentChangeType = 'trigger' | 'instruction' | 'reference' | 'output_format' | 'guard' | 'content_drift';
export type AmendmentStatus = 'proposed' | 'evaluating' | 'accepted' | 'applied_unmeasured' | 'rejected' | 'rolled_back';

export interface EvidenceSummary {
  failureRate: number;
  sampleSize: number;
  timeWindowDays: number;
}

// ─── Pattern Cache (derived, rebuildable) ─────────────────────────

export interface PatternCache {
  builtAt: string;
  runsJsonlMtime: string;
  patterns: SkillPattern[];
}

export interface SkillPattern {
  skillId: string;
  failureRate: number;
  totalRuns: number;
  negativeFeedbackRate: number;
  dominantErrorType?: ErrorType;
  stalenessScore: number;
  /** Number of commits in referenced directories since skill was last modified */
  driftScore: number;
  lastRunAt: string;
  trend: 'improving' | 'stable' | 'degrading' | 'insufficient_data';
}

// ─── External Sync ────────────────────────────────────────────────

/**
 * Sync plugins receive data AFTER core-level sanitization.
 * Sensitive fields (taskContext, errorDetail) are redacted by the core
 * before reaching the plugin. Plugins cannot access raw sensitive data
 * unless the user explicitly opts in via sync.allowSensitiveFields config.
 */
export interface SyncPlugin {
  name: string;
  version: string;
  /** Declare which events this plugin wants. Called before emit. */
  filter(run: SanitizedSkillRun): boolean;
  /** Emit a sync event. Must not throw — errors are swallowed and logged locally. */
  emit(event: SyncEvent): Promise<void>;
}

/**
 * A SkillRun with sensitive fields stripped by the core.
 * This is what plugins receive — never the raw SkillRun.
 */
export interface SanitizedSkillRun {
  id: string;
  skillId: string;
  skillVersion: number;
  timestamp: string;
  platform: Platform;
  /** Redacted to "[redacted]" unless sync.allowSensitiveFields is true */
  taskContext: string;
  taskTags: string[];
  outcome: RunOutcome;
  errorType?: ErrorType;
  /** Redacted to "[redacted]" unless sync.allowSensitiveFields is true */
  errorDetail?: string;
  durationMs: number;
  amendmentId?: string;
}

export type SyncPayload = Record<string, unknown>;

export type SyncEvent =
  | { type: 'run_completed'; payload: SanitizedSkillRun }
  | { type: 'amendment_proposed'; payload: SyncPayload }
  | { type: 'amendment_evaluated'; payload: SyncPayload }
  | { type: 'registry_updated'; payload: SyncPayload };

// ─── Configuration ────────────────────────────────────────────────

export interface DetectionConfig {
  /** Master switch. Default: true */
  enabled: boolean;
  /** Minimum composite confidence to log a run. Default: 0.6 */
  confidenceThreshold: number;
  /** Session window in milliseconds. Default: 300000 (5 minutes) */
  sessionWindowMs: number;
  /** Confidence weights per detection method */
  confidenceWeights: Record<DetectionMethod, number>;
  /** Which detection methods are active */
  enabledMethods: DetectionMethod[];
  /** When true, writes sub-threshold detections to runs-debug.jsonl */
  logBelowThreshold: boolean;
}

export interface SkillLoopConfig {
  schemaVersion: number;
  skillPaths: string[];
  /** Absolute paths to scan for global skills (default: ~/.claude/skills, ~/.claude/agents) */
  globalSkillPaths: string[];
  telemetryDir: string;
  thresholds: {
    failureRateAlert: number;
    negativeFeedbackAlert: number;
    deadSkillDays: number;
    amendmentImprovementMin: number;
    /** Failed runs needed before evaluate gives a verdict */
    minFailedRuns: number;
    rollbackWindowDays: number;
  };
  retention: {
    maxRunAgeDays: number;
    maxFileSizeMB: number;
  };
  sync: {
    plugins: string[];
    /** If true, taskContext and errorDetail are sent to sync plugins. Default: false (redacted). */
    allowSensitiveFields: boolean;
  };
  detection: DetectionConfig;
  parser: ParserConfig;
}

export interface ParserConfig {
  /** Additional regex patterns to exclude (merged with built-in defaults). */
  excludePatterns: string[];
  /** If true, replaces built-in defaults instead of merging. */
  excludePatternsOverride: boolean;
  /** Regex patterns that force-include a candidate (overrides exclusions). */
  includePatterns: string[];
  /** Which extraction sources are enabled. */
  sources: {
    backtick: boolean;
    codeBlock: boolean;
    table: boolean;
    plainText: boolean;
  };
}
