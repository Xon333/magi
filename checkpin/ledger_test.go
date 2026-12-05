package checkpin

import (
	"errors"
	"fmt"
	"sync"
	"testing"
)

var initial = Comparison{Project: "example/app", Change: "A", Head: "aaaaaaa", Base: "1111111"}

func TestComparison(t *testing.T) {
	got, err := (Comparison{" Example/APP ", " A ", " AAAAAAA ", " 1111111 "}).Normalize()
	if err != nil || got != initial {
		t.Fatalf("Normalize = %v, %v", got, err)
	}
	for _, different := range []Comparison{
		{"example/tools", "A", "aaaaaaa", "1111111"},
		{"example/app", "a", "aaaaaaa", "1111111"},
		{"example/app", "A", "bbbbbbb", "1111111"},
		{"example/app", "A", "aaaaaaa", "2222222"},
	} {
		key, err := different.Normalize()
		if err != nil || key == initial {
			t.Fatalf("distinct comparison = %v, %v", key, err)
		}
	}
	for _, invalid := range []Comparison{
		{" ", "A", "aaaaaaa", "1111111"},
		{"example/app", " ", "aaaaaaa", "1111111"},
		{"example/app", "A", " ", "1111111"},
		{"example/app", "A", "aaaaaaa", " "},
	} {
		_, err := invalid.Normalize()
		wantReason(t, err, ErrInvalidComparison)
	}
}

func wantReason(t *testing.T, err error, want Reason) {
	t.Helper()
	var refusal *Error
	if !errors.Is(err, want) || !errors.As(err, &refusal) || ReasonOf(fmt.Errorf("request: %w", err)) != string(want) {
		t.Fatalf("refusal = %v, want %s", err, want)
	}
}

func claim(t *testing.T, l *Ledger, key Comparison, run RunID) Request {
	t.Helper()
	req, claimed, err := l.Begin(key, run)
	if err != nil || !claimed || req.RunID != run {
		t.Fatalf("Begin = %v, %v, %v", req, claimed, err)
	}
	return req
}

func setCurrent(t *testing.T, l *Ledger, key Comparison) {
	t.Helper()
	if err := l.SetCurrent(key); err != nil {
		t.Fatal(err)
	}
}

func finalize(t *testing.T, l *Ledger, req Request) Result {
	t.Helper()
	result, err := l.Finish(req, req.Verdict(Pass), req.Approve(true))
	if err != nil {
		t.Fatal(err)
	}
	return result
}

func TestFinishRefusals(t *testing.T) {
	otherKey := initial
	otherKey.Base = "2222222"
	old := Request{Key: otherKey, RunID: "old"}
	loser := Request{Key: initial, RunID: "loser"}
	winner := Request{Key: initial, RunID: "winner"}
	otherRun := Request{Key: initial, RunID: "old"}
	bothMoved := otherKey
	bothMoved.Head = "bbbbbbb"

	tests := []struct {
		name    string
		current Comparison
		req     Request
		v       Verdict
		a       Approval
		want    Reason
	}{
		{"invalid before duplicate", bothMoved, Request{Key: initial}, Verdict{}, Approval{}, ErrInvalidComparison},
		{"duplicate before stale", bothMoved, loser, Verdict{}, Approval{}, ErrDuplicateRun},
		{"head before base", bothMoved, winner, Verdict{}, Approval{}, ErrStaleHead},
		{"base before verdict", otherKey, winner, Verdict{}, Approval{}, ErrStaleBase},
		{"verdict key before outcome", initial, winner, old.Verdict(Fail), Approval{}, ErrLateVerdict},
		{"verdict run before outcome", initial, winner, otherRun.Verdict(Fail), Approval{}, ErrLateVerdict},
		{"fail before approval", initial, winner, winner.Verdict(Fail), Approval{}, ErrRejectedVerdict},
		{"unknown before approval", initial, winner, winner.Verdict(Unknown), Approval{}, ErrRejectedVerdict},
		{"invalid outcome", initial, winner, winner.Verdict(255), Approval{}, ErrRejectedVerdict},
		{"zero approval", initial, winner, winner.Verdict(Pass), Approval{}, ErrApprovalMissing},
		{"denied before mismatch", initial, winner, winner.Verdict(Pass), old.Approve(false), ErrApprovalMissing},
		{"approval key", initial, winner, winner.Verdict(Pass), old.Approve(true), ErrApprovalMismatch},
		{"approval run", initial, winner, winner.Verdict(Pass), otherRun.Approve(true), ErrApprovalMismatch},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var l Ledger
			claim(t, &l, winner.Key, winner.RunID)
			setCurrent(t, &l, tt.current)
			_, err := l.Finish(tt.req, tt.v, tt.a)
			wantReason(t, err, tt.want)
			current := winner
			if tt.current != initial {
				current = claim(t, &l, tt.current, "next")
			}
			if got := finalize(t, &l, current); got.Seq != 1 || got.Replayed {
				t.Fatalf("refused call changed the ledger: %+v", got)
			}
		})
	}
}

