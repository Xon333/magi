package checkpin_test

import (
	"fmt"

	"github.com/Xon333/magi/checkpin"
)

func ExampleLedger() {
	ledger := checkpin.New()
	comp := checkpin.Comparison{Project: "example/app", Change: "42", Head: "bbbbbbb", Base: "1111111"}
	req, _, _ := ledger.Begin(comp, "r1")
	comp.Base = "2222222"
	_ = ledger.SetCurrent(comp)
	_, err := ledger.Finish(req, req.Verdict(checkpin.Pass), req.Approve(true))
	fmt.Println(checkpin.ReasonOf(err))
	// Output: stale_base
}
