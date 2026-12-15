package config

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"math/big"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"noteroot/internal/storecfg"
)

func setenv(t *testing.T, key, val string) {
	t.Helper()
	old, had := os.LookupEnv(key)
	if err := os.Setenv(key, val); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if had {
			_ = os.Setenv(key, old)
		} else {
			_ = os.Unsetenv(key)
		}
	})
}

func unsetenv(t *testing.T, key string) {
	t.Helper()
	old, had := os.LookupEnv(key)
	_ = os.Unsetenv(key)
	t.Cleanup(func() {
		if had {
			_ = os.Setenv(key, old)
		}
	})
}

func TestLoad_defaults(t *testing.T) {
	for _, k := range []string{"NOTEROOT_DATA_DIR", "NOTEROOT_LISTEN", "NOTEROOT_LOG_LEVEL", "NOTEROOT_AUTH_MODE"} {
		unsetenv(t, k)
	}
	setenv(t, "XDG_DATA_HOME", "/tmp/xdg")

	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load() error = %v", err)
	}
	if cfg.DataDir != "/tmp/xdg/noteroot" {
		t.Errorf("DataDir = %q, want %q", cfg.DataDir, "/tmp/xdg/noteroot")
	}
	if cfg.ListenAddr != ":8080" {
		t.Errorf("ListenAddr = %q, want %q", cfg.ListenAddr, ":8080")
	}
	if cfg.LogLevel != "info" {
		t.Errorf("LogLevel = %q, want %q", cfg.LogLevel, "info")
	}
	if cfg.AuthMode != AuthForward {
		t.Errorf("AuthMode = %q, want %q", cfg.AuthMode, AuthForward)
	}
}

func TestLoad_overrides(t *testing.T) {
	setenv(t, "NOTEROOT_DATA_DIR", "/data/notes")
	setenv(t, "NOTEROOT_LISTEN", ":9090")
	setenv(t, "NOTEROOT_LOG_LEVEL", "debug")
	setenv(t, "NOTEROOT_AUTH_MODE", "none")
	setenv(t, "NOTEROOT_PUBLIC_ORIGIN", "https://notes.example.com")

	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load() error = %v", err)
	}
	if cfg.DataDir != "/data/notes" {
		t.Errorf("DataDir = %q, want /data/notes", cfg.DataDir)
	}
	if cfg.ListenAddr != ":9090" {
		t.Errorf("ListenAddr = %q, want :9090", cfg.ListenAddr)
	}
	if cfg.LogLevel != "debug" {
		t.Errorf("LogLevel = %q, want debug", cfg.LogLevel)
	}
	if cfg.AuthMode != AuthNone {
		t.Errorf("AuthMode = %q, want %q", cfg.AuthMode, AuthNone)
	}
	if cfg.PublicOrigin != "https://notes.example.com" {
		t.Errorf("PublicOrigin = %q", cfg.PublicOrigin)
	}
}

func TestLoad_relativeDataDir(t *testing.T) {
	setenv(t, "NOTEROOT_DATA_DIR", "relative/path")
	_, err := Load()
	if err == nil {
		t.Fatal("expected error for relative NOTEROOT_DATA_DIR")
	}
}

func TestLoad_invalidAuthMode(t *testing.T) {
	setenv(t, "NOTEROOT_DATA_DIR", "/data/notes")
	setenv(t, "NOTEROOT_AUTH_MODE", "magic")
	_, err := Load()
	if err == nil {
		t.Fatal("expected error for invalid NOTEROOT_AUTH_MODE")
	}
}

func TestLoad_emptyEnvFallsToDefault(t *testing.T) {
	setenv(t, "NOTEROOT_DATA_DIR", "/data/notes")
	setenv(t, "NOTEROOT_LISTEN", "")
	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load() error = %v", err)
	}
	if cfg.ListenAddr != ":8080" {
		t.Errorf("ListenAddr = %q, want :8080 (empty env should fall back to default)", cfg.ListenAddr)
	}
}

