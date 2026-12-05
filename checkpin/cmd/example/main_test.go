package main

import (
	"bytes"
	"os"
	"testing"
)

func TestExample(t *testing.T) {
	want, err := os.ReadFile("../../testdata/example.golden")
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		var got bytes.Buffer
		run(&got)
		if !bytes.Equal(got.Bytes(), want) {
			t.Fatalf("run %d output differs from golden:\n%s", i+1, &got)
		}
	}
}
