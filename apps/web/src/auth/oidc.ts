import { InMemoryWebStorage, User, UserManager, WebStorageStateStore } from 'oidc-client-ts'
import { config } from '../config'

export const CALLBACK_PATH = '/auth/callback'
export const SIGNED_OUT_PATH = '/signed-out'

/**
 * Authorization Code flow with PKCE against Keycloak.
 * The signed-in user (and so the access token) is kept in memory only, never in localStorage or
 * sessionStorage. A page reload sends the browser through Keycloak again, which signs back in
 * straight away while the Keycloak session is alive.
 */
export function createUserManager(): UserManager {
  return new UserManager({
    authority: config.oidcAuthority,
    client_id: config.oidcClientId,
    redirect_uri: `${window.location.origin}${CALLBACK_PATH}`,
    post_logout_redirect_uri: `${window.location.origin}${SIGNED_OUT_PATH}`,
    response_type: 'code',
    scope: 'openid profile',
    userStore: new WebStorageStateStore({ store: new InMemoryWebStorage() }),
    automaticSilentRenew: true,
  })
}

const pending = new WeakMap<UserManager, Promise<User>>()

/**
 * Finish the login redirect exactly once per manager. React StrictMode runs effects twice in
 * development, and a login code can only be exchanged once.
 */
export function completeSignIn(manager: UserManager): Promise<User> {
  let promise = pending.get(manager)
  if (!promise) {
    promise = manager.signinCallback().then((user) => {
      if (!user) throw new Error('Sign-in did not return a user.')
      return user
    })
    pending.set(manager, promise)
  }
  return promise
}
