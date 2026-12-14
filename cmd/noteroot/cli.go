package main

import (
	"bufio"
	"fmt"
	"io"
	"os"
	"strings"

	"golang.org/x/term"

	"noteroot/internal/version"
)

const rootUsage = `usage: noteroot [command]

With no command, noteroot runs the server (configured by environment
variables). Other commands do their work and exit; none of them starts
the server.

Commands:
  serve          run the server (the default)
  decrypt        write a decrypted copy of an encrypted notebook
  backup-drill   restore a notebook backup into a temp dir and check it
  hash-password  print an argon2id hash for the login password
  version        print the version
  help           print this text

Run "noteroot <command> --help" for a command's usage.
`

// dispatch routes the command line. It returns the exit code and, when
// the caller should run the server, serve=true. Only no arguments or
// "serve" start the server: help, a typo or an unknown flag must never
// do so silently.
func dispatch(args []string, stdin io.Reader, getenv func(string) string, stdout, stderr io.Writer) (code int, serve bool) {
	if len(args) == 0 {
		return 0, true
	}
	cmd, rest := args[0], args[1:]
	usage := map[string]string{
		"decrypt":       decryptUsage,
		"backup-drill":  backupDrillUsage,
		"hash-password": hashPasswordUsage,
	}
	if u, ok := usage[cmd]; ok && wantsHelp(rest) {
		_, _ = fmt.Fprint(stdout, u)
		return 0, false
	}
	switch cmd {
	case "serve":
		if len(rest) > 0 {
			_, _ = fmt.Fprintf(stderr, "noteroot: serve takes no arguments\n\n%s", rootUsage)
			return 2, false
		}
		return 0, true
	case "version", "--version", "-v":
		_, _ = fmt.Fprintln(stdout, version.String())
		return 0, false
	case "help", "-h", "--help":
		_, _ = fmt.Fprint(stdout, rootUsage)
		return 0, false
	case "decrypt":
		return runDecrypt(rest, stdin, getenv, stdout, stderr), false
	case "backup-drill":
		return runBackupDrill(rest, stdin, getenv, stdout, stderr), false
	case "hash-password":
		return runHashPassword(rest, stdin, stdout, stderr), false
	}
	_, _ = fmt.Fprintf(stderr, "noteroot: unknown command %q\n\n%s", cmd, rootUsage)
	return 2, false
}

func wantsHelp(args []string) bool {
	for _, a := range args {
		if a == "-h" || a == "--help" || a == "-help" {
			return true
		}
	}
	return false
}

// terminalFd and readHidden are variables so tests can stand in for a
// terminal without a pty.
var (
	terminalFd = func(r io.Reader) (int, bool) {
		f, ok := r.(*os.File)
		if !ok || !term.IsTerminal(int(f.Fd())) {
			return 0, false
		}
		return int(f.Fd()), true
	}
	readHidden = term.ReadPassword
)

// isTerminal reports whether r is an interactive terminal, where extra
// hints help and would only be noise in a script's output.
func isTerminal(r io.Reader) bool {
	_, ok := terminalFd(r)
	return ok
}

// promptSecret reads one line. On a terminal it first prints prompt to
// stderr and reads without echo, so a silent wait for input never looks
// like a hang; otherwise (a pipe or a file) it reads quietly as before.
func promptSecret(stdin io.Reader, stderr io.Writer, prompt string) string {
	if fd, ok := terminalFd(stdin); ok {
		_, _ = fmt.Fprint(stderr, prompt)
		b, err := readHidden(fd)
		_, _ = fmt.Fprintln(stderr)
		if err != nil {
			return ""
		}
		return strings.TrimRight(string(b), "\r\n")
	}
	line, _ := bufio.NewReader(stdin).ReadString('\n')
	return strings.TrimRight(line, "\r\n")
}
