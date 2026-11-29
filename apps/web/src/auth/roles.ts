/** Read the realm roles from an access token. For showing/hiding UI only: the API enforces access. */
export function decodeJwtPayload(token: string): Record<string, unknown> {
  try {
    const part = token.split('.')[1]
    if (!part) return {}
    const json = atob(part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '='))
    const bytes = Uint8Array.from(json, (c) => c.charCodeAt(0))
    return JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>
  } catch {
    return {}
  }
}

export function realmRoles(accessToken: string): string[] {
  const access = decodeJwtPayload(accessToken).realm_access as { roles?: unknown } | undefined
  return Array.isArray(access?.roles) ? access.roles.filter((r): r is string => typeof r === 'string') : []
}
