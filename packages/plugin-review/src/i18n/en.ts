/** The review plugin's strings in en. */
export const en = {
    review_queue: "Review queue",
    review_queue_count: "Review queue ({{count}})",
    review_queue_title: "Review queue: {{collection}}",
    review_queue_empty: "Nothing is waiting for review.",
    review_queue_loading: "Loading proposed changes…",
    review_queue_error: "Could not load the review queue: {{message}}",
    review_approve: "Approve",
    review_reject: "Reject",
    review_approve_selected: "Approve {{count}}",
    review_reject_selected: "Reject {{count}}",
    review_select_change: "Select this change",
    review_select_all: "Select all",
    review_op_insert: "Insert",
    review_op_update: "Update",
    review_op_delete: "Delete",
    review_no_reason: "No reason given",
    review_actor_unknown: "Unknown proposer",
    review_field: "Field",
    review_before: "Before",
    review_after: "After",
    review_empty_value: "empty",
    review_no_changes: "Changes nothing",
    review_keyboard_hint: "j / k to move · a to approve · r to reject · space to select",
    review_note_placeholder: "Note for the proposer (optional)",
    review_approved_toast: "Changes approved: {{count}}",
    review_rejected_toast: "Changes rejected: {{count}}",
    review_decide_error: "Could not save the decision: {{message}}",
    review_row: "Row {{id}}",
    review_new_row: "New row",
    review_close: "Close",
    review_pending_rows: "Rows waiting in “{{value}}”",
    review_proposed_at: "Proposed {{date}}",
    review_reload: "Reload",
    review_own_change: "You proposed this change; another reviewer approves it.",
    review_current_value: "Now: {{value}}",
    review_hidden_value: "You may not read this value",
    review_conflict_changed: "This row has changed since the change was proposed.",
    review_conflict_missing: "This row is gone, or you can no longer read it.",
    review_conflict_unseen: "The proposer could not read this row, so there is nothing to compare it with.",
    review_blocked_conflict: "Out of date: reject it, or ask for a new proposal.",
    review_blocked_hidden: "Someone who can read every value approves it."
};

/** Every key the review plugin translates. */
export type ReviewTranslationKey = keyof typeof en;

/** A bundle: a string for every key. */
export type ReviewTranslations = Record<ReviewTranslationKey, string>;
