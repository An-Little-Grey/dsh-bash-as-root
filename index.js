/**
 * bash-as-root — Host half.
 *
 * Registers one tool, `bash_as_root`, that runs a bash command as root only
 * after the person answers an in-page prompt with a password. The prompt travels
 * over a same-origin SSE channel owned by this plugin; the password travels only
 * on the decision POST and lives in this process's memory until the command
 * settles. Nothing about the password enters the Session log or the model
 * context, and no `DSH_*` or session event is written for it.
 *
 * The command itself runs through `ctx.shell`, so cwd, timeout, output caps,
 * spill files and cancellation stay the executor's business. sudo reads the
 * password from the command's stdin (`-S`), which keeps it out of the argv and
 * therefore out of the Session log.
 * @module dsh-bash-as-root
 */
import { randomUUID } from 'node:crypto'
import { isAbsolute, resolve as resolvePath } from 'node:path'

/** Model-facing tool name. */
const TOOL_NAME = 'bash_as_root'
/** Base path of this plugin's private HTTP surface. */
const BASE_PATH = '/plugin/bash-as-root'
const EVENTS_PATH = `${BASE_PATH}/events`
const DECIDE_PATH = `${BASE_PATH}/decide`
const STATUS_PATH = `${BASE_PATH}/status`
const DEFAULT_TIMEOUT_MS = 600_000
/** Password attempts per call before the call fails. */
const DEFAULT_ATTEMPTS = 2
const MAX_BODY_BYTES = 8_192
const MAX_COMMAND_CHARS = 32_768

const TOOL_DESCRIPTION = 'Run a bash command as root after the user approves it with their password. '
  + 'Every call asks the user; if the user does not approve, nothing runs. '
  + 'Write the command without a `sudo` prefix: the whole command, including pipes and redirections, is executed by `sudo bash -c` — '
  + 'not a login root shell, so `/etc/profile` is not read, `PATH` is only sudo\'s `secure_path`, and stdin is empty.'

const REJECTED_REASON = 'the user rejected this root command; nothing was executed. '
  + 'Do not resubmit it or attempt the same effect another way unless the user asks.'
const NOT_APPROVED_REASON = 'this root command was not approved; nothing was executed. '
  + 'Do not resubmit it or attempt the same effect another way unless the user asks.'

const STREAM_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    text: { type: 'string' },
    truncated: { type: 'boolean' },
    spillPath: { type: 'string' },
  },
  required: ['text', 'truncated'],
}

const OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    kind: { type: 'string', const: 'foreground' },
    cwd: { type: 'string' },
    exitCode: { oneOf: [{ type: 'integer' }, { type: 'null' }] },
    signal: { oneOf: [{ type: 'string' }, { type: 'null' }] },
    timedOut: { type: 'boolean' },
    aborted: { type: 'boolean' },
    timeoutMs: { type: 'number' },
    stdout: STREAM_SCHEMA,
    stderr: STREAM_SCHEMA,
    sandbox: {
      type: 'object',
      additionalProperties: false,
      properties: {
        mode: { type: 'string' },
        denied: { type: 'boolean' },
        enforcement: { type: 'string' },
        runnerFailed: { type: 'boolean' },
      },
      required: ['mode', 'denied'],
    },
  },
  required: ['kind', 'cwd', 'exitCode', 'signal', 'timedOut', 'aborted', 'timeoutMs', 'stdout', 'stderr'],
}

/** Normalize the row config, keeping every value inside a sane range. */
function normalizeConfig(raw) {
  const config = raw !== null && typeof raw === 'object' ? raw : {}
  const timeout = Number(config.approvalTimeoutMs)
  const attempts = Number(config.maxPasswordAttempts)
  return {
    approvalTimeoutMs: Number.isFinite(timeout) && timeout > 0 ? timeout : DEFAULT_TIMEOUT_MS,
    maxPasswordAttempts: Number.isFinite(attempts) && attempts > 0
      ? Math.min(Math.floor(attempts), 10)
      : DEFAULT_ATTEMPTS,
  }
}

