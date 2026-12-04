package server

import (
	"encoding/json"
	"github.com/korex-labs/kview/v5/internal/kube/dto"
	"testing"
)

func TestCronJobBlockDetailWire(t *testing.T) {
	b := &dto.CronJobScheduleBlock{JobName: "run", JobUID: "child", JobStartedAt: 100, MissedScheduleAt: 200}
	s := dto.CronJobSummaryDTO{Name: "timer", Namespace: "sample", UID: "parent", ResourceVersion: "123", BlockingJobUID: "child"}
	row := dto.CronJobDTO{Name: s.Name, Namespace: s.Namespace, UID: s.UID, ResourceVersion: s.ResourceVersion, ScheduleBlock: b}
	for _, mutate := range []func(*dto.CronJobDTO){func(c *dto.CronJobDTO) { c.UID = "old" }, func(c *dto.CronJobDTO) { c.ResourceVersion = "122" }, func(c *dto.CronJobDTO) { c.Namespace = "other" }, func(c *dto.CronJobDTO) { c.ScheduleBlock = nil }} {
		r := row
		mutate(&r)
		if matchingScheduleBlock(s, []dto.CronJobDTO{r}) != nil {
			t.Fatal(r)
		}
	}
	s.ScheduleBlock = matchingScheduleBlock(s, []dto.CronJobDTO{row})
	data, err := json.Marshal(dto.CronJobDetailsDTO{Summary: s})
	var wire struct {
		Summary struct {
			ScheduleBlock map[string]any `json:"scheduleBlock"`
		} `json:"summary"`
	}
	if err != nil || json.Unmarshal(data, &wire) != nil {
		t.Fatal(err)
	}
	w := wire.Summary.ScheduleBlock
	if len(w) != 4 || w["jobName"] != "run" || w["jobUID"] != "child" || w["jobStartedAt"] != float64(100) || w["missedScheduleAt"] != float64(200) {
		t.Fatal(string(data))
	}
}
