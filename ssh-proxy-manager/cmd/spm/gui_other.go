//go:build !(windows && gui)

package main

const guiMode = false

func notifyError(msg string) {}
