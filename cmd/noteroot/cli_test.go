package main

import (
	"bytes"
	"errors"
	"io"
	"path/filepath"
	"strings"
	"testing"
)

func dispatchCLI(args ...string) (code int, serve bool, so, se string) {
	var o, e bytes.Buffer
	code, serve = dispatch(args, strings.NewReader(""), func(string) string { return "" }, &o, &e)
	return code, serve, o.String(), e.String()
}

func TestDispatch_serverOnlyForNoArgsOrServe(t *testing.T) {
	for _, args := range [][]string{nil, {"serve"}} {
		code, serve, so, se := dispatchCLI(args...)
		if !serve || code != 0 || so != "" || se != "" {
			t.Fatalf("%v: code=%d serve=%v so=%q se=%q", args, code, serve, so, se)
		}
	}
}

func TestDispatch_helpAndUnknownNeverStartTheServer(t *testing.T) {
	for _, a := range []string{"help", "-h", "--help"} {
		code, serve, so, _ := dispatchCLI(a)
		if serve || code != 0 || !strings.Contains(so, "usage: noteroot") || !strings.Contains(so, "decrypt") {
			t.Fatalf("%s: code=%d serve=%v so=%q", a, code, serve, so)
		}
	}
	for _, args := range [][]string{{"bogus"}, {"--bogus"}, {"serve", "extra"}} {
		code, serve, so, se := dispatchCLI(args...)
		if serve || code != 2 || so != "" || !strings.Contains(se, "usage: noteroot") {
			t.Fatalf("%v: code=%d serve=%v so=%q se=%q", args, code, serve, so, se)
		}
	}
}

func TestDispatch_versionAliases(t *testing.T) {
	for _, a := range []string{"version", "--version", "-v"} {
		code, serve, so, _ := dispatchCLI(a)
		if serve || code != 0 || strings.TrimSpace(so) == "" {
			t.Fatalf("%s: code=%d serve=%v so=%q", a, code, serve, so)
		}
	}
}

func TestDispatch_subcommandHelpPrintsItsUsageAndSucceeds(t *testing.T) {
	for cmd, want := range map[string]string{
		"decrypt":       "usage: noteroot decrypt",
		"backup-drill":  "usage: noteroot backup-drill",
		"hash-password": "usage: noteroot hash-password",
	} {
		for _, h := range []string{"-h", "--help"} {
			code, serve, so, se := dispatchCLI(cmd, h)
			if serve || code != 0 || !strings.Contains(so, want) || se != "" {
				t.Fatalf("%s %s: code=%d so=%q se=%q", cmd, h, code, so, se)
			}
		}
	}
}

func TestDispatch_subcommandsRun(t *testing.T) {
	code, serve, _, se := dispatchCLI("decrypt")
	if serve || code != 2 || !strings.Contains(se, "usage: noteroot decrypt") {
		t.Fatalf("decrypt without args: code=%d serve=%v se=%q", code, serve, se)
	}
}

// A non-terminal stdin is read as before and never prompts.
func TestPromptSecret_nonTerminalReadsOneLineSilently(t *testing.T) {
	var se bytes.Buffer
	got := promptSecret(strings.NewReader("hunter2hunter2\nrest"), &se, "Password: ")
	if got != "hunter2hunter2" || se.Len() != 0 {
		t.Fatalf("got %q, stderr %q", got, se.String())
	}
}

func TestDecrypt_explainsAWrongDirectory(t *testing.T) {
	dir := t.TempDir() // exists, but is a data dir without notebook.toml
	for _, d := range []string{dir, filepath.Join(dir, "missing")} {
		var so, se bytes.Buffer
		code := runDecrypt([]string{d, "--out", filepath.Join(t.TempDir(), "o")}, strings.NewReader("x\n"), func(string) string { return "" }, &so, &se)
		if code != 1 || !strings.Contains(se.String(), "the notebook's own folder") {
			t.Fatalf("%s: code=%d se=%q", d, code, se.String())
		}
	}
}

// fakeTerminal makes every reader look like a terminal whose hidden read
// returns secret (or err), restoring the real functions afterwards.
func fakeTerminal(t *testing.T, secret string, err error) {
	t.Helper()
	oldFd, oldRead := terminalFd, readHidden
	terminalFd = func(io.Reader) (int, bool) { return 7, true }
	readHidden = func(fd int) ([]byte, error) {
		if fd != 7 {
			t.Errorf("fd = %d", fd)
		}
		return []byte(secret), err
	}
	t.Cleanup(func() { terminalFd, readHidden = oldFd, oldRead })
}

func TestPromptSecret_terminalPromptsOnStderrAndReadsHidden(t *testing.T) {
	fakeTerminal(t, "s3cret-value", nil)
	var se bytes.Buffer
	got := promptSecret(strings.NewReader("never read"), &se, "Password: ")
	if got != "s3cret-value" || !strings.HasPrefix(se.String(), "Password: ") || strings.Contains(se.String(), "s3cret") {
		t.Fatalf("got %q, stderr %q", got, se.String())
	}
}

func TestPromptSecret_terminalReadFailureGivesEmpty(t *testing.T) {
	fakeTerminal(t, "partial", errors.New("EOF"))
	if got := promptSecret(strings.NewReader(""), &bytes.Buffer{}, "Password: "); got != "" {
		t.Fatalf("got %q", got)
	}
}

func TestHashPassword_hintOnlyOnATerminal(t *testing.T) {
	var so, se bytes.Buffer
	if code := runHashPassword(nil, strings.NewReader("correct horse battery\n"), &so, &se); code != 0 || se.Len() != 0 {
		t.Fatalf("pipe: code=%d se=%q", code, se.String())
	}
	fakeTerminal(t, "correct horse battery", nil)
	so.Reset()
	se.Reset()
	if code := runHashPassword(nil, strings.NewReader(""), &so, &se); code != 0 ||
		!strings.Contains(se.String(), "NOTEROOT_LOGIN_PASSWORD_HASH") || strings.Contains(so.String()+se.String(), "correct horse") {
		t.Fatalf("terminal: code=%d so=%q se=%q", code, so.String(), se.String())
	}
}

func TestDecrypt_progressMessagesAndWrongPasswordHint(t *testing.T) {
	nbDir := encryptedNotebook(t)
	noEnv := func(string) string { return "" }
	var so, se bytes.Buffer
	if code := runDecrypt([]string{nbDir, "--out", filepath.Join(t.TempDir(), "o")}, strings.NewReader(cliPW+"\n"), noEnv, &so, &se); code != 0 {
		t.Fatalf("code=%d se=%q", code, se.String())
	}
	for _, want := range []string{"checking the password", "password accepted", "not modified"} {
		if !strings.Contains(se.String(), want) {
			t.Errorf("stderr lacks %q: %q", want, se.String())
		}
	}
	se.Reset()
	if code := runDecrypt([]string{nbDir, "--out", filepath.Join(t.TempDir(), "o")}, strings.NewReader("not-the-password\n"), noEnv, &so, &se); code != 1 ||
		!strings.Contains(se.String(), "wrong password") || !strings.Contains(se.String(), "Settings > Encryption") || strings.Contains(se.String(), "not-the-password") {
		t.Fatalf("code=%d se=%q", code, se.String())
	}
}

func TestDispatch_everySubcommandIsRouted(t *testing.T) {
	for _, c := range []string{"backup-drill", "hash-password"} {
		code, serve, _, se := dispatchCLI(c, "--bogus-flag")
		if serve || code == 0 || se == "" {
			t.Errorf("%s: code=%d serve=%v se=%q", c, code, serve, se)
		}
	}
}
