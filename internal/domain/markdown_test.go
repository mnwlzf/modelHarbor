package domain

import "testing"

func TestEscapeMarkdownTextKeepsDynamicLabelsLiteral(t *testing.T) {
	cases := map[string]string{
		"gpt-4.1-mini":     "gpt-4.1-mini",
		"team_alpha":       "team\\_alpha",
		"**ops**[prod]":    "\\*\\*ops\\*\\*\\[prod\\]",
		"line1\nline2":     "line1 line2",
		"a_b`c~d<e>f|g\\h": "a\\_b\\`c\\~d\\<e\\>f\\|g\\\\h",
	}
	for input, want := range cases {
		if got := EscapeMarkdownText(input); got != want {
			t.Fatalf("EscapeMarkdownText(%q) = %q, want %q", input, got, want)
		}
	}
}
