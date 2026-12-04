package dto

type ResourceQuotaListDTO struct {
	Items []ResourceQuotaDTO `json:"items"`
}

type ResourceQuotaDTO struct {
	ResourceRelationshipCarrier `json:"-"`
	Name                        string                  `json:"name"`
	UID                         string                  `json:"uid,omitempty"`
	Namespace                   string                  `json:"namespace"`
	Labels                      map[string]string       `json:"-"`
	Annotations                 map[string]string       `json:"-"`
	AgeSec                      int64                   `json:"ageSec"`
	Entries                     []ResourceQuotaEntryDTO `json:"entries"`
}

type ResourceQuotaDetailsDTO struct {
	Summary  ResourceQuotaDTO  `json:"summary"`
	Metadata ObjectMetadataDTO `json:"metadata"`
	YAML     string            `json:"yaml"`
}

type ResourceQuotaEntryDTO struct {
	Key   string   `json:"key"`
	Used  string   `json:"used"`
	Hard  string   `json:"hard"`
	Ratio *float64 `json:"ratio,omitempty"`
}

type LimitRangeListDTO struct {
	Items []LimitRangeDTO `json:"items"`
}

type LimitRangeDTO struct {
	ResourceRelationshipCarrier `json:"-"`
	Name                        string              `json:"name"`
	UID                         string              `json:"uid,omitempty"`
	Namespace                   string              `json:"namespace"`
	AgeSec                      int64               `json:"ageSec"`
	Items                       []LimitRangeItemDTO `json:"items"`
}

type LimitRangeDetailsDTO struct {
	Summary  LimitRangeDTO     `json:"summary"`
	Metadata ObjectMetadataDTO `json:"metadata"`
	YAML     string            `json:"yaml"`
}

type ObjectMetadataDTO struct {
	Labels      map[string]string `json:"labels,omitempty"`
	Annotations map[string]string `json:"annotations,omitempty"`
}

type LimitRangeItemDTO struct {
	Type           string            `json:"type"`
	Min            map[string]string `json:"min,omitempty"`
	Max            map[string]string `json:"max,omitempty"`
	Default        map[string]string `json:"default,omitempty"`
	DefaultRequest map[string]string `json:"defaultRequest,omitempty"`
	MaxLimitRatio  map[string]string `json:"maxLimitRequestRatio,omitempty"`
}