func TestDefaultDataDir_XDG(t *testing.T) {
	setenv(t, "XDG_DATA_HOME", "/xdg")
	if got := defaultDataDir(); got != "/xdg/noteroot" {
		t.Errorf("got %q, want %q", got, "/xdg/noteroot")
	}
}

func TestDefaultDataDir_home(t *testing.T) {
	unsetenv(t, "XDG_DATA_HOME")
	home, _ := os.UserHomeDir()
	want := home + "/.local/share/noteroot"
	if got := defaultDataDir(); got != want {
		t.Errorf("got %q, want %q", got, want)
	}
}

func TestEnv_present(t *testing.T) {
	setenv(t, "_NOTEROOT_TEST_KEY", "hello")
	if got := env("_NOTEROOT_TEST_KEY", "default"); got != "hello" {
		t.Errorf("got %q, want hello", got)
	}
}

func TestEnv_missing(t *testing.T) {
	unsetenv(t, "_NOTEROOT_TEST_KEY")
	if got := env("_NOTEROOT_TEST_KEY", "default"); got != "default" {
		t.Errorf("got %q, want default", got)
	}
}

func TestEnv_emptyUsesDefault(t *testing.T) {
	setenv(t, "_NOTEROOT_TEST_KEY", "")
	if got := env("_NOTEROOT_TEST_KEY", "default"); got != "default" {
		t.Errorf("got %q, want default (empty string should use default)", got)
	}
}

// --- S3 config (stage 7) ---

func s3EnvKeys() []string {
	return []string{
		"NOTEROOT_S3_ENDPOINT", "NOTEROOT_S3_BUCKET", "NOTEROOT_S3_REGION",
		"NOTEROOT_S3_ACCESS_KEY", "NOTEROOT_S3_SECRET_KEY",
		"NOTEROOT_S3_PATH_STYLE", "NOTEROOT_S3_PRESIGN_TTL",
	}
}

func TestLoad_s3DisabledByDefault(t *testing.T) {
	for _, k := range s3EnvKeys() {
		unsetenv(t, k)
	}
	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.S3Enabled() {
		t.Error("S3 should be disabled by default")
	}
}

func TestLoad_s3AllSet(t *testing.T) {
	setenv(t, "NOTEROOT_S3_ENDPOINT", "https://s3.amazonaws.com")
	setenv(t, "NOTEROOT_S3_BUCKET", "mybucket")
	setenv(t, "NOTEROOT_S3_REGION", "us-east-1")
	setenv(t, "NOTEROOT_S3_ACCESS_KEY", "AKID")
	setenv(t, "NOTEROOT_S3_SECRET_KEY", "SECRET")
	setenv(t, "NOTEROOT_S3_PATH_STYLE", "true")
	setenv(t, "NOTEROOT_S3_PRESIGN_TTL", "30m")

	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if !cfg.S3Enabled() {
		t.Error("S3 should be enabled")
	}
	if cfg.S3Endpoint != "https://s3.amazonaws.com" {
		t.Errorf("S3Endpoint = %q", cfg.S3Endpoint)
	}
	if !cfg.S3PathStyle {
		t.Error("S3PathStyle = false, want true")
	}
	if cfg.S3PresignTTL != "30m" {
		t.Errorf("S3PresignTTL = %q", cfg.S3PresignTTL)
	}
}

func TestLoad_s3PartialRejected(t *testing.T) {
	// Set only 2 of 5 required fields.
	setenv(t, "NOTEROOT_S3_ENDPOINT", "https://s3.amazonaws.com")
	setenv(t, "NOTEROOT_S3_BUCKET", "mybucket")
	unsetenv(t, "NOTEROOT_S3_REGION")
	unsetenv(t, "NOTEROOT_S3_ACCESS_KEY")
	unsetenv(t, "NOTEROOT_S3_SECRET_KEY")

	_, err := Load()
	if err == nil {
		t.Fatal("want error for partial S3 config")
	}
}

