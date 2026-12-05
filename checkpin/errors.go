package checkpin

import "errors"

// Reason is a stable refusal code and an errors.Is target.
type Reason string

// Refusal codes.
const (
	ErrInvalidComparison Reason = "invalid_comparison"
	ErrStaleHead         Reason = "stale_head"
	ErrStaleBase         Reason = "stale_base"
	ErrDuplicateRun      Reason = "duplicate_run"
	ErrLateVerdict       Reason = "late_verdict"
	ErrRejectedVerdict   Reason = "rejected_verdict"
	ErrApprovalMissing   Reason = "approval_missing"
	ErrApprovalMismatch  Reason = "approval_mismatch"
	ErrConflictingFinal  Reason = "conflicting_final"
)

func (r Reason) Error() string { return string(r) }

// Error describes a refused operation.
type Error struct {
	Op     string
	Reason Reason
	Key    Comparison
	RunID  RunID
	Detail string
}

func (e *Error) Error() string {
	message := e.Op + ": " + string(e.Reason)
	if e.Detail != "" {
		message += " (" + e.Detail + ")"
	}
	return message
}

func (e *Error) Unwrap() error { return e.Reason }

// ReasonOf returns the refusal code or an empty string for other errors.
func ReasonOf(err error) string {
	var refusal *Error
	if errors.As(err, &refusal) {
		return string(refusal.Reason)
	}
	var reason Reason
	if errors.As(err, &reason) {
		return string(reason)
	}
	return ""
}