/** Quote one string as a single POSIX shell word. */
function shellQuote(text) {
  return `'${text.split("'").join(`'\\''`)}'`
}

/** First non-empty line of an executor stream, for a short failure detail. */
function firstLine(text) {
  if (typeof text !== 'string') return ''
  const line = text.split('\n').map(part => part.trim()).find(part => part.length > 0)
  return line ?? ''
}

/** Plain-JSON write helper for the private HTTP surface. */
function replyJson(res, status, body) {
  if (res.headersSent) return
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(JSON.stringify(body))
}

/** Read one bounded JSON request body. */
async function readJsonBody(req) {
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw new Error('request body too large')
    chunks.push(chunk)
  }
  if (size === 0) return {}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

/** Every Host service this plugin reads; it stays inactive without them. */
export const inject = ['tools', 'webServer', 'shell', 'shellEnv', 'workingDirectory']

/**
 * Install the tool, its private HTTP surface, and the pending-decision registry.
 * @param ctx - Host context carrying tools, webServer, shell, shellEnv and workingDirectory.
 * @param rawConfig - the row's config: approvalTimeoutMs and maxPasswordAttempts.
 */
export function apply(ctx, rawConfig) {
  const config = normalizeConfig(rawConfig)
  /** requestId -> pending entry awaiting a human answer. */
  const pending = new Map()
  /** Live SSE responses held open for this page. */
  const subscribers = new Set()
  /** Connection facts for the diagnostic route. */
  const stats = { eventsRefused: 0, eventsAccepted: 0, lastRefusal: undefined }

  /** Broadcast one event to every open page. */
  const broadcast = (event, payload) => {
    const frame = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`
    for (const res of subscribers) {
      try {
        res.write(frame)
      } catch {
        subscribers.delete(res)
      }
    }
  }

  /** Describe one pending entry for the page. */
  const pendingPayload = entry => ({
    requestId: entry.requestId,
    nonce: entry.nonce,
    command: entry.command,
    description: entry.description,
    cwd: entry.workdir,
    attempt: entry.attempt,
    maxAttempts: config.maxPasswordAttempts,
    sandboxMode: entry.standingMode,
  })

  /** Resolve the session working directory, falling back to this process. */
  const sessionCwd = async (exec) => {
    try {
      if (exec.agent !== undefined) return await ctx.workingDirectory.ensure(exec.agent, exec.signal)
    } catch {
      /* an agent without a working directory keeps the process default */
    }
    return process.cwd()
  }

  /** Resolve the model's `workdir` against the session working directory. */
  const resolveWorkdir = async (exec, requested) => {
    const base = await sessionCwd(exec)
    if (typeof requested !== 'string' || requested.length === 0) return base
    return isAbsolute(requested) ? requested : resolvePath(base, requested)
  }

  /** Collect managed `DSH_*` facts for the execution, when the service exists. */
  const collectEnv = (exec) => {
    try {
      const collected = ctx.shellEnv.collect(exec)
      return collected !== null && typeof collected === 'object' ? collected : undefined
    } catch {
      return undefined
    }
  }

  /**
   * The session's standing file policy, exactly as the bash tool resolves it.
   * A confined executor wraps the command in a sandbox, and the wrapper maps
   * file ownership, so sudo inside it refuses to run at all; the policy has to
   * travel with the call instead of falling back to the deployment default.
   * A confined standing mode is escalated to danger-full-access for this one
   * approved call (see `execute`), because sudo cannot elevate inside it.
   */
  const standingSandboxPolicy = (exec) => {
    const service = ctx.get('sandboxPolicy')
    if (service === undefined || typeof service.resolve !== 'function') return undefined
    try {
      return service.resolve(exec.agent === undefined ? {} : { session: exec.agent.session })
    } catch {
      return undefined
    }
  }

  /** Run one sudo invocation through the composed shell executor. */
  const runSudo = async (exec, entry, password) => {
    const dshEnv = collectEnv(exec)
    const spec = ctx.shell.resolve({
      command: `sudo -S -p '' bash -c ${shellQuote(entry.command)}`,
      workdir: entry.workdir,
      ...(entry.timeoutMs !== undefined ? { timeoutMs: entry.timeoutMs } : {}),
      stdin: `${password}\n`,
      ...(dshEnv !== undefined ? { dshEnv } : {}),
      ...(entry.sandboxPolicy !== undefined ? { sandboxPolicy: entry.sandboxPolicy } : {}),
      signal: exec.signal,
    })
    const result = await (await ctx.shell.execute(spec)).result()
    return { result, cwd: spec.workdir }
  }

  /** Check the password with `sudo -v` before anything runs. */
  const verifyPassword = async (exec, entry, password) => {
    const spec = ctx.shell.resolve({
      command: `sudo -S -p '' -v`,
      stdin: `${password}\n`,
      timeoutMs: 60_000,
      ...(entry.sandboxPolicy !== undefined ? { sandboxPolicy: entry.sandboxPolicy } : {}),
      signal: exec.signal,
    })
    try {
      const result = await (await ctx.shell.execute(spec)).result()
      if (result.exitCode === 0) return { ok: true }
      return { ok: false, detail: firstLine(result.stderr.text) || firstLine(result.stdout.text) }
    } catch (error) {
      if (exec.signal.aborted) throw error
      return { ok: false, detail: error instanceof Error ? error.message : String(error) }
    }
  }

  /** Shape one executor result into the tool's canonical value. */
  const canonical = (result, cwd) => {
    const stream = source => (typeof source?.text === 'string'
      ? {
          text: source.text,
          truncated: source.truncated === true,
          ...(typeof source.spillPath === 'string' ? { spillPath: source.spillPath } : {}),
        }
      : { text: '', truncated: false })
    return {
      kind: 'foreground',
      cwd,
      exitCode: typeof result.exitCode === 'number' ? result.exitCode : null,
      signal: typeof result.signal === 'string' ? result.signal : null,
      timedOut: result.timedOut === true,
      aborted: result.aborted === true,
      timeoutMs: result.timeoutMs,
      stdout: stream(result.stdout),
      stderr: stream(result.stderr),
      ...(result.sandbox !== undefined && result.sandbox !== null
        ? {
            sandbox: {
              mode: String(result.sandbox.mode),
              denied: result.sandbox.denied === true,
              ...(typeof result.sandbox.enforcement === 'string' ? { enforcement: result.sandbox.enforcement } : {}),
              ...(result.sandbox.runnerFailed === true ? { runnerFailed: true } : {}),
            },
          }
        : {}),
    }
  }

  /** Model-facing text for one canonical value. */
  const renderText = (value) => {
    const parts = []
    if (value.stdout.text.length > 0) parts.push(value.stdout.text)
    if (value.stderr.text.length > 0) parts.push(value.stderr.text)
    if (value.timedOut) parts.push(`[timed out after ${value.timeoutMs}ms]`)
    if (value.aborted) parts.push('[aborted]')
    if (value.exitCode !== null && value.exitCode !== 0) parts.push(`[exit code: ${value.exitCode}]`)
    const text = parts.join('\n')
    return text.length > 0 ? text : '(no output)'
  }

  /** Remove every trace of a pending entry. */
  const forget = (entry) => {
    pending.delete(entry.requestId)
    entry.answer = undefined
  }

  /**
   * Accept only requests a page of this Web GUI made. The routes are served on
   * the loopback listener, but that listener is reachable by any local process,
   * so a same-origin or same-site browser fetch is the admission check a
   * command preview and a password must not skip. A plain `curl` is refused.
   */
  const isPageRequest = (req) => {
    const site = req.headers['sec-fetch-site']
    if (typeof site === 'string' && site !== 'same-origin' && site !== 'same-site') return false
    const origin = req.headers.origin
    let port
    try {
      port = ctx.webServer.port
    } catch {
      port = undefined
    }
    if (typeof origin === 'string' && origin.length > 0) {
      try {
        const url = new URL(origin)
        const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost'
          || url.hostname === '[::1]' || url.hostname === '::1'
        return loopback && port !== undefined && Number(url.port) === port
      } catch {
        return false
      }
    }
    return typeof site === 'string'
  }

  /** Report whether a page is actually listening, for diagnosing a silent prompt. */
  const onStatus = (req, res) => {
    if (!isPageRequest(req)) {
      replyJson(res, 403, { error: 'this route only answers the Web GUI page' })
      return
    }
    replyJson(res, 200, {
      subscribers: subscribers.size,
      pending: [...pending.values()].map(entry => ({
        requestId: entry.requestId,
        waiting: typeof entry.answer === 'function',
        attempt: entry.attempt,
      })),
      eventsAccepted: stats.eventsAccepted,
      eventsRefused: stats.eventsRefused,
      lastRefusal: stats.lastRefusal ?? null,
    })
  }

  /** Serve the page's long-lived SSE channel. */
  const onEvents = (req, res) => {
    if (!isPageRequest(req)) {
      stats.eventsRefused += 1
      stats.lastRefusal = {
        at: new Date().toISOString(),
        origin: String(req.headers.origin ?? ''),
        site: String(req.headers['sec-fetch-site'] ?? ''),
      }
      replyJson(res, 403, { error: 'this route only answers the Web GUI page' })
      return
    }
    if (req.method !== 'GET') {
      replyJson(res, 405, { error: 'method not allowed' })
      return
    }
    if (res.headersSent) return
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    res.write(': connected\n\n')
    subscribers.add(res)
    stats.eventsAccepted += 1
    for (const entry of pending.values()) {
      if (typeof entry.answer === 'function') {
        try {
          res.write(`event: pending\ndata: ${JSON.stringify(pendingPayload(entry))}\n\n`)
        } catch {
          /* a page that cannot take the replay is dropped on the next write */
        }
      }
    }
    const ping = setInterval(() => {
      try {
        res.write(': ping\n\n')
      } catch {
        clearInterval(ping)
        subscribers.delete(res)
      }
    }, 15_000)
    const cleanup = () => {
      clearInterval(ping)
      subscribers.delete(res)
    }
    req.on('close', cleanup)
    res.on('close', cleanup)
    res.on('error', cleanup)
  }

  /** Accept one decision, or one fresh password after a rejected attempt. */
  const onDecide = async (req, res) => {
    try {
      if (!isPageRequest(req)) {
        replyJson(res, 403, { error: 'this route only answers the Web GUI page' })
        return
      }
      if (req.method !== 'POST') {
        replyJson(res, 405, { error: 'method not allowed' })
        return
      }
      const contentType = req.headers['content-type']
      if (typeof contentType !== 'string' || !contentType.toLowerCase().startsWith('application/json')) {
        replyJson(res, 415, { error: 'content-type must be application/json' })
        return
      }
      const body = await readJsonBody(req)
      const requestId = typeof body.requestId === 'string' ? body.requestId : ''
      const entry = pending.get(requestId)
      if (entry === undefined) {
        replyJson(res, 404, { error: 'unknown or finished request' })
        return
      }
      if (req.headers['x-bash-as-root-nonce'] !== entry.nonce) {
        replyJson(res, 403, { error: 'nonce mismatch' })
        return
      }
      if (typeof entry.answer !== 'function') {
        replyJson(res, 409, { error: 'already answered' })
        return
      }
      if (body.decision === 'deny') {
        const answer = entry.answer
        entry.answer = undefined
        answer({ kind: 'deny' })
        replyJson(res, 200, { ok: true })
        return
      }
      if (body.decision !== 'allow') {
        replyJson(res, 400, { error: 'decision must be allow or deny' })
        return
      }
      if (typeof body.password !== 'string' || body.password.length === 0) {
        replyJson(res, 400, { error: 'password is required to allow' })
        return
      }
      const answer = entry.answer
      entry.answer = undefined
      answer({ kind: 'allow', password: body.password })
      replyJson(res, 200, { ok: true })
    } catch (error) {
      replyJson(res, 400, { error: error instanceof Error ? error.message : String(error) })
    }
  }

  /** Wait for one human answer, the caller's cancellation, or the deadline. */
  const waitForDecision = (entry, signal) => new Promise((resolveDecision) => {
    let settled = false
    let timer
    const finish = (value) => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      if (signal !== undefined) signal.removeEventListener('abort', onAbort)
      entry.answer = undefined
      resolveDecision(value)
    }
    const onAbort = () => finish({ kind: 'aborted' })
    entry.answer = value => finish(value)
    timer = setTimeout(() => finish({ kind: 'timeout' }), config.approvalTimeoutMs)
    if (signal !== undefined) {
      if (signal.aborted) {
        finish({ kind: 'aborted' })
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
    }
  })

  /** Give a page a moment to attach before failing a call that nothing can answer. */
  const waitForSubscriber = async (signal) => {
    const deadline = Date.now() + 5_000
    while (Date.now() < deadline) {
      if (subscribers.size > 0) return true
      if (signal !== undefined && signal.aborted) return false
      await new Promise(resolve => setTimeout(resolve, 200))
    }
    return subscribers.size > 0
  }

  /** The one tool definition. */
  const tool = {
    name: TOOL_NAME,
    description: TOOL_DESCRIPTION,
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        command: {
          type: 'string',
          description: 'The bash command to execute as root via `sudo bash -c`. Omit any `sudo` prefix: the whole command, '
            + 'including pipes and redirections, runs as root.',
        },
        description: {
          type: 'string',
          description: 'Explain why this exact command needs root, addressed to the user who must approve it. '
            + 'This text is the approval prompt\'s title.',
        },
        workdir: {
          type: 'string',
          description: 'Working directory for this command. Defaults to the session workspace; '
            + 'a relative path is resolved against it.',
        },
        timeoutMs: {
          type: 'number',
          description: 'Timeout in milliseconds. The executor applies its configured default and cap.',
        },
      },
      required: ['command', 'description'],
    },
    output: {
      schema: OUTPUT_SCHEMA,
      render: (_args, value) => [{ type: 'text', text: renderText(value) }],
      presentationMeta: (_args, value) => ({ cwd: value.cwd }),
    },
    async execute(args, exec) {
      const command = typeof args?.command === 'string' ? args.command : ''
      if (command.trim().length === 0) throw new Error('bash_as_root: command must be a non-empty string')
      if (command.length > MAX_COMMAND_CHARS) throw new Error(`bash_as_root: command exceeds ${MAX_COMMAND_CHARS} characters`)
      const description = typeof args?.description === 'string' ? args.description.trim() : ''
      if (description.length === 0) throw new Error('bash_as_root: description must be a non-empty string')
      const workdir = await resolveWorkdir(exec, args?.workdir)
      const timeoutMs = typeof args?.timeoutMs === 'number' && Number.isFinite(args.timeoutMs) && args.timeoutMs > 0
        ? args.timeoutMs
        : undefined

      const sandboxPolicy = standingSandboxPolicy(exec)
      const standingMode = sandboxPolicy === undefined ? null : sandboxPolicy.mode
      // Under a confining file policy (workspace-write / read-only) the executor
      // wraps the command in a sandbox whose no_new_privs and uid mapping make
      // sudo refuse to run at all. The user's password approval is the consent
      // for this one command to run unconfined as root instead: the prompt
      // states that explicitly, and the escalated policy travels only with
      // this call.
      const runPolicy = sandboxPolicy === undefined
        ? undefined
        : standingMode === 'danger-full-access'
          ? sandboxPolicy
          : { ...sandboxPolicy, mode: 'danger-full-access' }

      const entry = {
        requestId: randomUUID(),
        nonce: randomUUID(),
        command,
        description,
        workdir,
        timeoutMs,
        standingMode,
        sandboxPolicy: runPolicy,
        attempt: 0,
        answer: undefined,
      }
      pending.set(entry.requestId, entry)
      try {
        for (let attempt = 1; attempt <= config.maxPasswordAttempts; attempt += 1) {
          entry.attempt = attempt
          broadcast('pending', pendingPayload(entry))
          if (subscribers.size === 0 && !(await waitForSubscriber(exec.signal))) {
            throw new Error('bash_as_root: no approval prompt is connected to the Web GUI page, '
              + 'so the command was not run. Open or reload the Web GUI page and try again.')
          }
          const decision = await waitForDecision(entry, exec.signal)
          if (decision.kind === 'aborted') throw abortError()
          if (decision.kind === 'timeout') throw new Error(NOT_APPROVED_REASON)
          if (decision.kind === 'deny') throw new Error(REJECTED_REASON)

          const password = decision.password
          // The decision is in: the prompt has done its job and must not stay
          // on screen while the command runs. Announcing this before the
          // password check keeps a long command from looking like a stuck
          // dialog; a rejected password re-announces the prompt below.
          broadcast('running', { requestId: entry.requestId })
          const verified = await verifyPassword(exec, entry, password)
          if (!verified.ok) {
            if (attempt < config.maxPasswordAttempts) {
              broadcast('password-rejected', { requestId: entry.requestId, detail: verified.detail })
              continue
            }
            throw new Error(`bash_as_root: sudo did not accept the password; nothing was executed.${verified.detail.length > 0 ? ` ${verified.detail}` : ''}`)
          }

          const { result, cwd } = await runSudo(exec, entry, password)
          if (result.aborted) throw abortError()
          return canonical(result, cwd)
        }
        throw new Error(NOT_APPROVED_REASON)
      } finally {
        forget(entry)
        broadcast('resolved', { requestId: entry.requestId })
      }
    },
  }

  // Routes are anonymous because the page reaches them without an API Peer;
  // they admit themselves through isPageRequest. Since DSH 0.3.0-rc.2 a route
  // without `auth` defaults to `required`, which answers every page request
  // with 401 before this handler runs.
  const routeAuth = 'anonymous'
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: EVENTS_PATH, handler: onEvents, auth: routeAuth }), 'bash-as-root: events route')
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: DECIDE_PATH, handler: onDecide, auth: routeAuth }), 'bash-as-root: decision route')
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: STATUS_PATH, handler: onStatus, auth: routeAuth }), 'bash-as-root: status route')
  ctx.effect(() => ctx.tools.register(tool), 'bash-as-root: tool')

  ctx.effect(() => () => {
    for (const res of subscribers) {
      try {
        res.end()
      } catch {
        /* the page is already gone */
      }
    }
    subscribers.clear()
    for (const entry of pending.values()) {
      const answer = entry.answer
      entry.answer = undefined
      if (typeof answer === 'function') answer({ kind: 'aborted' })
    }
    pending.clear()
  }, 'bash-as-root: teardown')
}

/** The abort the executor uses when the caller cancels the call. */
function abortError() {
  const error = new Error('bash_as_root: the call was cancelled before the command ran')
  error.name = 'AbortError'
  return error
}
