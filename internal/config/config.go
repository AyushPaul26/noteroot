package config

import (
	"crypto/tls"
	"crypto/x509"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"noteroot/internal/objstore"
	"noteroot/internal/storecfg"
)

type AuthMode string

const (
	AuthForward AuthMode = "forward"
	AuthNone    AuthMode = "none"
	// AuthLogin is the built-in single-user login (ADR 0005).
	AuthLogin AuthMode = "login"
)

// Defaults for NOTEROOT_SESSION_IDLE and NOTEROOT_SESSION_MAX.
const (
	DefaultSessionIdle = 8 * time.Hour
	DefaultSessionMax  = 7 * 24 * time.Hour
)

type Config struct {
	DataDir      string
	ListenAddr   string
	LogLevel     string
	AuthMode     AuthMode
	PublicOrigin string
	// Login mode (AuthLogin): the one account and its session lifetimes.
	// LoginPasswordHash is an argon2id hash from `noteroot hash-password`;
	// the clear password is never configured. Never log it.
	LoginUser         string
	LoginPasswordHash string
	SessionIdle       time.Duration
	SessionMax        time.Duration
	// TrustedProxies (NOTEROOT_TRUSTED_PROXIES) limits which connecting
	// peers may supply X-Forwarded-For, X-Real-IP and X-Auth-User. Unset
	// trusts every peer; see ProxyTrust.
	TrustedProxies ProxyTrust

	// Object storage (stage 7). When S3Endpoint is set, blobs are stored
	// in S3-compatible storage instead of the local filesystem.
	S3Endpoint  string
	S3Bucket    string
	S3Region    string
	S3AccessKey string
	S3SecretKey string
	S3PathStyle bool
	// S3ChangeEndpoints lists the extra endpoints the storage change flow
	// (#252) may dial besides the configured one (NOTEROOT_S3_CHANGE_ENDPOINTS,
	// comma separated). The candidate is dialled with the server's S3
	// credentials, so it must never be an address a user merely typed.
	S3ChangeEndpoints []string
	// S3PresignTTL is how long presigned upload/read URLs live.
	// 0 = default (15 minutes).
	S3PresignTTL string
	// S3SSE is the server-side encryption mode: "" (none), "AES256", or "aws:kms".
	S3SSE string
	// S3SSEKeyID is the KMS key ID used when S3SSE is "aws:kms". Empty = AWS-managed key.
	S3SSEKeyID string
	// S3Notes is the explicit opt-in (NOTEROOT_S3_NOTES, off by default) to
	// keep every notebook's notes in the object store (#251). Without it S3
	// holds attachments and backups only, so an upgrade never changes where
	// notes are written.
	S3Notes bool
	// S3FailAfter, S3RecoverAfter and S3ProbeSeconds tune the read-only
	// switch of the notes store (#231): consecutive failed calls that make
	// notes read-only, consecutive successes that bring writes back, and the
	// base seconds between probes while read-only (doubling up to a cap).
	S3FailAfter    int
	S3RecoverAfter int
	S3ProbeSeconds int

	// Karakeep integration. When KarakeepURL and KarakeepKey are both set,
	// the proxy endpoint is active and the editor archives pasted URLs automatically.
	KarakeepURL string
	KarakeepKey string

	// Slink integration. When SlinkURL and SlinkKey are both set, image pastes
	// and drops are uploaded to Slink instead of the local/S3 resource store.
	SlinkURL string
	SlinkKey string

	// BackupSchedule is the interval between automatic backups (e.g. "24h").
	// Empty or "0" disables scheduled backups.
	BackupSchedule string

	// DrillSchedule is the interval between restore drills of each
	// notebook's latest saved backup (e.g. "168h"). Empty or "0" disables
	// them.
	DrillSchedule string

	// PlatformSnapshotSchedule is the interval between sealed snapshots of
	// each notebook's platform.db to the object store (#230); "0" disables
	// them and the snapshot on shutdown. They also need S3 and a backup
	// signing key, the secret the sealing key is derived from.
	// PlatformSnapshotKeep is how many snapshots are kept per notebook.
	PlatformSnapshotSchedule string
	PlatformSnapshotKeep     int

	// BackupSigningKey (NOTEROOT_BACKUP_SIGNING_KEY, or the file named by
	// NOTEROOT_BACKUP_SIGNING_KEY_FILE) signs backup manifests with an HMAC.
	// It is a dedicated secret: never a note encryption key or an
	// authentication secret. Empty means backups are written unsigned.
	BackupSigningKey string

	// TLS trust and mTLS for outbound requests this server makes to other
	// services (Karakeep, Slink, S3-compatible storage): most deployments
	// need none of this, it only matters behind a private CA or an
	// mTLS-gated endpoint. TLSCAFile's certs are added to the system pool,
	// not used in place of it. TLSClientCertFile/TLSClientKeyFile are a
	// PEM certificate/key pair presented as the client identity; both or
	// neither must be set.
	TLSCAFile         string
	TLSClientCertFile string
	TLSClientKeyFile  string

	// Stage 8: housekeeping and limits.

	// QuotaBytes is the per-notebook storage limit in bytes. 0 = unlimited.
	QuotaBytes int64
	// GlobalQuotaBytes is a ceiling on total resource storage across every
	// notebook combined (committed + in-flight reservations), on top of
	// each notebook's own QuotaBytes. 0 = unlimited.
	GlobalQuotaBytes int64
	// GCInterval is how often the background GC sweep runs (e.g. "24h").
	GCInterval string
	// ReadTimeout is the maximum duration for reading the entire request, including the body.
	// Defaults to "10s" if not set.
	ReadTimeout string
	// WriteTimeout is the maximum duration for writing the response.
	// Defaults to "10s" if not set.
	WriteTimeout string
	// IdleTimeout is the maximum amount of time to wait for the next request when keep-alive is enabled.
	// Defaults to "60s" if not set.
	IdleTimeout string
	// UploadTimeout overrides ReadTimeout/WriteTimeout for the resource
	// upload route only, where a large attachment on a slow connection
	// can easily exceed the short general-purpose timeout above and get
	// cut off mid-transfer (surfacing as a 504 to the client — #114).
	// Defaults to "5m" if not set.
	UploadTimeout string
	// MaxHeaderBytes is the maximum size of the request headers.
	// Defaults to 1 << 16 (65536) if not set.
	MaxHeaderBytes int

	// BreakerThreshold is the number of consecutive request failures
	// (5xx) against one notebook before its circuit opens and further
	// requests fail fast. Defaults to 5 if not set.
	BreakerThreshold int
	// BreakerCooldown is how long a tripped notebook breaker stays
	// open before a single probe request is let through. Defaults to
	// "30s" if not set.
	BreakerCooldown string
}

