package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"path/filepath"
	"strings"

	"github.com/BurntSushi/toml"

	"noteroot/internal/backup"
	"noteroot/internal/config"
	"noteroot/internal/crypt"
	"noteroot/internal/notebooks"
)

const backupDrillUsage = `usage: noteroot backup-drill <notebook-dir> [--manifest <file>] [--password-file <file>]

Restores a backup of the notebook into a temporary directory and checks it:
the manifest hashes, the git bundle (verify, clone, fsck) and the state
snapshot. The backup is only read, and the temporary directory is removed
afterwards. Without --manifest the newest manifest in the notebook's backups
is used; a bare file name is looked up there.

An encrypted notebook needs its password: from --password-file, else
$NOTEROOT_ENCRYPTION_PASSWORD, else one line of standard input. The report
lists counts, timings and failure reasons only.

A signed manifest is checked with the dedicated backup signing key, from
$NOTEROOT_BACKUP_SIGNING_KEY or the file named by
$NOTEROOT_BACKUP_SIGNING_KEY_FILE. The report starts with "manifest:" and
one of signed, unauthenticated (no signature: an unsigned backup), unverified
(signed, but no key given) or mismatch (a changed manifest or the wrong key;
the drill fails).

Exit code: 0 when every check passed, 1 when one failed or the drill could
not run, 2 for a usage error.
`

// signerFromEnv builds the manifest signer from the backup signing key
// settings; nil (no error) when none is configured.
func signerFromEnv(getenv func(string) string) (*backup.Signer, error) {
	key, err := config.ReadBackupSigningKey(getenv)
	if err != nil || key == "" {
		return nil, err
	}
	return backup.NewSigner([]byte(key))
}

// runBackupDrill implements "noteroot backup-drill" and returns the exit
// code. It never prints passwords, note names or paths of user content.
func runBackupDrill(args []string, stdin io.Reader, getenv func(string) string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("backup-drill", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	manifest := fs.String("manifest", "", "")
	pwFile := fs.String("password-file", "", "")
	var dir string
	rest := args
	if len(rest) > 0 && !strings.HasPrefix(rest[0], "-") {
		dir, rest = rest[0], rest[1:]
	}
	if err := fs.Parse(rest); err != nil {
		_, _ = fmt.Fprint(stderr, backupDrillUsage)
		return 2
	}
	if dir == "" && fs.NArg() == 1 {
		dir = fs.Arg(0)
	} else if fs.NArg() > 0 {
		dir = ""
	}
	if dir == "" {
		_, _ = fmt.Fprint(stderr, backupDrillUsage)
		return 2
	}

	l := notebooks.NewLayout(dir)
	var nbm notebooks.Manifest
	if _, err := toml.DecodeFile(l.Manifest(), &nbm); err != nil {
		_, _ = fmt.Fprintf(stderr, "backup-drill: cannot read %s in the notebook directory\n", notebooks.ManifestFile)
		return 1
	}

	mp := *manifest
	switch {
	case mp == "":
		p, err := backup.LatestManifest(l.Backups())
		if err != nil {
			_, _ = fmt.Fprintln(stderr, "backup-drill: no saved backup manifest in the notebook's backups")
			return 1
		}
		mp = p
	case filepath.Base(mp) == mp:
		mp = filepath.Join(l.Backups(), mp)
	}
	m, err := backup.LoadManifest(mp)
	if err != nil {
		_, _ = fmt.Fprintln(stderr, "backup-drill: cannot read the backup manifest")
		return 1
	}

	var key *crypt.Key
	if nbm.Encrypted() {
		params, err := nbm.Encryption.Params()
		if err != nil {
			_, _ = fmt.Fprintln(stderr, "backup-drill: the notebook's encryption settings are invalid")
			return 1
		}
		pw, err := readDecryptPassword(*pwFile, stdin, getenv, stderr)
		if err != nil {
			_, _ = fmt.Fprintf(stderr, "backup-drill: %v\n", err)
			return 1
		}
		k, err := params.Unlock([]byte(pw))
		if err != nil {
			if errors.Is(err, crypt.ErrWrongPassword) {
				_, _ = fmt.Fprintln(stderr, "backup-drill: wrong password")
			} else {
				_, _ = fmt.Fprintln(stderr, "backup-drill: could not derive the key")
			}
			return 1
		}
		key = &k
		defer key.Zero()
	}

	signer, err := signerFromEnv(getenv)
	if err != nil {
		_, _ = fmt.Fprintf(stderr, "backup-drill: %v\n", err)
		return 1
	}
	defer signer.Zero()

	log := slog.New(slog.NewTextHandler(stderr, &slog.HandlerOptions{Level: slog.LevelWarn}))
	r, err := backup.Drill(context.Background(), backup.DrillOptions{
		Dir: filepath.Dir(mp), Manifest: m, Key: key, Signer: signer, Log: log,
	})
	if err != nil {
		_, _ = fmt.Fprintln(stderr, "backup-drill: the drill could not run")
		return 1
	}
	_, _ = fmt.Fprintf(stdout, "manifest: %s\n", r.Auth)
	failed := 0
	for _, c := range r.Checks {
		if c.Pass {
			_, _ = fmt.Fprintf(stdout, "check %-16s pass %d ms\n", c.Name, c.Millis)
			continue
		}
		failed++
		_, _ = fmt.Fprintf(stdout, "check %-16s fail %s %d ms\n", c.Name, c.Reason, c.Millis)
	}
	if failed > 0 {
		_, _ = fmt.Fprintf(stdout, "restore drill FAILED: %d of %d checks failed\n", failed, len(r.Checks))
		return 1
	}
	_, _ = fmt.Fprintf(stdout, "restore drill passed: %d checks, %d files, %d names, %d ms\n",
		len(r.Checks), r.Files, r.Names, r.Millis)
	return 0
}
