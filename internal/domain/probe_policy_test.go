package domain

import "testing"

func TestProbeSettingsPolicyForModelDecouplesClasses(t *testing.T) {
	settings := DefaultProbeSettings()
	text := settings.PolicyForModel("gpt-5.6-sol")
	image := settings.PolicyForModel("gpt-image-2")
	if text.ValidityHours != 24 || text.FirstValidityHours != 24 || text.TrafficDelayMinutes != 10 {
		t.Fatalf("default text policy changed: %+v", text)
	}
	if text.MaxRecoveryAttempts != 0 || text.CoverageK != 0 {
		t.Fatalf("text should keep unlimited recovery/coverage: %+v", text)
	}
	if !image.Enabled || image.ValidityHours != 168 || image.FirstValidityHours != 168 ||
		image.MaxRecoveryAttempts != 3 || image.CoverageK != 1 {
		t.Fatalf("default image policy = %+v", image)
	}

	// 文本旧字段或图像字段修改互不影响。
	textOnly := settings
	textOnly.ActiveValidityHours = 6
	textOnly.TrafficDelayMinutes = 0
	imageOnly := settings
	imageOnly.ImagePolicy.ValidityHours = 12
	imageOnly.ImagePolicy.TrafficDelayMinutes = 0
	if got := textOnly.PolicyForModel("gpt-image-1").ValidityHours; got != 168 {
		t.Fatalf("text validity leaked into image: %d", got)
	}
	if got := imageOnly.PolicyForModel("gpt-image-1").ValidityHours; got != 12 {
		t.Fatalf("image validity setting ignored: %d", got)
	}
	if got := imageOnly.PolicyForModel("gpt-text"); got.ValidityHours != 24 || got.TrafficDelayMinutes != 10 {
		t.Fatalf("image settings leaked into text: %+v", got)
	}
}

func TestProbeModelClassNames(t *testing.T) {
	for _, name := range []string{"gpt-image-2", "gemini-3.1-flash-image", "gemini-nano-banana-3", "dall-e-3", "sora-2"} {
		if got := ProbeModelClassOf(name); got != ProbeModelClassImage {
			t.Errorf("class(%q)=%q, want image", name, got)
		}
	}
	for _, name := range []string{"gpt-5.6-sol", "deepseek-v4.1-flash", "claude-sonnet-4-6", "codex-auto-review"} {
		if got := ProbeModelClassOf(name); got != ProbeModelClassText {
			t.Errorf("class(%q)=%q, want text", name, got)
		}
	}
}