// BuildTransport returns the http.RoundTripper outbound requests to
// other services (Karakeep, Slink, S3-compatible storage) should use:
// nil (meaning "use http.DefaultTransport") when neither TLSCAFile nor
// TLSClientCertFile is set, otherwise a Transport cloned from the
// default with TLSCAFile's certs added to the system trust pool and/or
// TLSClientCertFile+TLSClientKeyFile presented as the client identity.
// Called once at startup by the caller that validates Load()'s result
// and again by whoever wires up the actual HTTP clients — cheap, and
// keeps Config a plain, loggable data struct rather than one carrying
// a live *http.Transport.
func (c Config) BuildTransport() (http.RoundTripper, error) {
	if c.TLSCAFile == "" && c.TLSClientCertFile == "" {
		return nil, nil
	}
	tlsCfg := &tls.Config{}
	if c.TLSCAFile != "" {
		pool, err := x509.SystemCertPool()
		if err != nil || pool == nil {
			pool = x509.NewCertPool()
		}
		pem, err := os.ReadFile(c.TLSCAFile)
		if err != nil {
			return nil, fmt.Errorf("NOTEROOT_TLS_CA_FILE: %w", err)
		}
		if !pool.AppendCertsFromPEM(pem) {
			return nil, fmt.Errorf("NOTEROOT_TLS_CA_FILE %q: no certificates found", c.TLSCAFile)
		}
		tlsCfg.RootCAs = pool
	}
	if c.TLSClientCertFile != "" {
		cert, err := tls.LoadX509KeyPair(c.TLSClientCertFile, c.TLSClientKeyFile)
		if err != nil {
			return nil, fmt.Errorf("NOTEROOT_TLS_CLIENT_CERT_FILE/NOTEROOT_TLS_CLIENT_KEY_FILE: %w", err)
		}
		tlsCfg.Certificates = []tls.Certificate{cert}
	}
	tr := http.DefaultTransport.(*http.Transport).Clone()
	tr.TLSClientConfig = tlsCfg
	return tr, nil
}

