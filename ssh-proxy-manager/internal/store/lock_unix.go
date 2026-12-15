//go:build !windows

package store

import (
	"os"
	"syscall"
)

type platLock struct{}

func lockFile(file *os.File) (*platLock, error) {
	if err := syscall.Flock(int(file.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		return nil, err
	}
	return &platLock{}, nil
}

func unlockFile(file *os.File, _ *platLock) {
	_ = syscall.Flock(int(file.Fd()), syscall.LOCK_UN)
}