func TestS3Enabled_partialFalse(t *testing.T) {
	c := Config{S3Endpoint: "x", S3Bucket: "y"}
	if c.S3Enabled() {
		t.Error("partial config should not be enabled")
	}
	c = Config{
		S3Endpoint: "x", S3Bucket: "y", S3Region: "z",
		S3AccessKey: "a", S3SecretKey: "b",
	}
	if !c.S3Enabled() {
		t.Error("full config should be enabled")
	}
}

func TestLoad_stage8Defaults(t *testing.T) {
	for _, k := range []string{"NOTEROOT_QUOTA_BYTES", "NOTEROOT_GLOBAL_QUOTA_BYTES", "NOTEROOT_GC_INTERVAL"} {
		unsetenv(t, k)
	}
	setenv(t, "NOTEROOT_DATA_DIR", "/tmp/stage8test")
	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load() error = %v", err)
	}
	if cfg.QuotaBytes != 0 {
		t.Errorf("QuotaBytes default = %d, want 0", cfg.QuotaBytes)
	}
	if cfg.GlobalQuotaBytes != 0 {
		t.Errorf("GlobalQuotaBytes default = %d, want 0", cfg.GlobalQuotaBytes)
	}
	if cfg.GCInterval != "24h" {
		t.Errorf("GCInterval default = %q, want 24h", cfg.GCInterval)
	}
}

func TestLoad_stage8Overrides(t *testing.T) {
	setenv(t, "NOTEROOT_DATA_DIR", "/tmp/stage8test")
	setenv(t, "NOTEROOT_QUOTA_BYTES", "1073741824")
	setenv(t, "NOTEROOT_GLOBAL_QUOTA_BYTES", "9999999999")
	setenv(t, "NOTEROOT_GC_INTERVAL", "6h")
	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load() error = %v", err)
	}
	if cfg.QuotaBytes != 1073741824 {
		t.Errorf("QuotaBytes = %d, want 1073741824", cfg.QuotaBytes)
	}
	if cfg.GlobalQuotaBytes != 9999999999 {
		t.Errorf("GlobalQuotaBytes = %d, want 9999999999", cfg.GlobalQuotaBytes)
	}
	if cfg.GCInterval != "6h" {
		t.Errorf("GCInterval = %q, want 6h", cfg.GCInterval)
	}
}

func TestLoad_uploadTimeoutDefault(t *testing.T) {
	unsetenv(t, "NOTEROOT_UPLOAD_TIMEOUT")
	setenv(t, "NOTEROOT_DATA_DIR", "/tmp/uploadtimeouttest")
	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load() error = %v", err)
	}
	if cfg.UploadTimeout != "5m" {
		t.Errorf("UploadTimeout default = %q, want 5m", cfg.UploadTimeout)
	}
}

func TestLoad_uploadTimeoutOverride(t *testing.T) {
	setenv(t, "NOTEROOT_DATA_DIR", "/tmp/uploadtimeouttest")
	setenv(t, "NOTEROOT_UPLOAD_TIMEOUT", "15m")
	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load() error = %v", err)
	}
	if cfg.UploadTimeout != "15m" {
		t.Errorf("UploadTimeout = %q, want 15m", cfg.UploadTimeout)
	}
}

func TestLoad_breakerDefaults(t *testing.T) {
	for _, k := range []string{"NOTEROOT_BREAKER_THRESHOLD", "NOTEROOT_BREAKER_COOLDOWN"} {
		unsetenv(t, k)
	}
	setenv(t, "NOTEROOT_DATA_DIR", "/tmp/breakertest")
	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load() error = %v", err)
	}
	if cfg.BreakerThreshold != 5 {
		t.Errorf("BreakerThreshold default = %d, want 5", cfg.BreakerThreshold)
	}
	if cfg.BreakerCooldown != "30s" {
		t.Errorf("BreakerCooldown default = %q, want 30s", cfg.BreakerCooldown)
	}
}