func TestMoveAndReplay(t *testing.T) {
	l := New()
	first := claim(t, l, initial, "first")
	result := finalize(t, l, first)
	moved := initial
	moved.Base = "2222222"
	setCurrent(t, l, moved)
	_, _, err := l.Begin(initial, "old")
	wantReason(t, err, ErrStaleBase)
	headMoved := moved
	headMoved.Head = "bbbbbbb"
	setCurrent(t, l, headMoved)
	_, _, err = l.Begin(initial, "old")
	wantReason(t, err, ErrStaleHead)
	setCurrent(t, l, moved)
	replay := finalize(t, l, first)
	if !replay.Replayed || replay.Seq != result.Seq || replay.Key != result.Key || replay.RunID != result.RunID {
		t.Fatalf("replay = %+v after %+v", replay, result)
	}

	for _, bad := range []struct {
		req Request
		v   Verdict
		a   Approval
	}{
		{first, first.Verdict(Fail), first.Approve(true)},
		{first, first.Verdict(Pass), first.Approve(false)},
		{Request{Key: initial, RunID: "loser"}, first.Verdict(Pass), first.Approve(true)},
	} {
		_, err := l.Finish(bad.req, bad.v, bad.a)
		wantReason(t, err, ErrConflictingFinal)
	}

	second := claim(t, l, moved, "second")
	_, err = l.Finish(second, first.Verdict(Pass), second.Approve(true))
	wantReason(t, err, ErrLateVerdict)
	if result := finalize(t, l, second); result.Seq != 2 || result.Replayed {
		t.Fatalf("second comparison = %+v", result)
	}
}

func TestUnfinishedRunStaysInvalidAfterReturningToComparison(t *testing.T) {
	l := New()
	first := claim(t, l, initial, "first")
	earlyApproval := first.Approve(true)
	moved := initial
	moved.Base = "2222222"
	setCurrent(t, l, moved)
	for _, approval := range []Approval{earlyApproval, first.Approve(true)} {
		_, err := l.Finish(first, first.Verdict(Pass), approval)
		wantReason(t, err, ErrStaleBase)
	}
	setCurrent(t, l, initial)
	_, _, err := l.Begin(initial, first.RunID)
	wantReason(t, err, ErrDuplicateRun)
	_, err = l.Finish(first, first.Verdict(Pass), earlyApproval)
	wantReason(t, err, ErrDuplicateRun)
	finalize(t, l, claim(t, l, initial, "next"))
}

func TestConcurrentClaimsAndFinalization(t *testing.T) {
	const deliveries = 64
	l := New()
	type delivery struct {
		id      RunID
		winner  Request
		claimed bool
		err     error
	}

	claims := make(chan delivery, deliveries)
	var workers sync.WaitGroup
	for i := 0; i < deliveries; i++ {
		workers.Go(func() {
			id := RunID(fmt.Sprintf("run-%d", i))
			winner, claimed, err := l.Begin(initial, id)
			claims <- delivery{id, winner, claimed, err}
		})
	}
	workers.Wait()
	close(claims)
	var won Request
	var losers []delivery
	for attempt := range claims {
		if attempt.err != nil {
			t.Fatal(attempt.err)
		}
		if attempt.claimed {
			if won != (Request{}) || attempt.winner.RunID != attempt.id {
				t.Fatalf("unexpected winning attempt: %+v", attempt)
			}
			won = attempt.winner
		} else {
			losers = append(losers, attempt)
		}
	}
	if len(losers) != deliveries-1 {
		t.Fatalf("losers = %d", len(losers))
	}
	for _, loser := range losers {
		if loser.winner != won {
			t.Fatalf("repeat delivery returned %+v, want %+v", loser.winner, won)
		}
		req := Request{Key: initial, RunID: loser.id}
		_, err := l.Finish(req, req.Verdict(Pass), req.Approve(true))
		wantReason(t, err, ErrDuplicateRun)
	}

	type finished struct {
		result Result
		err    error
	}
	results := make(chan finished, deliveries)
	for range deliveries {
		workers.Go(func() {
			result, err := l.Finish(won, won.Verdict(Pass), won.Approve(true))
			results <- finished{result, err}
		})
	}
	for _, loser := range losers {
		workers.Go(func() {
			req := Request{Key: initial, RunID: loser.id}
			// The winner may record first. Either refusal prevents a second result.
			_, err := l.Finish(req, req.Verdict(Pass), req.Approve(true))
			if !errors.Is(err, ErrDuplicateRun) && !errors.Is(err, ErrConflictingFinal) {
				t.Errorf("losing Finish = %v", err)
			}
		})
	}
	workers.Wait()
	close(results)
	count := 0
	for finish := range results {
		if finish.err != nil || finish.result.Seq != 1 || finish.result.RunID != won.RunID {
			t.Fatalf("finish = %+v", finish)
		}
		if !finish.result.Replayed {
			count++
		}
	}
	if count != 1 {
		t.Fatalf("fresh finalizations = %d", count)
	}
}