// S3Enabled reports whether object storage is configured.
func (c Config) S3Enabled() bool {
	return c.S3Endpoint != "" && c.S3Bucket != "" && c.S3Region != "" &&
		c.S3AccessKey != "" && c.S3SecretKey != ""
}

func Load() (Config, error) {
	c := Config{
		DataDir:      env("NOTEROOT_DATA_DIR", defaultDataDir()),
		ListenAddr:   env("NOTEROOT_LISTEN", ":8080"),
		LogLevel:     env("NOTEROOT_LOG_LEVEL", "info"),
		AuthMode:     AuthMode(env("NOTEROOT_AUTH_MODE", string(AuthForward))),
		PublicOrigin: env("NOTEROOT_PUBLIC_ORIGIN", ""),

		S3Endpoint:        env("NOTEROOT_S3_ENDPOINT", ""),
		S3Bucket:          env("NOTEROOT_S3_BUCKET", ""),
		S3Region:          env("NOTEROOT_S3_REGION", ""),
		S3AccessKey:       env("NOTEROOT_S3_ACCESS_KEY", ""),
		S3SecretKey:       env("NOTEROOT_S3_SECRET_KEY", ""),
		S3PathStyle:       envBool("NOTEROOT_S3_PATH_STYLE", false),
		S3ChangeEndpoints: splitList(env("NOTEROOT_S3_CHANGE_ENDPOINTS", "")),
		S3PresignTTL:      env("NOTEROOT_S3_PRESIGN_TTL", ""),
		S3SSE:             env("NOTEROOT_S3_SSE", ""),
		S3SSEKeyID:        env("NOTEROOT_S3_SSE_KEY_ID", ""),
		S3Notes:           envBool("NOTEROOT_S3_NOTES", false),

		S3FailAfter:    envInt("NOTEROOT_S3_FAIL_AFTER", 3),
		S3RecoverAfter: envInt("NOTEROOT_S3_RECOVER_AFTER", 2),
		S3ProbeSeconds: envInt("NOTEROOT_S3_PROBE_SECONDS", 5),

		KarakeepURL: env("NOTEROOT_KARAKEEP_URL", ""),
		KarakeepKey: env("NOTEROOT_KARAKEEP_KEY", ""),

		SlinkURL: env("NOTEROOT_SLINK_URL", ""),
		SlinkKey: env("NOTEROOT_SLINK_KEY", ""),

		BackupSchedule: env("NOTEROOT_BACKUP_SCHEDULE", ""),
		DrillSchedule:  env("NOTEROOT_DRILL_SCHEDULE", ""),

		PlatformSnapshotSchedule: env("NOTEROOT_PLATFORM_SNAPSHOT_SCHEDULE", "1h"),
		PlatformSnapshotKeep:     envInt("NOTEROOT_PLATFORM_SNAPSHOT_KEEP", 8),

		TLSCAFile:         env("NOTEROOT_TLS_CA_FILE", ""),
		TLSClientCertFile: env("NOTEROOT_TLS_CLIENT_CERT_FILE", ""),
		TLSClientKeyFile:  env("NOTEROOT_TLS_CLIENT_KEY_FILE", ""),

		QuotaBytes:       envInt64("NOTEROOT_QUOTA_BYTES", 0),
		GlobalQuotaBytes: envInt64("NOTEROOT_GLOBAL_QUOTA_BYTES", 0),
		GCInterval:       env("NOTEROOT_GC_INTERVAL", "24h"),

		ReadTimeout:    env("NOTEROOT_READ_TIMEOUT", "10s"),
		WriteTimeout:   env("NOTEROOT_WRITE_TIMEOUT", "10s"),
		IdleTimeout:    env("NOTEROOT_IDLE_TIMEOUT", "60s"),
		UploadTimeout:  env("NOTEROOT_UPLOAD_TIMEOUT", "5m"),
		MaxHeaderBytes: envInt("NOTEROOT_MAX_HEADER_BYTES", 1<<16),

		BreakerThreshold: envInt("NOTEROOT_BREAKER_THRESHOLD", 5),
		BreakerCooldown:  env("NOTEROOT_BREAKER_COOLDOWN", "30s"),
	}
	if !strings.HasPrefix(c.DataDir, "/") {
		return c, fmt.Errorf("NOTEROOT_DATA_DIR must be absolute, got %q", c.DataDir)
	}
	if err := applyStorageChoice(&c); err != nil {
		return c, err
	}
	switch c.AuthMode {
	case AuthForward, AuthNone:
	case AuthLogin:
		if err := loadLogin(&c); err != nil {
			return c, err
		}
	default:
		return c, fmt.Errorf("unknown NOTEROOT_AUTH_MODE %q", c.AuthMode)
	}
	tp, err := ParseProxyTrust(os.Getenv("NOTEROOT_TRUSTED_PROXIES"))
	if err != nil {
		return c, err
	}
	c.TrustedProxies = tp
	if c.QuotaBytes < 0 {
		return c, fmt.Errorf("NOTEROOT_QUOTA_BYTES must be >= 0, got %d", c.QuotaBytes)
	}
	if c.GlobalQuotaBytes < 0 {
		return c, fmt.Errorf("NOTEROOT_GLOBAL_QUOTA_BYTES must be >= 0, got %d", c.GlobalQuotaBytes)
	}
	if c.GCInterval != "" {
		if _, err := time.ParseDuration(c.GCInterval); err != nil {
			return c, fmt.Errorf("bad NOTEROOT_GC_INTERVAL %q: %w", c.GCInterval, err)
		}
	}
	if c.S3PresignTTL != "" {
		d, err := time.ParseDuration(c.S3PresignTTL)
		if err != nil {
			return c, fmt.Errorf("bad NOTEROOT_S3_PRESIGN_TTL %q: %w", c.S3PresignTTL, err)
		}
		if d <= 0 {
			return c, fmt.Errorf("NOTEROOT_S3_PRESIGN_TTL must be positive, got %q", c.S3PresignTTL)
		}
	}
	switch c.S3SSE {
	case "", "AES256", "aws:kms":
	default:
		return c, fmt.Errorf("NOTEROOT_S3_SSE must be AES256 or aws:kms, got %q", c.S3SSE)
	}
	if c.BackupSchedule != "" && c.BackupSchedule != "0" {
		if _, err := time.ParseDuration(c.BackupSchedule); err != nil {
			return c, fmt.Errorf("bad NOTEROOT_BACKUP_SCHEDULE %q: %w", c.BackupSchedule, err)
		}
	}
	if c.DrillSchedule != "" && c.DrillSchedule != "0" {
		d, err := time.ParseDuration(c.DrillSchedule)
		if err != nil {
			return c, fmt.Errorf("bad NOTEROOT_DRILL_SCHEDULE %q: %w", c.DrillSchedule, err)
		}
		if d <= 0 {
			return c, fmt.Errorf("NOTEROOT_DRILL_SCHEDULE must be positive, got %q", c.DrillSchedule)
		}
	}
	if c.PlatformSnapshotSchedule != "0" {
		d, err := time.ParseDuration(c.PlatformSnapshotSchedule)
		if err != nil {
			return c, fmt.Errorf("bad NOTEROOT_PLATFORM_SNAPSHOT_SCHEDULE %q: %w", c.PlatformSnapshotSchedule, err)
		}
		if d <= 0 {
			return c, fmt.Errorf("NOTEROOT_PLATFORM_SNAPSHOT_SCHEDULE must be positive, got %q", c.PlatformSnapshotSchedule)
		}
	}
	if c.PlatformSnapshotKeep < 1 {
		return c, fmt.Errorf("NOTEROOT_PLATFORM_SNAPSHOT_KEEP must be >= 1, got %d", c.PlatformSnapshotKeep)
	}
	if err := loadBackupSigningKey(&c); err != nil {
		return c, err
	}
	if c.BreakerThreshold < 1 {
		return c, fmt.Errorf("NOTEROOT_BREAKER_THRESHOLD must be >= 1, got %d", c.BreakerThreshold)
	}
	if c.BreakerCooldown != "" {
		if d, err := time.ParseDuration(c.BreakerCooldown); err != nil {
			return c, fmt.Errorf("bad NOTEROOT_BREAKER_COOLDOWN %q: %w", c.BreakerCooldown, err)
		} else if d <= 0 {
			return c, fmt.Errorf("NOTEROOT_BREAKER_COOLDOWN must be positive, got %q", c.BreakerCooldown)
		}
	}
	if (c.KarakeepURL == "") != (c.KarakeepKey == "") {
		return c, fmt.Errorf("NOTEROOT_KARAKEEP_URL and NOTEROOT_KARAKEEP_KEY must be set together")
	}
	if (c.SlinkURL == "") != (c.SlinkKey == "") {
		return c, fmt.Errorf("NOTEROOT_SLINK_URL and NOTEROOT_SLINK_KEY must be set together")
	}
	if (c.TLSClientCertFile == "") != (c.TLSClientKeyFile == "") {
		return c, fmt.Errorf("NOTEROOT_TLS_CLIENT_CERT_FILE and NOTEROOT_TLS_CLIENT_KEY_FILE must be set together")
	}
	if _, err := c.BuildTransport(); err != nil {
		return c, err
	}
	// S3 config must be all-or-nothing.
	s3Fields := map[string]string{
		"NOTEROOT_S3_ENDPOINT":   c.S3Endpoint,
		"NOTEROOT_S3_BUCKET":     c.S3Bucket,
		"NOTEROOT_S3_REGION":     c.S3Region,
		"NOTEROOT_S3_ACCESS_KEY": c.S3AccessKey,
		"NOTEROOT_S3_SECRET_KEY": c.S3SecretKey,
	}
	set := 0
	for _, v := range s3Fields {
		if v != "" {
			set++
		}
	}
	if set > 0 && set != len(s3Fields) {
		return c, fmt.Errorf("NOTEROOT_S3_* must be set together (got %d of %d)", set, len(s3Fields))
	}
	if c.S3Notes && set == 0 {
		return c, fmt.Errorf("NOTEROOT_S3_NOTES needs the NOTEROOT_S3_* settings")
	}
	return c, nil
}

