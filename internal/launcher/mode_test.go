package launcher

import "testing"

func TestResolveMode(t *testing.T) {
	for _, tc := range []struct {
		name     string
		raw      string
		open     bool
		fallback Mode
		want     Mode
		wantErr  bool
	}{
		{"browser overrides closed", "browser", false, ModeWebview, ModeBrowser, false},
		{"normalized webview overrides closed", "  WebView\t", false, ModeBrowser, ModeWebview, false},
		{"server overrides open", "server", true, ModeBrowser, ModeServer, false},
		{"closed overrides fallback", "", false, ModeWebview, ModeServer, false},
		{"browser fallback", "", true, ModeBrowser, ModeBrowser, false},
		{"webview fallback", "", true, ModeWebview, ModeWebview, false},
		{"unknown mode rejected even when closed", "unknown", false, ModeBrowser, "", true},
		{"whitespace is not omitted", " \t ", true, ModeWebview, "", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := ResolveMode(tc.raw, tc.open, tc.fallback)
			if got != tc.want || (err != nil) != tc.wantErr {
				t.Fatalf("got mode %q, error present %t; want %q, error present %t", got, err != nil, tc.want, tc.wantErr)
			}
		})
	}
}
