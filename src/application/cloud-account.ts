import type {
  AuthChangeEvent,
  Session,
  SupabaseClient,
} from '@supabase/supabase-js'
import type { BackupLocalRepository } from '../domain/repositories/local-repository'
import { IndexedDbRepository } from '../infrastructure/repositories/indexeddb-repository'
import { AuditoriumDatabase } from '../infrastructure/db/database'
import { SupabaseLibraryRepository } from '../infrastructure/supabase/client'
import { consumeAuthExchangeError } from '../infrastructure/supabase/auth-browser'
import { LibrarySync } from './library-sync'
import {
  GuestLibraryTransfer,
  type GuestTransferReview,
} from './guest-library-transfer'
import type { ImportChoices } from './library-imports'

export interface AccountState {
  loading: boolean
  user: { id: string; email: string } | null
  repository: BackupLocalRepository
  recovery: boolean
  engine?: LibrarySync
  notice: string
}

export class CloudAccount {
  private readonly client: SupabaseClient
  private readonly guest: BackupLocalRepository
  private readonly createRepository: (id: string) => IndexedDbRepository
  private state: AccountState
  private listeners = new Set<() => void>()
  private libraryListeners = new Set<() => void>()
  private disposeAuth: (() => void) | undefined
  private earlyRecoveryUserId: string | undefined
  private acceptsRecoveryReturn =
    typeof window !== 'undefined' &&
    new URL(window.location.href).searchParams.has('code')
  private readonly authReturnNotice: Promise<string>
  private canSync: () => boolean = () => false
  private active = false
  private readonly namespace: string
  private transfer:
    | { repository: BackupLocalRepository; service: GuestLibraryTransfer }
    | undefined
  constructor(
    client: SupabaseClient,
    guest: BackupLocalRepository,
    namespace: string,
    createRepository?: (id: string) => IndexedDbRepository,
    initialNotice = '',
  ) {
    this.client = client
    this.namespace = namespace
    this.guest = guest
    this.createRepository =
      createRepository ??
      ((id) =>
        new IndexedDbRepository({
          database: new AuditoriumDatabase(
            `auditorium-account:${namespace}:${id}`,
          ),
        }))
    this.state = {
      loading: true,
      user: null,
      repository: guest,
      recovery: false,
      notice: initialNotice,
    }
    // A fast PKCE exchange can finish before React mounts its subscription.
    // Retain only the verified user's ID so INITIAL_SESSION keeps that intent.
    const { data } = this.client.auth.onAuthStateChange((event, session) => {
      this.captureRecoveryReturn(event, session)
    })
    this.disposeAuth = () => data.subscription.unsubscribe()
    this.authReturnNotice = consumeAuthExchangeError(client.auth)
  }
  getSnapshot = () => this.state
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  subscribeLibrary = (listener: () => void) => {
    this.libraryListeners.add(listener)
    return () => {
      this.libraryListeners.delete(listener)
    }
  }
  private update(change: Partial<AccountState>) {
    this.state = { ...this.state, ...change }
    this.listeners.forEach((listener) => listener())
  }
  private captureRecoveryReturn(
    event: AuthChangeEvent,
    session: Session | null,
  ) {
    // Shared sessions broadcast recovery events. Only the tab exchanging its
    // own callback should ask for a new password.
    if (
      !this.acceptsRecoveryReturn ||
      new URL(window.location.href).searchParams.has('code')
    )
      return
    if (event === 'PASSWORD_RECOVERY' && session) {
      this.earlyRecoveryUserId = session.user.id
      this.acceptsRecoveryReturn = false
    } else if (event === 'SIGNED_IN') this.acceptsRecoveryReturn = false
  }
  private accept(event: AuthChangeEvent, session: Session | null) {
    if (!this.active) return
    this.captureRecoveryReturn(event, session)
    const id = session?.user.id
    const recovering =
      (event === 'PASSWORD_RECOVERY' || event === 'INITIAL_SESSION') &&
      id !== undefined &&
      id === this.earlyRecoveryUserId
    if (id !== this.state.user?.id) {
      this.state.engine?.stop()
      if (this.state.repository !== this.guest) this.state.repository.close()
      if (session) {
        const repository = this.createRepository(session.user.id)
        const engine = new LibrarySync(
          repository,
          new SupabaseLibraryRepository(this.client, session.user.id),
          () => this.libraryListeners.forEach((listener) => listener()),
          () => this.canSync(),
        )
        this.update({
          loading: false,
          repository,
          engine,
          user: { id: session.user.id, email: session.user.email ?? '' },
          recovery: recovering,
          notice: event === 'INITIAL_SESSION' ? this.state.notice : '',
        })
      } else {
        this.earlyRecoveryUserId = undefined
        this.state = {
          loading: false,
          repository: this.guest,
          user: null,
          recovery: false,
          notice: 'Sesión cerrada. Tu biblioteca sin cuenta sigue disponible.',
        }
        this.listeners.forEach((listener) => listener())
      }
    } else
      this.update({
        loading: false,
        recovery: this.state.recovery || recovering,
      })
  }
  start() {
    this.active = true
    const stopPrevious = this.disposeAuth
    const { data } = this.client.auth.onAuthStateChange((event, session) =>
      this.accept(event, session),
    )
    this.disposeAuth = () => data.subscription.unsubscribe()
    stopPrevious?.()
    void this.authReturnNotice.then(async (notice) => {
      if (!this.active) return
      if (notice) {
        this.acceptsRecoveryReturn = false
        this.update({ notice })
      }
      const { data: initial, error } = await this.client.auth.getSession()
      if (!this.active || !this.state.loading) return
      if (error)
        this.update({
          loading: false,
          notice:
            'No se pudo recuperar la sesión. Puedes seguir usando la biblioteca local.',
        })
      else this.accept('INITIAL_SESSION', initial.session)
    })
    return () => {
      this.active = false
      this.disposeAuth?.()
    }
  }
  startSync(canSync: () => boolean) {
    this.canSync = canSync
    const tick = (refresh = false) => {
      if (
        !canSync() ||
        !navigator.onLine ||
        document.visibilityState === 'hidden' ||
        this.state.recovery
      )
        return
      const engine = this.state.engine
      if (refresh) this.libraryListeners.forEach((listener) => listener())
      if (engine?.getSnapshot().phase === 'conflict') return
      void engine?.sync().then(() => {
        // Another tab may have committed the same checkpoint during startup.
        // Re-read once after opening/focusing even when this sync wrote nothing.
        if (
          refresh &&
          this.state.engine === engine &&
          canSync() &&
          !this.state.recovery
        )
          this.libraryListeners.forEach((listener) => listener())
      })
    }
    const interval = window.setInterval(tick, 30_000)
    let pendingTimer: number | undefined
    const repository = this.state.repository
    const stopChanges =
      repository instanceof IndexedDbRepository
        ? repository.subscribeChanges(() => {
            this.state.engine?.markDirty()
            clearTimeout(pendingTimer)
            pendingTimer = window.setTimeout(tick, 1200)
          })
        : () => {}
    const focus = () => tick(true)
    window.addEventListener('online', focus)
    window.addEventListener('focus', focus)
    const initial = window.setTimeout(focus, 200)
    return () => {
      this.canSync = () => false
      clearInterval(interval)
      clearTimeout(pendingTimer)
      stopChanges()
      clearTimeout(initial)
      window.removeEventListener('online', focus)
      window.removeEventListener('focus', focus)
    }
  }
  async signIn(email: string, password: string) {
    const { error } = await this.client.auth.signInWithPassword({
      email,
      password,
    })
    if (error)
      throw new Error(
        'No se pudo iniciar sesión. Revisa el correo, la contraseña y la confirmación de tu cuenta.',
      )
  }
  async signUp(email: string, password: string) {
    const { data, error } = await this.client.auth.signUp({
      email,
      password,
      options: { emailRedirectTo: this.redirectUrl() },
    })
    if (error)
      throw new Error(
        'No se pudo crear la cuenta. Revisa los datos o vuelve a intentar más tarde.',
      )
    return data.session !== null
  }
  async signOut() {
    const { error } = await this.client.auth.signOut({ scope: 'local' })
    if (error)
      throw new Error('No se pudo cerrar la sesión. Vuelve a intentar.')
  }
  private redirectUrl() {
    return new URL(import.meta.env.BASE_URL, window.location.origin).href
  }
  async resetPassword(email: string) {
    const { error } = await this.client.auth.resetPasswordForEmail(email, {
      redirectTo: this.redirectUrl(),
    })
    if (error)
      throw new Error(
        'No se pudo solicitar el correo de recuperación. Vuelve a intentar más tarde.',
      )
  }
  async updatePassword(password: string) {
    const { error } = await this.client.auth.updateUser({ password })
    if (error)
      throw new Error(
        'No se pudo cambiar la contraseña. Solicita un enlace nuevo o vuelve a intentar.',
      )
    this.earlyRecoveryUserId = undefined
    this.update({ recovery: false })
  }
  getGuestTransfer() {
    const { repository, engine, user, recovery } = this.state
    if (!user || !engine || recovery)
      throw new Error(
        'Inicia sesión para incorporar la colección de este equipo.',
      )
    if (this.transfer?.repository === repository) return this.transfer.service
    const service = new GuestLibraryTransfer(
      this.guest,
      repository,
      `${this.namespace}:${user.id}`,
      () => {
        if (
          this.state.user?.id !== user.id ||
          this.state.repository !== repository ||
          this.state.recovery
        )
          throw new Error(
            'La sesión cambió. Abre tu cuenta y revisa de nuevo la colección local.',
          )
      },
    )
    this.transfer = { repository, service }
    return service
  }
  async prepareGuestTransfer() {
    const service = this.getGuestTransfer(),
      engine = this.state.engine!
    await engine.sync()
    if (this.getGuestTransfer() !== service)
      throw new Error('La sesión cambió. Vuelve a revisar la colección.')
    if (engine.getSnapshot().phase !== 'synced')
      throw new Error(
        'Primero necesitamos sincronizar tu cuenta para comparar las colecciones. Revisa la conexión o resuelve la diferencia pendiente y vuelve a intentar.',
      )
    return { service, review: await service.prepare() }
  }
  async confirmGuestTransfer(
    service: GuestLibraryTransfer,
    review: GuestTransferReview,
    choices: ImportChoices,
  ) {
    if (this.getGuestTransfer() !== service)
      throw new Error('La sesión cambió. Vuelve a revisar la colección.')
    const engine = this.state.engine!
    await service.confirm(review, choices)
    this.libraryListeners.forEach((listener) => listener())
    await engine.sync()
    return (
      this.state.engine === engine && engine.getSnapshot().phase === 'synced'
    )
  }
  subscribeGuest = (listener: () => void) =>
    this.guest instanceof IndexedDbRepository
      ? this.guest.subscribeChanges(listener)
      : () => {}
  async recoveryCopies() {
    const repository = this.state.repository
    if (!(repository instanceof IndexedDbRepository) || !this.state.user) return
    return (await repository.readSyncFrame()).checkpoint.recovery
  }
}
