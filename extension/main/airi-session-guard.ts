/**
 * A small guard that runs in the page of the official main window (AIRI 0.16.2 and 0.17.3).
 *
 * The main window takes the `input:text` of the channel and answers in its own selected chat. After the
 * account is restored, a race in the official session store can leave that selection empty, and then the
 * question is dropped without a word. When the selection stays empty, the guard asks the official store for
 * the current session and selects it, as the official account watcher does. It makes no session of its own,
 * changes no selection that is there, and does not poll: changes of the stores start each look.
 *
 * Both functions are sent to the page as their source text, so they use nothing from outside their own body.
 * Only a fixed word leaves the page. No session id, character, or chat text does.
 */

export type SessionGuardState
  = | 'installed'
    | 'already'
    | 'stopped'
    /** The page has no Vue application with Pinia. */
    | 'no-app'
    /** A store that the guard reads is not there. */
    | 'no-store'
    /** The session store lost a member that the guard uses. */
    | 'no-method'

export function installSessionGuard(): Promise<SessionGuardState> {
  /** How long the selection has to stay empty before the guard acts. */
  const settleMs = 1000
  /** The stores are made while the app starts, so the guard looks for them this often, a second apart. */
  const findTries = 30
  /** The store says it is ready without a change of its state, so a waiting look is repeated this often. */
  const readyTries = 60
  /** Tries after a call that gave nothing, until the next change of the stores. */
  const retries = 3

  interface Store {
    $subscribe: (callback: () => void, options: { detached: boolean }) => () => void
    $onAction?: (callback: (context: { name: string, after: (done: () => void) => void }) => void, detached: boolean) => () => void
  }
  type SessionStore = Store & { isReady: boolean, activeSessionId: string, ensureCurrentSession: () => Promise<unknown> }
  type CardStore = Store & { activeCardId: string }

  const scope = globalThis as typeof globalThis & {
    __natsumeSessionGuard?: { stop: () => void }
    document?: { querySelector: (selector: string) => unknown }
  }
  if (scope.__natsumeSessionGuard)
    return Promise.resolve('already' as const)

  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const unsubscribes: Array<() => void> = []
  let finishFind: (() => void) | undefined
  const holder = {
    stop: () => {
      stopped = true
      clearTimeout(timer)
      for (const unsubscribe of unsubscribes)
        unsubscribe()
      delete scope.__natsumeSessionGuard
      finishFind?.()
    },
  }
  // Claimed before the first wait, so a second install of the same page does nothing.
  scope.__natsumeSessionGuard = holder

  function find(): { session: SessionStore, selection: Store, card: CardStore } | 'no-app' | 'no-store' | 'no-method' {
    const root = scope.document?.querySelector('#app') as { __vue_app__?: { config?: { globalProperties?: { $pinia?: { _s?: Map<string, unknown> } } } } } | null | undefined
    const stores = root?.__vue_app__?.config?.globalProperties?.$pinia?._s
    if (!stores)
      return 'no-app'
    const session = stores.get('chat-session') as SessionStore | undefined
    const selection = stores.get('chat-session-selection') as Store | undefined
    const card = stores.get('airi-card') as CardStore | undefined
    if (!session || !selection || !card)
      return 'no-store'
    if (typeof session.ensureCurrentSession !== 'function' || typeof session.activeSessionId !== 'string'
      || typeof session.isReady !== 'boolean' || typeof card.activeCardId !== 'string'
      || typeof selection.$subscribe !== 'function' || typeof card.$subscribe !== 'function') {
      return 'no-method'
    }
    return { session, selection, card }
  }

  function watch({ session, selection, card }: { session: SessionStore, selection: Store, card: CardStore }): void {
    let busy = false
    let failures = 0
    let waits = 0
    const eligible = (): boolean => !stopped && !!card.activeCardId && !session.activeSessionId

    function check(): void {
      if (!eligible()) {
        clearTimeout(timer)
        timer = undefined
        return
      }
      if (timer === undefined && !busy)
        timer = setTimeout(() => void act(), settleMs)
    }

    async function act(): Promise<void> {
      timer = undefined
      if (!eligible())
        return
      if (!session.isReady) {
        waits += 1
        if (waits <= readyTries)
          check()
        return
      }
      busy = true
      const characterId = card.activeCardId
      let failed = false
      try {
        const id = await session.ensureCurrentSession()
        // The user, or the official app, may have selected a chat or another character during the call.
        if (eligible()) {
          if (typeof id === 'string' && id && card.activeCardId === characterId)
            session.activeSessionId = id
          else
            failed = true
        }
      }
      catch {
        failed = true
      }
      busy = false
      if (failed) {
        failures += 1
        if (failures <= retries)
          check()
      }
    }

    function changed(): void {
      failures = 0
      waits = 0
      check()
    }

    // Not the session store: a subscription to it would walk all messages at each streamed piece.
    unsubscribes.push(selection.$subscribe(changed, { detached: true }))
    unsubscribes.push(card.$subscribe(changed, { detached: true }))
    // A change of the account can clear a selection that is empty already, which is no change of the state.
    const stopActions = session.$onAction?.(({ name, after }) => {
      if (name === 'activateCurrentUser')
        after(changed)
    }, true)
    if (stopActions)
      unsubscribes.push(stopActions)
    changed()
  }

  return new Promise((resolve) => {
    let tries = 0
    finishFind = () => resolve('stopped')
    function attempt(): void {
      // The same handle holds the wait for the first look, so a wait that ran out is not left in it.
      timer = undefined
      if (stopped)
        return
      let found: ReturnType<typeof find>
      try {
        found = find()
        if (typeof found !== 'string') {
          watch(found)
          finishFind = undefined
          resolve('installed')
          return
        }
      }
      catch {
        found = 'no-method'
      }
      tries += 1
      if (tries < findTries) {
        timer = setTimeout(attempt, settleMs)
        return
      }
      finishFind = undefined
      holder.stop()
      resolve(found)
    }
    attempt()
  })
}

export function removeSessionGuard(): void {
  (globalThis as typeof globalThis & { __natsumeSessionGuard?: { stop: () => void } }).__natsumeSessionGuard?.stop()
}