func envInt64(k string, def int64) int64 {
	if v, ok := os.LookupEnv(k); ok && v != "" {
		if n, err := strconv.ParseInt(v, 10, 64); err == nil {
			return n
		}
	}
	return def
}

func envInt(k string, def int) int {
	if v, ok := os.LookupEnv(k); ok && v != "" {
		if n, err := strconv.Atoi(v); err == nil {
			return n
		}
	}
	return def
}

func envBool(k string, def bool) bool {
	if v, ok := os.LookupEnv(k); ok && v != "" {
		switch strings.ToLower(v) {
		case "1", "true", "yes", "on":
			return true
		case "0", "false", "no", "off":
			return false
		}
	}
	return def
}

func defaultDataDir() string {
	if x := os.Getenv("XDG_DATA_HOME"); x != "" {
		return x + "/noteroot"
	}
	home, _ := os.UserHomeDir()
	return home + "/.local/share/noteroot"
}

func env(k, def string) string {
	if v, ok := os.LookupEnv(k); ok && v != "" {
		return v
	}
	return def
}

// applyStorageChoice makes a confirmed storage change (#252) active and lets
// the owner's chosen location override the environment's endpoint, bucket
// and region. Credentials always come from the environment. A broken file
// stops the start: serving from a location nobody chose is worse.
func applyStorageChoice(c *Config) error {
	id := objstore.FileIdentity(filepath.Join(c.DataDir, storecfg.StoreIDFile))
	if _, err := storecfg.Apply(c.DataDir, id.Save); err != nil {
		return fmt.Errorf("pending storage change could not be applied: %w", err)
	}
	loc, ok, err := storecfg.ReadLocation(c.DataDir)
	if err != nil {
		return fmt.Errorf("storage location file: %w", err)
	}
	if ok {
		c.S3Endpoint, c.S3Bucket, c.S3Region, c.S3PathStyle = loc.Endpoint, loc.Bucket, loc.Region, loc.PathStyle
	}
	return nil
}

// splitList splits a comma separated setting into trimmed entries without a
// trailing slash; blanks are dropped.
func splitList(v string) []string {
	var out []string
	for _, p := range strings.Split(v, ",") {
		if p = strings.TrimRight(strings.TrimSpace(p), "/"); p != "" {
			out = append(out, p)
		}
	}
	return out
}
