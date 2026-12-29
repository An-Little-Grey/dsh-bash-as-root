# dsh-bash-as-root

English | [简体中文](README.zh.md)

[![Check](https://github.com/An-Little-Grey/dsh-bash-as-root/actions/workflows/check.yml/badge.svg)](https://github.com/An-Little-Grey/dsh-bash-as-root/actions/workflows/check.yml)
[![Release](https://img.shields.io/github/v/release/An-Little-Grey/dsh-bash-as-root)](https://github.com/An-Little-Grey/dsh-bash-as-root/releases)
[![License](https://img.shields.io/github/license/An-Little-Grey/dsh-bash-as-root)](LICENSE)

A [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) plugin that adds one tool, `bash_as_root`: it runs a bash command as root only after the user approves it in the Web GUI or the DSH Desktop app with their sudo password.

Every call raises an in-page prompt showing the command, the model's reason for needing root, and a password field. The password is checked with `sudo -S -p '' -v` and is used only for that one call — it never enters the session log, the model context, or the command line.

## Features

- **Every call is asked.** No standing permission, no auto-approval path: each `bash_as_root` call waits for a human decision in the page.
- **Password-based sudo, not a login root shell.** The command runs as `sudo -S -p '' bash -c '<command>'`, so pipes, redirections and multiple statements all run with root privileges. Write the command without a `sudo` prefix.
- **Retry on a wrong password.** The password is checked with `sudo -S -p '' -v` first; a rejected password asks again, up to `maxPasswordAttempts` times.
- **The prompt closes as soon as the decision is accepted**, so a long command never leaves a dialog sitting on screen; its output arrives when the command finishes.
- **Confining file policy is acknowledged.** In `workspace-write` or `read-only` mode the prompt shows a warning naming the policy; after approval the command runs with the file sandbox lifted for that one call (`danger-full-access`).
- **Times out closed.** A call waits `approvalTimeoutMs` for a decision, then fails without running anything.
- **Page-only HTTP surface.** The plugin's routes require an authenticated DSH page session (a Web GUI Cookie or the Desktop app's private credential) and follow DSH's Host/Origin request-trust policy; the decision route also requires `application/json` and the per-request nonce.

## Requirements

- DSH `^0.4.0-rc.1` (declared in `engines.dsh`).
- Linux or macOS with a password-prompting `sudo`.
- A DSH Web GUI page or Desktop window open while the tool is called — the prompt is an in-page overlay connected over server-sent events (SSE).

## Installation

From GitHub (no build step — this package is plain JavaScript with no dependencies). Use the `web` profile for `dsh web`, or the `desktop` profile for the DSH Desktop app:

```sh
dsh plugin --profile web add github:An-Little-Grey/dsh-bash-as-root
```

For DSH Desktop, install the same bundle into the `desktop` profile (`dsh plugin --profile desktop add github:An-Little-Grey/dsh-bash-as-root`) or add the local directory from **Plugins**.

Use `github:An-Little-Grey/dsh-bash-as-root#<commit-sha>` to pin a commit. Then start (or restart) the profile and open the Web GUI:

```sh
dsh --profile web
```

From a local checkout:

```sh
dsh plugin --profile web add ./dsh-bash-as-root
```

After installation, check **Plugins**: the bundle appears as **Root bash** with its detail page (`docs/DETAIL.md`). If the page or Desktop window was already open, reload it so the overlay's event stream reconnects.

To uninstall:

```sh
dsh plugin --profile web remove dsh-bash-as-root
```

To change the configuration in the profile's own `cordis.patch.yml` (a row override replaces the whole `config`):

```yaml
- id: bash-as-root
  config:
    approvalTimeoutMs: 600000
    maxPasswordAttempts: 2
```

## Configuration

| Field | Default | Meaning |
|---|---|---|
| `approvalTimeoutMs` | `600000` | How long one call waits for a decision before failing closed |
| `maxPasswordAttempts` | `2` | Password attempts per call before the call fails |

## How it works

1. The agent calls `bash_as_root` with `command` and a `description` (the reason it needs root, shown as the prompt's title), plus optional `workdir` and `timeoutMs`.
2. The host half emits a `pending` event on its SSE endpoint `/plugin/bash-as-root/events` (same-origin in the Web GUI, proxied through the Desktop app's authenticated carrier).
3. The page overlay shows the command, reason, working directory and password field, with **Allow** and **Don't allow**.
4. On **Allow**, the host checks the password with `sudo -S -p '' -v`. A rejected password asks again (up to two times by default).
5. On success it runs `sudo -S -p '' bash -c '<command>'` through the session's normal shell executor, so cwd, timeout, output caps, spill files and cancellation keep their usual behaviour.
6. On **Don't allow**, timeout, cancellation or an exhausted password budget, the command does not run and the model receives an error it can read.

## Security model

This is a human-approval interface, not a security boundary. Before installing, read this list:

- Real authority comes from sudoers. A `NOPASSWD` entry, or a valid sudo timestamp cache, can let a matching command through without the password being checked. The password still has to be entered and approved here, but it is not verified in that case.
- A confining file policy cannot contain a root command: the sandbox's `no_new_privs` flag and uid mapping make sudo refuse to run. That is why an approved call in a confining mode is escalated to `danger-full-access` — the prompt says so before the password is asked.
- The password travels only on the decision POST inside this process, lives in memory until the command settles, and never enters the session log, the model context, or the command line.
- The plugin's HTTP routes require an authenticated DSH page session (browser Cookie or Desktop app credential) and go through DSH's Host/Origin request-trust policy; the decision route additionally requires `application/json` and the per-request nonce.
- Nothing stops the model from trying `sudo` through the ordinary `bash` tool. That attempt cannot obtain a password, so it fails — but it may already have run the non-sudo part of the command.

## Limitations

- The command's stdin is consumed by sudo, so a command that reads stdin sees an empty stream. Use heredocs or file input instead.
- This is a sudo-invoked, non-login shell, not a login root shell: `/etc/profile` is not read, `PATH` is only sudo's `secure_path`, and stdin is empty.
- A call needs a connected Web GUI page or Desktop window. If no page is subscribed within 5 seconds, the call fails with a message telling the user to open or reload it.
- Requires `sudo`; Windows is not supported.

## Development

```
index.js            Host half: tool registration, SSE/decision routes, sudo execution
client.js           Browser half: the password prompt overlay
cordis.patch.yml    Bundle layer: inserts the `bash-as-root` row
locale/{en,zh}.json Plugin Manager metadata
docs/DETAIL.md      The detail page shown in Plugin Manager
icon.svg            Plugin icon
scripts/check.mjs   Syntax + manifest + packaging checks
```

Run the checks:

```sh
npm run check
npm pack --dry-run
```

## License

MIT © An-Little-Grey
