/**
 * NEXUS multi-agent workflow engine — status state machine (Phase 1B)
 *
 * Defines the legal transitions between the 11 workflow statuses. The DB
 * layer (database.mjs) guarantees a status is a known value; this module
 * guarantees a status *change* is a legal step in the lifecycle. Agents
 * and clients can therefore never skip stages (e.g. CREATED -> COMPLETED)
 * or resurrect terminal workflows.
 *
 * Pure logic — no I/O, no DB access, zero dependencies.
 *
 * Lifecycle:
 *
 *   CREATED -> DESIGNING -> AWAITING_DESIGN_APPROVAL
 *     -> DESIGN_APPROVED -> IMPLEMENTING -> REVIEWING
 *     -> AWAITING_FINAL_APPROVAL -> COMPLETED
 *
 * Side exits:
 *   - DESIGNING revisits after a rejected design (AWAITING_DESIGN_APPROVAL)
 *   - IMPLEMENTING revisits after review feedback (REVIEWING)
 *   - any active state can end in REJECTED / FAILED / CANCELLED
 *   - COMPLETED / REJECTED / FAILED / CANCELLED are terminal (no exits)
 *
 * @module workflows/machine
 */

import { WORKFLOW_STATUSES } from './database.mjs';

// Literal status values (must match the database.mjs enum exactly — the
// check below turns any future drift into a loud startup failure).
const CREATED = 'CREATED';
const DESIGNING = 'DESIGNING';
const AWAITING_DESIGN_APPROVAL = 'AWAITING_DESIGN_APPROVAL';
const DESIGN_APPROVED = 'DESIGN_APPROVED';
const IMPLEMENTING = 'IMPLEMENTING';
const REVIEWING = 'REVIEWING';
const AWAITING_FINAL_APPROVAL = 'AWAITING_FINAL_APPROVAL';
const COMPLETED = 'COMPLETED';
const REJECTED = 'REJECTED';
const FAILED = 'FAILED';
const CANCELLED = 'CANCELLED';

{
  const enumSet = new Set(WORKFLOW_STATUSES);
  for (const s of [CREATED, DESIGNING, AWAITING_DESIGN_APPROVAL, DESIGN_APPROVED, IMPLEMENTING, REVIEWING, AWAITING_FINAL_APPROVAL, COMPLETED, REJECTED, FAILED, CANCELLED]) {
    if (!enumSet.has(s)) {
      throw new Error(`workflows/machine: "${s}" missing from WORKFLOW_STATUSES — update the transition table to match database.mjs`);
    }
  }
}

/**
 * status -> array of statuses it may transition to (empty = terminal).
 * Frozen so callers cannot mutate the machine at runtime.
 */
export const ALLOWED_TRANSITIONS = Object.freeze({
  [CREATED]: Object.freeze([DESIGNING, FAILED, CANCELLED]),
  [DESIGNING]: Object.freeze([AWAITING_DESIGN_APPROVAL, FAILED, CANCELLED]),
  [AWAITING_DESIGN_APPROVAL]: Object.freeze([DESIGN_APPROVED, DESIGNING, REJECTED, FAILED, CANCELLED]),
  [DESIGN_APPROVED]: Object.freeze([IMPLEMENTING, REJECTED, FAILED, CANCELLED]),
  [IMPLEMENTING]: Object.freeze([REVIEWING, FAILED, CANCELLED]),
  [REVIEWING]: Object.freeze([AWAITING_FINAL_APPROVAL, IMPLEMENTING, REJECTED, FAILED, CANCELLED]),
  [AWAITING_FINAL_APPROVAL]: Object.freeze([COMPLETED, REVIEWING, REJECTED, FAILED, CANCELLED]),
  [COMPLETED]: Object.freeze([]),
  [REJECTED]: Object.freeze([]),
  [FAILED]: Object.freeze([]),
  [CANCELLED]: Object.freeze([]),
});

/** Raised when a requested transition is not part of the lifecycle. Carries HTTP 409 semantics. */
export class WorkflowTransitionError extends Error {
  /**
   * @param {string} from current status
   * @param {string} to requested status
   */
  constructor(from, to) {
    const allowed = ALLOWED_TRANSITIONS[from] ?? [];
    const reason = allowed.length
      ? `allowed: ${allowed.join(', ')}`
      : `terminal state`;
    super(`Illegal workflow transition ${from} -> ${to} (${reason}).`);
    this.name = 'WorkflowTransitionError';
    this.code = 'WORKFLOW_TRANSITION';
    this.from = from;
    this.to = to;
    this.allowed = allowed;
    this.status = 409;
  }
}

/** @returns {boolean} true if `status` is one of the terminal states */
export function isTerminal(status) {
  return Array.isArray(ALLOWED_TRANSITIONS[status]) && ALLOWED_TRANSITIONS[status].length === 0;
}

/** @returns {boolean} true if moving from -> to is a legal lifecycle step */
export function canTransition(from, to) {
  return Array.isArray(ALLOWED_TRANSITIONS[from]) && ALLOWED_TRANSITIONS[from].includes(to);
}

/**
 * Throws {@link WorkflowTransitionError} unless from -> to is legal.
 * @throws {WorkflowTransitionError}
 */
export function assertTransition(from, to) {
  if (!canTransition(from, to)) throw new WorkflowTransitionError(from, to);
}