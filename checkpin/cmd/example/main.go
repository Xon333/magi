package main

import (
	"errors"
	"fmt"
	"io"
	"os"

	"github.com/Xon333/magi/checkpin"
)

func main() {
	run(os.Stdout)
}

func run(out io.Writer) {
	ledger := checkpin.New()
	final, refused, replayed := 0, 0, 0

	begin := func(key checkpin.Comparison, id checkpin.RunID) checkpin.Request {
		req, claimed, err := ledger.Begin(key, id)
		must(err)
		status := "claimed"
		if !claimed {
			status = "duplicate (first run=" + string(req.RunID) + ")"
		}
		fmt.Fprintf(out, "  begin    %s  run=%s  %s\n", key, id, status)
		return req
	}
	move := func(key checkpin.Comparison) checkpin.Comparison {
		key.Base = "2222222"
		must(ledger.SetCurrent(key))
		fmt.Fprintf(out, "  current  %s\n", key)
		return key
	}
	finish := func(req checkpin.Request, verdict checkpin.Verdict, approval checkpin.Approval) {
		verdictLabel := verdict.Outcome.String()
		if verdict.RunID != req.RunID {
			verdictLabel += "(" + string(verdict.RunID) + ")"
		}
		approvalLabel := "none"
		if approval.Granted {
			approvalLabel = "granted"
		}
		fmt.Fprintf(out, "  finish   run=%s  verdict=%s  approval=%-7s   -> ", req.RunID, verdictLabel, approvalLabel)
		result, err := ledger.Finish(req, verdict, approval)
		var refusal *checkpin.Error
		switch {
		case errors.As(err, &refusal):
			refused++
			fmt.Fprintf(out, "refused %s", refusal.Reason)
			if refusal.Detail != "" {
				fmt.Fprintf(out, " (%s)", refusal.Detail)
			}
			fmt.Fprintln(out)
		case err != nil:
			panic(err)
		case result.Replayed:
			replayed++
			fmt.Fprintf(out, "replayed seq=%d\n", result.Seq)
		default:
			final++
			fmt.Fprintf(out, "final seq=%d\n", result.Seq)
		}
	}
	pass := func(req checkpin.Request) {
		finish(req, req.Verdict(checkpin.Pass), req.Approve(true))
	}
	comparison := func(change, head string) checkpin.Comparison {
		return checkpin.Comparison{Project: "example/app", Change: change, Head: head, Base: "1111111"}
	}

	fmt.Fprintln(out, "checkpin example: in-memory ledger, caller-ordered events")
	fmt.Fprintln(out, "\n[1] pass with approval")
	pass(begin(comparison("41", "aaaaaaa"), "r1"))

	fmt.Fprintln(out, "\n[2] stale base")
	req := begin(comparison("42", "bbbbbbb"), "r1")
	current := move(req.Key)
	pass(req)
	pass(begin(current, "r2"))

	fmt.Fprintln(out, "\n[3] late verdict")
	old := begin(comparison("43", "ccccccc"), "r1")
	req = begin(move(old.Key), "r2")
	finish(req, old.Verdict(checkpin.Pass), req.Approve(true))
	pass(req)

	fmt.Fprintln(out, "\n[4] duplicate delivery and replay")
	req = begin(comparison("44", "ddddddd"), "r1")
	begin(req.Key, "r2")
	pass(checkpin.Request{Key: req.Key, RunID: "r2"})
	pass(req)
	pass(req)

	fmt.Fprintln(out, "\n[5] rejected verdict")
	req = begin(comparison("45", "eeeeeee"), "r1")
	finish(req, req.Verdict(checkpin.Fail), req.Approve(true))

	fmt.Fprintln(out, "\n[6] missing approval")
	req = begin(comparison("46", "fffffff"), "r1")
	finish(req, req.Verdict(checkpin.Pass), checkpin.Approval{})

	fmt.Fprintf(out, "\nsummary: 6 scenarios, %d final, %d refused, %d replayed\n", final, refused, replayed)
}

func must(err error) {
	if err != nil {
		panic(err)
	}
}
