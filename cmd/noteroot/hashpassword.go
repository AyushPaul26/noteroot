package main

import (
	"errors"
	"fmt"
	"io"

	"noteroot/internal/login"
)

const hashPasswordUsage = `usage: noteroot hash-password < password-file

Reads one line (the password) from standard input and prints an argon2id
hash for NOTEROOT_LOGIN_PASSWORD_HASH (or the file named by
NOTEROOT_LOGIN_PASSWORD_HASH_FILE). The password is never taken from the
command line, so it stays out of shell history and process lists. Type it
after the command (end with Enter), or redirect a file:

  noteroot hash-password < password.txt

Minimum length: 12 characters.
`

// runHashPassword implements "noteroot hash-password" and returns the
// exit code. Only the hash goes to stdout; neither stream ever carries
// the password.
func runHashPassword(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	if len(args) > 0 {
		_, _ = fmt.Fprint(stderr, hashPasswordUsage)
		return 2
	}
	password := promptSecret(stdin, stderr, "Password: ")
	if password == "" {
		_, _ = fmt.Fprintln(stderr, "hash-password: no password on standard input")
		_, _ = fmt.Fprint(stderr, hashPasswordUsage)
		return 1
	}
	enc, err := login.HashPassword(password)
	if errors.Is(err, login.ErrWeak) {
		_, _ = fmt.Fprintf(stderr, "hash-password: the password must be at least %d characters\n", login.MinPasswordLen)
		return 1
	}
	if err != nil {
		_, _ = fmt.Fprintln(stderr, "hash-password: could not hash the password")
		return 1
	}
	_, _ = fmt.Fprintln(stdout, enc)
	if isTerminal(stdin) {
		_, _ = fmt.Fprintln(stderr, "hash-password: set the line above as NOTEROOT_LOGIN_PASSWORD_HASH (or put it in the file named by NOTEROOT_LOGIN_PASSWORD_HASH_FILE), then restart the server")
	}
	return 0
}
