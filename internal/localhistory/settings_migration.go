package localhistory

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"unicode/utf8"

	strictjson "sigs.k8s.io/json"
)

const unifiedVersion = 2

// Only the released global/override envelope is migratable. The optional
// retained-size field predates this migration and keeps its original default.
type diskPolicy struct {
	Enabled        *bool `json:"enabled"`
	SignalHistory  *bool `json:"signalHistory"`
	RetentionDays  *int  `json:"retentionDays"`
	MaxRetainedMiB *int  `json:"maxRetainedMiB"`
}

type diskSettings struct {
	Version          *int                  `json:"version"`
	Global           diskPolicy            `json:"global"`
	Revision         *uint64               `json:"revision"`
	ContextOverrides map[string]diskPolicy `json:"contextOverrides"`
	Contexts         map[string]struct {
		Revision    *uint64 `json:"revision"`
		SignalEpoch string  `json:"signalEpoch"`
		Binding     uint64  `json:"binding"`
	} `json:"contexts"`
}

func decodeHistorySettings(raw []byte) (*Settings, bool, error) {
	invalid := errors.New("invalid history settings")
	if len(raw) > 65536 || !utf8.Valid(raw) {
		return nil, false, invalid
	}
	// null must never become an omitted override (which can inherit consent).
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	for {
		token, err := dec.Token()
		if err == io.EOF {
			break
		}
		if err != nil || token == nil {
			return nil, false, invalid
		}
	}
	var d diskSettings
	strict, err := strictjson.UnmarshalStrict(raw, &d)
	if err != nil || len(strict) != 0 || d.Revision == nil || d.ContextOverrides == nil || d.Contexts == nil || d.Global.Enabled == nil || d.Global.RetentionDays == nil {
		return nil, false, invalid
	}
	legacy := d.Version == nil
	if (!legacy && *d.Version != unifiedVersion) || legacy != (d.Global.SignalHistory != nil) {
		return nil, false, invalid
	}
	s := DefaultSettings()
	s.Revision = *d.Revision
	s.Global.Enabled = *d.Global.Enabled && (!legacy || *d.Global.SignalHistory)
	s.Global.RetentionDays = *d.Global.RetentionDays
	if d.Global.MaxRetainedMiB != nil {
		s.Global.MaxRetainedMiB = *d.Global.MaxRetainedMiB
	}
	for name, c := range d.Contexts {
		if c.Revision == nil {
			return nil, false, invalid
		}
		s.Contexts[name] = ContextIdentity{Revision: *c.Revision, Binding: c.Binding, SignalEpoch: c.SignalEpoch}
		if legacy {
			identity := d.Global.SignalHistory
			if o := d.ContextOverrides[name]; o.SignalHistory != nil {
				identity = o.SignalHistory
			}
			// Validate against the OLD identity requirement before collapsing the flags.
			if *identity && c.SignalEpoch == "" {
				return nil, false, invalid
			}
		}
	}
	for name, o := range d.ContextOverrides {
		enabled := o.Enabled
		if legacy && (enabled != nil || o.SignalHistory != nil) {
			collection, identity := *d.Global.Enabled, *d.Global.SignalHistory
			if enabled != nil {
				collection = *enabled
			}
			if o.SignalHistory != nil {
				identity = *o.SignalHistory
			}
			effective := collection && identity
			// A negative override remains a veto even when the global AND is off.
			// A lone positive that still depends on a disabled default is not consent.
			if effective != s.Global.Enabled || (enabled != nil && !*enabled) || (o.SignalHistory != nil && !*o.SignalHistory) || (enabled != nil && o.SignalHistory != nil) {
				enabled = &effective
			} else {
				enabled = nil
			}
		} else if !legacy && o.SignalHistory != nil {
			return nil, false, invalid
		}
		s.ContextOverrides[name] = PolicyOverride{Enabled: enabled, RetentionDays: o.RetentionDays, MaxRetainedMiB: o.MaxRetainedMiB}
	}
	if err := s.Validate(); err != nil {
		return nil, false, err
	}
	return s, legacy, nil
}
