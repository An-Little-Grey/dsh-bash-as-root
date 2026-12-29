# Changelog

All notable changes to this project are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and this project adheres to [Semantic Versioning](https://semver.org/).

## [1.0.2] — 2026-12-29

- Support the DSH Desktop app: require an authenticated DSH page session on the
  plugin's routes, accepting both Web GUI browser Cookies and the Desktop app's
  private session credential while applying DSH's Host/Origin request-trust
  policy.
- Reconnect the overlay SSE stream after a fatal connection error (for example
  while the Host plugin or profile is reloading).

## [1.0.1] — 2026-12-28

- Support DSH `0.4.0-rc.1`: raise `engines.dsh` to `^0.4.0-rc.1`.
- Checked against DSH `0.4.0-rc.1`: the Host services and client slot the
  plugin uses keep the same contracts.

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
[1.0.1]: https://github.com/An-Little-Grey/dsh-bash-as-root/releases/tag/v1.0.1
[1.0.2]: https://github.com/An-Little-Grey/dsh-bash-as-root/releases/tag/v1.0.2
