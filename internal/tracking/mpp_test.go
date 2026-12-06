package tracking

import "testing"

// Cases ported from tests/rollup-checks.spec.ts.
func TestPickClientIP(t *testing.T) {
	cases := map[string]string{
		"172.224.224.10, 10.0.0.1":    "172.224.224.10",
		"::ffff:17.58.10.1, 10.0.0.1": "17.58.10.1",
		"[::ffff:104.28.1.5]:443":     "104.28.1.5",
		"203.0.113.5:54321":           "203.0.113.5",
		"not-an-ip":                   "",
		"":                            "",
	}
	for in, want := range cases {
		if got := PickClientIP(in); got != want {
			t.Errorf("PickClientIP(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestIsApplePrivacyRelayIP(t *testing.T) {
	cases := map[string]bool{
		"172.224.224.42":  true,
		"::ffff:17.1.2.3": true,
		"203.0.113.42":    false,
		"2001:db8::1":     false,
	}
	for in, want := range cases {
		if got := IsApplePrivacyRelayIP(in); got != want {
			t.Errorf("IsApplePrivacyRelayIP(%q) = %v, want %v", in, got, want)
		}
	}
}

func TestDetectAppleMailPrivacyProtection(t *testing.T) {
	const appleMail = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)"
	const safari = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15"
	cases := []struct{ ua, ip, method, want string }{
		{appleMail, "203.0.113.42", "GET", "apple_mail_ua"},
		{"Mozilla/5.0", "203.0.113.42", "GET", "apple_mail_ua"},
		{safari, "203.0.113.42", "HEAD", "head_request"},
		{safari, "172.224.224.42", "GET", "apple_private_relay_ip"},
		{safari, "203.0.113.42", "GET", ""},
	}
	for _, c := range cases {
		if got := DetectAppleMailPrivacyProtection(c.ua, c.ip, c.method); got != c.want {
			t.Errorf("Detect(%q, %q, %q) = %q, want %q", c.ua, c.ip, c.method, got, c.want)
		}
	}
}