func TestLoad_breakerOverrides(t *testing.T) {
	setenv(t, "NOTEROOT_DATA_DIR", "/tmp/breakertest")
	setenv(t, "NOTEROOT_BREAKER_THRESHOLD", "10")
	setenv(t, "NOTEROOT_BREAKER_COOLDOWN", "1m")
	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load() error = %v", err)
	}
	if cfg.BreakerThreshold != 10 {
		t.Errorf("BreakerThreshold = %d, want 10", cfg.BreakerThreshold)
	}
	if cfg.BreakerCooldown != "1m" {
		t.Errorf("BreakerCooldown = %q, want 1m", cfg.BreakerCooldown)
	}
	unsetenv(t, "NOTEROOT_BREAKER_THRESHOLD")
	unsetenv(t, "NOTEROOT_BREAKER_COOLDOWN")
}

func TestLoad_rejectsBadBreakerConfig(t *testing.T) {
	setenv(t, "NOTEROOT_DATA_DIR", "/data/notes")
	for _, kv := range [][2]string{
		{"NOTEROOT_BREAKER_THRESHOLD", "0"},
		{"NOTEROOT_BREAKER_THRESHOLD", "-1"},
		{"NOTEROOT_BREAKER_COOLDOWN", "not a duration"},
		{"NOTEROOT_BREAKER_COOLDOWN", "-5s"},
		{"NOTEROOT_BREAKER_COOLDOWN", "0s"},
	} {
		setenv(t, kv[0], kv[1])
		if _, err := Load(); err == nil {
			t.Errorf("expected error for %s=%q", kv[0], kv[1])
		}
		unsetenv(t, kv[0])
	}
}

func TestEnvInt64(t *testing.T) {
	setenv(t, "TEST_INT64", "99")
	if got := envInt64("TEST_INT64", 0); got != 99 {
		t.Errorf("envInt64 = %d, want 99", got)
	}
	setenv(t, "TEST_INT64", "notanumber")
	if got := envInt64("TEST_INT64", 42); got != 42 {
		t.Errorf("envInt64(bad) = %d, want default 42", got)
	}
	unsetenv(t, "TEST_INT64")
	if got := envInt64("TEST_INT64", 7); got != 7 {
		t.Error("missing env should use default")
	}
}

func TestEnvBool(t *testing.T) {
	cases := map[string]bool{
		"true": true, "1": true, "yes": true, "on": true,
		"false": false, "0": false, "no": false, "off": false,
	}
	for in, want := range cases {
		setenv(t, "TEST_BOOL", in)
		if got := envBool("TEST_BOOL", false); got != want {
			t.Errorf("envBool(%q) = %v, want %v", in, got, want)
		}
	}
	unsetenv(t, "TEST_BOOL")
	if got := envBool("TEST_BOOL", true); !got {
		t.Error("missing env should use default")
	}
}

func TestLoad_rejectsBadDurationsAndQuota(t *testing.T) {
	setenv(t, "NOTEROOT_DATA_DIR", "/data/notes")
	for _, kv := range [][2]string{
		{"NOTEROOT_GC_INTERVAL", "every other tuesday"},
		{"NOTEROOT_S3_PRESIGN_TTL", "forever"},
		{"NOTEROOT_QUOTA_BYTES", "-5"},
		{"NOTEROOT_GLOBAL_QUOTA_BYTES", "-5"},
	} {
		setenv(t, kv[0], kv[1])
		if _, err := Load(); err == nil {
			t.Errorf("expected error for %s=%q", kv[0], kv[1])
		}
		unsetenv(t, kv[0])
	}
}

