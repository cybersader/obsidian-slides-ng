/**
 * Pure decision for the reverse (preview → editor) cursor follow.
 *
 * Extracted from `SlidesNGView`'s `slides-ng-state` handler so the
 * gating logic is unit-testable without an Obsidian app or a live
 * iframe. The follow system has regressed several times; this keeps
 * the four guards honest:
 *
 *   1. the feature must be enabled,
 *   2. the iframe must NOT have just reloaded (a fresh Reveal boots at
 *      slide 0 and posts a transient state before the forward follow
 *      restores it — following that bounces the caret to the top on
 *      every save),
 *   3. the preview itself must have moved to a different (h, v) slide
 *      since its previous state message (the first message only sets
 *      the baseline, and intra-slide events like fragment steps post
 *      the same (h, v) and must never move the editor caret), and
 *   4. the reported position must actually differ from the last synced
 *      position (otherwise it's the echo of our own forward follow).
 */
export interface ReverseFollowDecisionInput {
  followPreviewInEditor: boolean;
  /** `Date.now()` at the moment the state message arrives. */
  now: number;
  /** Timestamp until which reverse-follow is suppressed post-reload. */
  suppressReverseFollowUntil: number;
  /** Slide index the preview now reports. */
  previewH: number;
  /** Vertical sub-slide index the preview now reports. */
  previewV: number;
  /**
   * Previous (h) position reported by the preview itself, or null before
   * the current iframe's first state message.
   */
  prevPreviewH: number | null;
  /** Previous (v) position reported by the preview itself. */
  prevPreviewV: number;
  /** Last (h) position we synced to the preview, or null if none. */
  syncedH: number | null;
  /** Last (v) position we synced to the preview. */
  syncedV: number;
}

export function shouldReverseFollow(input: ReverseFollowDecisionInput): boolean {
  if (!input.followPreviewInEditor) return false;
  // Within the post-reload suppression window → treat as re-init noise.
  if (input.now < input.suppressReverseFollowUntil) return false;
  // First state message from this preview only establishes the baseline.
  if (input.prevPreviewH === null) return false;
  // Same slide the preview already reported → intra-slide event (e.g. a
  // fragment step appearing/disappearing or a scene overlay toggle).
  if (
    input.previewH === input.prevPreviewH &&
    input.previewV === input.prevPreviewV
  ) {
    return false;
  }
  // Same position we last synced → this is our own forward-follow echo.
  return input.previewH !== input.syncedH || input.previewV !== input.syncedV;
}
