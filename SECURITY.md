# Security policy

## Reporting a vulnerability

Please do not open a public issue for a security problem. Use GitHub's private
vulnerability reporting: **Security → Advisories → Report a vulnerability** in
this repository. Include the DSH version, the steps to reproduce, and the
impact you expect.

## Scope

`dsh-bash-as-root` is a human-approval interface for running a command as root.
It is **not** a security boundary: authority comes from sudoers. See the
[Security model](README.md#security-model) section of the README.

In scope for a report:

- a way to run a command without an explicit approval in the page;
- a way to learn the sudo password, or for it to reach the session log, the
  model context, or a command line;
- a request from a different origin being accepted by the plugin's routes.

Out of scope:

- a `NOPASSWD` sudoers entry or an existing sudo timestamp cache — these are
  sudo's own configuration;
- the model attempting `sudo` through the ordinary `bash` tool;
- anything that already requires local root or access to this machine.
