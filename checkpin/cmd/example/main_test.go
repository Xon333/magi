package main

import (
	"bytes"
	"os"
	"testing"
)

func TestExample(t *testing.T) {
	for _, tc := range []struct {
		name   string
		args   []string
		golden string
	}{
		{name: "text", golden: "example.golden"},
		{name: "JSON", args: []string{"--json"}, golden: "example.json.golden"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			want, err := os.ReadFile("../../testdata/" + tc.golden)
			if err != nil {
				t.Fatal(err)
			}
			for i := 0; i < 2; i++ {
				var got, diagnostics bytes.Buffer
				if code := run(tc.args, &got, &diagnostics); code != 0 || diagnostics.Len() != 0 {
					t.Fatalf("run %d returned exit %d, stderr %q", i+1, code, &diagnostics)
				}
				if !bytes.Equal(got.Bytes(), want) {
					t.Fatalf("run %d output differs from golden:\n%s", i+1, &got)
				}
			}
		})
	}
}

func TestInvalidArgs(t *testing.T) {
	for _, args := range [][]string{{"--unknown"}, {"--json", "extra"}} {
		var out, diagnostics bytes.Buffer
		if code := run(args, &out, &diagnostics); code != 2 || out.Len() != 0 || diagnostics.Len() == 0 {
			t.Errorf("run(%q) returned exit %d, stdout %q, stderr %q", args, code, &out, &diagnostics)
		}
	}
}
