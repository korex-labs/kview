package localhistory

import (
	"bytes"
	"encoding/json"
	"errors"
)

const (
	DefaultMaxRetainedMiB = 256
	MinMaxRetainedMiB     = 64
	MaxMaxRetainedMiB     = 2048
)

func validateMaxRetainedMiB(size int) error {
	if size < MinMaxRetainedMiB || size > MaxMaxRetainedMiB {
		return errors.New("retained size must be 64 to 2048 MiB")
	}
	return nil
}

// Defaults are consent and retention only. Identity is always exact-context.
type Defaults struct {
	MaxRetainedMiB int  `json:"maxRetainedMiB"`
	Enabled        bool `json:"enabled"`
	SignalHistory  bool `json:"signalHistory"`
	RetentionDays  int  `json:"retentionDays"`
}
type PolicyOverride struct {
	MaxRetainedMiB *int  `json:"maxRetainedMiB,omitempty"`
	Enabled        *bool `json:"enabled,omitempty"`
	SignalHistory  *bool `json:"signalHistory,omitempty"`
	RetentionDays  *int  `json:"retentionDays,omitempty"`
}

// RetainedSizeInput distinguishes an omitted field from an explicit null or
// zero in persisted policy and sparse API mutations.
type RetainedSizeInput struct{ MiB *int }

func (v *RetainedSizeInput) UnmarshalJSON(data []byte) error {
	var size int
	if err := json.Unmarshal(data, &size); err != nil {
		return err
	}
	if err := validateMaxRetainedMiB(size); err != nil {
		return err
	}
	v.MiB = &size
	return nil
}

func decodeSizePolicy(data []byte, target any) error {
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	return dec.Decode(target)
}

func (d *Defaults) UnmarshalJSON(data []byte) error {
	type fields Defaults
	wire := struct {
		*fields
		Size RetainedSizeInput `json:"maxRetainedMiB"`
	}{fields: (*fields)(d)}
	if err := decodeSizePolicy(data, &wire); err != nil {
		return err
	}
	d.MaxRetainedMiB = DefaultMaxRetainedMiB
	if wire.Size.MiB != nil {
		d.MaxRetainedMiB = *wire.Size.MiB
	}
	return nil
}

func (o *PolicyOverride) UnmarshalJSON(data []byte) error {
	type fields PolicyOverride
	wire := struct {
		*fields
		Size RetainedSizeInput `json:"maxRetainedMiB"`
	}{fields: (*fields)(o)}
	if err := decodeSizePolicy(data, &wire); err != nil {
		return err
	}
	o.MaxRetainedMiB = wire.Size.MiB
	return nil
}

type ContextIdentity struct {
	Binding     uint64 `json:"binding,omitempty"`
	SignalEpoch string `json:"signalEpoch,omitempty"`
	Revision    uint64 `json:"revision"`
}
type Settings struct {
	Global           Defaults                   `json:"global"`
	Revision         uint64                     `json:"revision"`
	ContextOverrides map[string]PolicyOverride  `json:"contextOverrides"`
	Contexts         map[string]ContextIdentity `json:"contexts"`
}

func DefaultSettings() *Settings {
	return &Settings{Global: Defaults{RetentionDays: 30, MaxRetainedMiB: DefaultMaxRetainedMiB}, ContextOverrides: map[string]PolicyOverride{}, Contexts: map[string]ContextIdentity{}}
}
func (s *Settings) Effective(name string) Policy {
	d := s.Global
	o := s.ContextOverrides[name]
	if o.Enabled != nil {
		d.Enabled = *o.Enabled
	}
	if o.SignalHistory != nil {
		d.SignalHistory = *o.SignalHistory
	}
	if o.RetentionDays != nil {
		d.RetentionDays = *o.RetentionDays
	}
	if o.MaxRetainedMiB != nil {
		d.MaxRetainedMiB = *o.MaxRetainedMiB
	}
	c := s.Contexts[name]
	return Policy{MaxRetainedMiB: d.MaxRetainedMiB, Enabled: d.Enabled, SignalHistory: d.SignalHistory, RetentionDays: d.RetentionDays, SignalEpoch: c.SignalEpoch, Revision: c.Revision}
}
func (s *Settings) Clone() *Settings {
	n := *s
	n.ContextOverrides = make(map[string]PolicyOverride, len(s.ContextOverrides))
	for k, v := range s.ContextOverrides {
		n.ContextOverrides[k] = v
	}
	n.Contexts = make(map[string]ContextIdentity, len(s.Contexts))
	for k, v := range s.Contexts {
		n.Contexts[k] = v
	}
	return &n
}
func (s *Settings) Validate() error {
	if s == nil || s.Contexts == nil || s.ContextOverrides == nil {
		return errors.New("invalid history settings")
	}
	if err := validateMaxRetainedMiB(s.Global.MaxRetainedMiB); err != nil {
		return err
	}
	if s.Global.RetentionDays != 30 && s.Global.RetentionDays != 90 {
		return errors.New("retention must be 30 or 90 days")
	}
	if len(s.Contexts) > MaxScopes || len(s.ContextOverrides) > MaxScopes {
		return errors.New("history context limit reached")
	}
	for name := range s.ContextOverrides {
		if _, ok := s.Contexts[name]; !ok {
			return errors.New("history override requires context identity record")
		}
	}
	for name, c := range s.Contexts {
		if err := s.Effective(name).Validate(name); err != nil {
			return err
		}
		if c.SignalEpoch != "" && (len(c.SignalEpoch) > 128 || !validIdentity(c.SignalEpoch, false)) {
			return errors.New("invalid history identity")
		}
	}
	return nil
}
