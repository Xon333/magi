package checkpin

import (
	"strings"
	"sync"
)

// RunID identifies a delivery. A run ID must contain a non-space character.
type RunID string

// Outcome is the check's verdict. Only Pass permits finalization.
type Outcome uint8

const (
	Unknown Outcome = iota
	Pass
	Fail
)

func (o Outcome) String() string {
	switch o {
	case Pass:
		return "pass"
	case Fail:
		return "fail"
	default:
		return "unknown"
	}
}

// Request is a claim for a comparison.
type Request struct {
	Key   Comparison
	RunID RunID
}

// Verdict binds a check outcome to a request.
type Verdict struct {
	Key     Comparison
	RunID   RunID
	Outcome Outcome
}

// Approval binds an answer to a request.
type Approval struct {
	Key     Comparison
	RunID   RunID
	Granted bool
}

func (r Request) Verdict(o Outcome) Verdict {
	return Verdict{Key: r.Key, RunID: r.RunID, Outcome: o}
}

func (r Request) Approve(granted bool) Approval {
	return Approval{Key: r.Key, RunID: r.RunID, Granted: granted}
}

// Result records a finalization. Seq is local to the ledger.
type Result struct {
	Key      Comparison
	RunID    RunID
	Seq      uint64
	Replayed bool
}

// Ledger is safe for concurrent use. Its zero value is ready to use.
// A Ledger must not be copied after first use.
type Ledger struct {
	mu      sync.Mutex
	current map[Subject]Comparison
	claims  map[Comparison]RunID
	retired map[Request]struct{}
	final   map[Comparison]Result
	seq     uint64
}

// New returns an empty ledger.
func New() *Ledger { return &Ledger{} }

func (l *Ledger) init() {
	if l.current == nil {
		l.current = make(map[Subject]Comparison)
		l.claims = make(map[Comparison]RunID)
		l.retired = make(map[Request]struct{})
		l.final = make(map[Comparison]Result)
	}
}

// Begin claims a current comparison or returns the existing winning request.
func (l *Ledger) Begin(c Comparison, run RunID) (Request, bool, error) {
	req := Request{Key: c.normalized(), RunID: run}
	if !req.valid() {
		return Request{}, false, req.refuse("begin", ErrInvalidComparison, "")
	}

	l.mu.Lock()
	defer l.mu.Unlock()
	l.init()
	key := req.Key
	subject := key.Subject()
	if current, ok := l.current[subject]; ok {
		if err := req.checkCurrent("begin", current); err != nil {
			return Request{}, false, err
		}
	} else {
		l.current[subject] = key
	}
	if winner, ok := l.claims[key]; ok {
		return Request{Key: key, RunID: winner}, false, nil
	}
	if _, retired := l.retired[req]; retired {
		return Request{}, false, req.refuse("begin", ErrDuplicateRun, "run was invalidated")
	}
	l.claims[key] = run
	return req, true, nil
}

// SetCurrent changes a subject's revisions. If the subject later returns to an
// unfinished comparison, it needs a fresh claim with a different run ID.
func (l *Ledger) SetCurrent(c Comparison) error {
	key := c.normalized()
	if !key.valid() {
		return &Error{Op: "set_current", Reason: ErrInvalidComparison, Key: key}
	}

	l.mu.Lock()
	defer l.mu.Unlock()
	l.init()
	subject := key.Subject()
	if l.current[subject] != key {
		if run, claimed := l.claims[key]; claimed {
			if _, recorded := l.final[key]; !recorded {
				l.retired[Request{Key: key, RunID: run}] = struct{}{}
				delete(l.claims, key)
			}
		}
		l.current[subject] = key
	}
	return nil
}

// Finish checks the claim, verdict and approval and records at most one result
// for a comparison. It returns an existing result for a matching replay.
func (l *Ledger) Finish(req Request, v Verdict, a Approval) (Result, error) {
	req.Key = req.Key.normalized()
	if !req.valid() {
		return Result{}, req.refuse("finish", ErrInvalidComparison, "")
	}
	v.Key = v.Key.normalized()
	a.Key = a.Key.normalized()

	l.mu.Lock()
	defer l.mu.Unlock()
	key := req.Key
	if result, ok := l.final[key]; ok {
		if result.RunID != req.RunID || v != req.Verdict(Pass) || a != req.Approve(true) {
			return Result{}, req.refuse("finish", ErrConflictingFinal, "")
		}
		result.Replayed = true
		return result, nil
	}
	winner, claimed := l.claims[key]
	_, retired := l.retired[req]
	if (claimed && winner != req.RunID) || (!claimed && !retired) {
		detail := "comparison has no claim"
		if claimed {
			detail = "first run=" + string(winner)
		}
		return Result{}, req.refuse("finish", ErrDuplicateRun, detail)
	}
	if err := req.checkCurrent("finish", l.current[key.Subject()]); err != nil {
		return Result{}, err
	}
	if retired {
		return Result{}, req.refuse("finish", ErrDuplicateRun, "run was invalidated")
	}
	if v.Key != key || v.RunID != req.RunID {
		return Result{}, req.refuse("finish", ErrLateVerdict, "verdict for "+v.Key.Base+".."+v.Key.Head+" run="+string(v.RunID))
	}
	if v.Outcome != Pass {
		return Result{}, req.refuse("finish", ErrRejectedVerdict, "outcome "+v.Outcome.String())
	}
	if !a.Granted {
		return Result{}, req.refuse("finish", ErrApprovalMissing, "")
	}
	if a.Key != key || a.RunID != req.RunID {
		return Result{}, req.refuse("finish", ErrApprovalMismatch, "")
	}

	l.seq++
	result := Result{Key: key, RunID: req.RunID, Seq: l.seq}
	l.final[key] = result
	return result, nil
}

func (r Request) checkCurrent(op string, current Comparison) error {
	if r.Key.Head != current.Head {
		return r.refuse(op, ErrStaleHead, "current head "+current.Head)
	}
	if r.Key.Base != current.Base {
		return r.refuse(op, ErrStaleBase, "current base "+current.Base)
	}
	return nil
}

func (r Request) refuse(op string, reason Reason, detail string) error {
	return &Error{Op: op, Reason: reason, Key: r.Key, RunID: r.RunID, Detail: detail}
}

func (r Request) valid() bool {
	return r.Key.valid() && strings.TrimSpace(string(r.RunID)) != ""
}
