package localhistory

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"log/slog"
	"time"
)

// Only fixed gate names and measurements cross the log boundary. Never format cause.
type gateError struct {
	reason        string
	cause         error
	actual, limit int64
	measured      bool
}

func (e *gateError) Error() string               { return e.cause.Error() }
func (e *gateError) Unwrap() error               { return e.cause }
func gate(reason string, cause error) *gateError { return &gateError{reason: reason, cause: cause} }
func capacity(reason, message string, actual, limit int64) *gateError {
	return &gateError{reason: reason, cause: errors.New(message), actual: actual, limit: limit, measured: true}
}

const canonicalCap = "canonical projection storage cap: no partial total accepted"

type operationFailure struct{ last map[string]time.Time }

// A successful prune says nothing about append health (and vice versa).
func (v *Collector) record(at time.Time, operation string, err error) {
	v.mu.Lock()
	v.status.LastAttempt = at
	f := v.failures[operation]
	var detail *gateError
	emit := false
	if err == nil {
		emit = f != nil
		delete(v.failures, operation)
		if operation == "append" {
			v.status.LastSuccess = at
		}
	} else {
		if !errors.As(err, &detail) {
			detail = gate("storage_io", err)
		}
		if f == nil {
			if v.failures == nil {
				v.failures = make(map[string]*operationFailure)
			}
			f = &operationFailure{last: make(map[string]time.Time)}
			v.failures[operation] = f
		}
		last, seen := f.last[detail.reason]
		emit = !seen || at.Sub(last) >= 5*time.Minute
		if emit {
			f.last[detail.reason] = at
		}
	}
	v.status.LastError = ""
	if len(v.failures) > 0 {
		v.status.LastError = "Local history write failed; stored data is preserved. Check server storage."
	}
	v.mu.Unlock()
	if !emit {
		return
	}
	digest := sha256.Sum256([]byte(v.config.QueryContext))
	fields := []any{"context_id", hex.EncodeToString(digest[:8]), "operation", operation}
	logger := v.logger
	if logger == nil {
		logger = slog.Default()
	}
	if detail == nil {
		logger.Info("history collector recovered", fields...)
		return
	}
	fields = append(fields, "reason", detail.reason)
	if detail.measured {
		fields = append(fields, "actual", detail.actual, "limit", detail.limit)
	}
	logger.Error("history collector failed", fields...)
}
