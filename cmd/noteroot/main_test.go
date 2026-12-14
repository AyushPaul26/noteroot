package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"log/slog"
	"os"
	"os/exec"
	"strings"
	"testing"

	"noteroot/internal/version"
)

// A process that cannot start says so in the log's own format, on the
// log's own stream: a collector that only parses JSON from stdout used
// to see the service vanish without a final line.
func TestMain_fatalIsALogLine(t *testing.T) {
	if os.Getenv("NOTEROOT_TEST_MAIN") == "1" {
		os.Args = os.Args[:1] // the test flags are not noteroot commands
		main()
		return
	}
	cmd := exec.Command(os.Args[0], "-test.run=^TestMain_fatalIsALogLine$")
	cmd.Env = append(os.Environ(), "NOTEROOT_TEST_MAIN=1", "NOTEROOT_DATA_DIR=not/absolute")
	var stdout bytes.Buffer
	cmd.Stdout = &stdout
	err := cmd.Run()

	var exit *exec.ExitError
	if !errors.As(err, &exit) || exit.ExitCode() != 1 {
		t.Fatalf("exit = %v, want status 1", err)
	}
	var line map[string]any
	for _, l := range strings.Split(strings.TrimSpace(stdout.String()), "\n") {
		m := map[string]any{}
		if json.Unmarshal([]byte(l), &m) == nil && m["msg"] == "fatal" {
			line = m
		}
	}
	if line == nil {
		t.Fatalf("no fatal log line on stdout: %q", stdout.String())
	}
	if line["level"] != "ERROR" || !strings.Contains(line["err"].(string), "NOTEROOT_DATA_DIR must be absolute") {
		t.Errorf("fatal line = %v", line)
	}
}

func TestFatal(t *testing.T) {
	var buf bytes.Buffer
	fatal(&buf, errors.New("listen tcp :8080: bind: address already in use"))
	var line map[string]any
	if err := json.Unmarshal(buf.Bytes(), &line); err != nil {
		t.Fatalf("not one JSON line: %q", buf.String())
	}
	if line["level"] != "ERROR" || line["msg"] != "fatal" || line["err"] != "listen tcp :8080: bind: address already in use" {
		t.Errorf("line = %v", line)
	}
}

// The running version is in the startup log and exported as
// APP_VERSION / APP_BUILD_NUMBER for plugins and child processes.
func TestAnnounceVersion(t *testing.T) {
	old := version.V
	t.Cleanup(func() { version.V = old })
	version.V = "0.3.0+7"
	t.Setenv("APP_VERSION", "")
	t.Setenv("APP_BUILD_NUMBER", "")

	var buf bytes.Buffer
	announceVersion(slog.New(slog.NewJSONHandler(&buf, nil)))

	var line map[string]any
	if err := json.Unmarshal(buf.Bytes(), &line); err != nil {
		t.Fatalf("log line: %v: %q", err, buf.String())
	}
	if line["msg"] != "version" || line["version"] != "0.3.0+7" || line["build"] != "7" {
		t.Fatalf("log line = %v", line)
	}
	if os.Getenv("APP_VERSION") != "0.3.0+7" || os.Getenv("APP_BUILD_NUMBER") != "7" {
		t.Fatalf("env APP_VERSION=%q APP_BUILD_NUMBER=%q", os.Getenv("APP_VERSION"), os.Getenv("APP_BUILD_NUMBER"))
	}
}

// Login mode without a credential refuses to start, naming the variable
// and never echoing a hash.
func TestRun_loginModeNeedsCredential(t *testing.T) {
	t.Setenv("NOTEROOT_DATA_DIR", t.TempDir())
	t.Setenv("NOTEROOT_AUTH_MODE", "login")
	t.Setenv("NOTEROOT_LOGIN_USER", "")
	err := run()
	if err == nil || !strings.Contains(err.Error(), "NOTEROOT_LOGIN_USER") {
		t.Fatalf("run() = %v", err)
	}

	t.Setenv("NOTEROOT_LOGIN_USER", "admin")
	t.Setenv("NOTEROOT_LOGIN_PASSWORD_HASH", "argon2id$AAAA$not-a-real-hash")
	err = run()
	if err == nil || !strings.Contains(err.Error(), "hash-password") || strings.Contains(err.Error(), "not-a-real-hash") {
		t.Fatalf("run() = %v", err)
	}
}

// run reports a bad configuration instead of starting.
func TestRun_badConfig(t *testing.T) {
	t.Setenv("NOTEROOT_DATA_DIR", "not/absolute")
	if err := run(); err == nil || !strings.Contains(err.Error(), "NOTEROOT_DATA_DIR") {
		t.Errorf("run() = %v", err)
	}
}
