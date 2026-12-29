/**
 * bash-as-root — browser half.
 *
 * One overlay entry on `shell.overlay`: it holds the SSE channel to the Host
 * half, shows the pending root command with the model's reason, and posts the
 * decision (plus the password, when allowing) back on the same origin. Copy is
 * inline zh/en because the page must paint before any locale round trip.
 */
window.__ModuleLoader__.load({
  id: 'dsh-bash-as-root',
  factory(require) {
    var React = require('react')
    var h = React.createElement
    var useState = React.useState
    var useEffect = React.useEffect

    var NS = 'bashAsRoot'
    var EVENTS_PATH = '/plugin/bash-as-root/events'
    var DECIDE_PATH = '/plugin/bash-as-root/decide'

    var zh = {
      'title': '需要 root 权限',
      'subtitle': '这条命令将以 root 身份执行',
      'description': '理由',
      'command': '命令',
      'password': 'sudo 密码',
      'password.placeholder': '输入一次密码',
      'allow': '允许',
      'deny': '不允许',
      'busy': '提交中…',
      'wrong': '密码不正确，请重试。',
      'error': '提交失败：{reason}',
      'queued': '还有 {count} 个待处理请求',
      'attempt': '第 {attempt} / {max} 次尝试',
      'hint': '密码只用于这一次调用，不会写入会话记录。',
      'sandboxEscalation': '当前文件策略为「{mode}」：批准后此命令将以无沙箱的 root 身份（danger-full-access）执行，影响范围超出工作区。',
    }
    var en = {
      'title': 'Root access requested',
      'subtitle': 'This command will run as root',
      'description': 'Reason',
      'command': 'Command',
      'password': 'sudo password',
      'password.placeholder': 'Enter the password once',
      'allow': 'Allow',
      'deny': 'Don\'t allow',
      'busy': 'Submitting…',
      'wrong': 'Wrong password. Try again.',
      'error': 'Submission failed: {reason}',
      'queued': '{count} more request(s) waiting',
      'attempt': 'Attempt {attempt} / {max}',
      'hint': 'The password is used for this one call only and never enters the session log.',
      'sandboxEscalation': 'Current file policy is "{mode}": if allowed, this command runs as root without the file sandbox (danger-full-access), beyond the workspace boundary.',
    }

    function makeT(ctx) {
      var bind
      try {
        var locale = typeof ctx.get === 'function' ? ctx.get('locale') : ctx.locale
        if (locale && typeof locale.bind === 'function') bind = locale.bind(NS)
      } catch (error) {
        console.warn('[bash-as-root/client] locale bind failed:', error && error.message ? error.message : error)
      }
      return function (key, params) {
        var text
        if (typeof bind === 'function') {
          try {
            text = bind(key, params)
          } catch (error) {
            text = undefined
          }
        }
        if (typeof text !== 'string' || text === key) {
          var dict = (typeof document !== 'undefined' && /^zh/i.test(document.documentElement.lang || '')) || (typeof navigator !== 'undefined' && /^zh/i.test(navigator.language || '')) ? zh : en
          text = Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : (Object.prototype.hasOwnProperty.call(zh, key) ? zh[key] : key)
        }
        if (params && typeof params === 'object') {
          text = text.replace(/\{(\w+)\}/g, function (match, name) {
            return params[name] === undefined ? match : String(params[name])
          })
        }
        return text
      }
    }

    var S = {
      overlay: {
        position: 'fixed',
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        zIndex: 2147483000,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'rgba(0, 0, 0, 0.45)',
        pointerEvents: 'auto',
      },
      card: {
        width: 'min(620px, 92vw)',
        maxHeight: '82vh',
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        gap: '12px',
        padding: '20px 20px 16px',
        borderRadius: '12px',
        background: 'var(--dsw-alias-bg-layer-1, #ffffff)',
        color: 'var(--dsw-alias-label-primary, #1f2328)',
        border: '1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.14))',
        boxShadow: '0 16px 48px rgba(0, 0, 0, 0.32)',
        font: '14px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif',
      },
      heading: { fontSize: '16px', fontWeight: 600, margin: 0 },
      sub: { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary, #8a8f98)', margin: '2px 0 0' },
      label: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary, #57606a)', margin: '0 0 4px' },
      mono: {
        margin: 0,
        padding: '10px 12px',
        borderRadius: '8px',
        background: 'var(--dsw-alias-bg-layer-2, rgba(127, 127, 127, 0.10))',
        border: '1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.22))',
        font: '12px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word',
        maxHeight: '180px',
        overflow: 'auto',
        color: 'var(--dsw-alias-label-primary, #1f2328)',
      },
      scroll: { overflow: 'auto', display: 'flex', flexDirection: 'column', gap: '10px', minHeight: 0 },
      input: {
        boxSizing: 'border-box',
        width: '100%',
        padding: '8px 10px',
        borderRadius: '8px',
        border: '1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.2))',
        background: 'var(--dsw-alias-bg-layer-2, rgba(127, 127, 127, 0.06))',
        color: 'var(--dsw-alias-label-primary, #1f2328)',
        font: '13px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        outline: 'none',
      },
      buttons: { display: 'flex', gap: '8px', justifyContent: 'flex-end', alignItems: 'center' },
      deny: {
        padding: '7px 14px',
        borderRadius: '8px',
        border: '1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.2))',
        background: 'transparent',
        color: 'var(--dsw-alias-label-primary, #1f2328)',
        cursor: 'pointer',
        font: '13px/1.2 inherit',
      },
      allow: {
        padding: '7px 16px',
        borderRadius: '8px',
        border: '1px solid transparent',
        background: 'var(--dsw-alias-state-business-primary, #2563eb)',
        color: '#ffffff',
        cursor: 'pointer',
        fontWeight: 600,
        font: '13px/1.2 inherit',
      },
      err: { color: 'var(--dsw-alias-state-error-primary, #d1242f)', fontSize: '12px', margin: 0 },
      warn: {
        margin: 0,
        padding: '8px 10px',
        borderRadius: '8px',
        border: '1px solid var(--dsw-alias-state-warn-primary, #b58a00)',
        color: 'var(--dsw-alias-state-warn-primary, #b58a00)',
        fontSize: '12px',
        lineHeight: 1.5,
      },
      hint: { color: 'var(--dsw-alias-label-tertiary, #8a8f98)', fontSize: '11px', margin: 0 },
      count: { color: 'var(--dsw-alias-label-tertiary, #8a8f98)', fontSize: '11px', margin: 0, textAlign: 'right' },
    }

    function Overlay(props) {
      var t = props.t
      var queueState = useState([])
      var queue = queueState[0]
      var setQueue = queueState[1]
      var passwordState = useState('')
      var password = passwordState[0]
      var setPassword = passwordState[1]
      var busyState = useState(false)
      var busy = busyState[0]
      var setBusy = busyState[1]
      var errorState = useState('')
      var error = errorState[0]
      var setError = errorState[1]

      useEffect(function () {
        var source
        var retryTimer
        var disposed = false
        function upsert(requestId, patch) {
          setQueue(function (current) {
            var index = -1
            for (var i = 0; i < current.length; i += 1) {
              if (current[i].requestId === requestId) {
                index = i
                break
              }
            }
            if (index === -1) return patch === undefined ? current : current.concat([patch])
            var next = current.slice()
            next[index] = Object.assign({}, next[index], patch)
            return next
          })
        }
        function onPending(event) {
          var payload = JSON.parse(event.data)
          payload.phase = 'prompt'
          upsert(payload.requestId, payload)
        }
        function onRunning(event) {
          var payload = JSON.parse(event.data)
          upsert(payload.requestId, { phase: 'running' })
        }
        function onRejected(event) {
          var payload = JSON.parse(event.data)
          upsert(payload.requestId, { phase: 'prompt' })
          setPassword('')
          setError(t('wrong'))
          setBusy(false)
        }
        function onResolved(event) {
          var payload = JSON.parse(event.data)
          setQueue(function (current) {
            return current.filter(function (item) { return item.requestId !== payload.requestId })
          })
          setPassword('')
          setBusy(false)
          setError('')
        }
        function connect() {
          if (disposed) return
          var next = new EventSource(EVENTS_PATH)
          source = next
          next.addEventListener('pending', onPending)
          next.addEventListener('running', onRunning)
          next.addEventListener('password-rejected', onRejected)
          next.addEventListener('resolved', onResolved)
          // A transient drop reconnects inside EventSource itself. A fatal HTTP
          // failure (for example while the Host plugin is reloading) closes it
          // permanently, so open a fresh stream after a short pause.
          next.onerror = function () {
            if (disposed || next.readyState !== 2) return
            next.close()
            if (source === next) source = undefined
            if (retryTimer !== undefined) return
            retryTimer = setTimeout(function () {
              retryTimer = undefined
              connect()
            }, 3000)
          }
        }
        connect()
        return function () {
          disposed = true
          if (retryTimer !== undefined) clearTimeout(retryTimer)
          if (source) source.close()
        }
      }, [])

      // A request whose decision is already accepted is executing, not waiting
      // for the person: it must not hold the modal open, and the next waiting
      // request (if any) takes the prompt instead.
      var waiting = queue.filter(function (item) { return item.phase !== 'running' })
      var active = waiting.length > 0 ? waiting[0] : undefined
      if (active === undefined) return null
      var remaining = waiting.length - 1

      function submit(decision) {
        if (busy) return
        if (decision === 'allow' && password.length === 0) return
        setBusy(true)
        setError('')
        fetch(DECIDE_PATH, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-bash-as-root-nonce': active.nonce,
          },
          body: JSON.stringify({
            requestId: active.requestId,
            decision: decision,
            password: decision === 'allow' ? password : undefined,
          }),
        }).then(function (response) {
          if (!response.ok) {
            return response.text().then(function (text) {
              throw new Error('HTTP ' + response.status + (text ? ': ' + text : ''))
            })
          }
          var id = active.requestId
          setBusy(false)
          setPassword('')
          setError('')
          // The decision is accepted: a refusal ends the request immediately,
          // and an allowance is now executing, so neither may keep the prompt
          // on screen while the command runs.
          setQueue(function (current) {
            if (decision === 'deny') {
              return current.filter(function (item) { return item.requestId !== id })
            }
            return current.map(function (item) {
              return item.requestId === id ? Object.assign({}, item, { phase: 'running' }) : item
            })
          })
        }).catch(function (reason) {
          setBusy(false)
          setError(t('error', { reason: reason && reason.message ? reason.message : String(reason) }))
        })
      }

      function onKeyDown(event) {
        if (event.key === 'Escape') {
          event.preventDefault()
          submit('deny')
        }
      }

      return h('div', { style: S.overlay, role: 'dialog', 'aria-modal': 'true', onKeyDown: onKeyDown },
        h('div', { style: S.card },
          h('div', null,
            h('div', { style: S.heading }, t('title')),
            h('div', { style: S.sub }, t('subtitle')),
          ),
          h('div', { style: S.scroll },
            h('div', null,
              h('div', { style: S.label }, t('description')),
              h('div', null, active.description),
            ),
            h('div', null,
              h('div', { style: S.label }, t('command')),
              h('pre', { style: S.mono }, active.command),
            ),
            active.cwd ? h('div', null, h('div', { style: S.label }, 'cwd'), h('div', { style: S.mono }, active.cwd)) : null,
            active.sandboxMode && active.sandboxMode !== 'danger-full-access'
              ? h('p', { style: S.warn }, t('sandboxEscalation', { mode: active.sandboxMode }))
              : null,
            h('div', null,
              h('div', { style: S.label }, t('password')),
              h('input', {
                type: 'password',
                autoComplete: 'off',
                autoFocus: true,
                spellCheck: false,
                style: S.input,
                value: password,
                disabled: busy,
                placeholder: t('password.placeholder'),
                onChange: function (event) { setPassword(event.target.value) },
                onKeyDown: function (event) {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    submit('allow')
                  }
                },
              }),
            ),
            active.maxAttempts > 1
              ? h('p', { style: S.hint }, t('attempt', { attempt: active.attempt, max: active.maxAttempts }))
              : null,
            h('p', { style: S.hint }, t('hint')),
            error ? h('p', { style: S.err }, error) : null,
          ),
          h('div', { style: S.buttons },
            remaining > 0 ? h('p', { style: S.count, 'aria-live': 'polite' }, t('queued', { count: remaining })) : null,
            h('button', {
              type: 'button',
              style: S.deny,
              disabled: busy,
              onClick: function () { submit('deny') },
            }, t('deny')),
            h('button', {
              type: 'button',
              style: Object.assign({}, S.allow, busy || password.length === 0 ? { opacity: 0.6, cursor: 'not-allowed' } : {}),
              disabled: busy || password.length === 0,
              onClick: function () { submit('allow') },
            }, busy ? t('busy') : t('allow')),
          ),
        ),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        var t = makeT(ctx)
        console.log('[bash-as-root/client] apply')
        ctx.effect(function () {
          try {
            var locale = typeof ctx.get === 'function' ? ctx.get('locale') : ctx.locale
            if (locale && typeof locale.register === 'function') {
              var dispose = locale.register(NS, { zh: zh, en: en })
              if (typeof dispose === 'function') return dispose
            }
          } catch (error) {
            console.warn('[bash-as-root/client] locale registration failed:', error && error.message ? error.message : error)
          }
          return function () {}
        }, 'bash-as-root: dictionaries')

        try {
          var slots = ctx.slots
          if (!slots || typeof slots.inject !== 'function') {
            console.warn('[bash-as-root/client] slots service unavailable')
            return
          }
          slots.inject('shell.overlay', function () {
            return slots.register({
              name: 'shell.overlay',
              id: 'bash-as-root',
              order: 40,
              locale: NS,
              inject: function () { return { t: t } },
            }, Overlay)
          })
          console.log('[bash-as-root/client] overlay entry registered')
        } catch (error) {
          console.warn('[bash-as-root/client] overlay registration failed:', error && error.message ? error.message : error)
        }
      },
    }
  },
})
