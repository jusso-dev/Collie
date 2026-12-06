// Email open-tracking pixel: /p/{token}.gif. Go port of the former route.ts.
// Always answers with the GIF so mail clients never show a broken image.
package route

import (
	"log"
	"net/http"
	"strings"

	"github.com/jusso-dev/collie/internal/tracking"
)

var transparentGIF = []byte{
	71, 73, 70, 56, 57, 97, 1, 0, 1, 0, 128, 0, 0, 0, 0, 0, 255, 255, 255, 33, 249,
	4, 1, 0, 0, 0, 0, 44, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 68, 1, 0, 59,
}

// headerOrNil mirrors Headers.get: nil when absent, so the DB stores NULL.
func headerOrNil(r *http.Request, name string) *string {
	if values := r.Header.Values(name); len(values) > 0 {
		joined := strings.Join(values, ", ")
		return &joined
	}
	return nil
}

func source(r *http.Request) string {
	values, ok := r.URL.Query()["source"]
	if !ok {
		return "email_pixel"
	}
	if runes := []rune(values[0]); len(runes) > 64 {
		return string(runes[:64])
	}
	return values[0]
}

// GET also serves HEAD: Next.js calls it with r.Method == "HEAD" and drops
// the body, and HEAD opens are recorded as unverified.
func GET(w http.ResponseWriter, r *http.Request) {
	token := strings.TrimSuffix(r.PathValue("token"), ".gif")
	forwardedFor := headerOrNil(r, "X-Forwarded-For")
	userAgent := headerOrNil(r, "User-Agent")

	ip := tracking.PickClientIP(r.Header.Get("X-Forwarded-For"))
	if ip == "" {
		ip = tracking.PickClientIP(r.Header.Get("X-Real-Ip"))
	}
	reason := tracking.DetectAppleMailPrivacyProtection(r.Header.Get("User-Agent"), ip, r.Method)

	if _, err := tracking.RecordOpen(r.Context(), token, forwardedFor, userAgent, source(r), reason); err != nil {
		log.Printf("Tracking event could not be recorded: %v", err)
	}

	w.Header().Set("Content-Type", "image/gif")
	w.Header().Set("Cache-Control", "no-store, max-age=0")
	w.Write(transparentGIF)
}