func TestLoad_acceptsValidDurations(t *testing.T) {
	setenv(t, "NOTEROOT_DATA_DIR", "/data/notes")
	setenv(t, "NOTEROOT_GC_INTERVAL", "12h")
	setenv(t, "NOTEROOT_S3_PRESIGN_TTL", "30m")
	setenv(t, "NOTEROOT_QUOTA_BYTES", "0")
	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load() error = %v", err)
	}
	if cfg.GCInterval != "12h" || cfg.S3PresignTTL != "30m" {
		t.Errorf("durations not carried through: %+v", cfg)
	}
	unsetenv(t, "NOTEROOT_GC_INTERVAL")
	unsetenv(t, "NOTEROOT_S3_PRESIGN_TTL")
	unsetenv(t, "NOTEROOT_QUOTA_BYTES")
}

// selfSignedPEM writes a throwaway self-signed cert+key pair (PEM) to
// two files under t.TempDir() and returns their paths.
func selfSignedPEM(t *testing.T) (certFile, keyFile string) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: "noteroot-test"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature,
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	keyDER, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	certFile = filepath.Join(dir, "cert.pem")
	keyFile = filepath.Join(dir, "key.pem")
	if err := os.WriteFile(certFile, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(keyFile, pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: keyDER}), 0o600); err != nil {
		t.Fatal(err)
	}
	return certFile, keyFile
}

func TestBuildTransport_unsetIsNoop(t *testing.T) {
	tr, err := Config{}.BuildTransport()
	if err != nil || tr != nil {
		t.Errorf("BuildTransport() = %v, %v; want nil, nil", tr, err)
	}
}

func TestBuildTransport_caFile(t *testing.T) {
	certFile, _ := selfSignedPEM(t)
	tr, err := Config{TLSCAFile: certFile}.BuildTransport()
	if err != nil {
		t.Fatalf("BuildTransport() error = %v", err)
	}
	ht, ok := tr.(*http.Transport)
	if !ok || ht.TLSClientConfig == nil || ht.TLSClientConfig.RootCAs == nil {
		t.Fatalf("expected a *http.Transport with RootCAs set, got %+v", tr)
	}
}

func TestBuildTransport_caFileMissing(t *testing.T) {
	if _, err := (Config{TLSCAFile: "/no/such/file.pem"}).BuildTransport(); err == nil {
		t.Fatal("want error for a missing CA file")
	}
}

