# Changelog

All notable changes to this project are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and this project adheres to [Semantic Versioning](https://semver.org/).

## [1.0.0] — 2026-12-19

First public release.

- Added the `bash_as_root` tool: runs a bash command as root only after the user
  approves it in the Web GUI with their sudo password.
- In-page prompt over a same-origin SSE channel; password verified with
  `sudo -S -p '' -v` and retried up to `maxPasswordAttempts` times.
- Escalates a confining file policy to `danger-full-access` for the approved
  call and warns about that in the prompt.
- Configurable `approvalTimeoutMs` and `maxPasswordAttempts`.

[1.0.0]: https://github.com/An-Little-Grey/dsh-bash-as-root/releases/tag/v1.0.0
