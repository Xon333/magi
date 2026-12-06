package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"

	"github.com/Xon333/magi/checkpin"
)

type decisionKey struct {
	Project string `json:"project"`
	Change  string `json:"change"`
	Head    string `json:"head"`
	Base    string `json:"base"`
}

type decision struct {
	Key    decisionKey     `json:"key"`
	RunID  checkpin.RunID  `json:"runId"`
	Status string          `json:"status"`
	Seq    uint64          `json:"seq,omitempty,string"`
	Reason checkpin.Reason `json:"reason,omitempty"`
	Detail string          `json:"detail,omitempty"`
}

type scenario struct {
	ID        int        `json:"id"`
	Decisions []decision `json:"decisions"`
}

type demoReport struct {
	Schema    string     `json:"schema"`
	Mode      string     `json:"mode"`
	Scenarios []scenario `json:"scenarios"`
}

func main() {
	os.Exit(run(os.Args[1:], os.Stdout, os.Stderr))
}

func run(args []string, out, errOut io.Writer) int {
	switch {
	case len(args) == 0:
		runDemo(out)
	case len(args) == 1 && args[0] == "--json":
		report := demoReport{Schema: "magi.pin.v1", Mode: "demo", Scenarios: runDemo(io.Discard)}
		encoder := json.NewEncoder(out)
		encoder.SetIndent("", "  ")
		if err := encoder.Encode(report); err != nil {
			fmt.Fprintln(errOut, "checkpin: could not write JSON:", err)
			return 1
		}
	default:
		fmt.Fprintln(errOut, "Usage: magi pin [--json]")
		return 2
	}
	return 0
}

func runDemo(out io.Writer) []scenario {
	ledger := checkpin.New()
	var scenarios []scenario
	final, refused, replayed := 0, 0, 0

	startScenario := func(title string) {
		id := len(scenarios) + 1
		scenarios = append(scenarios, scenario{ID: id})
		fmt.Fprintf(out, "\n[%d] %s\n", id, title)
	}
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
		record := decision{Key: decisionKey(req.Key), RunID: req.RunID}
		var refusal *checkpin.Error
		switch {
		case errors.As(err, &refusal):
			refused++
			record.Status = "refused"
			record.Reason = refusal.Reason
			record.Detail = refusal.Detail
			fmt.Fprintf(out, "refused %s", refusal.Reason)
			if refusal.Detail != "" {
				fmt.Fprintf(out, " (%s)", refusal.Detail)
			}
			fmt.Fprintln(out)
		case err != nil:
			panic(err)
		case result.Replayed:
			replayed++
			record.Status = "replayed"
			record.Seq = result.Seq
			fmt.Fprintf(out, "replayed seq=%d\n", result.Seq)
		default:
			final++
			record.Status = "final"
			record.Seq = result.Seq
			fmt.Fprintf(out, "final seq=%d\n", result.Seq)
		}
		current := &scenarios[len(scenarios)-1]
		current.Decisions = append(current.Decisions, record)
	}
	pass := func(req checkpin.Request) {
		finish(req, req.Verdict(checkpin.Pass), req.Approve(true))
	}
	comparison := func(change, head string) checkpin.Comparison {
		return checkpin.Comparison{Project: "example/app", Change: change, Head: head, Base: "1111111"}
	}

	fmt.Fprintln(out, "checkpin example: in-memory ledger, caller-ordered events")
	startScenario("pass with approval")
	pass(begin(comparison("41", "aaaaaaa"), "r1"))

	startScenario("stale base")
	req := begin(comparison("42", "bbbbbbb"), "r1")
	current := move(req.Key)
	pass(req)
	pass(begin(current, "r2"))

	startScenario("late verdict")
	old := begin(comparison("43", "ccccccc"), "r1")
	req = begin(move(old.Key), "r2")
	finish(req, old.Verdict(checkpin.Pass), req.Approve(true))
	pass(req)

	startScenario("duplicate delivery and replay")
	req = begin(comparison("44", "ddddddd"), "r1")
	begin(req.Key, "r2")
	pass(checkpin.Request{Key: req.Key, RunID: "r2"})
	pass(req)
	pass(req)

	startScenario("rejected verdict")
	req = begin(comparison("45", "eeeeeee"), "r1")
	finish(req, req.Verdict(checkpin.Fail), req.Approve(true))

	startScenario("missing approval")
	req = begin(comparison("46", "fffffff"), "r1")
	finish(req, req.Verdict(checkpin.Pass), checkpin.Approval{})

	fmt.Fprintf(out, "\nsummary: %d scenarios, %d final, %d refused, %d replayed\n", len(scenarios), final, refused, replayed)
	return scenarios
}

func must(err error) {
	if err != nil {
		panic(err)
	}
}