func TestBuildTransport_caFileNotPEM(t *testing.T) {
	dir := t.TempDir()
	bad := filepath.Join(dir, "not-a-cert.pem")
	if err := os.WriteFile(bad, []byte("not a certificate"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := (Config{TLSCAFile: bad}).BuildTransport(); err == nil {
		t.Fatal("want error for a CA file with no certificates")
	}
}

func TestBuildTransport_clientCert(t *testing.T) {
	certFile, keyFile := selfSignedPEM(t)
	tr, err := Config{TLSClientCertFile: certFile, TLSClientKeyFile: keyFile}.BuildTransport()
	if err != nil {
		t.Fatalf("BuildTransport() error = %v", err)
	}
	ht, ok := tr.(*http.Transport)
	if !ok || ht.TLSClientConfig == nil || len(ht.TLSClientConfig.Certificates) != 1 {
		t.Fatalf("expected a *http.Transport with one client certificate, got %+v", tr)
	}
}

func TestBuildTransport_clientCertBadPair(t *testing.T) {
	certFile, _ := selfSignedPEM(t)
	_, otherKeyFile := selfSignedPEM(t)
	if _, err := (Config{TLSClientCertFile: certFile, TLSClientKeyFile: otherKeyFile}).BuildTransport(); err == nil {
		t.Fatal("want error for a cert/key that do not match")
	}
}

func TestLoad_tlsClientCertKeyMustBeSetTogether(t *testing.T) {
	setenv(t, "NOTEROOT_DATA_DIR", "/data/notes")
	certFile, keyFile := selfSignedPEM(t)
	t.Cleanup(func() {
		unsetenv(t, "NOTEROOT_TLS_CLIENT_CERT_FILE")
		unsetenv(t, "NOTEROOT_TLS_CLIENT_KEY_FILE")
	})

	setenv(t, "NOTEROOT_TLS_CLIENT_CERT_FILE", certFile)
	unsetenv(t, "NOTEROOT_TLS_CLIENT_KEY_FILE")
	if _, err := Load(); err == nil {
		t.Error("want error for cert without key")
	}

	unsetenv(t, "NOTEROOT_TLS_CLIENT_CERT_FILE")
	setenv(t, "NOTEROOT_TLS_CLIENT_KEY_FILE", keyFile)
	if _, err := Load(); err == nil {
		t.Error("want error for key without cert")
	}

	setenv(t, "NOTEROOT_TLS_CLIENT_CERT_FILE", certFile)
	setenv(t, "NOTEROOT_TLS_CLIENT_KEY_FILE", keyFile)
	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load() error = %v", err)
	}
	if cfg.TLSClientCertFile != certFile || cfg.TLSClientKeyFile != keyFile {
		t.Errorf("cert/key paths not carried through: %+v", cfg)
	}
}

func TestLoad_rejectsBadTLSCAFile(t *testing.T) {
	setenv(t, "NOTEROOT_DATA_DIR", "/data/notes")
	setenv(t, "NOTEROOT_TLS_CA_FILE", "/no/such/file.pem")
	t.Cleanup(func() { unsetenv(t, "NOTEROOT_TLS_CA_FILE") })
	if _, err := Load(); err == nil {
		t.Error("want error for a missing NOTEROOT_TLS_CA_FILE")
	}
}

func TestLoad_drillSchedule(t *testing.T) {
	setenv(t, "NOTEROOT_DATA_DIR", t.TempDir())
	for _, tc := range []struct {
		val     string
		wantErr bool
	}{
		{"", false}, {"0", false}, {"168h", false}, {"soon", true}, {"-1h", true},
	} {
		setenv(t, "NOTEROOT_DRILL_SCHEDULE", tc.val)
		cfg, err := Load()
		if (err != nil) != tc.wantErr {
			t.Errorf("%q: err = %v, wantErr %v", tc.val, err, tc.wantErr)
			continue
		}
		if err == nil && cfg.DrillSchedule != tc.val {
			t.Errorf("%q: DrillSchedule = %q", tc.val, cfg.DrillSchedule)
		}
	}
}

func TestLoad_s3NotesIsOffByDefaultAndNeedsS3(t *testing.T) {
	unsetenv(t, "NOTEROOT_S3_NOTES")
	for _, k := range []string{"NOTEROOT_S3_ENDPOINT", "NOTEROOT_S3_BUCKET", "NOTEROOT_S3_REGION", "NOTEROOT_S3_ACCESS_KEY", "NOTEROOT_S3_SECRET_KEY"} {
		unsetenv(t, k)
	}
	cfg, err := Load()
	if err != nil || cfg.S3Notes {
		t.Fatalf("default: %+v %v", cfg.S3Notes, err)
	}
	setenv(t, "NOTEROOT_S3_NOTES", "true")
	if _, err := Load(); err == nil {
		t.Fatal("the opt-in without S3 must be refused")
	}
	for k, v := range map[string]string{"NOTEROOT_S3_ENDPOINT": "http://x", "NOTEROOT_S3_BUCKET": "b", "NOTEROOT_S3_REGION": "r", "NOTEROOT_S3_ACCESS_KEY": "a", "NOTEROOT_S3_SECRET_KEY": "s"} {
		setenv(t, k, v)
	}
	if cfg, err := Load(); err != nil || !cfg.S3Notes {
		t.Fatalf("opt-in with S3: %v %v", cfg.S3Notes, err)
	}
}

func TestLoad_s3HealthSettingsHaveDefaultsAndCanBeSet(t *testing.T) {
	for _, k := range []string{"NOTEROOT_S3_FAIL_AFTER", "NOTEROOT_S3_RECOVER_AFTER", "NOTEROOT_S3_PROBE_SECONDS"} {
		unsetenv(t, k)
	}
	cfg, err := Load()
	if err != nil || cfg.S3FailAfter != 3 || cfg.S3RecoverAfter != 2 || cfg.S3ProbeSeconds != 5 {
		t.Fatalf("defaults: %+v %v", cfg, err)
	}
	setenv(t, "NOTEROOT_S3_FAIL_AFTER", "7")
	setenv(t, "NOTEROOT_S3_RECOVER_AFTER", "4")
	setenv(t, "NOTEROOT_S3_PROBE_SECONDS", "30")
	cfg, err = Load()
	if err != nil || cfg.S3FailAfter != 7 || cfg.S3RecoverAfter != 4 || cfg.S3ProbeSeconds != 30 {
		t.Fatalf("set: %+v %v", cfg, err)
	}
}

func TestLoad_ownerChosenStorageLocationOverridesTheEnvironment(t *testing.T) {
	dir := t.TempDir()
	setenv(t, "NOTEROOT_DATA_DIR", dir)
	setenv(t, "NOTEROOT_S3_ENDPOINT", "https://old.example.com")
	setenv(t, "NOTEROOT_S3_BUCKET", "old")
	setenv(t, "NOTEROOT_S3_REGION", "us-east-1")
	setenv(t, "NOTEROOT_S3_ACCESS_KEY", "AKID")
	setenv(t, "NOTEROOT_S3_SECRET_KEY", "SECRET")
	id := "0123456789abcdef0123456789abcdef"
	err := storecfg.WritePending(dir, storecfg.Pending{
		Location: storecfg.Location{Endpoint: "https://new.example.com", Bucket: "new", Region: "eu-west-1", PathStyle: true},
		StoreID:  id, Choice: storecfg.ChoiceAttach,
	})
	if err != nil {
		t.Fatal(err)
	}
	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.S3Endpoint != "https://new.example.com" || cfg.S3Bucket != "new" || cfg.S3Region != "eu-west-1" || !cfg.S3PathStyle {
		t.Fatalf("location not applied: %q %q %q %v", cfg.S3Endpoint, cfg.S3Bucket, cfg.S3Region, cfg.S3PathStyle)
	}
	if cfg.S3AccessKey != "AKID" {
		t.Error("credentials must stay from the environment")
	}
	if b, _ := os.ReadFile(filepath.Join(dir, storecfg.StoreIDFile)); string(b) != id+"\n" {
		t.Fatalf("store id file = %q", b)
	}
	// Second start: no pending file, the location file still applies.
	if _, ok, _ := storecfg.ReadPending(dir); ok {
		t.Fatal("pending kept")
	}
	cfg2, err := Load()
	if err != nil || cfg2.S3Bucket != "new" {
		t.Fatalf("second load: %v %q", err, cfg2.S3Bucket)
	}
}

func TestLoad_brokenStorageChangeFileFailsTheStart(t *testing.T) {
	dir := t.TempDir()
	setenv(t, "NOTEROOT_DATA_DIR", dir)
	if err := os.WriteFile(filepath.Join(dir, storecfg.PendingFile), []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(); err == nil {
		t.Fatal("a broken pending file was ignored")
	}
}

func TestLoad_changeEndpointsAreListedAndTrimmed(t *testing.T) {
	setenv(t, "NOTEROOT_DATA_DIR", t.TempDir())
	setenv(t, "NOTEROOT_S3_CHANGE_ENDPOINTS", " https://a.example.com/ ,, http://10.0.0.5:9000 ")
	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if len(cfg.S3ChangeEndpoints) != 2 || cfg.S3ChangeEndpoints[0] != "https://a.example.com" || cfg.S3ChangeEndpoints[1] != "http://10.0.0.5:9000" {
		t.Fatalf("%q", cfg.S3ChangeEndpoints)
	}
}
