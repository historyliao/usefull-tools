//go:build windows

package store

import (
	"os"

	"golang.org/x/sys/windows"
)

type platLock struct {
	overlapped windows.Overlapped
}

func lockFile(file *os.File) (*platLock, error) {
	pl := &platLock{}
	err := windows.LockFileEx(
		windows.Handle(file.Fd()),
		windows.LOCKFILE_EXCLUSIVE_LOCK|windows.LOCKFILE_FAIL_IMMEDIATELY,
		0, 1, 0, &pl.overlapped,
	)
	if err != nil {
		return nil, err
	}
	return pl, nil
}

func unlockFile(file *os.File, pl *platLock) {
	if pl == nil {
		return
	}
	_ = windows.UnlockFileEx(windows.Handle(file.Fd()), 0, 1, 0, &pl.overlapped)
}
