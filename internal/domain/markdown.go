package domain

import "strings"

// EscapeMarkdownText keeps dynamic labels (site/account/model/recipient names) from
// changing the Markdown structure of a generated QQ message. It is not for escaping
// an entire user-authored message: manual send content is intentionally raw Markdown.
func EscapeMarkdownText(raw string) string {
	var b strings.Builder
	b.Grow(len(raw) + 8)
	for _, r := range raw {
		switch r {
		case '\r', '\n', '\t':
			b.WriteByte(' ')
		case '\\', '`', '*', '_', '~', '[', ']', '<', '>', '|':
			b.WriteByte('\\')
			b.WriteRune(r)
		default:
			b.WriteRune(r)
		}
	}
	return b.String()
}
