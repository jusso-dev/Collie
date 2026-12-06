package tracking

import (
	"context"
	"encoding/json"

	"github.com/jusso-dev/collie/internal/db"
)

// Inserts the event even when suppressed, so MPP hits stay visible for
// forensics, but only sets opened_at for verified opens. Data-modifying
// CTEs always run, so this is one round trip.
const recordOpenSQL = `
with target as (
  select id from campaign_targets where unique_token = $1::text
),
inserted as (
  insert into events (campaign_target_id, event_type, ip_address, user_agent, metadata, created_at)
  select id, 'opened', $2::text, $3::text, $4::jsonb, now() from target
),
updated as (
  update campaign_targets
  set opened_at = coalesce(opened_at, now()), updated_at = now()
  where id in (select id from target) and not $5::boolean
)
select count(*) from target`

// RecordOpen stores an "opened" event for token. ipAddress and userAgent
// are nil when the request had no such header. suppressionReason is ""
// for a verified open. It reports whether the token matched a target.
func RecordOpen(ctx context.Context, token string, ipAddress, userAgent *string, source, suppressionReason string) (bool, error) {
	metadata := map[string]any{"source": source}
	if suppressionReason != "" {
		metadata["unverified"] = true
		metadata["suppressionReason"] = suppressionReason
	}
	metadataJSON, err := json.Marshal(metadata)
	if err != nil {
		return false, err
	}

	pool, err := db.Pool()
	if err != nil {
		return false, err
	}
	var matched int
	err = pool.QueryRow(ctx, recordOpenSQL, token, ipAddress, userAgent, string(metadataJSON), suppressionReason != "").Scan(&matched)
	return matched > 0, err
}
