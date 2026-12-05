// Package checkpin binds checks and approvals to one comparison.
package checkpin

import "strings"

// Comparison identifies what was checked. All four fields are required.
type Comparison struct {
	Project, Change, Head, Base string
}

// Subject identifies the change independently of its revisions.
type Subject struct {
	Project, Change string
}

func (c Comparison) normalized() Comparison {
	return Comparison{
		Project: strings.ToLower(strings.TrimSpace(c.Project)),
		Change:  strings.TrimSpace(c.Change),
		Head:    strings.ToLower(strings.TrimSpace(c.Head)),
		Base:    strings.ToLower(strings.TrimSpace(c.Base)),
	}
}

// Normalize trims all fields and lowercases the project and revisions.
func (c Comparison) Normalize() (Comparison, error) {
	c = c.normalized()
	if !c.valid() {
		return Comparison{}, &Error{Op: "normalize", Reason: ErrInvalidComparison, Key: c}
	}
	return c, nil
}

func (c Comparison) valid() bool {
	return c.Project != "" && c.Change != "" && c.Head != "" && c.Base != ""
}

// Subject returns the normalized project and change.
func (c Comparison) Subject() Subject {
	c = c.normalized()
	return Subject{Project: c.Project, Change: c.Change}
}

// String displays the comparison in base-to-head order.
func (c Comparison) String() string {
	return c.Project + "#" + c.Change + " " + c.Base + ".." + c.Head
}
