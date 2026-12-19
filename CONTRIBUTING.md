# Contributing

Thanks for taking a look! This plugin is small and has no dependencies or build
step — the source files in the repository are exactly what runs.

## Development

Load a local checkout into a DSH profile:

```sh
dsh plugin --profile web add ./dsh-bash-as-root
dsh --profile web
```

Run the checks before sending a change:

```sh
npm run check            # syntax, manifest, locale and packaging checks
npm pack --dry-run       # the exact file list a publish would carry
```

## Code map

- `index.js` — Host half: the `bash_as_root` tool, the SSE/decision HTTP routes,
  and the sudo invocation through `ctx.shell`.
- `client.js` — Browser half: the `shell.overlay` prompt, the event listener and
  the decision POST.
- `cordis.patch.yml` — the bundle layer that inserts the `bash-as-root` row.
- `locale/en.json`, `locale/zh.json` — Plugin Manager metadata.
- `docs/DETAIL.md` — the detail page shown in Plugin Manager.

## Guidelines

- Keep the plugin dependency-free and build-free (plain ESM, no bundler).
- The client module id must equal the package name (`dsh-bash-as-root`).
- When you change user-visible copy, update both the inline dictionaries in
  `client.js` (`zh` / `en`) and the metadata in `locale/`.
- When you change behaviour or configuration, update `docs/DETAIL.md`,
  `README.md` and the matching `README.zh.md`.
- Mention the DSH version you tested with in the pull request.

## Reporting issues

Use the issue templates. For a security problem, follow [SECURITY.md](SECURITY.md)
instead of opening a public issue.
