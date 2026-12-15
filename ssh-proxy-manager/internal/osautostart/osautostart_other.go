//go:build !windows && !darwin && !linux

package osautostart

import "errors"

var errUnsupported = errors.New("当前平台不支持开机自启")

func Enabled() bool  { return false }
func Enable() error  { return errUnsupported }
func Disable() error { return errUnsupported }
