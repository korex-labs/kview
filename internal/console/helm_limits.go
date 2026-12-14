package console

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/base64"
	"errors"
	"io"

	v1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	core "k8s.io/client-go/kubernetes/typed/core/v1"
)

const (
	helmResponseLimit = 8 << 20
	helmDecodedLimit  = 32 << 20
)

var (
	errHelmDecodedLimit = errors.New("decoded Helm releases exceed 32 MiB")
	errHelmIncomplete   = errors.New("incomplete or invalid Helm release data")
)

// Helm v4 Query calls List with a background context, then decompresses each
// release without a size limit. Check the same bytes before handing them over.
type boundedHelmSecrets struct {
	core.SecretInterface
	owner context.Context
	count int
}

func (s *boundedHelmSecrets) List(_ context.Context, opts metav1.ListOptions) (*v1.SecretList, error) {
	list, err := s.SecretInterface.List(s.owner, opts)
	if err != nil {
		return nil, err
	}
	if list.Continue != "" || (list.RemainingItemCount != nil && *list.RemainingItemCount > 0) {
		return nil, errHelmIncomplete
	}
	remaining := int64(helmDecodedLimit)
	for i := range list.Items {
		if err := s.owner.Err(); err != nil {
			return nil, err
		}
		n, err := helmReleaseSize(s.owner, list.Items[i].Data["release"], remaining)
		if err != nil {
			return nil, err
		}
		remaining -= n
	}
	s.count = len(list.Items)
	return list, s.owner.Err()
}

func helmReleaseSize(ctx context.Context, encoded []byte, remaining int64) (int64, error) {
	raw, err := base64.StdEncoding.DecodeString(string(encoded))
	if err != nil || len(raw) == 0 {
		return 0, errHelmIncomplete
	}
	// Legacy storage has uncompressed JSON. Match the SDK's gzip signature.
	if !bytes.HasPrefix(raw, []byte{0x1f, 0x8b, 0x08}) {
		if int64(len(raw)) > remaining {
			return 0, errHelmDecodedLimit
		}
		return int64(len(raw)), nil
	}
	gz, err := gzip.NewReader(bytes.NewReader(raw))
	if err != nil {
		return 0, errHelmIncomplete
	}
	defer func() { _ = gz.Close() }()
	var buf [32 << 10]byte
	var total int64
	for {
		if err := ctx.Err(); err != nil {
			return 0, err
		}
		n, err := gz.Read(buf[:min(int64(len(buf)), remaining-total+1)])
		total += int64(n)
		if total > remaining {
			return 0, errHelmDecodedLimit
		}
		if err == io.EOF {
			return total, nil
		}
		if err != nil {
			return 0, errHelmIncomplete
		}
	}
}
