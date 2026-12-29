# Root bash

Adds one tool, `bash_as_root`, that runs a bash command as root after the person approves it in the Web GUI or DSH Desktop app with their sudo password. Requires DeepSeek Harness `^0.4.0-rc.1`.

## Behaviour

- Every call raises a prompt with the command, the model's reason for needing root, and a password field. **允许** submits the password and runs the command; **不允许** runs nothing and the call returns an error the model can read.
- The command runs as `sudo -S -p '' bash -c '<command>'`, so pipes, redirections and multiple statements all run with root privileges. Write the command without a `sudo` prefix. This is a sudo-invoked, non-login shell, not a login root shell: `/etc/profile` is not read, `PATH` is only sudo's `secure_path`, and stdin is empty.
- The prompt closes as soon as the decision is accepted, so a long command never leaves the dialog sitting on screen; its output arrives in the conversation when the command finishes.
- A wrong password does not run the command: the password is checked with `sudo -S -p '' -v` first, then the prompt asks again, up to `maxPasswordAttempts` times.
- In a confining file policy (`workspace-write` or `read-only`), an approved call runs with the file sandbox lifted for that one command: the prompt shows a warning line naming the policy, and after 允许 the command executes as root under `danger-full-access`. The escalation applies only to this call.
- A call waits for a decision for `approvalTimeoutMs` and then fails closed. Closing the page or cancelling the call also ends it.
- The password travels only on the decision request inside this process, lives in memory until the command settles, and never enters the Session log, the model context, or the command line.
- The plugin's own HTTP routes require an authenticated DSH page session: a Web GUI browser Cookie or the Desktop app's private credential, checked with DSH's Host/Origin request-trust policy. The decision route additionally requires `application/json` and the per-request nonce.

## Limitations

- The command's stdin is consumed by sudo, so a command that reads stdin sees an empty stream. Use heredocs or file input instead.
- This is an interface for asking the person, not a security boundary. Real authority comes from sudoers: a `NOPASSWD` entry or a valid sudo timestamp cache can let a matching command through without the password being checked. The password still has to be entered and approved here, but it is not verified in that case.
- A confining file policy cannot contain a root command: the sandbox's `no_new_privs` flag and uid mapping make sudo refuse to run at all. That is why an approved call is escalated to `danger-full-access` rather than run under the standing policy — the prompt says so before the password is asked.
- Nothing stops the model from trying `sudo` through the ordinary `bash` tool. That attempt cannot obtain a password, so it fails — but it may already have run the non-sudo part of its command.

## Configuration

| Field | Default | Meaning |
|---|---|---|
| `approvalTimeoutMs` | `600000` | How long one call waits for a decision before failing closed |
| `maxPasswordAttempts` | `2` | Password attempts per call before the call fails |
