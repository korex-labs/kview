package server

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/korex-labs/kview/v5/internal/cluster"
	"github.com/korex-labs/kview/v5/internal/kube/actions"
	"io"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"net/http"
	"strings"
)

type bulkActionResult struct {
	actions.BulkTarget
	Status  string `json:"status"`
	Message string `json:"message"`
}

func bulkErrorStatus(err error) string {
	switch {
	case apierrors.IsConflict(err):
		return "conflict"
	case apierrors.IsForbidden(err) || apierrors.IsUnauthorized(err):
		return "denied"
	case apierrors.IsNotFound(err):
		return "notFound"
	case apierrors.IsInvalid(err):
		// A merge patch naming a replaced object's immutable UID can return Invalid.
		var status apierrors.APIStatus
		if errors.As(err, &status) && status.Status().Details != nil {
			for _, cause := range status.Status().Details.Causes {
				if cause.Field == "metadata.uid" {
					return "conflict"
				}
			}
		}
	}
	return "error"
}

func (s *Server) handleBulkActions(w http.ResponseWriter, r *http.Request) {
	ctxName := r.Header.Get("X-Kview-Context")
	if strings.TrimSpace(ctxName) == "" {
		writeJSON(w, 400, map[string]any{"error": validationError("missing X-Kview-Context header")})
		return
	}
	var body actions.BulkRequest
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 128<<10))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&body); err != nil || decoder.Decode(new(any)) != io.EOF {
		writeJSON(w, 400, map[string]any{"error": validationError("invalid bulk body")})
		return
	}
	h, requests, err := s.actions.PrepareBulk(body)
	if err != nil {
		writeJSON(w, 400, map[string]any{"error": validationError(err.Error())})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), ctxTimeoutHelmMutate)
	defer cancel()
	c, _, err := s.mgr.GetClientsForContext(ctx, ctxName)
	if err != nil {
		status, apiErr := mapKubeError(err)
		if errors.Is(err, cluster.ErrUnknownContext) {
			status = http.StatusNotFound
			apiErr = &APIError{Code: ErrCodeNotFound, Message: err.Error()}
		}
		writeJSON(w, status, map[string]any{"error": apiErr})
		return
	}
	results := make([]bulkActionResult, 0, len(requests))
	changedJobs := map[string]bool{}
	for i, req := range requests {
		item := bulkActionResult{BulkTarget: body.Targets[i], Status: "error"}
		if err := ctx.Err(); err != nil {
			item.Message = err.Error()
		} else {
			result, err := h(ctx, c, req)
			if err != nil {
				item.Status = bulkErrorStatus(err)
				item.Message = err.Error()
				if strings.TrimSpace(item.Message) == "" {
					item.Message = string(apierrors.ReasonForError(err))
				}
			} else {
				item.Status = result.Status
				item.Message = result.Message
				if result.Status == "ok" && req.Resource == "jobs" {
					changedJobs[req.Namespace] = true
				}
			}
		}
		results = append(results, item)
	}
	for ns := range changedJobs {
		_ = s.dp.InvalidateJobsSnapshot(ctx, ctxName, ns)
	}
	writeJSON(w, http.StatusOK, map[string]any{"results": results})
}
