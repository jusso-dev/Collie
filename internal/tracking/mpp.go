// Package tracking is the Go port of the open-pixel parts of
// lib/tracking/bot-detection.ts and lib/tracking/record-event.ts.
package tracking

import (
	"net/netip"
	"regexp"
	"strings"
)

var (
	appleMailUA         = regexp.MustCompile(`(?i)\bAppleWebKit/[0-9.]+\s+\(KHTML, like Gecko\)\s*$`)
	appleMPPBareUA      = regexp.MustCompile(`(?i)^Mozilla/5\.0$`)
	ipv4WithPort        = regexp.MustCompile(`^\d{1,3}(?:\.\d{1,3}){3}:\d+$`)
	applePrivateRelayV4 = []netip.Prefix{
		// Snapshot of iCloud Private Relay egress ranges; the authoritative
		// list is https://mask-api.icloud.com/egress-ip-ranges.csv.
		netip.MustParsePrefix("172.224.224.0/24"),
		netip.MustParsePrefix("172.225.225.0/24"),
		netip.MustParsePrefix("104.28.0.0/14"),
		netip.MustParsePrefix("17.0.0.0/8"),
	}
)

func parseIP(s string) (netip.Addr, bool) {
	addr, err := netip.ParseAddr(s)
	return addr, err == nil
}

func normalizeCandidateIP(raw string) string {
	candidate := strings.TrimSpace(raw)
	if candidate == "" {
		return ""
	}
	if strings.HasPrefix(candidate, "[") {
		end := strings.Index(candidate, "]")
		if end == -1 {
			return ""
		}
		candidate = candidate[1:end]
	} else if ipv4WithPort.MatchString(candidate) {
		candidate = candidate[:strings.LastIndex(candidate, ":")]
	}
	if len(candidate) > 7 && strings.EqualFold(candidate[:7], "::ffff:") {
		if addr, ok := parseIP(candidate[7:]); ok && addr.Is4() {
			return candidate[7:]
		}
	}
	if _, ok := parseIP(candidate); ok {
		return candidate
	}
	return ""
}

// PickClientIP returns the first valid address in an X-Forwarded-For style
// header, or "" when there is none.
func PickClientIP(forwarded string) string {
	if forwarded == "" {
		return ""
	}
	first, _, _ := strings.Cut(forwarded, ",")
	return normalizeCandidateIP(first)
}

// IsApplePrivacyRelayIP reports whether ip is in a known iCloud Private
// Relay IPv4 egress range.
func IsApplePrivacyRelayIP(ip string) bool {
	addr, ok := parseIP(normalizeCandidateIP(ip))
	if !ok || !addr.Is4() {
		return false
	}
	for _, prefix := range applePrivateRelayV4 {
		if prefix.Contains(addr) {
			return true
		}
	}
	return false
}

// DetectAppleMailPrivacyProtection returns a non-empty reason when an open
// looks like an Apple MPP prefetch rather than a human.
func DetectAppleMailPrivacyProtection(userAgent, ip, method string) string {
	if strings.EqualFold(method, "HEAD") {
		return "head_request"
	}
	if IsApplePrivacyRelayIP(ip) {
		return "apple_private_relay_ip"
	}
	ua := strings.TrimSpace(userAgent)
	if appleMailUA.MatchString(ua) || appleMPPBareUA.MatchString(ua) {
		return "apple_mail_ua"
	}
	return ""
}
